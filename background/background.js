import { parsePandashJson, matchPandashResultsToAsins } from '../shared/parsers/pandashParser.js';
import { buildResultRows } from '../shared/matchingService.js';
import { fetchInventoryHtml } from './services/inventoryService.js';
import { fetchPandashRaw } from './services/pandashService.js';
import { changeItemsToSellable, fetchQtDatelotForTote } from './services/qtService.js';
import { fetchAtlasReportRaw } from './services/atlasService.js';
import { parseAtlasProcessReports } from '../shared/parsers/atlasReportParser.js';
import { fetchFcResearchSection, fetchFcResearchSectionMore } from './services/fcResearchService.js';
import { fetchSidelineItem } from './services/sidelineService.js';
import { fetchPrepView } from './services/prepService.js';
import { parseSidelineResponse } from '../shared/parsers/sidelineParser.js';
import { hasMorePages } from '../shared/parsers/containerHierarchyParser.js';
import { analyzeStowErrors, buildHistoryDateFields } from '../shared/stowErrors.js';
import { LOCATION_HISTORY_DAYS } from '../shared/locationStows.js';
import { analyzeEmptyTote, EMPTY_TOTE_HISTORY_DAYS } from '../shared/emptyTote.js';
import { startRozetWatch } from './rozetScanner.js';
import { extractStows, RECENT_STOW_COUNT, USER_STOW_HISTORY_DAYS } from '../shared/stowActivity.js';
import { fetchHistoryByDay } from '../shared/historyByDay.js';
import { createPendingHistoryReader } from '../shared/pendingHistory.js';
import { createRiverTicketReader } from '../shared/riverTickets.js';
import { fetchRiverIssues } from './services/riverService.js';
import { productRequests } from '../shared/locationBarcodes.js';
import { shiftOf } from '../shared/shifts.js';
import { isFeatureAllowed } from '../shared/access.js';
import { openToteInReceive } from './services/receiveService.js';
import { fetchAmazonOffers, fetchAmazonProductPage, fetchAmazonSearch } from './services/amazonService.js';
import { createAmazonPriceCache } from './amazonPriceCache.js';
import { CACHE_TTL_MS as AMAZON_PRICE_TTL_MS, createAmazonPriceResolver } from './amazonPriceLookup.js';

// Without this, clicking the toolbar icon does nothing because there is
// no action.default_popup - the side panel must be opened explicitly.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((error) => console.error('[tote-lookup] setPanelBehavior failed:', error));

// Earlier versions opened chrome.storage.session to content scripts for the
// QT tab script; QT now runs from the background, so put it back to the
// default (trusted contexts only) - it holds the login session.
chrome.storage.session
  .setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .catch((error) => console.error('[tote-lookup] storage setAccessLevel failed:', error));

// The service worker has no DOM, so DOMParser (used by inventoryParser.js)
// isn't available here directly. An offscreen document provides a hidden
// page with real DOM access to run that parsing instead.
async function ensureOffscreenDocument() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: 'Parse Inventory app HTML using DOMParser, which is unavailable inside the service worker.',
    });
  } catch (error) {
    // A concurrent lookup may have created it between hasDocument() and
    // createDocument() - only re-throw if it genuinely isn't there now.
    if (!(await chrome.offscreen.hasDocument())) throw error;
  }
}

async function parseViaOffscreen(type, html) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ type, html });
}

function parseInventoryHtmlViaOffscreen(html) {
  return parseViaOffscreen('PARSE_INVENTORY_HTML', html);
}

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, keeping
 * results in input order. An aborted `signal` starts no further calls
 * (the ones in flight finish) and rejects with the abort reason.
 */
async function mapWithConcurrency(items, limit, fn, signal = null) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      signal?.throwIfAborted();
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function resolveInventory(toteNumber) {
  const response = await fetchInventoryHtml(toteNumber);
  if (response.status !== 'ok') {
    return { records: [], status: response.status, httpStatus: response.httpStatus };
  }

  const parsed = await parseInventoryHtmlViaOffscreen(response.html);
  if (!parsed.found) return { records: [], status: 'not_found' };
  if (parsed.records.length === 0) return { records: [], status: 'no_data' };
  return { records: parsed.records, status: 'ok' };
}

