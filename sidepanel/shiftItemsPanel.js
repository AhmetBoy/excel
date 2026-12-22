// Analiz › "Vardiya ürünleri": every product the listed associates stowed
// (or moved, received, …) in a shift, with LPN / X ASIN / B ASIN. Opened with
// its own button; it only reads what the Rozet / Analiz scan stored
// (shared/shiftItems.js), so opening it asks FC Research nothing.

import { parseUserEntries } from '../shared/stowReportTable.js';
import { formatLocalDateTime } from '../shared/shifts.js';
import { STATE_KEY } from '../shared/rozetWatch.js';
import { STOW_TOOL, toolLabel } from '../shared/stowTool.js';
import { toExcelCsv } from '../shared/csv.js';
import {
  listItems,
  shiftChoices,
  SHIFT_ITEMS_KEY,
  summarizeItems,
  toolsInRows,
  TYPE_ANY,
  TYPE_STOW,
} from '../shared/shiftItems.js';
import { downloadCsv } from './downloadCsv.js';

const USERS_SETTINGS_KEY = 'stowReportSettings';
const PREFS_KEY = 'shiftItemsPrefs'; // per-viewer, localStorage
const ALL = 'all';
// Rows drawn on screen; the CSV always has all of them.
const SHOWN_ROWS = 300;

const toggleButton = document.getElementById('ua-items-button');
const panel = document.getElementById('ua-items');
const shiftSelect = document.getElementById('ua-items-shift');
const personSelect = document.getElementById('ua-items-person');
const typeSelect = document.getElementById('ua-items-type');
const lpnInput = document.getElementById('ua-items-lpn');
const csvButton = document.getElementById('ua-items-csv');
const infoEl = document.getElementById('ua-items-info');
const summaryEl = document.getElementById('ua-items-summary');
const bodyEl = document.getElementById('ua-items-body');
const moreEl = document.getElementById('ua-items-more');

let entries = [];
let stored = { users: {} };
let reportHours = null;
let scanState = {};
let items = [];
let chosen = null; // current shift choice

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ shift: shiftSelect.value, type: typeSelect.value, lpnOnly: lpnInput.checked, person: personSelect.value })
    );
  } catch {
    // kept for this session only
  }
}

const prefs = readPrefs();
lpnInput.checked = Boolean(prefs.lpnOnly);

function fillSelect(select, options, wanted, fallback) {
  const current = select.value || wanted;
  select.replaceChildren(
    ...options.map(([value, label]) => {
      const option = el('option', label);
      option.value = value;
      return option;
    })
  );
  select.value = options.some(([value]) => value === current) ? current : fallback;
}

function nameOf(login) {
  return entries.find((entry) => entry.login === login)?.name ?? null;
}

function fillOptions(now) {
  const choices = shiftChoices(now, reportHours);
  fillSelect(shiftSelect, choices.map((c) => [c.id, c.label]), prefs.shift, 'current');
  chosen = choices.find((c) => c.id === shiftSelect.value) ?? choices[0];

  fillSelect(
    personSelect,
    [[ALL, `Hepsi (${entries.length})`], ...entries.map((e) => [e.login, e.name ? `${e.name} (${e.login})` : e.login])],
    prefs.person,
    ALL
  );

  const tools = toolsInRows(stored.users).filter((tool) => tool !== STOW_TOOL);
  fillSelect(
    typeSelect,
    [[TYPE_STOW, 'Stow'], [TYPE_ANY, 'Tüm işlemler'], ...tools.map((tool) => [tool, toolLabel(tool)])],
    prefs.type,
    TYPE_STOW
  );
}

function timeText(timeMs) {
  const date = new Date(timeMs);
  const text = formatLocalDateTime(date);
  return date.toDateString() === new Date().toDateString() ? text.slice(-5) : text;
}

function typeText(item) {
  if (item.stow) return item.failed ? 'Stow (hatalı)' : 'Stow';
  return `${toolLabel(item.tool)}${item.op ? ` · ${item.op}` : ''}`;
}

function codeCell(value, className = '') {
  return el('td', value ?? '—', `ua-items-code ${className}`.trim());
}

function itemRow(item) {
  const row = el('tr', null, item.failed ? 'ua-items-failed' : null);
  row.append(
    el('td', timeText(item.timeMs)),
    el('td', nameOf(item.login) ?? item.login),
    el('td', typeText(item)),
    codeCell(item.lpn, item.lpn ? 'ua-items-lpn' : ''),
    codeCell(item.xAsin),
    codeCell(item.bAsin),
    el('td', item.quantity ?? 1, 'ua-items-qty'),
    codeCell(item.from),
    codeCell(item.to)
  );
  return row;
}

function summaryRow(sum) {
  const row = el('tr', null, personSelect.value === sum.login ? 'ua-items-chosen' : null);
  row.title = 'Yalnız bu kişiyi göster (tekrar tıklayınca hepsi)';
  row.append(
    el('td', nameOf(sum.login) ?? '—'),
    el('td', sum.login),
    el('td', sum.units, 'ua-items-num'),
    el('td', sum.lpnUnits, 'ua-items-num'),
    el('td', sum.failedUnits, 'ua-items-num'),
    el('td', sum.rows, 'ua-items-num')
  );
  row.addEventListener('click', () => {
    personSelect.value = personSelect.value === sum.login ? ALL : sum.login;
    savePrefs();
    render();
  });
  return row;
}

