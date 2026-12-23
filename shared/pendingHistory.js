// When, by whom and with which tool a bin's PENDING_RESEARCH units were
// moved to pending, from the product's Inventory History.
//
// ASSUMPTION (no saved history holds a pending row yet): Old Owner / New
// Owner name the state the way they do for "inventory" and "PROBLEM_SOLVE",
// so a row whose New Owner is PENDING_RESEARCH and whose Old Owner isn't is
// the moment the units went to pending.
import { dateRangeFields, HISTORY_DAY_MAX_PAGES } from './historyByDay.js';
import { pendingResearchRecords, productBarcodeOf } from './locationBarcodes.js';
import { formatLocalDateTime } from './shifts.js';
import { createTimedCache } from './timedCache.js';

// Read backwards in these steps (days) until the units are explained. FC
// Research pages a range from its oldest row, so each step is read to its end.
// Six months in all (180 days): older moves to pending are found too.
export const PENDING_HISTORY_STEPS = [7, 23, 60, 90];
export const PENDING_HISTORY_DAYS = PENDING_HISTORY_STEPS.reduce((sum, days) => sum + days, 0);
const MAX_OTHER_EVENTS = 3;
const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;

const EMPTY = new Set(['no_data', 'not_found']);

function upper(value) {
  return (value ?? '').trim().toUpperCase();
}

function isPending(owner) {
  return upper(owner).replace(/[^A-Z]/g, '') === 'PENDINGRESEARCH';
}

function timeOf(record) {
  const time = new Date(record.time ?? record.date ?? '').getTime();
  return Number.isNaN(time) ? 0 : time;
}

/**
 * What to search in Inventory History for the pending rows of a bin, by the
 * code the panel shows (see productBarcodeOf). LPN first (one unit), then
 * FCSku (one lot): an ASIN's history can be thousands of rows.
 *
 * @param {object[]} records - Inventory rows of the bin
 * @returns {Map<string, Array<{ query: string, asin: string|null, fcSku: string|null, quantity: number }>>}
 */
export function pendingLookups(records) {
  const byCode = new Map();
  for (const record of pendingResearchRecords(records)) {
    const code = productBarcodeOf(record)?.code;
    const query = upper(record.lpn) || upper(record.fcSku) || upper(record.fnSku) || upper(record.asin);
    if (!code || !query) continue;
    if (!byCode.has(code)) byCode.set(code, []);
    const lookups = byCode.get(code);
    let lookup = lookups.find((item) => item.query === query);
    if (!lookup) {
      lookup = { query, asin: upper(record.asin) || null, fcSku: upper(record.fcSku) || null, quantity: 0 };
      lookups.push(lookup);
    }
    const quantity = Number.parseInt(record.quantity, 10);
    if (Number.isFinite(quantity)) lookup.quantity += quantity;
  }
  return byCode;
}

/**
 * The rows that moved the bin's pending units to pending, newest first.
 * Units are often made pending in a tote and then moved, so pending → pending
 * moves are followed back from the bin to the containers they came from.
 *
 * @param {object[]} records - Inventory History rows of the product, any order
 * @param {{ bin: string, quantity: number }} target - quantity: pending units in the bin
 * @returns {{ events: object[], arrivals: object[], others: object[], complete: boolean }}
 *   events: where the units became pending (possibly in another bin / tote);
 *   arrivals: when units that were already pending were moved into this bin
 *   (e.g. AMNESTY_ADD_BACK from a "vt" tote), newest first;
 *   others: newest moves to pending elsewhere, when none leads to this bin;
 *   complete: the events cover the whole quantity
 */
export function findPendingEvents(records, { bin, quantity }) {
  const target = upper(bin);
  const containers = new Set([target]);
  const wanted = Math.max(1, quantity || 0);
  const events = [];
  const arrivals = [];
  const others = [];
  let covered = 0;
  let arrived = 0;

  const toEvent = (record) => ({
    at: formatLocalDateTime(new Date(record.time ?? record.date ?? '')) || record.date || '',
    person: record.person ?? null,
    quantity: record.quantity ?? null,
    tool: record.tool ?? null,
    container: record.newBin || record.oldBin || null,
    from: record.oldBin ?? null,
    oldOwner: record.oldOwner ?? null,
  });

  for (const record of [...(records ?? [])].sort((a, b) => timeOf(b) - timeOf(a))) {
    if (!isPending(record.newOwner)) continue;
    const oldBin = upper(record.oldBin);
    const newBin = upper(record.newBin);
    // OP "A" = inventory created, here directly as pending.
    if (isPending(record.oldOwner) && upper(record.op) !== 'A') {
      // Already pending, moved into this very bin: who brought it here.
      if (newBin === target && oldBin !== target && arrived < wanted) {
        arrivals.push(toEvent(record));
        arrived += Math.abs(record.quantity ?? 0);
      }
      if (oldBin && containers.has(newBin)) containers.add(oldBin);
      continue;
    }
    const event = toEvent(record);
    if (containers.has(newBin || oldBin)) {
      events.push(event);
      covered += Math.abs(record.quantity ?? 0);
      if (covered >= wanted) break;
    } else if (others.length < MAX_OTHER_EVENTS) {
      others.push(event);
    }
  }
  return { events, arrivals, others: events.length > 0 ? [] : others, complete: covered >= wanted };
}

/** The date ranges of PENDING_HISTORY_STEPS, newest first, without overlap. */
export function pendingHistoryRanges(now = new Date()) {
  let back = 0;
  return PENDING_HISTORY_STEPS.map((days) => {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    back += days;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back + 1);
    return dateRangeFields(start, end);
  });
}

/**
 * @param {{ fetchPagedSection: Function, now?: () => Date }} deps
 * @returns {(params: { bin: string, query: string, asin?: string|null, quantity: number }) => Promise<object>}
 *   { status, events, others, complete, recordCount, owners }
 */
export function createPendingHistoryReader({ fetchPagedSection, now = () => new Date() }) {
  const cached = createTimedCache({
    ttlMs: CACHE_MS,
    max: CACHE_MAX,
    keep: (result) => result.status === 'ok' || EMPTY.has(result.status),
  });

  async function readBackwards(query, target) {
    const records = [];
    let partial = false;
    let result = findPendingEvents(records, target);
    for (const fields of pendingHistoryRanges(now())) {
      const part = await cached(`${query}|${fields.startSearchDateString}|${fields.endSearchDateString}`, () =>
        fetchPagedSection('inventory-history', { s: query, ...fields }, 'PARSE_INVENTORY_HISTORY_HTML', 'records', {
          maxPages: HISTORY_DAY_MAX_PAGES,
        })
      );
      if (part.status !== 'ok' && part.status !== 'partial_failure' && !EMPTY.has(part.status)) {
        return { ...result, status: part.status, records };
      }
      if (part.status === 'partial_failure') partial = true;
      records.push(...part.items);
      result = findPendingEvents(records, target);
      if (result.complete) break;
    }
    return { ...result, status: partial ? 'partial_failure' : 'ok', records };
  }

  return async function readPendingHistory({ bin, query, asin = null, quantity }) {
    const target = { bin, quantity };
    let result = await readBackwards(query, target);
    // Nothing at all under the LPN / FCSku: the product's own history.
    if (result.status === 'ok' && result.records.length === 0 && asin && asin !== query) {
      result = await readBackwards(asin, target);
    }
    const { records, ...answer } = result;
    return {
      ...answer,
      recordCount: records.length,
      // Shown when nothing was found, to see how the site names the states.
      owners: [...new Set(records.flatMap((r) => [r.oldOwner, r.newOwner]).filter(Boolean))],
    };
  };
}