async function resolvePandash(asins) {
  if (asins.length === 0) {
    return { matches: [], status: 'skipped_no_asin' };
  }

  const response = await fetchPandashRaw(asins, { batchMode: true });
  if (response.status !== 'ok') {
    return { matches: [], status: response.status };
  }

  const combined = { rows: [], unfound: [] };
  let anyRequestFailed = false;
  for (const result of response.results) {
    if (result.status !== 'ok') {
      anyRequestFailed = true;
      continue;
    }
    const parsed = parsePandashJson(result.text);
    combined.rows.push(...parsed.rows);
    combined.unfound.push(...parsed.unfound);
  }

  const matches = matchPandashResultsToAsins(combined, asins);
  await checkCatalog(matches);
  return { matches, status: anyRequestFailed ? 'partial_failure' : 'ok' };
}

// "x ASIN(s) were not found for the mentioned marketplace(s)": the product
// is not in the TR catalog ("Not in catalog" -> ISS). FC Research's title
// links to amazon.com.tr/gp/product/<ASIN>; that page is opened (read-only)
// to back the verdict up: 404 = no catalog page. Only for such ASINs, which
// are rare, so a normal tote asks Amazon nothing.
const MAX_CATALOG_CHECKS = 5;

async function checkCatalog(matches) {
  const unfound = matches.filter((match) => match.status === 'unfound').slice(0, MAX_CATALOG_CHECKS);
  await Promise.all(
    unfound.map(async (match) => {
      const page = await fetchAmazonProductPage(match.asin).catch(() => ({ status: 'network_error' }));
      match.amazonPage = page.status === 'not_found' ? 'missing' : page.status === 'ok' ? 'exists' : 'unknown';
    })
  );
}

const MAX_PARALLEL_SIDELINE_REQUESTS = 4;

/**
 * Sideline binDescription per ASIN. Sideline takes one item per request,
 * so this sends one request per distinct ASIN of the tote.
 *
 * @returns {Promise<{ matches: Array<{asin: string, binDescription: string|null, status: string}>, status: string }>}
 */
async function resolveSideline(toteNumber, asins, signal = null) {
  if (asins.length === 0) return { matches: [], status: 'skipped_no_asin' };

  const matches = await mapWithConcurrency(asins, MAX_PARALLEL_SIDELINE_REQUESTS, async (asin) => {
    const response = await fetchSidelineItem(toteNumber, asin);
    if (response.status !== 'ok') return { asin, binDescription: null, status: response.status };
    const parsed = parseSidelineResponse(response.text, asin);
    if (!parsed.valid) return { asin, binDescription: null, status: 'unexpected_response' };
    return { asin, binDescription: parsed.binDescription, status: parsed.found ? 'ok' : 'not_found' };
  }, signal);

  const failed = matches.filter((m) => m.status !== 'ok' && m.status !== 'not_found');
  let status = 'ok';
  if (failed.length === matches.length) status = failed[0].status;
  else if (failed.length > 0) status = 'partial_failure';
  else if (matches.every((m) => !m.binDescription)) status = 'no_data';
  return { matches, status };
}

async function resolveQt(toteNumber) {
  const response = await fetchQtDatelotForTote(toteNumber, {
    parsePage: (html) => parseViaOffscreen('PARSE_QT_PAGE', html),
  });
  if (response.status !== 'ok') {
    return { products: [], status: response.status, message: response.message };
  }
  const products = response.products ?? [];
  if (products.length > 0) return { products, status: 'ok' };
  // QT itself said the tote has no datelot items: a normal answer, not a failure.
  if (response.empty === 'no_items') return { products, status: 'no_datelot_items' };
  return { products, status: 'no_datelot_screen', message: `View Datelot Items butonu yok — ${response.message ?? ''}` };
}

const MAX_PARALLEL_PRODUCT_REQUESTS = 4;

/**
 * FC Research "product" section for one id: High Value flag, image and
 * Expiration Date. The id is an FCSku when the tote has one (its date is
 * per lot), otherwise an ASIN. `asin` holds the id that was asked.
 * @returns {Promise<{asin: string, highValue: boolean|null, imageUrl: string|null, expirationDate: string|null, status: string}>}
 */
async function fetchProductMatch(asin) {
  const empty = { asin, highValue: null, imageUrl: null, expirationDate: null };
  const response = await fetchFcResearchSection('product', { s: asin });
  if (response.status !== 'ok') return { ...empty, status: response.status };
  const parsed = await parseViaOffscreen('PARSE_PRODUCT_HTML', response.html);
  if (!parsed.found) return { ...empty, status: 'not_found' };
  return {
    asin,
    highValue: parsed.highValue,
    imageUrl: parsed.imageUrl,
    title: parsed.title ?? null,
    expirationDate: parsed.expirationDate ?? null,
    status: 'ok',
  };
}

