// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  describeAmazonPrice,
  median,
  parsePriceText,
  priceTierClass,
  searchQueryFromTitle,
  toTry,
  withAmazonOnlyRow,
} from '../shared/amazonPrice.js';
import {
  parseAmazonOffersHtml,
  parseAmazonProductHtml,
  parseAmazonSearchHtml,
} from '../shared/parsers/amazonPriceParser.js';
import { createAmazonPriceResolver } from '../background/amazonPriceLookup.js';
import { fetchAmazonProductPage } from '../background/services/amazonService.js';
import { createAmazonPriceCache } from '../background/amazonPriceCache.js';

describe('parsePriceText', () => {
  it('reads dollar, lira and grouped amounts', () => {
    expect(parsePriceText('$1,299.99')).toEqual({ amount: 1299.99, currency: 'USD' });
    expect(parsePriceText('TRY 1,234.56')).toEqual({ amount: 1234.56, currency: 'TRY' });
    expect(parsePriceText('1.234,50 TL')).toEqual({ amount: 1234.5, currency: 'TRY' });
    expect(parsePriceText('$25')).toEqual({ amount: 25, currency: 'USD' });
    expect(parsePriceText('$12,000')).toEqual({ amount: 12000, currency: 'USD' });
  });

  it('reads amazon.com.tr prices, lira when no marker', () => {
    expect(parsePriceText('6.250,95TL')).toEqual({ amount: 6250.95, currency: 'TRY' });
    expect(parsePriceText('6.250,95 TL')).toEqual({ amount: 6250.95, currency: 'TRY' });
    expect(parsePriceText('1.299')).toEqual({ amount: 1299, currency: 'TRY' });
  });

  it('keeps the lower end of a range and rejects empty text', () => {
    expect(parsePriceText('$12.99 - $29.99')).toEqual({ amount: 12.99, currency: 'USD' });
    expect(parsePriceText('')).toBeNull();
    expect(parsePriceText('Currently unavailable')).toBeNull();
  });
});

describe('price tiers', () => {
  it('colours by the TL value', () => {
    expect(priceTierClass(1999)).toBeNull();
    expect(priceTierClass(2000)).toBeNull();
    expect(priceTierClass(2001)).toBe('price-tier-lightblue');
    expect(priceTierClass(5001)).toBe('price-tier-darkblue');
    expect(priceTierClass(15001)).toBe('price-tier-orange');
    expect(priceTierClass(30001)).toBe('price-tier-red');
    expect(priceTierClass(null)).toBeNull();
  });

  it('keeps lira, no conversion for other currencies', () => {
    expect(toTry({ amount: 100, currency: 'TRY' })).toBe(100);
    expect(toTry({ amount: 100, currency: 'USD' })).toBeNull();
    expect(toTry(null)).toBeNull();
  });

  it('describes a cell', () => {
    const ok = describeAmazonPrice({ status: 'ok', source: 'buybox', price: { amount: 16000, currency: 'TRY' } });
    expect(ok.text).toBe('16.000 TL');
    expect(ok.tierClass).toBe('price-tier-orange');

    const offer = describeAmazonPrice({ status: 'approx', source: 'offers', price: { amount: 6250.95, currency: 'TRY' } });
    expect(offer.text).toBe('6.251 TL · satıcı');
    expect(offer.tierClass).toBe('price-tier-darkblue');

    const approx = describeAmazonPrice({ status: 'approx', source: 'search', sampleCount: 5, price: { amount: 2400, currency: 'TRY' } });
    expect(approx.text).toBe('≈ 2.400 TL');
    expect(approx.tierClass).toBe('price-tier-lightblue');

    expect(describeAmazonPrice({ status: 'captcha', price: null }).text).toBe('Doğrulama');
    expect(describeAmazonPrice({ status: 'pending' }).text).toBe('…');
    expect(describeAmazonPrice(undefined).text).toBe('-');
  });
});

describe('helpers', () => {
  it('median and search query', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(searchQueryFromTitle('Nivea Men (2 Pack) Krem, 150 ml | Mavi', 4)).toBe('Nivea Men Krem 150');
  });
});

