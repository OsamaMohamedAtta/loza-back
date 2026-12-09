const express = require('express')
const paymentRouter = express.Router()
const rateLimit = require('express-rate-limit');
const getPlans = require('./controller/getPlans.controller')
const checkout = require('./controller/checkout.controller')
const getPayments = require('./controller/getPayments.controller')
const getPayment = require('./controller/getPayment.controller')
const getSubscriptionStatus = require('./controller/getSubscriptionStatus.controller')
const paytabsCallback = require('./controller/paytabsCallback.controller')
const paytabsReturn = require('./controller/paytabsReturn.controller')
const createPaymentLink = require('./controller/createPaymentLink.controller')
const getPaymentLink = require('./controller/getPaymentLink.controller')
const paymentLinkCallback = require('./controller/paymentLinkCallback.controller')
const paymentLinkReturn = require('./controller/paymentLinkReturn.controller')
const payWithCard = require('./controller/payWithCard.controller')
const { payPageError } = require('./paymentLink.service')
const { isUserAccount } = require('../../middleware/auth')

// Per-user limits (the global per-IP limiter in app.js still applies too)
const byUser = (req) => String(req.userData._id);
const checkoutLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 5,
    keyGenerator: byUser,
    message: { message: 'Too many payment attempts. Please wait a few minutes and try again.' },
});
const statusLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    keyGenerator: byUser,
    message: { message: 'Too many requests, please try again later.' },
});

// The pay page is public, so its limits are per client IP (first X-Forwarded-For entry
// on Render, where req.ip is the proxy). This is a soft limit against abuse.
const byClientIp = (req) => String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
const paymentLinkLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 10,
    keyGenerator: byClientIp,
    message: { message: 'Too many payment attempts. Please wait a few minutes and try again.' },
});
// The card form is a normal browser form post, so when limited send the customer back to the page
const cardPayLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 10,
    keyGenerator: byClientIp,
    handler: (req, res) => res.redirect(303, payPageError(req.body || {}, 'too_many')),
});
const paymentLinkStatusLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    keyGenerator: byClientIp,
    message: { message: 'Too many requests, please try again later.' },
});

// Keeps the exact raw body for the PayTabs signature check when the global
// express.json() did not already parse it (e.g. a different content type)
const rawBodyParser = express.json({
    limit: '100kb',
    type: () => true,
    verify: (req, res, buf) => { req.rawBody = buf }
});

paymentRouter.get('/payment/plans', getPlans)
paymentRouter.post('/payment/checkout', isUserAccount, checkoutLimiter, checkout)
paymentRouter.get('/payment/orders', isUserAccount, statusLimiter, getPayments)
paymentRouter.get('/payment/orders/:orderId', isUserAccount, statusLimiter, getPayment)
paymentRouter.get('/payment/subscription', isUserAccount, statusLimiter, getSubscriptionStatus)
paymentRouter.post('/payment/callback', rawBodyParser, paytabsCallback)
paymentRouter.post('/payment/return', express.urlencoded({ extended: false, limit: '50kb' }), paytabsReturn)
paymentRouter.get('/payment/return', paytabsReturn)

// Public pay page (lozatv.com/pay.html): any amount, not linked to an account
paymentRouter.post('/payment/link', paymentLinkLimiter, createPaymentLink)
paymentRouter.post('/payment/link/pay', express.urlencoded({ extended: false, limit: '20kb' }), cardPayLimiter, payWithCard)
paymentRouter.post('/payment/link/callback', rawBodyParser, paymentLinkCallback)
paymentRouter.post('/payment/link/return', express.urlencoded({ extended: false, limit: '50kb' }), paymentLinkReturn)
paymentRouter.get('/payment/link/return', paymentLinkReturn)
paymentRouter.get('/payment/link/:token', paymentLinkStatusLimiter, getPaymentLink)

module.exports = paymentRouter;