/**
 * @param {string[]} asins
 * @param {Map<string, Promise<object>>} [cache] - shared within one lookup so
 *   the same ASIN is fetched only once
 */
async function resolveProducts(asins, cache = new Map(), signal = null) {
  if (asins.length === 0) return { matches: [], status: 'skipped_no_asin' };

  const matches = await mapWithConcurrency(asins, MAX_PARALLEL_PRODUCT_REQUESTS, (asin) => {
    if (!cache.has(asin)) cache.set(asin, fetchProductMatch(asin));
    return cache.get(asin);
  }, signal);

  const failed = matches.filter((m) => m.status !== 'ok');
  let status = 'ok';
  if (failed.length === matches.length) status = failed[0].status;
  else if (failed.length > 0) status = 'partial_failure';
  else if (matches.every((m) => m.highValue === null)) status = 'no_data';
  return { matches, status };
}

const MAX_PARALLEL_PREP_REQUESTS = 4;
const B_ASIN = /^B[A-Z0-9]{9}$/;

/**
 * Prep instruction per B ASIN. `prep` is the instruction text, '' when the
 * product needs no prep and null when the page couldn't be read.
 *
 * @param {string[]} asins
 * @returns {Promise<{ matches: Array<{asin: string, prep: string|null, status: string}>, status: string }>}
 */
async function resolvePrep(asins, signal = null) {
  const bAsins = [...new Set(asins.map((asin) => asin.trim().toUpperCase()))].filter((asin) => B_ASIN.test(asin));
  if (bAsins.length === 0) return { matches: [], status: 'skipped_no_asin' };

  const matches = await mapWithConcurrency(bAsins, MAX_PARALLEL_PREP_REQUESTS, async (asin) => {
    const response = await fetchPrepView(asin);
    if (response.status !== 'ok') return { asin, prep: null, status: response.status };
    const parsed = await parseViaOffscreen('PARSE_PREP_HTML', response.html);
    if (!parsed.found) return { asin, prep: null, status: 'unexpected_response' };
    return { asin, prep: parsed.instructions.join(', '), status: 'ok' };
  }, signal);

  const failed = matches.filter((m) => m.status !== 'ok');
  let status = 'ok';
  if (failed.length === matches.length) status = failed[0].status;
  else if (failed.length > 0) status = 'partial_failure';
  return { matches, status };
}

/** Inventory History of a bin, for "who stowed this product here". */
async function resolveLocationHistory(location) {
  const result = await fetchPagedSection(
    'inventory-history',
    { s: location, ...buildHistoryDateFields(new Date(), LOCATION_HISTORY_DAYS) },
    'PARSE_INVENTORY_HISTORY_HTML',
    'records'
  );
  return { status: result.status, records: result.items };
}

// Sideline's item scan needs a container. A product scan has none, so it
// asks with this fixed csX instead - binDescription comes back the same.
const SIDELINE_TEMP_CONTAINER = 'csXhg2ggqxb';

// Which extra sources run for each kind of scan (see shared/lookupInput.js).
// QT works on a tote only; a bin search skips Sideline too. Prep is asked
// for a scanned product only, never for each product of a tote or bin.
const SOURCE_PLAN = {
  container: { sideline: true, qt: true, history: false, prep: false },
  location: { sideline: false, qt: false, history: true, prep: false },
  product: { sideline: true, sidelineContainer: SIDELINE_TEMP_CONTAINER, qt: false, history: false, prep: true },
};

const skipped = (extra) => Promise.resolve({ status: 'skipped', ...extra });

// An LPN that Inventory doesn't hold is looked up in its Inventory History
// (miss / delete). One unit has few rows, so a long range costs little.
const LPN_HISTORY_DAYS = 365;
const isLpnQuery = (value) => /^LPN/i.test(value ?? '');

async function resolveLpnHistory(lpn) {
  const result = await fetchPagedSection(
    'inventory-history',
    { s: lpn, ...buildHistoryDateFields(new Date(), LPN_HISTORY_DAYS) },
    'PARSE_INVENTORY_HISTORY_HTML',
    'records'
  );
  return { status: result.status, records: result.items };
}