describe('amazon parsers', () => {
  it('reads the buy box price and skips the list price', () => {
    const html = `<div id="dp"><span id="productTitle"> Kulaklık  X </span>
      <div id="corePriceDisplay_desktop_feature_div">
        <span class="a-price a-text-price"><span class="a-offscreen">$59.99</span></span>
        <span class="a-price priceToPay"><span class="a-offscreen">$39.99</span></span>
      </div></div>`;
    expect(parseAmazonProductHtml(html)).toEqual({
      found: true,
      captcha: false,
      title: 'Kulaklık X',
      price: { amount: 39.99, currency: 'USD' },
      unavailable: false,
    });
  });

  it('builds the price from whole/fraction when the offscreen text is empty', () => {
    const html = `<span id="productTitle">A</span><div id="corePrice_feature_div">
      <span class="a-price"><span class="a-offscreen"></span><span class="a-price-symbol">$</span>
      <span class="a-price-whole">1,234<span class="a-price-decimal">.</span></span><span class="a-price-fraction">50</span></span></div>`;
    expect(parseAmazonProductHtml(html).price).toEqual({ amount: 1234.5, currency: 'USD' });
  });

  it('reads an amazon.com.tr buy box (live markup, 2026-12)', () => {
    const html = `<div id="dp"><span id="productTitle"> Razer Blackshark V2 Hyperspeed </span>
      <div id="corePriceDisplay_desktop_feature_div">
        <span class="a-price aok-align-center priceToPay"><span class="a-offscreen">6.250,95 TL</span>
        <span aria-hidden="true"><span class="a-price-whole">6.250<span class="a-price-decimal">,</span></span><span class="a-price-fraction">95</span><span class="a-price-symbol">TL</span></span></span>
      </div></div>`;
    expect(parseAmazonProductHtml(html).price).toEqual({ amount: 6250.95, currency: 'TRY' });
  });

  it('sees an out of stock page and the bot check', () => {
    const out = parseAmazonProductHtml('<span id="productTitle">A</span><div id="availability"> Currently unavailable. </div>');
    expect(out).toMatchObject({ found: true, price: null, unavailable: true });
    expect(parseAmazonProductHtml('<form action="/errors/validateCaptcha"></form>').captcha).toBe(true);
    const interstitial = `<html><head><meta http-equiv="refresh" content="5; URL='/s?k=x&bm-verify=AAQ'"></head><body></body></html>`;
    expect(parseAmazonSearchHtml(interstitial).captcha).toBe(true);
    expect(parseAmazonProductHtml(interstitial).captcha).toBe(true);
  });

  it('reads offers and search results', () => {
    const offers = parseAmazonOffersHtml(`
      <div id="aod-offer"><div id="aod-offer-heading">Used - Good</div><span class="a-price"><span class="a-offscreen">$10.00</span></span></div>
      <div id="aod-offer"><div id="aod-offer-heading">New</div><span class="a-price"><span class="a-offscreen">$20.00</span></span></div>`);
    expect(offers.offers.map((o) => o.price.amount)).toEqual([10, 20]);

    const search = parseAmazonSearchHtml(`
      <div data-component-type="s-search-result" data-asin="B1"><span class="a-price"><span class="a-offscreen">$30.00</span></span></div>
      <div data-component-type="s-search-result" data-asin="B2"></div>
      <div data-component-type="s-search-result" data-asin="B3"><span class="a-price"><span class="a-offscreen">$50.00</span></span></div>`);
    expect(search.results).toEqual([
      { asin: 'B1', price: { amount: 30, currency: 'USD' } },
      { asin: 'B3', price: { amount: 50, currency: 'USD' } },
    ]);
  });
});

describe('createAmazonPriceResolver', () => {
  const parsers = {
    PARSE_AMAZON_PRODUCT_HTML: parseAmazonProductHtml,
    PARSE_AMAZON_OFFERS_HTML: parseAmazonOffersHtml,
    PARSE_AMAZON_SEARCH_HTML: parseAmazonSearchHtml,
  };
  const parse = async (type, html) => parsers[type](html);
  const page = (html) => Promise.resolve({ status: 'ok', html });

  it('uses the buy box price and caches it', async () => {
    const fetchProduct = vi.fn(() =>
      page('<span id="productTitle">A</span><div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$99.00</span></span></div>')
    );
    const get = createAmazonPriceResolver({ fetchProduct, fetchOffers: vi.fn(), fetchSearch: vi.fn(), parse });
    expect(await get('B0')).toMatchObject({ status: 'ok', source: 'buybox', price: { amount: 99 } });
    await get('B0');
    expect(fetchProduct).toHaveBeenCalledTimes(1);
  });

  it('falls back to the lowest new offer when out of stock', async () => {
    const get = createAmazonPriceResolver({
      fetchProduct: () => page('<span id="productTitle">A</span><div id="availability">Currently unavailable</div>'),
      fetchOffers: () =>
        page(`<div id="aod-offer"><div id="aod-offer-heading">Used</div><span class="a-price"><span class="a-offscreen">$5.00</span></span></div>
              <div id="aod-offer"><div id="aod-offer-heading">New</div><span class="a-price"><span class="a-offscreen">$25.00</span></span></div>`),
      fetchSearch: vi.fn(),
      parse,
    });
    expect(await get('B0')).toMatchObject({ status: 'approx', source: 'offers', price: { amount: 25 } });
  });

  it('estimates from similar products when nothing else has a price', async () => {
    const fetchSearch = vi.fn(() =>
      page(['$10.00', '$30.00', '$1,000.00']
        .map((p) => `<div data-component-type="s-search-result"><span class="a-price"><span class="a-offscreen">${p}</span></span></div>`)
        .join(''))
    );
    const get = createAmazonPriceResolver({
      fetchProduct: () => Promise.resolve({ status: 'not_found' }),
      fetchOffers: vi.fn(),
      fetchSearch,
      parse,
    });
    expect(await get('B0', 'Nivea Krem 150 ml')).toMatchObject({ status: 'approx', source: 'search', price: { amount: 30 }, sampleCount: 3 });
    expect(fetchSearch).toHaveBeenCalledWith('Nivea Krem 150 ml');
  });

  it('reports the bot check and does not cache it', async () => {
    const fetchProduct = vi.fn(() => page('<form action="/errors/validateCaptcha"></form>'));
    const get = createAmazonPriceResolver({ fetchProduct, fetchOffers: vi.fn(), fetchSearch: vi.fn(), parse });
    expect((await get('B0')).status).toBe('captcha');
    await get('B0');
    expect(fetchProduct).toHaveBeenCalledTimes(2);
  });
});

