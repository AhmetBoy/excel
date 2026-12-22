// River issues ("TT") that mention a product, from River's outgoing issue
// search (see background/services/riverService.js).
import { createTimedCache } from './timedCache.js';

const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;
const MAX_PAGES = 3;

// The statuses the panel can filter by. River writes a finished ticket as
// "Resolved"; it is listed under "Kapalı" with "Closed".
export const RIVER_STATUSES = [
  { key: 'pending', label: 'Pending', matches: ['pending'] },
  { key: 'assigned', label: 'Assigned', matches: ['assigned'] },
  { key: 'wip', label: 'Work In Progress', matches: ['workinprogress'] },
  { key: 'researching', label: 'Researching', matches: ['researching'] },
  { key: 'closed', label: 'Kapalı (Closed / Resolved)', matches: ['closed', 'resolved'] },
];
export const DEFAULT_RIVER_STATUSES = RIVER_STATUSES.map((s) => s.key).filter((key) => key !== 'closed');

/** Filter key of a River status, or 'other' for one not listed above. */
export function riverStatusKey(status) {
  const value = (status ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return RIVER_STATUSES.find((s) => s.matches.includes(value))?.key ?? 'other';
}

/** "Physical location : 201 C441" lines of a description, by lower-case name. */
function descriptionFields(description) {
  const fields = {};
  for (const line of (description ?? '').split(/\r?\n/)) {
    const m = /^\s*([^:]{2,40}?)\s*:\s*(.+?)\s*$/.exec(line);
    if (m && m[2] !== '-') fields[m[1].toLowerCase()] ??= m[2];
  }
  return fields;
}

function ticketOf(issue) {
  const fields = descriptionFields(issue.description);
  const messages = [...(issue.conversationList ?? [])].sort((a, b) => (a.createdDate ?? 0) - (b.createdDate ?? 0));
  const last = messages.at(-1);
  return {
    id: issue.id ?? null,
    title: issue.title ?? '',
    status: issue.status ?? '?',
    statusKey: riverStatusKey(issue.status),
    createdAt: issue.createdDate ?? null,
    updatedAt: issue.lastModifiedDate ?? null,
    quantity: fields.quantity ?? null,
    po: fields.po ?? null,
    location: fields['physical location'] ?? null,
    incorrectAsin: fields['incorrect asin'] ?? null,
    correctAsin: fields['correct asin'] ?? null,
    messageCount: messages.length,
    lastMessage: last
      ? { from: last.requester?.name ?? last.requester?.userId ?? null, text: (last.message ?? '').trim(), at: last.createdDate ?? null }
      : null,
  };
}

/**
 * @param {string} text - response body
 * @returns {{ valid: boolean, tickets: object[], nextToken: string|null }}
 */
export function parseRiverIssues(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { valid: false, tickets: [], nextToken: null }; // e.g. a login page
  }
  if (!Array.isArray(data?.issueList)) return { valid: false, tickets: [], nextToken: null };
  return { valid: true, tickets: data.issueList.map(ticketOf), nextToken: data.startToken || null };
}

/**
 * Splits tickets by the chosen statuses. A status River has but the panel
 * doesn't know is always shown, so an open ticket can't go unnoticed.
 *
 * @param {object[]} tickets
 * @param {Set<string>} selected - RIVER_STATUSES keys
 * @returns {{ shown: object[], hiddenOpen: number, hiddenClosed: number }}
 */
export function filterTickets(tickets, selected) {
  const isShown = (ticket) => ticket.statusKey === 'other' || selected.has(ticket.statusKey);
  const hidden = tickets.filter((ticket) => !isShown(ticket));
  const hiddenClosed = hidden.filter((ticket) => ticket.statusKey === 'closed').length;
  return { shown: tickets.filter(isShown), hiddenOpen: hidden.length - hiddenClosed, hiddenClosed };
}

/**
 * @param {{ fetchIssues: (keyword: string, startToken: string|null) => Promise<{ status: string, text?: string }> }} deps
 * @returns {(asin: string) => Promise<{ status: string, tickets: object[] }>}
 *   'partial_failure' = some tickets could not be read
 */
export function createRiverTicketReader({ fetchIssues }) {
  const cached = createTimedCache({ ttlMs: CACHE_MS, max: CACHE_MAX, keep: (result) => result.status === 'ok' });

  async function readAll(asin) {
    const tickets = [];
    let token = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await fetchIssues(asin, token);
      const parsed = response.status === 'ok' ? parseRiverIssues(response.text) : null;
      if (!parsed?.valid) {
        const status = parsed ? 'unexpected_response' : response.status;
        return { status: page > 0 ? 'partial_failure' : status, tickets };
      }
      tickets.push(...parsed.tickets);
      token = parsed.nextToken;
      if (!token) return { status: 'ok', tickets };
    }
    return { status: 'partial_failure', tickets };
  }

  return function readRiverTickets(asin) {
    const keyword = (asin ?? '').trim().toUpperCase();
    if (!keyword) return Promise.resolve({ status: 'skipped_no_asin', tickets: [] });
    return cached(keyword, () => readAll(keyword));
  };
}