/**
 * Orchestrates one lookup (tote, bin or product barcode) across the
 * sources in SOURCE_PLAN. Each source is resolved independently so a
 * failure in one (e.g. no QT tab open) never discards valid results
 * already obtained from the others.
 *
 * @param {string} toteNumber - the scanned value
 * @param {string} [kind] - 'container' | 'location' | 'product'
 * @returns {Promise<{ toteNumber: string, kind: string, rows: object[], sourceStatus: object, locationHistory?: object[] }>}
 */
/**
 * @param {{ qt?: boolean, sideline?: boolean }} [sources] - the panel's
 *   "QT" / "Sideline" checkboxes; a source left out is asked as before.
 */
async function lookupTote(toteNumber, kind = 'container', sources = {}, signal = null) {
  const basePlan = SOURCE_PLAN[kind] ?? SOURCE_PLAN.container;
  const plan = {
    ...basePlan,
    qt: basePlan.qt && sources.qt !== false,
    sideline: basePlan.sideline && sources.sideline !== false,
  };
  const startedAt = Date.now();
  // ms from the start of the lookup until each source answered.
  const timings = {};
  const timed = (key, promise) =>
    promise.finally(() => {
      timings[key] = Date.now() - startedAt;
    });

  // QT and History don't need the Inventory answer, so they start right away.
  const qtPromise = plan.qt ? timed('qt', resolveQt(toteNumber)) : skipped({ products: [] });
  const historyPromise = plan.history
    ? timed('history', resolveLocationHistory(toteNumber))
    : skipped({ records: [] });

  const inventory = await timed('inventory', resolveInventory(toteNumber));
  // "İptal" while Inventory was loading: ask nothing per product.
  signal?.throwIfAborted();
  const distinctAsins = [...new Set(inventory.records.map((r) => r.asin).filter(Boolean))];
  // FC Research product is asked by FCSku (gives the lot's Expiration Date
  // too), by ASIN only for a row without an FCSku.
  const productIds = [...new Set(inventory.records.map((r) => r.fcSku || r.asin).filter(Boolean))];
  // LPN not in Inventory: where did it go?
  const lpnHistoryAsked = kind === 'product' && isLpnQuery(toteNumber) && inventory.records.length === 0;

  const [pandash, product, sideline, qt, history, prep, lpnHistory] = await Promise.all([
    timed('pandash', resolvePandash(distinctAsins)),
    timed('product', resolveProducts(productIds, new Map(), signal)),
    plan.sideline
      ? timed('sideline', resolveSideline(plan.sidelineContainer ?? toteNumber, distinctAsins, signal))
      : skipped({ matches: [] }),
    qtPromise,
    historyPromise,
    plan.prep ? timed('prep', resolvePrep(distinctAsins, signal)) : skipped({ matches: [] }),
    lpnHistoryAsked ? timed('history', resolveLpnHistory(toteNumber)) : skipped({ records: [] }),
  ]);
  timings.total = Date.now() - startedAt;
  timings.asins = distinctAsins.length;
  console.info('[tote-lookup] timings (ms):', JSON.stringify(timings));

  const { rows } = buildResultRows({
    inventoryRecords: inventory.records,
    pandashMatches: pandash.matches,
    sidelineMatches: sideline.matches,
    productMatches: product.matches,
    prepMatches: prep.matches,
    qtProducts: qt.products,
    qtRequested: plan.qt,
  });

  const sourceStatus = {
    inventory: inventory.status,
    pandash: pandash.status,
    product: product.status,
  };
  if (plan.sideline) sourceStatus.sideline = sideline.status;
  if (plan.qt) sourceStatus.qt = qt.status;
  if (plan.history) sourceStatus.history = history.status;
  if (plan.prep) sourceStatus.prep = prep.status;
  if (lpnHistoryAsked) sourceStatus.history = lpnHistory.status;

  // Why a source failed, shown as the badge's tooltip (only QT sends one).
  const sourceMessages = {};
  if (plan.qt && qt.message) sourceMessages.qt = qt.message;

  return {
    toteNumber,
    kind,
    rows,
    sourceStatus,
    sourceMessages,
    timings,
    locationHistory: history.records,
    lpnHistory: lpnHistoryAsked ? lpnHistory.records : null,
  };
}