describe('fetchAmazonProductPage', () => {
  const interstitial = `<html><head><meta http-equiv="refresh" content="5; URL='/dp/B0?bm-verify=AAQ'"></head></html>`;
  const respond = (html) => ({ ok: true, status: 200, text: async () => html });

  it('asks again when the first answer is the bm-verify interstitial', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(respond(interstitial)).mockResolvedValueOnce(respond('<span id="productTitle">A</span>'));
    vi.stubGlobal('fetch', fetchMock);
    const wait = vi.fn(async () => {});
    const result = await fetchAmazonProductPage('B0', { wait });
    expect(result).toEqual({ status: 'ok', html: '<span id="productTitle">A</span>' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.amazon.com.tr/dp/B0?th=1&psc=1');
    vi.unstubAllGlobals();
  });

  it('gives the interstitial back after the retries', async () => {
    const fetchMock = vi.fn(async () => respond(interstitial));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchAmazonProductPage('B0', { wait: async () => {} });
    expect(parseAmazonProductHtml(result.html).captcha).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });
});

describe('withAmazonOnlyRow', () => {
  it('adds a bare row for a searched ASIN the warehouse tools did not return', () => {
    expect(withAmazonOnlyRow([], 'b084xssx5y')).toEqual([{ asin: 'B084XSSX5Y', amazonOnly: true }]);
    const rows = [{ asin: 'B084XSSX5Y', title: 'Rexona' }];
    expect(withAmazonOnlyRow(rows, 'B084XSSX5Y')).toBe(rows);
    expect(withAmazonOnlyRow(rows, 'X002J1RFBD')).toBe(rows);
    expect(withAmazonOnlyRow([], 'LPNUIN13354754')).toEqual([]);
  });
});

describe('createAmazonPriceCache', () => {
  // Same shape as chrome.storage.local.
  function fakeStorage() {
    const data = {};
    return {
      data,
      get: async (key) => (key === null ? { ...data } : key in data ? { [key]: data[key] } : {}),
      set: async (items) => Object.assign(data, items),
      remove: async (keys) => keys.forEach((k) => delete data[k]),
    };
  }

  it('keeps answers per ASIN until they expire', async () => {
    let time = 1000;
    const storage = fakeStorage();
    const cache = createAmazonPriceCache({ storage, ttlMs: 100, now: () => time });
    await cache.set('B1', { status: 'ok', price: { amount: 5, currency: 'TRY' } });
    expect(storage.data['amazonPrice:B1'].at).toBe(1000);
    expect(await cache.get('B1')).toMatchObject({ status: 'ok' });
    expect(await cache.get('B2')).toBeNull();
    time = 1100;
    expect(await cache.get('B1')).toBeNull();
  });

  it('prunes only expired price keys', async () => {
    let time = 0;
    const storage = fakeStorage();
    storage.data.toteLookupAmazonPrice = true;
    const cache = createAmazonPriceCache({ storage, ttlMs: 100, now: () => time });
    await cache.set('OLD', { status: 'none' });
    time = 150;
    await cache.set('NEW', { status: 'none' });
    expect(await cache.prune()).toBe(1);
    expect(Object.keys(storage.data).sort()).toEqual(['amazonPrice:NEW', 'toteLookupAmazonPrice']);
  });

  it('serves the resolver from storage, so a restarted worker does not ask again', async () => {
    const storage = fakeStorage();
    const fetchProduct = vi.fn(async () => ({
      status: 'ok',
      html: '<span id="productTitle">A</span><div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">99,00 TL</span></span></div>',
    }));
    const deps = {
      fetchProduct,
      fetchOffers: vi.fn(),
      fetchSearch: vi.fn(),
      parse: async (_type, html) => parseAmazonProductHtml(html),
    };
    const first = createAmazonPriceResolver({ ...deps, cache: createAmazonPriceCache({ storage, ttlMs: 1e9 }) });
    expect(await first('B0')).toMatchObject({ status: 'ok', price: { amount: 99, currency: 'TRY' } });
    const afterRestart = createAmazonPriceResolver({ ...deps, cache: createAmazonPriceCache({ storage, ttlMs: 1e9 }) });
    expect(await afterRestart('B0')).toMatchObject({ status: 'ok', price: { amount: 99 } });
    expect(fetchProduct).toHaveBeenCalledTimes(1);
  });
});
