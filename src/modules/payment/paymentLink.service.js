const crypto = require('crypto')
const paymentLinkModel = require('../../../DB/models/paymentLink.model')
const { parseAmount, getConfigProblems, getPaytabsConfig } = require('./payment.config')
const paytabs = require('./paytabs.client')
const { evaluateQueryResult } = require('./payment.service')
const { knownSite, pageUrl, brandName } = require('./sites')

// Public pay page: lozatv.com/pay.html?amount=100&currency=aed
// The amount comes from the link and is converted to EGP with these rates
// (EGP per 1 unit). Each one can be changed on Render without touching the code.
const DEFAULT_RATES = { EGP: 1, AED: 16, SAR: 16, USD: 55 };
const MAX_ORIGINAL_AMOUNT = 1000000;
const RECHECK_INTERVAL_MS = 10 * 1000;
const pendingExpiryMs = () => Number(process.env.PAYMENT_PENDING_EXPIRY_MINUTES || 120) * 60 * 1000;

const httpError = (status, message, code) => {
    const error = new Error(message);
    error.status = status;
    if (code) error.code = code;
    return error;
}

const log = (event, link, extra = {}) => {
    console.log(`[payment-link] ${event}`, JSON.stringify({ token: link.token, cartId: link.cartId, tranRef: link.tranRef, status: link.status, ...extra }));
}

const getRate = (currency) => {
    if (typeof currency !== 'string' || !/^[a-z]{3}$/i.test(currency.trim())) return null;
    const code = currency.trim().toUpperCase();
    if (!(code in DEFAULT_RATES)) return null;
    const configured = Number(process.env[`PAY_LINK_RATE_${code}`]);
    return { code, rate: configured > 0 ? configured : DEFAULT_RATES[code] };
}

// Same validation as the plan prices: a positive number with at most 2 decimals
const quote = (amount, currency) => {
    const originalMinor = parseAmount(amount);
    if (!originalMinor || originalMinor > MAX_ORIGINAL_AMOUNT * 100) throw httpError(400, 'Invalid amount.', 'INVALID_AMOUNT');
    const rate = getRate(currency);
    if (!rate) throw httpError(400, 'Unsupported currency. Use EGP, AED, SAR or USD.', 'INVALID_CURRENCY');
    return {
        originalAmount: originalMinor / 100,
        originalCurrency: rate.code,
        rate: rate.rate,
        amountMinor: Math.round(originalMinor * rate.rate),
        currency: getPaytabsConfig().currency
    };
}