// Safety cap on "-more" pages of one FC Research section.
const MAX_SECTION_PAGES = 20;
const MAX_PARALLEL_CONTAINER_LOOKUPS = 4;

/**
 * Fetches an FC Research section and follows its pagination tokens.
 * `parseType` is the offscreen parser message; `listKey` the array to collect.
 * `stopAfter(items)` can end paging early (e.g. once rows get too old).
 *
 * @returns {Promise<{ status: string, first?: object, items: object[] }>}
 */
async function fetchPagedSection(section, fields, parseType, listKey, { stopAfter, maxPages = MAX_SECTION_PAGES } = {}) {
  const response = await fetchFcResearchSection(section, fields);
  if (response.status !== 'ok') return { status: response.status, items: [] };

  const first = await parseViaOffscreen(parseType, response.html);
  if (!first.found) return { status: 'not_found', items: [] };

  const items = [...first[listKey]];
  let token = first.paginationToken;
  let partial = false;
  for (
    let page = 0;
    hasMorePages(token) && page < maxPages && !stopAfter?.(items);
    page++
  ) {
    const more = await fetchFcResearchSectionMore(section, token);
    if (more.status !== 'ok') {
      partial = true;
      break;
    }
    const parsed = await parseViaOffscreen(parseType, more.html);
    items.push(...parsed[listKey]);
    token = parsed.paginationToken;
  }

  // Hitting the page cap leaves rows unread - for FC Research history the
  // newest ones (see shared/historyByDay.js) - so it isn't a clean "ok".
  if (hasMorePages(token) && !stopAfter?.(items)) {
    console.warn(`[tote-lookup] ${section}: stopped at the ${maxPages}-page cap, rows left unread`);
    partial = true;
  }
  const status = partial ? 'partial_failure' : items.length > 0 ? 'ok' : 'no_data';
  return { status, first, items };
}

/** Child Containers of `query` (for pc99<login>: the totes/csX on the associate). */
async function resolveContainerHierarchy(query) {
  const result = await fetchPagedSection(
    'container-hierarchy',
    { s: query },
    'PARSE_CONTAINER_HIERARCHY_HTML',
    'children'
  );
  return { status: result.status, path: result.first?.path ?? [], children: result.items };
}

/** Recent Inventory History of one container (see HISTORY_DAYS). */
async function resolveInventoryHistory(scannableId) {
  const result = await fetchPagedSection(
    'inventory-history',
    { s: scannableId, ...buildHistoryDateFields() },
    'PARSE_INVENTORY_HISTORY_HTML',
    'records'
  );
  return { status: result.status, records: result.items };
}

/**
 * Associate lookup: finds the totes/csX on pc99<login> (Child Containers)
 * and fetches each one's Inventory and recent Inventory History.
 *
 * @param {{ login: string, query: string }} params
 */
/**
 * The associate's stows from Inventory History searched by bare login:
 * every stow of the current shift (for idle gaps) plus the newest ones
 * with product images. Pages until the shift start is passed and at least
 * one stow was seen, so a quiet shift still shows the last stow before it.
 */
async function resolveUserStows(login, productCache) {
  const now = new Date();
  const shift = shiftOf(now);
  const shiftStartMs = shift.startsAt.getTime();
  const result = await fetchHistoryByDay(fetchPagedSection, {
    s: login,
    now,
    days: USER_STOW_HISTORY_DAYS,
    // After today's full history: go back a day only if today had no stow.
    stopAfter: (items) => extractStows(items, login).length > 0,
  });

  const stows = extractStows(result.items, login);
  const recent = stows.slice(0, RECENT_STOW_COUNT);
  const asins = [...new Set(recent.map((s) => s.asin).filter(Boolean))];
  const products = asins.length > 0 ? await resolveProducts(asins, productCache) : { matches: [] };
  const productInfo = Object.fromEntries(
    products.matches.map((m) => [m.asin, { imageUrl: m.imageUrl, highValue: m.highValue, title: m.title ?? null }])
  );

  return {
    status: result.status,
    checkedAt: now.toISOString(),
    shiftStart: shift.startsAt.toISOString(),
    shiftLabel: shift.label,
    shiftStows: stows.filter((s) => s.timeMs >= shiftStartMs).map((s) => s.timeMs),
    recent: recent.map((s) => ({ ...s, ...(productInfo[s.asin] ?? {}) })),
  };
}

