// ===============================
// Websites a payment can start from
// ===============================
// A customer who pays on lozatv.com comes back to lozatv.com, one who pays on
// vanplayer.com comes back to vanplayer.com. The site is read from the browser's
// Origin (or Referer) header when the payment starts and stored with the payment.
// Only https and an exact host from the list count; anything else (or nothing)
// keeps the configured default URLs, so a customer can never be sent to another site.
//
// PAYMENT_SITES (optional, comma separated) replaces the default list.

const DEFAULT_SITES = 'lozatv.com,vanplayer.com';
const BRANDS = { 'lozatv.com': 'LozaTV', 'vanplayer.com': 'Van' };
const DEFAULT_BRAND = 'LozaTV';

const normalHost = (host) => String(host || '').trim().toLowerCase().replace(/^www\./, '');

const allowedSites = () => (process.env.PAYMENT_SITES || DEFAULT_SITES)
    .split(',')
    .map(normalHost)
    .filter(host => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host));

// A site value (from a request or the database) checked against the list. null if not listed.
const knownSite = (site) => {
    if (typeof site !== 'string' || !site) return null;
    const host = normalHost(site);
    return allowedSites().includes(host) ? host : null;
}

// The website the request came from, or null.
const siteFromRequest = (req) => {
    const headers = (req && req.headers) || {};
    for (const value of [headers.origin, headers.referer]) {
        if (typeof value !== 'string' || !value || value === 'null') continue;
        let url;
        try { url = new URL(value); } catch (_) { continue; }
        if (url.protocol !== 'https:') continue;
        const site = knownSite(url.hostname);
        if (site) return site;
    }
    return null;
}

// `path` on the payment's site. The configured URL is kept when the site is unknown,
// or when that URL already points to the same site (e.g. https://www.lozatv.com/...).
const pageUrl = (configuredUrl, site, path) => {
    const host = knownSite(site);
    if (!host) return configuredUrl;
    try {
        if (normalHost(new URL(configuredUrl).hostname) === host) return configuredUrl;
    } catch (_) { /* invalid configured URL: use the site */ }
    return `https://${host}${path}`;
}

// Name shown on the PayTabs page and the card statement description.
const brandName = (site) => BRANDS[knownSite(site)] || DEFAULT_BRAND;

module.exports = { allowedSites, knownSite, siteFromRequest, pageUrl, brandName };
