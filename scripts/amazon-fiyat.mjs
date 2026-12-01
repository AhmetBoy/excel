// Prices ASINs from amazon.com.tr with the extension's own code, no warehouse
// login needed:  npm run fiyat -- B0CV7PGS46 B0XXXXXXXX ...
// (ASINs may also be pasted as one block: spaces, commas or new lines.)
import { JSDOM } from 'jsdom';
import { createAmazonPriceResolver } from '../background/amazonPriceLookup.js';
import { fetchAmazonOffers, fetchAmazonProductPage, fetchAmazonSearch } from '../background/services/amazonService.js';
import { describeAmazonPrice } from '../shared/amazonPrice.js';
import {
  parseAmazonOffersHtml,
  parseAmazonProductHtml,
  parseAmazonSearchHtml,
} from '../shared/parsers/amazonPriceParser.js';

// The parser needs the browser's DOMParser.
globalThis.DOMParser = new JSDOM('').window.DOMParser;

// Node's fetch has no browser User-Agent; amazon.com.tr refuses it without one.
const nodeFetch = globalThis.fetch;
globalThis.fetch = (url, options = {}) =>
  nodeFetch(url, {
    ...options,
    credentials: undefined,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ...options.headers,
    },
  });

const parsers = {
  PARSE_AMAZON_PRODUCT_HTML: parseAmazonProductHtml,
  PARSE_AMAZON_OFFERS_HTML: parseAmazonOffersHtml,
  PARSE_AMAZON_SEARCH_HTML: parseAmazonSearchHtml,
};
const getAmazonPrice = createAmazonPriceResolver({
  fetchProduct: fetchAmazonProductPage,
  fetchOffers: fetchAmazonOffers,
  fetchSearch: fetchAmazonSearch,
  parse: async (type, html) => parsers[type](html),
});

const asins = process.argv
  .slice(2)
  .join(' ')
  .split(/[\s,;]+/)
  .map((a) => a.trim().toUpperCase())
  .filter(Boolean);
if (asins.length === 0) {
  console.log('Kullanım: npm run fiyat -- B0CV7PGS46 B0XXXXXXXX ...');
  process.exit(1);
}

for (const asin of asins) {
  const result = await getAmazonPrice(asin, null);
  const { text, title } = describeAmazonPrice(result);
  console.log(`${asin}  ${text.padEnd(16)}  ${title}`);
  if (result.title) console.log(`            ${result.title.slice(0, 90)}`);
}
