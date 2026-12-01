// Reads prices from amazon.com.tr pages (runs in the offscreen document, which
// has DOMParser). The product page selectors were checked against a live
// amazon.com.tr page (2026-12); offers / search follow the public markup.
import { parsePriceText } from '../amazonPrice.js';

function parseDocument(html) {
  return new DOMParser().parseFromString(html ?? '', 'text/html');
}

/**
 * Amazon's bot check ("Robot Check" / "Enter the characters you see below"),
 * or the JavaScript "bm-verify" interstitial amazon.com.tr serves instead of
 * the page to clients it doesn't know yet (a fetch can't pass it).
 */
function isCaptcha(doc) {
  if (doc.querySelector('form[action*="validateCaptcha"]')) return true;
  if (doc.querySelector('meta[http-equiv="refresh" i][content*="bm-verify"]')) return true;
  const title = doc.title ?? '';
  if (/robot check/i.test(title)) return true;
  return /enter the characters you see below/i.test(doc.body?.textContent ?? '');
}

/**
 * Price inside one `.a-price` element: its screen-reader text, or the
 * visible symbol + whole + fraction parts when that text is empty.
 */
function priceFromElement(element) {
  if (!element) return null;
  const offscreen = element.matches('.a-offscreen') ? element : element.querySelector('.a-offscreen');
  const fromOffscreen = parsePriceText(offscreen?.textContent?.trim());
  if (fromOffscreen) return fromOffscreen;

  const container = element.closest('.a-price') ?? element;
  const whole = container.querySelector('.a-price-whole')?.textContent ?? '';
  if (whole) {
    const symbol = container.querySelector('.a-price-symbol')?.textContent ?? '';
    const fraction = container.querySelector('.a-price-fraction')?.textContent ?? '';
    const wholeDigits = whole.replace(/[^\d]/g, '');
    return parsePriceText(`${symbol}${wholeDigits}${fraction ? `.${fraction.replace(/[^\d]/g, '')}` : ''}`);
  }
  return parsePriceText(element.textContent?.trim());
}

// Buy box price, most specific first. `.a-text-price` is the struck-through
// list price ("List: $59.99") and is skipped.
const BUYBOX_PRICE_SELECTORS = [
  '#corePriceDisplay_desktop_feature_div .a-price.priceToPay',
  '#corePriceDisplay_desktop_feature_div .a-price:not(.a-text-price)',
  '#corePrice_feature_div .a-price:not(.a-text-price)',
  '#corePrice_desktop .a-price:not(.a-text-price)',
  '#apex_desktop .a-price.priceToPay',
  '#apex_desktop .a-price:not(.a-text-price)',
  '#tp_price_block_total_price_ww',
  '#price_inside_buybox',
  '#newBuyBoxPrice',
  '#priceblock_ourprice',
  '#priceblock_dealprice',
  '#priceblock_saleprice',
  '#kindle-price',
  '#price',
];

const UNAVAILABLE_PATTERN = /currently unavailable|out of stock|temporarily out of stock|şu anda mevcut değil|stokta yok/i;

/**
 * Product page (/dp/ASIN).
 *
 * @returns {{ found: boolean, captcha: boolean, title: string|null, price: {amount:number,currency:string}|null, unavailable: boolean }}
 */
export function parseAmazonProductHtml(html) {
  const doc = parseDocument(html);
  if (isCaptcha(doc)) return { found: false, captcha: true, title: null, price: null, unavailable: false };

  const title = doc.querySelector('#productTitle')?.textContent?.replace(/\s+/g, ' ').trim() || null;
  const found = Boolean(title || doc.querySelector('#dp, #dp-container, #ppd'));

  const availability = doc.querySelector('#availability, #outOfStock')?.textContent ?? '';
  const unavailable = Boolean(doc.querySelector('#outOfStock')) || UNAVAILABLE_PATTERN.test(availability);

  let price = null;
  for (const selector of BUYBOX_PRICE_SELECTORS) {
    price = priceFromElement(doc.querySelector(selector));
    if (price) break;
  }
  return { found, captcha: false, title, price, unavailable };
}

/**
 * "All offers" panel (/gp/aod/ajax?asin=...): one price per offer, with its
 * condition (New / Used ...) when the heading says it.
 *
 * @returns {{ captcha: boolean, offers: Array<{ price: {amount:number,currency:string}, condition: string|null }> }}
 */
export function parseAmazonOffersHtml(html) {
  const doc = parseDocument(html);
  if (isCaptcha(doc)) return { captcha: true, offers: [] };

  const offerEls = doc.querySelectorAll('#aod-pinned-offer, #aod-offer, .aod-offer');
  const offers = [];
  for (const offer of offerEls) {
    const price = priceFromElement(offer.querySelector('.a-price:not(.a-text-price)'));
    if (!price) continue;
    const heading = offer.querySelector('#aod-offer-heading, .aod-offer-heading')?.textContent?.replace(/\s+/g, ' ').trim();
    offers.push({ price, condition: heading || null });
  }
  return { captcha: false, offers };
}

/**
 * Search results page (/s?k=...): the price of each result that shows one.
 *
 * @returns {{ captcha: boolean, results: Array<{ asin: string|null, price: {amount:number,currency:string} }> }}
 */
export function parseAmazonSearchHtml(html) {
  const doc = parseDocument(html);
  if (isCaptcha(doc)) return { captcha: true, results: [] };

  const results = [];
  for (const item of doc.querySelectorAll('[data-component-type="s-search-result"]')) {
    const price = priceFromElement(item.querySelector('.a-price:not(.a-text-price)'));
    if (!price) continue;
    results.push({ asin: item.getAttribute('data-asin') || null, price });
  }
  return { captcha: false, results };
}