async function lookupUser({ login, query }) {
  const productCache = new Map();
  const stowActivityPromise = resolveUserStows(login, productCache).catch((error) => ({
    status: 'error',
    message: String(error?.message ?? error),
  }));
  const hierarchy = await resolveContainerHierarchy(query);
  const containers = await mapWithConcurrency(
    hierarchy.children,
    MAX_PARALLEL_CONTAINER_LOOKUPS,
    async (child) => {
      const [inventory, history] = await Promise.all([
        resolveInventory(child.scannableId),
        resolveInventoryHistory(child.scannableId),
      ]);
      return { ...child, inventory, history };
    }
  );

  const errorGroups = containers.flatMap(
    (c) => analyzeStowErrors(c.history.records, { container: c.scannableId, person: login }).groups
  );

  // For every bin with a failed stow, read the bin's current Inventory so
  // the panel can show how many units the system expects there.
  const errorBins = [...new Set(errorGroups.map((g) => g.bin))];
  // Images for the products in the totes and in the "pick back" lines.
  const asins = [
    ...new Set(
      [...containers.flatMap((c) => c.inventory.records), ...errorGroups]
        .map((item) => (item.asin ?? '').trim().toUpperCase())
        .filter(Boolean)
    ),
  ];
  const [binResults, products] = await Promise.all([
    mapWithConcurrency(errorBins, MAX_PARALLEL_CONTAINER_LOOKUPS, (bin) => resolveInventory(bin)),
    resolveProducts(asins, productCache),
  ]);
  const binInventory = Object.fromEntries(errorBins.map((bin, i) => [bin, binResults[i]]));
  const productInfo = Object.fromEntries(
    products.matches.map((m) => [m.asin, { imageUrl: m.imageUrl, title: m.title ?? null, highValue: m.highValue }])
  );

  const stowActivity = await stowActivityPromise;
  return {
    login,
    query,
    status: hierarchy.status,
    path: hierarchy.path,
    containers,
    binInventory,
    productInfo,
    stowActivity,
  };
}

/**
 * Per-associate counts (Atlas "Opportunities") of every process path of
 * one department for one time range.
 *
 * @param {{ warehouseId: string, queryHash: string, startTime: number, endTime: number, department: string }} params
 * @returns {Promise<{ status: string, byPath: Record<string, object[]>, paths: string[], message?: string }>}
 */
async function fetchStowReportRange(params) {
  const response = await fetchAtlasReportRaw(params);
  if (response.status !== 'ok') {
    return { status: response.status, byPath: {}, paths: [], message: response.message };
  }

  const parsed = parseAtlasProcessReports(response.text, { warehouseId: params.warehouseId });
  if (!parsed.valid) return { status: 'unexpected_response', byPath: {}, paths: [] };
  if (parsed.errorMessage) {
    return { status: 'graphql_error', byPath: parsed.byPath, paths: parsed.paths, message: parsed.errorMessage };
  }
  return { status: 'ok', byPath: parsed.byPath, paths: parsed.paths };
}

// Atlas returns one aggregate per request (timeRanges are summed, not
// broken down), so an hourly report needs one request per hour. Capped
// so a long range doesn't fire dozens of requests at once.
const MAX_PARALLEL_ATLAS_REQUESTS = 4;

/**
 * One request per department and time range; each slot merges the process
 * paths of all departments (inbound: Stow, Receive; outbound: Pick).
 *
 * @param {{ warehouseId: string, queryHash: string, timeRanges: Array<{startTime: number, endTime: number}>, departments?: string[] }} params
 * @returns {Promise<{ status: string, slots: Array<{ status: string, byPath: Record<string, object[]> }>, paths: string[], message?: string }>}
 */
async function fetchStowReport({ warehouseId, queryHash, timeRanges, departments = ['inbound'] }) {
  const jobs = departments.flatMap((department) =>
    timeRanges.map((range, slotIndex) => ({ department, range, slotIndex }))
  );
  const results = await mapWithConcurrency(jobs, MAX_PARALLEL_ATLAS_REQUESTS, (job) =>
    fetchStowReportRange({ warehouseId, queryHash, department: job.department, ...job.range })
  );

  const slots = timeRanges.map(() => ({ status: 'ok', byPath: {} }));
  const paths = new Set();
  results.forEach((result, i) => {
    const slot = slots[jobs[i].slotIndex];
    Object.assign(slot.byPath, result.byPath);
    result.paths.forEach((p) => paths.add(p));
    if (result.status !== 'ok' && slot.status === 'ok') slot.status = result.status;
  });

  const failed = results.filter((r) => r.status !== 'ok');
  if (failed.length === 0) {
    const anyRows = slots.some((s) => Object.values(s.byPath).some((rows) => rows.length > 0));
    return { status: anyRows ? 'ok' : 'no_data', slots, paths: [...paths] };
  }
  return {
    status: failed.length === results.length ? failed[0].status : 'partial_failure',
    message: failed[0].message,
    slots,
    paths: [...paths],
  };
}