const cleanReference = (value) => {
    if (typeof value !== 'string') return undefined;
    const reference = value.trim().replace(/[^\w .:#\-/]/g, '').slice(0, 64);
    return reference || undefined;
}

// Derived from the configured subscription URLs so no new settings are needed
const linkUrls = () => {
    const c = getPaytabsConfig();
    return {
        callbackUrl: new URL('/payment/link/callback', c.callbackUrl).toString(),
        returnUrl: new URL('/payment/link/return', c.returnUrl).toString(),
        payPageUrl: process.env.PAY_PAGE_URL || 'https://lozatv.com/pay.html'
    };
}

const toPublic = (link) => ({
    token: link.token,
    originalAmount: link.originalAmount.toFixed(2),
    originalCurrency: link.originalCurrency,
    rate: link.rate,
    amount: (link.amountMinor / 100).toFixed(2),
    currency: link.currency,
    reference: link.reference || null,
    status: link.status,
    createdAt: link.createdAt,
    paidAt: link.paidAt || null
});

const createPaymentLink = async ({ amount, currency, reference, site }) => {
    const q = quote(amount, currency);
    const problems = getConfigProblems();
    if (problems.length) {
        console.error('[payment-link] unavailable, missing config:', problems.join(', '));
        throw httpError(503, 'Online payment is not available right now. Please try again later.', 'PAYMENTS_UNAVAILABLE');
    }

    const link = await paymentLinkModel.create({
        ...q,
        token: crypto.randomBytes(16).toString('hex'),
        cartId: `LTP-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`.toUpperCase(),
        reference: cleanReference(reference),
        site: knownSite(site) || undefined
    });

    const urls = linkUrls();
    let result = null;
    try {
        result = await paytabs.createPaymentPage({
            cartId: link.cartId,
            amount: (link.amountMinor / 100).toFixed(2),
            currency: link.currency,
            description: `${brandName(link.site)} payment ${link.originalAmount.toFixed(2)} ${link.originalCurrency}${link.reference ? ` (${link.reference})` : ''}`,
            callbackUrl: urls.callbackUrl,
            returnUrl: urls.returnUrl,
            framed: true
        });
    } catch (error) {
        log('initiate_error', link, { error: error.message });
    }

    if (!result || !result.redirect_url || !result.tran_ref) {
        link.status = 'failed';
        link.responseMessage = 'Could not start payment';
        await link.save();
        log('initiate_failed', link);
        throw httpError(502, 'Could not start the payment. Please try again.', 'PAYTABS_ERROR');
    }

    link.tranRef = String(result.tran_ref);
    link.redirectUrl = String(result.redirect_url);
    await link.save();
    log('initiated', link, { amountMinor: link.amountMinor });
    return { ...toPublic(link), redirectUrl: link.redirectUrl };
}

const resultFields = (result) => ({
    responseStatus: result.response_status,
    responseCode: String(result.response_code || ''),
    responseMessage: String(result.response_message || '').slice(0, 200)
});

// Asks PayTabs for the real result (same checks as subscription payments) and stores it.
// Safe to call any number of times; a paid link is never changed again.
const verifyPaymentLink = async (link) => {
    if (!link.tranRef || link.status === 'paid') return link;

    let data;
    try {
        data = await paytabs.queryTransaction(link.tranRef);
    } catch (error) {
        log('verify_unavailable', link, { error: error.message });
        await paymentLinkModel.updateOne({ _id: link._id }, { $set: { lastCheckedAt: new Date() } });
        return paymentLinkModel.findById(link._id);
    }

    const { status, result, reason } = evaluateQueryResult(link, data);
    const now = new Date();
    const set = { lastCheckedAt: now };
    if (status === 'paid') {
        Object.assign(set, { status: 'paid', paidAt: now, ...resultFields(result) });
    } else if (status && status !== 'pending') {
        Object.assign(set, { status, ...resultFields(result) });
    } else if (!status && reason !== 'no_result') {
        console.warn('[payment-link] verification mismatch', JSON.stringify({ token: link.token, cartId: link.cartId, reason }));
    } else if (now - link.createdAt > pendingExpiryMs()) {
        set.status = 'expired';
    }

    await paymentLinkModel.updateOne({ _id: link._id, status: { $ne: 'paid' } }, { $set: set });
    const updated = await paymentLinkModel.findById(link._id);
    if (set.status && set.status !== link.status) log(`verified_${updated.status}`, updated);
    return updated;
}

const handleLinkCallback = async ({ rawBody, signature, body }) => {
    if (!paytabs.isValidCallbackSignature(rawBody, signature)) throw httpError(401, 'Invalid signature');
    const cartId = body && typeof body.cart_id === 'string' ? body.cart_id : null;
    const tranRef = body && typeof body.tran_ref === 'string' ? body.tran_ref : null;
    if (!cartId || !tranRef) throw httpError(400, 'Invalid payload');

    const link = await paymentLinkModel.findOne({ cartId });
    if (!link) throw httpError(404, 'Unknown order');
    if (link.tranRef !== tranRef) throw httpError(400, 'Invalid payload');
    return verifyPaymentLink(link);
}

// The browser coming back from PayTabs: verify, then show the result on the pay page
const handleLinkReturn = async (params) => {
    const cartId = [params.cartId, params.cart_id].find(value => typeof value === 'string') || null;
    const link = cartId ? await paymentLinkModel.findOne({ cartId }) : null;
    if (link) {
        try {
            await verifyPaymentLink(link);
        } catch (error) {
            log('return_verify_error', link, { error: error.message });
        }
    }
    const url = new URL(pageUrl(linkUrls().payPageUrl, link && link.site, '/pay.html'));
    if (link) url.searchParams.set('order', link.token);
    return url.toString();
}

const getPaymentLink = async (token) => {
    if (!/^[a-f0-9]{32}$/.test(String(token))) throw httpError(404, 'Payment not found');
    let link = await paymentLinkModel.findOne({ token });
    if (!link) throw httpError(404, 'Payment not found');
    if (link.status === 'pending' && (!link.lastCheckedAt || Date.now() - link.lastCheckedAt > RECHECK_INTERVAL_MS)) {
        link = await verifyPaymentLink(link);
    }
    return toPublic(link);
}

module.exports = { createPaymentLink, verifyPaymentLink, handleLinkCallback, handleLinkReturn, getPaymentLink, quote, DEFAULT_RATES };

// ---------- Managed Form (card form on pay.html) ----------

const CUSTOMER_FIELDS = {
    name: { max: 100, pattern: /^[^<>{}"\\]{2,100}$/ },
    email: { max: 100, pattern: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/ },
    phone: { max: 20, pattern: /^\+?[0-9 ()-]{6,20}$/ },
    street1: { max: 100, pattern: /^[^<>{}"\\]{2,100}$/ },
    city: { max: 50, pattern: /^[^<>{}"\\]{2,50}$/ },
    state: { max: 50, pattern: /^[^<>{}"\\]{2,50}$/ },
    country: { max: 2, pattern: /^[A-Z]{2}$/ },
    zip: { max: 12, pattern: /^[A-Za-z0-9 -]{0,12}$/, optional: true }
};

const readCustomer = (body, ip) => {
    const customer = {};
    for (const [field, rule] of Object.entries(CUSTOMER_FIELDS)) {
        let value = typeof body[field] === 'string' ? body[field].trim() : '';
        if (field === 'country') value = value.toUpperCase();
        if (!value && rule.optional) continue;
        if (value.length > rule.max || !rule.pattern.test(value)) throw httpError(400, `Invalid ${field}.`, 'INVALID_DETAILS');
        customer[field] = value;
    }
    if (ip) customer.ip = ip;
    return customer;
}

// Where the browser goes when the card form can't be processed: back to the same pay link
const payPageError = (body, code, site) => {
    const url = new URL(pageUrl(linkUrls().payPageUrl, site, '/pay.html'));
    for (const [from, to] of [['amount', 'amount'], ['currency', 'currency'], ['ref', 'ref']]) {
        if (typeof body[from] === 'string' && body[from].length <= 64) url.searchParams.set(to, body[from]);
    }
    url.searchParams.set('error', code);
    return url.toString();
}

const isHttpsUrl = (value) => {
    try { return new URL(value).protocol === 'https:'; } catch (_) { return false; }
}

// POST /payment/link/pay (a normal browser form post from pay.html).
// Returns the URL to send the browser to: the bank's 3-D Secure page, or pay.html with the result.
const payWithCard = async (body = {}, ip, site) => {
    let q, customer;
    try {
        q = quote(body.amount, body.currency);
        customer = readCustomer(body, ip);
    } catch (error) {
        return payPageError(body, 'invalid_details', site);
    }
    const paymentToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (!/^[A-Za-z0-9_-]{6,256}$/.test(paymentToken)) return payPageError(body, 'card_error', site);

    const problems = getConfigProblems();
    if (problems.length) {
        console.error('[payment-link] unavailable, missing config:', problems.join(', '));
        return payPageError(body, 'unavailable', site);
    }

    const link = await paymentLinkModel.create({
        ...q,
        token: crypto.randomBytes(16).toString('hex'),
        cartId: `LTP-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`.toUpperCase(),
        reference: cleanReference(body.ref),
        method: 'card_form',
        customerName: customer.name,
        customerEmail: customer.email,
        site: knownSite(site) || undefined
    });

    const urls = linkUrls();
    let result = null;
    try {
        result = await paytabs.createManagedPayment({
            cartId: link.cartId,
            amount: (link.amountMinor / 100).toFixed(2),
            currency: link.currency,
            description: `${brandName(link.site)} payment ${link.originalAmount.toFixed(2)} ${link.originalCurrency}${link.reference ? ` (${link.reference})` : ''}`,
            callbackUrl: urls.callbackUrl,
            returnUrl: urls.returnUrl,
            paymentToken,
            customer
        });
    } catch (error) {
        log('card_initiate_error', link, { error: error.message, paytabsCode: error.paytabsCode, paytabsMessage: error.paytabsMessage });
    }

    if (result && !result.tran_ref) {
        log('card_initiate_no_tran_ref', link, { paytabsCode: result.code, paytabsMessage: typeof result.message === 'string' ? result.message.slice(0, 300) : undefined });
    }
    if (!result || !result.tran_ref) {
        link.status = 'failed';
        link.responseMessage = 'Card payment could not be started';
        await link.save();
        log('card_initiate_failed', link);
        return payPageError(body, 'card_failed', site);
    }

    link.tranRef = String(result.tran_ref);
    if (result.redirect_url && isHttpsUrl(result.redirect_url)) {
        // 3-D Secure: the bank's page, then PayTabs posts the browser back to /payment/link/return
        link.redirectUrl = String(result.redirect_url);
        await link.save();
        log('card_3ds', link, { amountMinor: link.amountMinor });
        return link.redirectUrl;
    }

    // No 3-D Secure: the payment was processed now. The query decides, never the response itself.
    await link.save();
    log('card_processed', link, { amountMinor: link.amountMinor });
    try {
        await verifyPaymentLink(link);
    } catch (error) {
        log('card_verify_error', link, { error: error.message });
    }
    const url = new URL(pageUrl(urls.payPageUrl, link.site, '/pay.html'));
    url.searchParams.set('order', link.token);
    return url.toString();
}

module.exports.payWithCard = payWithCard;
module.exports.payPageError = payPageError;
