const mongoose = require('mongoose');

// One document per payment made through the public pay page (lozatv.com/pay.html).
// These payments are not linked to an account and never activate a subscription.
const paymentLinkSchema = new mongoose.Schema({
    token: { type: String, required: true, unique: true }, // Random public id used by the pay page
    cartId: { type: String, required: true, unique: true }, // Our order reference, sent to PayTabs as cart_id
    originalAmount: { type: Number, required: true }, // Amount from the link, e.g. 100
    originalCurrency: { type: String, required: true }, // Currency from the link, e.g. AED
    rate: { type: Number, required: true }, // EGP per 1 unit of originalCurrency used for this payment
    amountMinor: { type: Number, required: true }, // Amount charged in EGP minor units (piastres)
    currency: { type: String, required: true }, // Currency charged (EGP)
    reference: { type: String }, // Optional reference from the link (invoice, MAC address...)
    method: { type: String, enum: ['hosted', 'card_form'], default: 'hosted' }, // card_form = PayTabs Managed Form on pay.html
    customerName: { type: String },
    customerEmail: { type: String },
    status: { type: String, enum: ['pending', 'paid', 'failed', 'cancelled', 'expired'], default: 'pending', index: true },
    tranRef: { type: String, unique: true, sparse: true }, // PayTabs transaction reference
    redirectUrl: { type: String },
    site: { type: String }, // Website of the pay page (lozatv.com / vanplayer.com): the customer returns there
    responseStatus: { type: String },
    responseCode: { type: String },
    responseMessage: { type: String },
    paidAt: { type: Date },
    lastCheckedAt: { type: Date }
}, { timestamps: true });

const paymentLinkModel = mongoose.model('PaymentLink', paymentLinkSchema)
module.exports = paymentLinkModel;
