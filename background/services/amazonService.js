import { withErrorHandling } from './errorHandler.js';

const BASE_URL = 'https://www.amazon.com';

/**
 * GETs an amazon.com page as the browser would (with the user's amazon.com
 * cookies, if any). Read-only: nothing is ever posted to Amazon.
 *
 * @param {string} path - e.g. "/dp/B0CV7PGS46"
 * @returns {Promise<{ status: 'ok'|'not_found'|'blocked'|'request_failed'|'network_error', html?: string, httpStatus?: number }>}
 */
function fetchAmazonPage(path) {
  return withErrorHandling('amazon', async () => {
    const response = await fetch(`${BASE_URL}${path}`, {
      credentials: 'include',
      headers: { 'Accept-Language': 'en-US,en;q=0.9' },
    });
    if (response.status === 404) return { status: 'not_found', httpStatus: 404 };
    // Amazon answers automated traffic with 503 (sometimes 429).
    if (response.status === 503 || response.status === 429) return { status: 'blocked', httpStatus: response.status };
    if (!response.ok) return { status: 'request_failed', httpStatus: response.status };
    return { status: 'ok', html: await response.text() };
  });
}

export const fetchAmazonProductPage = (asin) => fetchAmazonPage(`/dp/${encodeURIComponent(asin)}?th=1&psc=1`);

export const fetchAmazonOffers = (asin) =>
  fetchAmazonPage(`/gp/aod/ajax/?asin=${encodeURIComponent(asin)}&pc=dp&isonlyrenderofferlist=false`);

export const fetchAmazonSearch = (query) => fetchAmazonPage(`/s?k=${encodeURIComponent(query)}`);
