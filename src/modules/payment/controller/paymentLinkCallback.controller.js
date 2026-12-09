const { handleLinkCallback } = require('../paymentLink.service')

// POST /payment/link/callback - called by PayTabs servers for pay page payments
const paymentLinkCallback = async (req, res) => {
    try {
        await handleLinkCallback({ rawBody: req.rawBody, signature: req.get('signature'), body: req.body });
        res.status(200).json({ received: true });
    } catch (error) {
        if ([400, 401, 404].includes(error.status)) {
            console.warn('[payment-link] callback rejected:', error.status, error.message);
            return res.status(error.status).json({ message: error.message });
        }
        console.error('[payment-link] callback error:', error.message);
        res.status(500).json({ message: 'Temporary error' });
    }
}

module.exports = paymentLinkCallback;
