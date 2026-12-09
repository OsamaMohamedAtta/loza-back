const { getPaymentLink } = require('../paymentLink.service')
const sendPaymentError = require('./sendPaymentError')

// GET /payment/link/:token - public status of one pay page payment (re-verified while pending)
const getPaymentLinkController = async (req, res) => {
    try {
        res.json({ payment: await getPaymentLink(req.params.token) });
    } catch (error) {
        sendPaymentError(res, error);
    }
}

module.exports = getPaymentLinkController;
