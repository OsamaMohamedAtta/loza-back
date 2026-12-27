const { createPaymentLink } = require('../paymentLink.service')
const sendPaymentError = require('./sendPaymentError')
const { siteFromRequest } = require('../sites')

// POST /payment/link - public. Body: { amount, currency, reference? } from the pay page link.
// The EGP amount is calculated here on the server.
const createPaymentLinkController = async (req, res) => {
    try {
        const { amount, currency, reference } = req.body || {};
        const payment = await createPaymentLink({ amount, currency, reference, site: siteFromRequest(req) });
        res.status(201).json({ message: 'Payment initiated', payment, redirectUrl: payment.redirectUrl });
    } catch (error) {
        sendPaymentError(res, error);
    }
}

module.exports = createPaymentLinkController;
