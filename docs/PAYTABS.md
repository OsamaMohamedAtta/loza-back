# PayTabs payments (annual & lifetime subscriptions)

The website dashboard (lozatv.com) sells two plans through the PayTabs Hosted Payment Page:

| Plan | `subscriptionType` | Reference price | Charged | Duration |
|---|---|---|---|---|
| Annual | `yearly` | $5 | `ANNUAL_PRICE_EGP` EGP | 1 year from activation (a renewal while active extends from the current end date) |
| Lifetime | `lifetime` | $10 | `LIFETIME_PRICE_EGP` EGP | `endDate` 100 years ahead, the same as `/subscription/start`, so `checkMac` keeps working |

No exchange rate is hard-coded. If a price or PayTabs credential is missing, checkout is turned off (HTTP 503).
`cost` on subscription records keeps its meaning (the reference price). PayTabs purchases also store
`amountPaid`, `currency` and `payment`.

## Flow
1. `POST /payment/checkout { planId }` (user token). The server picks the price, creates a `Payment`
   (`pending`, unique `cartId`), calls PayTabs `POST /payment/request` and returns `redirectUrl`.
2. The customer pays on PayTabs.
3. PayTabs calls `POST /payment/callback`. The `signature` header is checked (HMAC-SHA256 of the raw body
   with the server key), then the server queries PayTabs (`POST /payment/query`, stored `tran_ref`) and
   requires `response_status = A` plus a matching `tran_ref`, `cart_id`, sale type, currency and amount.
4. The browser comes back to `/payment/return`, which runs the same verification and redirects to
   `dashboard.html?payment=<orderId>`. The dashboard polls `GET /payment/orders/:orderId`.
5. Activation goes through `src/modules/subscription/subscription.service.js` (shared with
   `/subscription/start`). An atomic lock on the payment plus a unique index on `subscription.payment`
   mean duplicate or concurrent callbacks activate only once.

PayTabs status mapping: A = paid, P/H = pending, D/E/V = failed, C = cancelled, X = expired.
If PayTabs can't be reached the payment stays pending and is checked again later. Pending orders with no
PayTabs result expire after `PAYMENT_PENDING_EXPIRY_MINUTES` (default 120). A late verified payment
still activates.

## Endpoints
| Endpoint | Auth |
|---|---|
| `GET /payment/plans` | public |
| `POST /payment/checkout` | user token (`isUserAccount`), 5 per 10 min per user |
| `GET /payment/orders`, `GET /payment/orders/:orderId` | user token, own payments only |
| `GET /payment/subscription` | user token |
| `POST /payment/callback` | PayTabs signature |
| `POST/GET /payment/return` | none (browser redirect only) |

`isUserAccount` is `isUser` without the "must be subscribed or on trial" check, so expired users can renew.

## Render environment
See `.env.example`. These are required for payments: `PAYTABS_PROFILE_ID`, `PAYTABS_SERVER_KEY`,
`PAYTABS_REGION` (`EGY` = secure-egypt.paytabs.com, which must match the region of your PayTabs account),
`PAYTABS_CURRENCY=EGP`, `ANNUAL_PRICE_EGP`, `LIFETIME_PRICE_EGP`, `PAYTABS_CALLBACK_URL`,
`PAYTABS_RETURN_URL`, `FRONTEND_DASHBOARD_URL`.

## Several websites (lozatv.com and vanplayer.com)
Both websites use this backend. A payment remembers the website it was started on (from the
browser's `Origin`, or `Referer`, header) and the customer is sent back there after PayTabs:
- subscriptions → `https://<site>/dashboard.html?payment=<id>`
- pay links and the card form → `https://<site>/pay.html?...`

The PayTabs description starts with that site's name (`LozaTV` / `Van`). Only `https` and an exact
host from the list count (`www.` is ignored); anything else, or no header (e.g. the apps), uses
`FRONTEND_DASHBOARD_URL` / `PAY_PAGE_URL` as before, so nobody can choose another return address.
When the configured URL already points to the site (e.g. `https://www.lozatv.com/...`) it is kept.
The list is `lozatv.com,vanplayer.com`; `PAYMENT_SITES` (comma separated) replaces it.
Code: `src/modules/payment/sites.js`.

## Tests
`npm test` runs the payment tests against the real app with an in-memory MongoDB and a mocked PayTabs server.
If MongoDB can't be downloaded, set `MONGOMS_SYSTEM_BINARY` to a local `mongod`.

## Public pay page (`pay.html`)

`https://lozatv.com/pay.html?amount=100&currency=aed&ref=Order-55` takes a payment of any
amount without an account. It does **not** activate a subscription; it only records the payment.

- The server converts the amount to EGP: AED ×16, SAR ×16, USD ×55, EGP ×1
  (change with `PAY_LINK_RATE_AED`, `PAY_LINK_RATE_SAR`, `PAY_LINK_RATE_USD`, `PAY_LINK_RATE_EGP`).
  The page only shows the quote; the server calculation is what is charged.
- PayTabs runs in iFrame mode (`framed: true`, `framed_return_top: true`), so the card form
  appears inside the pay page. Apple Pay / Samsung Pay are not available in iFrame mode.
- Results are verified the same way as subscriptions (signed callback + `/payment/query`,
  amount/currency/cart/tran_ref must match). Stored in the `paymentlinks` collection.

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/payment/link` | `{ amount, currency, reference? }` → `{ payment, redirectUrl }`; 10 per 10 min per IP |
| GET | `/payment/link/:token` | Status (`pending`, `paid`, `failed`, `cancelled`, `expired`) |
| POST | `/payment/link/callback` | PayTabs server callback (signature checked) |
| GET/POST | `/payment/link/return` | Browser return → `pay.html?order=<token>` |

The callback and return URLs are derived from `PAYTABS_CALLBACK_URL` / `PAYTABS_RETURN_URL`,
so no new required settings. Docs: https://docs.paytabs.com/PT2-API-Endpoints/Integration-Types-Manuals/Supported-Features/IFrame-Mode

### Card form on pay.html (PayTabs Managed Form)

`pay.html` shows its own card form. PayTabs' `paylib.js` (loaded from
`https://secure-egypt.paytabs.com/payment/js/paylib.js` with the profile's **client key**, which is
public) sends the card details straight to PayTabs and replaces them with a one-time `token`;
the browser then posts the form to `POST /payment/link/pay`. Card numbers never reach this server.

- The server recalculates the EGP amount and calls `/payment/request` with `payment_token` and the
  required `customer_details` (name, email, phone, street1, city, state, country, optional zip, ip).
- 3-D Secure cards: PayTabs returns `redirect_url`; the browser goes to the bank page and PayTabs posts
  it back to `/payment/link/return` → `pay.html?order=<token>`.
- Other cards are processed immediately and verified with `/payment/query`.
- Errors send the customer back to the same link with `&error=invalid_details|card_error|card_failed|unavailable|too_many`.
- Managed Form must be enabled on the PayTabs profile, and PayTabs lists it as suitable for merchants at
  PCI DSS **SAQ A-EP** level. Docs: https://docs.paytabs.com/manuals/PT-API-Endpoints/Integration-Types-Manuals/Managed-Form/Managed-Form-Step-3-Initiating-Payment/Managed-Form-Initiating-Payment
