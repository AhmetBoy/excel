// Panel part of an empty tote scan: its last stow / last action, and the
// orange box when a product scanned next is in that tote's VT
// (see shared/emptyTote.js).
import { EMPTY_TOTE_HISTORY_DAYS } from '../shared/emptyTote.js';
import { describeSourceStatus } from '../shared/resultsView.js';
import { formatLocalDateTime } from '../shared/shifts.js';
import { formatAgo, preferredProductId } from '../shared/stowActivity.js';
import { toolLabel } from '../shared/stowTool.js';
import { productImage } from './stowActivity.js';

const READ_STATUSES = new Set(['ok', 'no_data', 'not_found']);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function productOf(action, products) {
  const key = (action.asin ?? action.fnSku ?? '').toUpperCase();
  return { asin: action.asin, ...(products?.[key] ?? {}) };
}

function productCell(action, product) {
  const cell = el('td', 'empty-tote-product');
  const head = el('div');
  head.append(el('strong', null, action.asin ?? action.fnSku ?? '—'));
  if (product.highValue === true) head.append(' ', el('span', 'badge-hrv', 'HRV'));
  cell.append(head);
  const scan = preferredProductId(action);
  if (scan && scan.kind !== 'ASIN') cell.append(el('div', 'empty-tote-sub', `${scan.kind}: ${scan.id}`));
  if (product.title) cell.append(el('div', 'empty-tote-sub', product.title));
  return cell;
}

function actionTable(actions, response, { personLabel }) {
  const table = el('table', 'empty-tote-table');
  const headRow = el('tr');
  for (const label of ['Görsel', 'Ürün', 'Adet', 'İşlem', personLabel, 'Nereden → Nereye', 'Zaman']) {
    headRow.append(el('th', null, label));
  }
  const head = el('thead');
  head.append(headRow);
  const body = el('tbody');
  for (const action of actions) {
    const row = el('tr');
    const product = productOf(action, response.products);
    const image = el('td', 'empty-tote-image');
    image.append(productImage(product, 'medium'));
    const tool = el('td', null, toolLabel(action.tool));
    if (action.op) tool.append(el('div', 'empty-tote-sub', `OP: ${action.op}`));
    if (action.failed) tool.append(el('div', 'empty-tote-failed', 'PROBLEM_SOLVE (stow başarısız)'));
    const route = el('td', null, `${action.from ?? '—'} → ${action.to ?? '—'}`);
    const time = el('td', null, formatLocalDateTime(new Date(action.timeMs)));
    time.append(el('div', 'empty-tote-sub', formatAgo(action.timeMs)));
    row.append(
      image,
      productCell(action, product),
      el('td', null, action.quantity ?? '—'),
      tool,
      el('td', 'empty-tote-person', action.person ?? '—'),
      route,
      time
    );
    body.append(row);
  }
  table.append(head, body);
  const wrap = el('div', 'empty-tote-scroll');
  wrap.append(table);
  return wrap;
}

function box(kind, title, note, table) {
  const node = el('div', `empty-tote-box empty-tote-${kind}`);
  node.append(el('div', 'empty-tote-title', title));
  if (note) node.append(el('div', 'empty-tote-note', note));
  node.append(table);
  return node;
}

function scanHint() {
  return el('div', 'empty-tote-hint', "Tote boş. İçinde fiziksel ürün varsa ürünü okutun — VT'de olup olmadığına bakılacak.");
}

/**
 * Orange box: the scanned product is in the VT of an empty tote scanned before.
 * @param {HTMLElement} target
 * @param {object[]} matches - from findInEmptyToteVts()
 */
export function renderVtMatches(target, matches) {
  const table = el('table', 'empty-tote-table');
  const head = el('thead');
  const headRow = el('tr');
  for (const label of ['Görsel', 'Ürün', 'VT', 'Adet', 'İşlem', "VT'ye düşüren", 'Zaman']) headRow.append(el('th', null, label));
  head.append(headRow);
  const body = el('tbody');
  for (const match of matches) {
    const { move } = match;
    const row = el('tr');
    const image = el('td', 'empty-tote-image');
    image.append(productImage(match, 'medium'));
    const tool = el('td', null, move ? toolLabel(move.tool) : '—');
    if (move?.op) tool.append(el('div', 'empty-tote-sub', `OP: ${move.op}`));
    const time = el('td', null, move ? formatLocalDateTime(new Date(move.timeMs)) : '—');
    if (move) time.append(el('div', 'empty-tote-sub', formatAgo(move.timeMs)));
    row.append(
      image,
      productCell(match, match),
      el('td', null, match.vtContainer),
      el('td', null, match.quantity),
      tool,
      el('td', 'empty-tote-person', move?.person ?? '—'),
      time
    );
    body.append(row);
  }
  table.append(head, body);
  const wrap = el('div', 'empty-tote-scroll');
  wrap.append(table);

  const perTote = new Map();
  for (const match of matches) perTote.set(match.tote, (perTote.get(match.tote) ?? 0) + match.quantity);
  const text = [...perTote].map(([tote, quantity]) => `${tote} tote'undan ${quantity} adet`).join(', ');
  target.replaceChildren(
    box(
      'vt',
      `⚠ Bu ürün ${text} Sideline ile içeri çekilebilir`,
      `Ürün boş okutulan tote'un VT'sinde görünüyor (${[...new Set(matches.map((m) => m.vtContainer))].join(', ')}).`,
      wrap
    )
  );
  target.hidden = false;
}

export function renderEmptyToteLoading(target) {
  target.replaceChildren(scanHint(), el('div', 'hint', "Inventory History'ye bakılıyor…"));
  target.hidden = false;
}

/**
 * @param {HTMLElement} target
 * @param {object} response - EMPTY_TOTE_HISTORY answer of the background
 */
export function renderEmptyTote(target, response) {
  const items = [];
  const { status, lastStow, lastAction } = response;

  if (lastStow) {
    items.push(
      box(
        'stow',
        `ℹ Tote boş — en son yapılan işlem stow${lastStow.failed ? ' (başarısız)' : ''}, atılan ürün:`,
        null,
        actionTable([lastStow], response, { personLabel: 'Stow eden' })
      )
    );
  } else if (lastAction) {
    items.push(
      box('last', 'ℹ Tote boş — en son yapılan işlem:', null, actionTable([lastAction], response, { personLabel: 'Yapan' }))
    );
  }

  if (items.length === 0) {
    items.push(
      READ_STATUSES.has(status)
        ? el('div', 'hint', `Tote boş — son ${EMPTY_TOTE_HISTORY_DAYS} günde Inventory History kaydı yok.`)
        : el(
            'div',
            'verdict verdict-warn',
            `⚠ Tote boş — Inventory History okunamadı: ${response.message ?? describeSourceStatus(status)}`
          )
    );
  } else if (status === 'partial_failure') {
    items.push(el('div', 'verdict verdict-warn', '⚠ History eksik okundu; daha yeni bir işlem olabilir.'));
  }
  target.replaceChildren(scanHint(), ...items);
  target.hidden = false;
}