function infoText(now) {
  const parts = [];
  const lastScanMs = Date.parse(scanState.lastScanAt ?? '');
  parts.push(
    Number.isFinite(lastScanMs)
      ? `Veriler son taramadan: ${timeText(lastScanMs)} (${Math.floor((now.getTime() - lastScanMs) / 60_000)} dk önce). Güncellemek için Şimdi Tara.`
      : 'Henüz tarama yapılmadı: Şimdi Tara ile başlayın.'
  );
  if (chosen && Number.isFinite(stored.fromMs) && chosen.fromMs < stored.fromMs) {
    parts.push(`Saklanan veriler ${formatLocalDateTime(new Date(stored.fromMs))} sonrası; daha öncesi listede yok.`);
  }
  return parts.join(' ');
}

function render() {
  if (panel.hidden) return;
  const now = new Date();
  fillOptions(now);
  if (entries.length === 0) {
    infoEl.textContent = 'Rapor sekmesindeki kullanıcı listesi boş — önce kullanıcıları ekleyin.';
    summaryEl.replaceChildren();
    bodyEl.replaceChildren();
    moreEl.textContent = '';
    items = [];
    return;
  }
  const options = { fromMs: chosen.fromMs, toMs: chosen.toMs, type: typeSelect.value, lpnOnly: lpnInput.checked };
  // The summary shows everyone, so a person can be picked from it.
  summaryEl.replaceChildren(
    ...summarizeItems(listItems(stored.users, { ...options, logins: entries.map((e) => e.login) })).map(summaryRow)
  );
  const logins = personSelect.value === ALL ? entries.map((e) => e.login) : [personSelect.value];
  items = listItems(stored.users, { ...options, logins });
  bodyEl.replaceChildren(...items.slice(0, SHOWN_ROWS).map(itemRow));
  const units = items.reduce((sum, item) => sum + (item.quantity ?? 1), 0);
  const lpnUnits = items.filter((item) => item.lpn).reduce((sum, item) => sum + (item.quantity ?? 1), 0);
  infoEl.textContent = `${items.length} satır · ${units} adet · ${lpnUnits} LPN'li adet. ${infoText(now)}`;
  moreEl.textContent =
    items.length > SHOWN_ROWS ? `Ekranda en yeni ${SHOWN_ROWS} satır var; tamamı için Excel'e aktarın.` : '';
  if (items.length === 0) bodyEl.append(emptyRow());
  csvButton.disabled = items.length === 0;
}

function emptyRow() {
  const row = el('tr');
  const cell = el('td', 'Seçime uyan ürün yok.', 'rozet-hint');
  cell.colSpan = 9;
  row.append(cell);
  return row;
}

async function load() {
  const data = await chrome.storage.local.get([USERS_SETTINGS_KEY, SHIFT_ITEMS_KEY, STATE_KEY]);
  const settings = data[USERS_SETTINGS_KEY] ?? {};
  entries = parseUserEntries(settings.users ?? '');
  reportHours = settings.startTime && settings.endTime ? { startTime: settings.startTime, endTime: settings.endTime } : null;
  stored = data[SHIFT_ITEMS_KEY] ?? { users: {} };
  scanState = data[STATE_KEY] ?? {};
  render();
}

function exportCsv() {
  const columns = [
    ['time', 'Saat'],
    ['name', 'İsim'],
    ['login', 'Kullanıcı'],
    ['type', 'İşlem'],
    ['tool', 'Tool'],
    ['lpn', 'LPN'],
    ['xAsin', 'X ASIN'],
    ['bAsin', 'B ASIN'],
    ['quantity', 'Adet'],
    ['from', 'Nereden'],
    ['to', 'Nereye'],
  ];
  const rows = items.map((item) => ({
    ...item,
    time: formatLocalDateTime(new Date(item.timeMs)),
    name: nameOf(item.login) ?? '',
    type: typeText(item),
  }));
  const stamp = formatLocalDateTime(new Date()).replace(/[.: ]/g, '-');
  downloadCsv(`vardiya-urunleri_${stamp}.csv`, toExcelCsv(columns, rows));
}

toggleButton.addEventListener('click', () => {
  panel.hidden = !panel.hidden;
  toggleButton.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) load();
});

for (const control of [shiftSelect, personSelect, typeSelect, lpnInput]) {
  control.addEventListener('change', () => {
    prefs.shift = shiftSelect.value;
    prefs.person = personSelect.value;
    prefs.type = typeSelect.value;
    savePrefs();
    render();
  });
}
csvButton.addEventListener('click', exportCsv);

// While open, a finished scan or an edited user list redraws the list.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || panel.hidden) return;
  if ([USERS_SETTINGS_KEY, SHIFT_ITEMS_KEY, STATE_KEY].some((key) => key in changes)) load();
});
