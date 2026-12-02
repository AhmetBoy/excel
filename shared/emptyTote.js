// An empty tote: the last stow (or other action) from its Inventory History,
// and - because the panel remembers it for a while - whether a product
// scanned next sits in its virtual container ("vt" + the same tote number,
// e.g. vttsXSA902124), from where Sideline can take it back in.

import { recordTimeMs } from './rozetWatch.js';
import { isStowTool } from './stowTool.js';

// Read one day at a time, today first, until a day has rows.
export const EMPTY_TOTE_HISTORY_DAYS = 7;
// The empty tote is forgotten by the next unrelated scan, at the latest
// after this long.
export const EMPTY_TOTE_MEMORY_MS = 3 * 60_000;

const PROBLEM_SOLVE = 'PROBLEM_SOLVE';
const CONTAINER_PREFIX = /^(vt)?(ts|cs|pa)x/i;

function upper(value) {
  return (value ?? '').trim().toUpperCase();
}

/** tsXSA902124 -> vttsXSA902124 (a scanned vt… container stays itself). */
export function virtualContainerOf(tote) {
  const value = (tote ?? '').trim();
  return /^vt(ts|cs|pa)x/i.test(value) ? value : `vt${value}`;
}

function isProductStow(record) {
  return (
    upper(record.op) === 'M' &&
    isStowTool(record) &&
    Boolean(record.newBin) &&
    !CONTAINER_PREFIX.test(record.newBin) &&
    upper(record.newBin) !== upper(record.oldBin) &&
    Boolean(record.asin || record.fnSku)
  );
}

function actionOf(record) {
  return {
    timeMs: recordTimeMs(record),
    op: upper(record.op) || null,
    tool: (record.tool ?? '').trim() || null,
    person: record.person ?? null,
    asin: record.asin ?? null,
    fnSku: record.fnSku ?? null,
    lpn: record.lpn ?? null,
    quantity: record.quantity ?? null,
    from: record.oldBin ?? null,
    to: record.newBin ?? null,
    failed: upper(record.oldOwner) === PROBLEM_SOLVE && upper(record.newOwner) === PROBLEM_SOLVE,
  };
}

/**
 * @param {object[]} records - Inventory History of the tote, any order
 * @param {string} tote
 * @returns {{ vtContainer: string, vtMoves: object[], lastStow: object|null, lastAction: object|null }}
 *   vtMoves: rows into the tote's VT, newest first (who / which tool dropped
 *   a product there). lastStow: set when the newest action is a stow.
 *   lastAction: the newest action, whatever it is.
 */
export function analyzeEmptyTote(records, tote) {
  const vtContainer = virtualContainerOf(tote);
  const vt = upper(vtContainer);
  const rows = (records ?? [])
    .filter((record) => recordTimeMs(record) !== null)
    .sort((a, b) => recordTimeMs(b) - recordTimeMs(a));

  const newest = rows[0] ?? null;
  // A failed stow writes an "A" row (no New Bin) besides its "M" row, at the
  // same moment; the M row is the stow.
  let stow = newest;
  if (newest && upper(newest.op) === 'A' && !newest.newBin && rows[1]) {
    const next = rows[1];
    if (next.person === newest.person && upper(next.asin) === upper(newest.asin)) stow = next;
  }

  return {
    vtContainer,
    vtMoves: rows.filter((r) => upper(r.newBin) === vt && upper(r.oldBin) !== vt).map(actionOf),
    lastStow: stow && isProductStow(stow) ? actionOf(stow) : null,
    lastAction: newest ? actionOf(newest) : null,
  };
}

/**
 * Rows of a scanned product that sit in the VT of a remembered empty tote,
 * added up per tote and product.
 *
 * @param {object[]} rows - result rows of the product lookup
 * @param {Array<{ tote: string, history?: object|null }>} emptyTotes
 * @returns {object[]} { tote, vtContainer, quantity, asin, fnSku, lpn, title, imageUrl, highValue, move }
 *   move: the History row that put the product there, when it was read
 */
export function findInEmptyToteVts(rows, emptyTotes) {
  const found = new Map();
  for (const entry of emptyTotes) {
    const vtContainer = virtualContainerOf(entry.tote);
    for (const row of rows ?? []) {
      if (upper(row.container) !== upper(vtContainer)) continue;
      const key = [vtContainer, row.lpn, row.fnSku, row.asin].map(upper).join('|');
      if (!found.has(key)) {
        const same = (move) =>
          row.lpn && move.lpn
            ? upper(move.lpn) === upper(row.lpn)
            : row.asin && move.asin
              ? upper(move.asin) === upper(row.asin)
              : Boolean(row.fnSku) && upper(move.fnSku) === upper(row.fnSku);
        const { asin, fnSku, lpn, title, imageUrl, highValue } = row;
        found.set(key, {
          tote: entry.tote, vtContainer, quantity: 0, asin, fnSku, lpn, title, imageUrl, highValue,
          move: entry.history?.vtMoves?.find(same) ?? null,
        });
      }
      const quantity = Number.parseInt(row.quantity, 10);
      if (Number.isFinite(quantity)) found.get(key).quantity += quantity;
    }
  }
  return [...found.values()];
}
