import { withErrorHandling } from './errorHandler.js';

const BASE_URL = 'https://www.amazon.com.tr';

/**
 * GETs an amazon.com.tr page as the browser would (with the user's
 * amazon.com.tr cookies, if any). Read-only: nothing is ever posted to Amazon.
 *
 * @param {string} path - e.g. "/dp/B0CV7PGS46"
 * @returns {Promise<{ status: 'ok'|'not_found'|'blocked'|'request_failed'|'network_error', html?: string, httpStatus?: number }>}
 */
// The first request of a session often gets a short JavaScript "bm-verify"
// interstitial instead of the page; asking again a moment later passes.
const INTERSTITIAL_PATTERN = /http-equiv=["']?refresh["']?[^>]*bm-verify/i;
export const INTERSTITIAL_RETRY_DELAYS_MS = [1500, 4000];

function fetchAmazonPage(path, { wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  return withErrorHandling('amazon', async () => {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(`${BASE_URL}${path}`, {
        credentials: 'include',
        headers: { 'Accept-Language': 'tr-TR,tr;q=0.9' },
      });
      if (response.status === 404) return { status: 'not_found', httpStatus: 404 };
      // Amazon answers automated traffic with 503 (sometimes 429).
      if (response.status === 503 || response.status === 429) return { status: 'blocked', httpStatus: response.status };
      if (!response.ok) return { status: 'request_failed', httpStatus: response.status };
      const html = await response.text();
      // Still the interstitial after the retries: the parser reports it as a bot check.
      if (!INTERSTITIAL_PATTERN.test(html) || attempt >= INTERSTITIAL_RETRY_DELAYS_MS.length) return { status: 'ok', html };
      await wait(INTERSTITIAL_RETRY_DELAYS_MS[attempt]);
    }
  });
}

export const fetchAmazonProductPage = (asin, options) => fetchAmazonPage(`/dp/${encodeURIComponent(asin)}?th=1&psc=1`, options);

export const fetchAmazonOffers = (asin) =>
  fetchAmazonPage(`/gp/aod/ajax/?asin=${encodeURIComponent(asin)}&pc=dp&isonlyrenderofferlist=false`);

export const fetchAmazonSearch = (query) => fetchAmazonPage(`/s?k=${encodeURIComponent(query)}`);
