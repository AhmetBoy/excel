// "Vardiya ürünleri" of the Analiz tab: every product an associate handled
// in a shift (stows first, other tools on request), with LPN / X ASIN / B ASIN.
//
// The rows are the Inventory History rows the Rozet / Analiz scan already
// reads for every listed login (background/rozetScanner.js), so the list
// costs no extra FC Research request. The scan reads whole days, so each
// scan sees the same rows again plus the new ones; they are merged here and
// kept from the start of the previous shift on.

import { recordTimeMs } from './rozetWatch.js';
import { shiftOf } from './shifts.js';
import { isStow } from './stowActivity.js';

export const SHIFT_ITEMS_KEY = 'shiftItems'; // chrome.storage.local

export const TYPE_STOW = 'stow';
export const TYPE_ANY = 'any';

const PROBLEM_SOLVE = 'PROBLEM_SOLVE';

// Stored as arrays (a busy login writes ~2000 rows a day): this field order.
const FIELDS = ['timeMs', 'op', 'tool', 'asin', 'fnSku', 'lpn', 'quantity', 'from', 'to', 'stow', 'failed'];

const text = (value) => (value ?? '').trim() || null;
const upper = (value) => (value ?? '').trim().toUpperCase();

/** One history row of `login` as stored, or null (another person, no time). */
export function packRow(record, login) {
  const who = (login ?? '').toLowerCase();
  if (record.person && record.person.toLowerCase() !== who) return null;
  const timeMs = recordTimeMs(record);
  if (timeMs === null) return null;
  return [
    timeMs,
    upper(record.op) || null,
    text(record.tool),
    text(record.asin),
    text(record.fnSku),
    text(record.lpn),
    record.quantity ?? 1,
    text(record.oldBin),
    text(record.newBin),
    isStow(record, who) ? 1 : 0,
    upper(record.oldOwner) === PROBLEM_SOLVE && upper(record.newOwner) === PROBLEM_SOLVE ? 1 : 0,
  ];
}

export function unpackRow(row) {
  const item = Object.fromEntries(FIELDS.map((field, i) => [field, row[i]]));
  item.stow = Boolean(item.stow);
  item.failed = Boolean(item.failed);
  return item;
}

/** Where the list starts being kept: the start of the shift before this one. */
export function keepFromMs(now = new Date()) {
  const current = shiftOf(now).startsAt.getTime();
  return shiftOf(new Date(current - 1)).startsAt.getTime();
}

/**
 * Stored rows + a scan's rows. Each scan reads whole days again, so a row
 * seen before comes back; identical rows (the same unit twice in one second)
 * are kept as often as the larger of the two reads holds them. Rows before
 * `fromMs` are dropped. Oldest first.
 */