startRozetWatch({ fetchPagedSection, mapWithConcurrency });

// "Amazon fiyatı" box (amazon.com.tr): the panel asks one ASIN at a time after the table
// is drawn, so prices never slow the lookup itself.
// Prices are kept in chrome.storage.local for 6 hours.
const amazonPriceCache = createAmazonPriceCache({ storage: chrome.storage.local, ttlMs: AMAZON_PRICE_TTL_MS });
amazonPriceCache.prune().catch(() => {});
const getAmazonPrice = createAmazonPriceResolver({
  fetchProduct: fetchAmazonProductPage,
  fetchOffers: fetchAmazonOffers,
  fetchSearch: fetchAmazonSearch,
  parse: parseViaOffscreen,
  cache: amazonPriceCache,
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'AMAZON_PRICE') return undefined;

  getAmazonPrice(message.asin, message.title)
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', price: null, message: String(error?.message ?? error) }));

  return true;
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'FETCH_STOW_REPORT') return undefined;

  isFeatureAllowed('report')
    .then((allowed) => (allowed ? fetchStowReport(message.params) : { ...{ status: 'error', message: 'Bu özellik giriş yapılan profilde kapalı.' }, slots: [] }))
    .then(sendResponse)
    .catch((error) =>
      sendResponse({ status: 'error', slots: [], message: String(error?.message ?? error) })
    );

  return true;
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'LOOKUP_USER') return undefined;

  isFeatureAllowed('userLookup')
    .then((allowed) => (allowed ? lookupUser(message) : { status: 'error', message: 'Bu özellik giriş yapılan profilde kapalı.' }))
    .then(sendResponse)
    .catch((error) =>
      sendResponse({
        login: message.login,
        query: message.query,
        status: 'error',
        path: [],
        containers: [],
        message: String(error?.message ?? error),
      })
    );

  return true;
});

// Lokasyon tab: product image / HRV / SKT per ASIN or FCSku, kept while the service
// worker lives so the same product in many bins is asked once.
const binProductCache = new Map();
const BIN_PRODUCT_CACHE_MAX = 3000;

/**
 * The Inventory rows of one bin, plus image / HRV (and SKT when pending) of
 * the products the panel's filters keep.
 */
async function binInventory(bin, filters) {
  const inventory = await resolveInventory(bin);
  const requests = productRequests(inventory.records, filters ?? {});
  if (binProductCache.size > BIN_PRODUCT_CACHE_MAX) binProductCache.clear();
  const product = await resolveProducts(requests.map((request) => request.id), binProductCache);
  const products = requests.map(({ id, asin, fcSku }, i) => {
    const { imageUrl, highValue, title, expirationDate, status } = product.matches[i];
    // A failed answer isn't kept, so "Yenile" asks again.
    if (status !== 'ok' && status !== 'not_found') binProductCache.delete(id);
    return { asin, fcSku, imageUrl, highValue, title, expirationDate, status };
  });
  return { ...inventory, products };
}

// Lokasyon tab: the Inventory rows of one bin, for its product barcodes.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'BIN_INVENTORY') return undefined;

  isFeatureAllowed('barcode')
    .then((allowed) =>
      allowed ? binInventory(message.bin, message.filters) : { status: 'error', records: [], message: 'Bu özellik giriş yapılan profilde kapalı.' }
    )
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', records: [], message: String(error?.message ?? error) }));

  return true;
});

