import { median, searchQueryFromTitle } from '../shared/amazonPrice.js';

// How many search results make the "similar products" estimate.
export const SEARCH_SAMPLE_SIZE = 8;
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
// Answers worth remembering; a bot check or failed request is asked again.
const CACHEABLE = new Set(['ok', 'approx', 'none']);

/** Lowest new offer (any condition when none says "New"). */
function pickOfferPrice(offers) {
  const newOnes = offers.filter((offer) => /\bnew\b|yeni/i.test(offer.condition ?? ''));
  const pool = newOnes.length > 0 ? newOnes : offers;
  return pool.reduce((best, offer) => (!best || offer.price.amount < best.amount ? offer.price : best), null);
}

/** Median of the first results that share the most common currency. */
function pickSearchPrice(results) {
  const sample = results.slice(0, SEARCH_SAMPLE_SIZE);
  if (sample.length === 0) return null;
  const counts = new Map();
  for (const r of sample) counts.set(r.price.currency, (counts.get(r.price.currency) ?? 0) + 1);
  const currency = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const amounts = sample.filter((r) => r.price.currency === currency).map((r) => r.price.amount);
  return { price: { amount: Math.round(median(amounts) * 100) / 100, currency }, sampleCount: amounts.length };
}

const failure = (response) => ({ status: response.status === 'blocked' ? 'blocked' : 'error', price: null, message: response.httpStatus ? `HTTP ${response.httpStatus}` : response.message });

/**
 * Finds an amazon.com.tr price for an ASIN:
 *   1. the product page's buy box price,
 *   2. when there is none (out of stock): the lowest other-seller offer,
 *   3. when there is none either: the median price of similar products
 *      (a search by the product title) - marked approximate.
 *
 * @param {object} deps
 * @param {(asin: string) => Promise<object>} deps.fetchProduct
 * @param {(asin: string) => Promise<object>} deps.fetchOffers
 * @param {(query: string) => Promise<object>} deps.fetchSearch
 * @param {(type: string, html: string) => Promise<object>} deps.parse - offscreen parser
 * @param {{ get: (asin: string) => Promise<object|null>, set: (asin: string, result: object) => Promise<void> }} [deps.cache]
 *   - where answers are kept (chrome.storage in the extension); in memory when omitted
 * @param {() => number} [deps.now]
 */
export function createAmazonPriceResolver({ fetchProduct, fetchOffers, fetchSearch, parse, cache, now = Date.now }) {
  cache ??= memoryCache(now);

  async function resolve(asin, fallbackTitle) {
    const product = await fetchProduct(asin);
    if (product.status !== 'ok' && product.status !== 'not_found') return failure(product);

    let title = null;
    if (product.status === 'ok') {
      const parsed = await parse('PARSE_AMAZON_PRODUCT_HTML', product.html);
      if (parsed.captcha) return { status: 'captcha', price: null };
      if (parsed.price) return { status: 'ok', source: 'buybox', price: parsed.price, title: parsed.title };
      title = parsed.title;

      const offersResponse = await fetchOffers(asin);
      if (offersResponse.status === 'ok') {
        const offers = await parse('PARSE_AMAZON_OFFERS_HTML', offersResponse.html);
        if (offers.captcha) return { status: 'captcha', price: null };
        const offerPrice = pickOfferPrice(offers.offers ?? []);
        if (offerPrice) return { status: 'approx', source: 'offers', price: offerPrice, title };
      } else if (offersResponse.status === 'blocked') {
        return failure(offersResponse);
      }
    }

    // Not sold on amazon.com.tr, or no price at all: similar products.
    const query = searchQueryFromTitle(title || fallbackTitle);
    if (!query) return { status: 'none', price: null, title };
    const searchResponse = await fetchSearch(query);
    if (searchResponse.status !== 'ok') return failure(searchResponse);
    const search = await parse('PARSE_AMAZON_SEARCH_HTML', searchResponse.html);
    if (search.captcha) return { status: 'captcha', price: null };
    const estimate = pickSearchPrice(search.results ?? []);
    if (!estimate) return { status: 'none', price: null, title };
    return { status: 'approx', source: 'search', ...estimate, title, query };
  }

  /** Cached for a few hours per ASIN, so re-scanning a tote asks Amazon once. */
  return async function getAmazonPrice(asin, fallbackTitle) {
    const cached = await cache.get(asin).catch(() => null);
    if (cached) return cached;
    const result = await resolve(asin, fallbackTitle);
    if (CACHEABLE.has(result.status)) await cache.set(asin, result).catch(() => {});
    return result;
  };
}

function memoryCache(now) {
  const entries = new Map();
  return {
    async get(asin) {
      const entry = entries.get(asin);
      return entry && now() - entry.at < CACHE_TTL_MS ? entry.result : null;
    },
    async set(asin, result) {
      entries.set(asin, { at: now(), result });
    },
  };
}