export function mergeRows(stored, fresh, fromMs) {
  const counts = new Map();
  const count = (rows) => {
    const seen = new Map();
    for (const row of rows ?? []) {
      if (row[0] < fromMs) continue;
      const key = JSON.stringify(row);
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return seen;
  };
  for (const map of [count(stored), count(fresh)]) {
    for (const [key, n] of map) counts.set(key, Math.max(counts.get(key) ?? 0, n));
  }
  const rows = [];
  for (const [key, n] of counts) for (let i = 0; i < n; i++) rows.push(JSON.parse(key));
  return rows.sort((a, b) => a[0] - b[0]);
}

/**
 * New stored value after a scan.
 * @param {{ users?: Record<string, any[][]> } | undefined} stored
 * @param {Array<{ login: string, items?: object[] }>} results
 */
export function mergeShiftItems(stored, results, now = new Date()) {
  const fromMs = keepFromMs(now);
  const users = {};
  for (const [login, rows] of Object.entries(stored?.users ?? {})) {
    const kept = mergeRows(rows, [], fromMs);
    if (kept.length > 0) users[login] = kept;
  }
  for (const result of results) {
    if (!result.items?.length) continue;
    const fresh = result.items.map((record) => packRow(record, result.login)).filter(Boolean);
    const merged = mergeRows(users[result.login], fresh, fromMs);
    if (merged.length > 0) users[result.login] = merged;
  }
  return { updatedAt: now.toISOString(), fromMs, users };
}

/* ---------- shifts to choose from ---------- */

function parseHourMinute(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * The Rapor tab's start / end hours as the latest such range that has
 * started: 15:00-23:00 at 16:00 is today's, at 10:00 yesterday's.
 * An end before the start runs past midnight.
 */
export function reportRange(startTime, endTime, now = new Date()) {
  const start = parseHourMinute(startTime);
  const end = parseHourMinute(endTime);
  if (start === null || end === null || start === end) return null;
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, start);
  if (from > now) from.setDate(from.getDate() - 1);
  const to = new Date(from);
  to.setHours(0, end);
  if (end < start) to.setDate(to.getDate() + 1);
  return { fromMs: from.getTime(), toMs: to.getTime() };
}

/** "Bu vardiya", "Önceki vardiya" and, when set, the Rapor hours. */
export function shiftChoices(now = new Date(), report = null) {
  const current = shiftOf(now);
  const previous = shiftOf(new Date(current.startsAt.getTime() - 1));
  const choices = [
    { id: 'current', label: `Bu vardiya · ${current.label}`, fromMs: current.startsAt.getTime(), toMs: Infinity },
    {
      id: 'previous',
      label: `Önceki vardiya · ${previous.label}`,
      fromMs: previous.startsAt.getTime(),
      toMs: current.startsAt.getTime(),
    },
  ];
  const range = report && reportRange(report.startTime, report.endTime, now);
  if (range) {
    choices.push({ id: 'report', label: `Rapor saatleri · ${report.startTime}-${report.endTime}`, ...range });
  }
  return choices;
}

/* ---------- the list ---------- */

/** X ASIN only when the FNSku column holds one (it often repeats the B ASIN). */
export function xAsinOf(item) {
  return /^X0/i.test(item.fnSku ?? '') ? item.fnSku.toUpperCase() : null;
}

/** B ASIN (Amazon's own ASIN column). */
export function bAsinOf(item) {
  return item.asin ? item.asin.toUpperCase() : null;
}

/**
 * Rows of the chosen people, shift and type, newest first.
 *   type 'stow' - stows (successful and failed) only
 *   type 'any'  - every row
 *   otherwise   - rows of that Tool
 *
 * @param {Record<string, any[][]>} users - stored rows per login
 * @param {{ logins: string[], fromMs: number, toMs: number, type: string, lpnOnly: boolean }} options
 */
export function listItems(users, { logins, fromMs, toMs, type = TYPE_STOW, lpnOnly = false }) {
  const items = [];
  for (const login of logins) {
    for (const row of users?.[login] ?? []) {
      if (row[0] < fromMs || row[0] >= toMs) continue;
      const item = unpackRow(row);
      if (type === TYPE_STOW ? !item.stow : type !== TYPE_ANY && item.tool !== type) continue;
      if (lpnOnly && !item.lpn) continue;
      items.push({ login, ...item, xAsin: xAsinOf(item), bAsin: bAsinOf(item) });
    }
  }
  return items.sort((a, b) => b.timeMs - a.timeMs || a.login.localeCompare(b.login));
}

/** Per login: rows, units, LPN units, failed units; most units first. */
export function summarizeItems(items) {
  const byLogin = new Map();
  for (const item of items) {
    if (!byLogin.has(item.login)) byLogin.set(item.login, { login: item.login, rows: 0, units: 0, lpnUnits: 0, failedUnits: 0 });
    const sum = byLogin.get(item.login);
    const units = item.quantity ?? 1;
    sum.rows += 1;
    sum.units += units;
    if (item.lpn) sum.lpnUnits += units;
    if (item.failed) sum.failedUnits += units;
  }
  return [...byLogin.values()].sort((a, b) => b.units - a.units || a.login.localeCompare(b.login));
}

/** Tool names in the stored rows, most rows first (for the type filter). */
export function toolsInRows(users) {
  const counts = new Map();
  for (const rows of Object.values(users ?? {})) {
    for (const row of rows) if (row[2]) counts.set(row[2], (counts.get(row[2]) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tool]) => tool);
}
