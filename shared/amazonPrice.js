// amazon.com.tr price helpers shared by the parser (offscreen), the background
// lookup and the panel. Pure functions only, so they are unit-testable.

const CURRENCY_MARKERS = [
  { currency: 'TRY', pattern: /TRY|TL|₺/i },
  { currency: 'EUR', pattern: /EUR|€/i },
  { currency: 'GBP', pattern: /GBP|£/i },
  { currency: 'USD', pattern: /USD|US\$|\$/i },
];

/**
 * Turns "1,234.56" / "1.234,56" / "1234" into a number. The last separator
 * followed by exactly 1-2 digits is the decimal point; others group thousands.
 */
function parseAmount(raw) {
  const digits = raw.replace(/\s/g, '');
  const lastSep = Math.max(digits.lastIndexOf(','), digits.lastIndexOf('.'));
  if (lastSep === -1) return Number(digits);
  const decimals = digits.slice(lastSep + 1);
  const whole = digits.slice(0, lastSep).replace(/[.,]/g, '');
  if (decimals.length >= 1 && decimals.length <= 2) return Number(`${whole}.${decimals}`);
  return Number(`${whole}${decimals}`);
}

/**
 * Reads a price as Amazon writes it: "$1,299.99", "TRY 1,234.56",
 * "$12.99 - $29.99" (a range: the lower end is kept).
 *
 * @param {string|null|undefined} text
 * @returns {{ amount: number, currency: string } | null}
 */
export function parsePriceText(text) {
  if (!text) return null;
  const match = String(text).match(/\d[\d.,\s]*\d|\d/);
  if (!match) return null;
  const amount = parseAmount(match[0].trim());
  if (!Number.isFinite(amount) || amount <= 0) return null;
  // amazon.com.tr without a marker means lira.
  const currency = CURRENCY_MARKERS.find((marker) => marker.pattern.test(text))?.currency ?? 'TRY';
  return { amount, currency };
}

/** Middle value of a list of numbers (mean of the two middle ones if even). */
export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The price in Turkish lira, or null when it is in another currency. */
export function toTry(price) {
  return price?.currency === 'TRY' ? price.amount : null;
}

// Text colour by the TL value: above 2000 light blue, above 5000 dark
// blue, above 15000 orange, above 30000 red.
const PRICE_TIERS = [
  { min: 30000, className: 'price-tier-red' },
  { min: 15000, className: 'price-tier-orange' },
  { min: 5000, className: 'price-tier-darkblue' },
  { min: 2000, className: 'price-tier-lightblue' },
];

/** @returns {string|null} CSS class for the TL amount, null below 2000 */
export function priceTierClass(tryAmount) {
  if (!Number.isFinite(tryAmount)) return null;
  return PRICE_TIERS.find((tier) => tryAmount > tier.min)?.className ?? null;
}

const formatTry = (amount) => `${Math.round(amount).toLocaleString('tr-TR')} TL`;

function formatPrice(price) {
  if (price.currency === 'TRY') return formatTry(price.amount);
  const symbol = { USD: '$', EUR: '€', GBP: '£' }[price.currency] ?? `${price.currency} `;
  return `${symbol}${price.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const STATUS_TEXT = {
  pending: { text: '…', title: "amazon.com.tr'den fiyat alınıyor" },
  none: { text: 'Yok', title: "amazon.com.tr'de ne bu ürünün ne de benzerlerinin fiyatı bulunamadı" },
  captcha: {
    text: 'Doğrulama',
    title: "amazon.com.tr robot doğrulaması istedi. Tarayıcıda amazon.com.tr'yi açıp doğrulamayı geçin, sonra tekrar arayın.",
  },
  blocked: { text: 'Engellendi', title: 'amazon.com.tr isteği geri çevirdi (çok fazla istek). Biraz bekleyip tekrar arayın.' },
  error: { text: 'Hata', title: "amazon.com.tr'ye ulaşılamadı" },
};

/**
 * What the Amazon Fiyat cell shows.
 *
 * @param {object|null|undefined} result - from the AMAZON_PRICE message:
 *   { status: 'ok'|'approx'|..., source: 'buybox'|'offers'|'search', price, sampleCount }
 * @returns {{ text: string, title: string, tierClass: string|null }}
 */
export function describeAmazonPrice(result) {
  if (!result) return { text: '-', title: '', tierClass: null };
  if (!result.price) {
    const known = STATUS_TEXT[result.status] ?? STATUS_TEXT.error;
    return { text: known.text, title: result.message ? `${known.title} (${result.message})` : known.title, tierClass: null };
  }

  const tryAmount = toTry(result.price);
  let text = formatPrice(result.price);

  let title = "amazon.com.tr'deki güncel fiyat";
  if (result.source === 'offers') {
    text += ' · satıcı';
    title = "Amazon'un kendisinde stok yok; diğer satıcıların en düşük fiyatı";
  } else if (result.source === 'search') {
    text = `≈ ${text}`;
    const count = result.sampleCount ? `${result.sampleCount} ` : '';
    title = `Ürün stokta yok; amazon.com.tr'de benzer ${count}ürünün ortanca fiyatı (yaklaşık)`;
  }

  return { text, title, tierClass: priceTierClass(tryAmount) };
}

/**
 * A short search query from a product title (Amazon searches badly on very
 * long titles): the first words, without bracketed bits.
 */
export function searchQueryFromTitle(title, maxWords = 10) {
  if (!title) return '';
  return String(title)
    .replace(/[([{].*?[)\]}]/g, ' ')
    .replace(/[|,;:]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords)
    .join(' ');
}

/**
 * For an ASIN search: the table rows plus one bare row for that ASIN when
 * the warehouse tools returned none for it (e.g. not logged in), so its
 * amazon.com.tr price can still be shown. The added row is marked
 * `amazonOnly` so it can be dropped again when the price box is unticked.
 *
 * @param {object[]} rows
 * @param {string} query - what was searched
 */
export function withAmazonOnlyRow(rows, query) {
  const asin = String(query ?? '').trim().toUpperCase();
  if (!/^B0[A-Z0-9]{8}$/.test(asin)) return rows;
  if (rows.some((row) => String(row.asin ?? '').toUpperCase() === asin)) return rows;
  return [...rows, { asin, amazonOnly: true }];
}
