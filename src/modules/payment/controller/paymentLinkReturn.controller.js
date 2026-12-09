const { handleLinkReturn } = require('../paymentLink.service')

// POST|GET /payment/link/return - the customer's browser coming back from PayTabs
const paymentLinkReturn = async (req, res) => {
    let target;
    try {
        target = await handleLinkReturn({ ...(req.query || {}), ...(req.body || {}) });
    } catch (error) {
        console.error('[payment-link] return error:', error.message);
        target = process.env.PAY_PAGE_URL || 'https://lozatv.com/pay.html';
    }
    res.redirect(303, target);
}

module.exports = paymentLinkReturn;
