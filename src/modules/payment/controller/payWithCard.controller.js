const { payWithCard, payPageError } = require('../paymentLink.service')
const { siteFromRequest } = require('../sites')

// POST /payment/link/pay - the card form on pay.html (PayTabs Managed Form).
// The browser posts here directly; card numbers never arrive, only PayTabs' one-time token.
const payWithCardController = async (req, res) => {
    let target;
    const site = siteFromRequest(req);
    try {
        const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
        target = await payWithCard(req.body || {}, ip, site);
    } catch (error) {
        console.error('[payment-link] card payment error:', error.message);
        target = payPageError(req.body || {}, 'card_failed', site);
    }
    res.redirect(303, target);
}

module.exports = payWithCardController;