// Lokasyon tab, PENDING_RESEARCH products: who moved the units to
// pending (Inventory History) and the product's River tickets.
const readPendingHistory = createPendingHistoryReader({ fetchPagedSection });
const readRiverTickets = createRiverTicketReader({ fetchIssues: fetchRiverIssues });
const PENDING_INFO_READERS = new Map([
  ['PENDING_HISTORY', (message) => readPendingHistory(message)],
  ['RIVER_TICKETS', (message) => readRiverTickets(message.asin)],
]);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const read = PENDING_INFO_READERS.get(message?.type);
  if (!read) return undefined;

  isFeatureAllowed('barcode')
    .then((allowed) => (allowed ? read(message) : { status: 'error', message: 'Bu özellik giriş yapılan profilde kapalı.' }))
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', message: String(error?.message ?? error) }));

  return true;
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'LOOKUP_TOTE') return undefined;

  const controller = new AbortController();
  if (message.lookupId) runningLookups.set(message.lookupId, controller);
  lookupTote(message.toteNumber, message.kind, message.sources, controller.signal)
    .finally(() => runningLookups.delete(message.lookupId))
    .then(sendResponse)
    .catch((error) =>
      sendResponse({
        toteNumber: message.toteNumber,
        rows: [],
        sourceStatus: { inventory: 'error' },
        error: String(error?.message ?? error),
      })
    );

  return true; // keep the message channel open for the async response
});

// Tote lookups in progress by the panel's lookupId, for "İptal".
const runningLookups = new Map();

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'LOOKUP_CANCEL') return undefined;
  runningLookups.get(message.lookupId)?.abort(new Error('Arama iptal edildi.'));
  runningLookups.delete(message.lookupId);
  return undefined;
});

/**
 * Empty tote: what its recent Inventory History says (last stow, rows
 * into its VT), with the product info of the row shown.
 */
async function emptyToteHistory(tote) {
  const history = await fetchHistoryByDay(fetchPagedSection, {
    s: tote,
    days: EMPTY_TOTE_HISTORY_DAYS,
    stopAfter: (items) => items.length > 0,
  });
  const result = analyzeEmptyTote(history.items, tote);
  const shown = [result.lastStow, result.lastAction].filter(Boolean);
  const ids = [...new Set(shown.map((a) => (a.asin ?? a.fnSku ?? '').toUpperCase()).filter(Boolean))];
  const product = await resolveProducts(ids);
  return {
    status: history.status,
    ...result,
    products: Object.fromEntries(
      product.matches.map((m) => [m.asin, { imageUrl: m.imageUrl, title: m.title ?? null, highValue: m.highValue }])
    ),
  };
}

// Asked by the panel after an empty tote is drawn, so the lookup isn't slowed.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'EMPTY_TOTE_HISTORY') return undefined;

  emptyToteHistory(String(message.toteNumber ?? '').trim())
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', message: String(error?.message ?? error) }));

  return true;
});

/** Checks and cleans the items the panel asks to change. */
function sellableItemsOf(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('Değiştirilecek ürün yok.');
  return items.map((item) => {
    const scan = String(item?.scan ?? '').trim();
    const quantity = Number(item?.quantity);
    if (!scan) throw new Error('Ürünün LPN / FCSku bilgisi yok.');
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error(`${scan}: adet okunamadı.`);
    return { scan, fcSku: item.fcSku ? String(item.fcSku).trim() : null, quantity };
  });
}

// PENDING_RESEARCH / EXPIRED -> Sellable in QT EditItems (writes to QT).
// Only sent from a "Sellable'a çek" button (one row or all), never automatically.
// All items go in one QT run: one mode pick, one tote scan, one "Change container".
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'QT_CHANGE_TO_SELLABLE') return undefined;

  (async () => {
    if (!(await isFeatureAllowed('sellableFix'))) {
      return { status: 'error', message: 'Bu özellik giriş yapılan profilde kapalı.', items: [], log: [] };
    }
    const toteNumber = String(message.toteNumber ?? '').trim();
    if (!toteNumber) throw new Error('Tote numarası yok.');
    return changeItemsToSellable(toteNumber, sellableItemsOf(message.items), {
      parsePage: (html) => parseViaOffscreen('PARSE_QT_PAGE', html),
    });
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', message: String(error?.message ?? error), items: [], log: [] }));

  return true;
});

// "Tote Taraması gerekiyor" fix: opens the tote / csX as the PRIMARY
// container at a free Receive station and stops there (nothing is received).
// Only sent from the tote verdict's button, never automatically.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'RECEIVE_OPEN_TOTE') return undefined;

  openToteInReceive(String(message.toteNumber ?? '').trim())
    .then(sendResponse)
    .catch((error) => sendResponse({ status: 'error', message: String(error?.message ?? error), log: [] }));

  return true;
});
