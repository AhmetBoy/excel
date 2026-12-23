// Under a PENDING_RESEARCH product: when / by whom / with which tool it went
// to pending (Inventory History) and its River tickets.
import { PENDING_HISTORY_DAYS } from '../shared/pendingHistory.js';
import { attributeUnits, describeSkt } from '../shared/pendingReport.js';
import { describeSourceStatus } from '../shared/resultsView.js';
import { filterTickets } from '../shared/riverTickets.js';
import { formatLocalDateTime } from '../shared/shifts.js';

// Products asked at the same time; many bins can finish together.
const MAX_PARALLEL = 3;
const queue = [];
let running = 0;

function runNext() {
  while (running < MAX_PARALLEL && queue.length > 0) {
    const job = queue.shift();
    running += 1;
    job().finally(() => {
      running -= 1;
      runNext();
    });
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function ask(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    return response ?? { status: 'error', message: 'Arka plan betiğinden yanıt alınamadı. Eklentiyi yeniden yükleyin.' };
  } catch (error) {
    return { status: 'error', message: String(error?.message ?? error) };
  }
}

function describeError(response) {
  return response.message ?? describeSourceStatus(response.status);
}

/* ---------- pending'e alınma ---------- */

function eventLine(event, bin, { arrival = false } = {}) {
  const line = el('div', 'pending-event');
  line.append(el('strong', null, event.person ?? '?'));
  const parts = [event.at || '?', `${event.quantity ?? '?'} adet`, event.tool ?? 'tool yok'];
  if (arrival) {
    if (event.from) parts.push(`${event.from} → bu bin`);
  } else if (event.container && event.container.toUpperCase() !== bin.toUpperCase()) {
    parts.push(`başka yerde: ${event.container}`);
  }
  line.append(` · ${parts.join(' · ')}`);
  return line;
}

export function historyNodes(response, bin) {
  const events = response.events ?? [];
  const arrivals = response.arrivals ?? [];
  const others = response.others ?? [];
  const nodes = [];
  // Units that were already pending when they were moved into this bin:
  // who brought them, then where / by whom they first went pending.
  if (arrivals.length > 0) {
    nodes.push(
      el('div', 'pending-subtitle', "Bu bine pending olarak getiren"),
      ...arrivals.map((event) => eventLine(event, bin, { arrival: true }))
    );
    if (events.length > 0) nodes.push(el('div', 'pending-subtitle', "İlk pending'e çeken"));
  }
  nodes.push(...events.map((event) => eventLine(event, bin)));
  if (response.status !== 'ok' && response.status !== 'partial_failure') {
    nodes.push(el('div', 'pending-error', `Inventory History okunamadı: ${describeError(response)}`));
    return nodes;
  }
  if (events.length === 0) {
    const none = el(
      'div',
      'pending-none',
      `Son ${PENDING_HISTORY_DAYS} günde bu bine ait pending'e çekilme kaydı bulunamadı (${response.recordCount ?? 0} kayıt okundu).`
    );
    if (response.owners?.length) none.title = `History'deki owner değerleri: ${response.owners.join(', ')}`;
    nodes.push(none);
    if (others.length > 0) {
      nodes.push(
        el('div', 'pending-none', 'Aynı ürünün başka yerdeki son pending kayıtları:'),
        ...others.map((event) => eventLine(event, bin))
      );
    }
  } else if (!response.complete) {
    nodes.push(el('div', 'pending-none', `Kalan adetin kaydı son ${PENDING_HISTORY_DAYS} günde bulunamadı.`));
  }
  if (response.status === 'partial_failure') {
    nodes.push(el('div', 'pending-error', 'History kısmen okunabildi; daha yeni bir kayıt eksik olabilir.'));
  }
  return nodes;
}

/* ---------- SKT ---------- */

function sktNodes(lookups, productOf) {
  return lookups.map((lookup) => {
    const { date, state, label } = describeSkt(productOf(lookup));
    const text = date && label ? `${date} (${label})` : date || label;
    const line = el('div', 'pending-skt');
    line.append(el('strong', null, 'SKT: '), el('span', `skt-${state}`, text));
    // More than one lot under this code: which units have this date.
    if (lookups.length > 1) line.append(` · ${lookup.quantity} adet · ${lookup.fcSku ?? lookup.query}`);
    return line;
  });
}

/* ---------- River ---------- */

function dateText(ms) {
  return ms == null ? '?' : formatLocalDateTime(new Date(ms)) || '?';
}

function ticketNode(ticket) {
  const box = el('details', 'river-ticket');
  const summary = el('summary');
  summary.append(
    el('span', `river-status ${ticket.statusKey === 'closed' ? 'is-closed' : 'is-open'}`, ticket.status),
    ` ${ticket.title} · açılış ${dateText(ticket.createdAt)}${ticket.quantity ? ` · ${ticket.quantity} adet` : ''}`
  );
  box.append(summary);
  const facts = [
    ticket.po && `PO: ${ticket.po}`,
    ticket.location && `Yer: ${ticket.location}`,
    ticket.incorrectAsin && `Yanlış ASIN: ${ticket.incorrectAsin}`,
    ticket.correctAsin && `Doğru ASIN: ${ticket.correctAsin}`,
    `Son güncelleme: ${dateText(ticket.updatedAt)}`,
    `${ticket.messageCount} mesaj`,
  ].filter(Boolean);
  box.append(el('div', null, facts.join(' · ')));
  if (ticket.lastMessage) {
    const { from, at, text } = ticket.lastMessage;
    box.append(el('div', 'river-message', `${from ?? '?'} (${dateText(at)}): ${text}`));
  }
  if (ticket.id) box.append(el('div', 'river-id', ticket.id));
  return box;
}

export function ticketNodes(response, selected) {
  if (response.status !== 'ok' && response.status !== 'partial_failure') {
    return [
      el('div', 'pending-error', `River okunamadı: ${describeError(response)}. River'ı tarayıcıda açıp oturumu kontrol edin.`),
    ];
  }
  const { shown, hiddenOpen, hiddenClosed } = filterTickets(response.tickets ?? [], selected);
  const nodes = shown.map(ticketNode);
  const partial = response.status === 'partial_failure';
  if (shown.length === 0 && !partial) {
    nodes.push(el('div', 'pending-none', hiddenOpen > 0 ? 'Seçilen durumlarda River ticketı yok.' : 'Açık River ticketı yok.'));
  }
  const hidden = [hiddenOpen > 0 && `${hiddenOpen} açık`, hiddenClosed > 0 && `${hiddenClosed} kapalı`].filter(Boolean);
  if (hidden.length > 0) nodes.push(el('div', 'pending-none', `Seçim dışı: ${hidden.join(', ')} ticket.`));
  if (partial) nodes.push(el('div', 'pending-error', 'River ticketlarının tamamı okunamadı.'));
  return nodes;
}

/**
 * @param {{ bin: string, asin: string|null, lookups: object[], productOf: (lookup: object) => object|undefined,
 *   selectedStatuses: Set<string>, isCurrent: () => boolean, onHistory: () => void }} options -
 *   lookups: from pendingLookups(); productOf: the lot's FC Research answer;
 *   selectedStatuses is read live; isCurrent: false once a newer search
 *   replaced this one (nothing is asked then); onHistory: the history arrived
 * @returns {HTMLElement} filled in as the answers arrive; its redrawTickets()
 *   applies a changed status selection, unitRows() gives the attributed units
 *   (null until read) and ticketAnswer() the River answer (null until read)
 */
export function createPendingInfo({ bin, asin, lookups, productOf, selectedStatuses, isCurrent, onHistory }) {
  const root = el('div', 'pending-info');
  const history = el('div', 'pending-section');
  const river = el('div', 'pending-section');
  history.append(el('div', 'pending-none', "Pending'e kim çekti, bakılıyor…"));
  river.append(el('div', 'pending-none', 'River ticketları bakılıyor…'));
  root.append(...sktNodes(lookups, productOf), history, river);

  let tickets = null;
  let unitRows = null;
  root.unitRows = () => unitRows;
  root.ticketAnswer = () => tickets;
  root.redrawTickets = () => {
    if (tickets) river.replaceChildren(el('div', 'pending-title', 'River'), ...ticketNodes(tickets, selectedStatuses));
  };

  const loadHistory = async () => {
    const nodes = [];
    const rows = [];
    for (const lookup of lookups) {
      const { query, asin: lookupAsin, quantity } = lookup;
      const response = await ask({ type: 'PENDING_HISTORY', bin, query, asin: lookupAsin, quantity });
      nodes.push(...historyNodes(response, bin));
      rows.push(...attributeUnits(lookup, response).map((row) => ({ ...row, lookup })));
    }
    unitRows = rows;
    history.replaceChildren(el('div', 'pending-title', "Pending'e çeken"), ...nodes);
    onHistory();
  };
  const loadTickets = async () => {
    tickets = await ask({ type: 'RIVER_TICKETS', asin });
    root.redrawTickets();
  };

  queue.push(async () => {
    if (isCurrent()) {
      await Promise.all([loadHistory(), loadTickets()]);
    } else {
      // The search was cancelled (or replaced) before this product's turn.
      history.replaceChildren(el('div', 'pending-none', "Arama iptal edildi: pending'e çeken okunmadı."));
      river.replaceChildren(el('div', 'pending-none', 'Arama iptal edildi: River ticketlarına bakılmadı.'));
    }
  });
  runNext();
  return root;
}
