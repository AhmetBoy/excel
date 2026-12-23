// Lokasyon tab: the filled bins of an aisle, read from the
// StowMap BinStatus CSVs already loaded (no request), and on a click the
// products of a bin (LPN → X → B) from Inventory. Codes are plain text; only
// the admin profile can turn the scannable barcodes on.
import { expandBin } from '../shared/stowMap.js';
import {
  describeLocationQuery,
  describeProductFilter,
  filledBins,
  filterProductRecords,
  groupBins,
  highValueAsins,
  parseLocationQuery,
  productBarcodes,
} from '../shared/locationBarcodes.js';
import { isFeatureAllowed, SESSION_KEY } from '../shared/access.js';
import { pendingLookups } from '../shared/pendingHistory.js';
import { describeSkt, matchesSelection, productsToCsv } from '../shared/pendingReport.js';
import { DEFAULT_RIVER_STATUSES, RIVER_STATUSES } from '../shared/riverTickets.js';
import { createBarcodeElement } from './barcodeDom.js';
import { downloadCsv } from './downloadCsv.js';
import { createPendingInfo } from './pendingInfo.js';
import { createPendingReport } from './pendingReport.js';
import { productBarcodeRow } from './productRow.js';

// Same storage the StowMap tab writes (see stowMapTab.js).
const FLOORS_KEY = 'stowMap:floors';
const floorKey = (floor) => `stowMap:floor:${floor}`;
const QUERY_KEY = 'locationBarcodeQuery';
const OPTIONS_KEY = 'locationBarcodeOptions';
const MAX_PARALLEL_BINS = 4;
// Above this many bins the automatic product fetch asks first.
const AUTO_PRODUCTS_CONFIRM_ABOVE = 60;

const form = document.getElementById('locbar-form');
const input = document.getElementById('locbar-input');
const statusEl = document.getElementById('locbar-status');
const output = document.getElementById('locbar-output');
const hrvInput = document.getElementById('locbar-hrv');
const autoProductsInput = document.getElementById('locbar-auto-products');
const pendingInput = document.getElementById('locbar-pending');
const lpnInput = document.getElementById('locbar-lpn');
const hrvProductInput = document.getElementById('locbar-hrv-products');

const barcodesInput = document.getElementById('locbar-barcodes');
const barcodesLabel = document.getElementById('locbar-barcodes-label');
const riverStatusesEl = document.getElementById('locbar-river-statuses');

// River ticket statuses listed under a PENDING_RESEARCH product.
const riverStatuses = new Set(DEFAULT_RIVER_STATUSES);

function saveOptions() {
  chrome.storage.local.set({
    [OPTIONS_KEY]: {
      hrvOnly: hrvInput.checked,
      autoProducts: autoProductsInput.checked,
      pendingOnly: pendingInput.checked,
      lpnOnly: lpnInput.checked,
      hrvProductsOnly: hrvProductInput.checked,
      showBarcodes: barcodesInput.checked,
      riverStatuses: [...riverStatuses],
    },
  });
}

// Options only take effect with "Göster": picking several boxes must not
// start a search (a long one) after each tick.
for (const option of [hrvInput, pendingInput, lpnInput, hrvProductInput, autoProductsInput]) {
  option.addEventListener('change', saveOptions);
}

/* ---------- barcodes on / off (admin only) ---------- */

let barcodesAllowed = false;

/** A bin / product code: scannable when the box is ticked, otherwise text. */
function codeElement(code) {
  const show = barcodesAllowed && barcodesInput.checked;
  const node = show ? createBarcodeElement(code) : el('div', 'locbar-code-text', code);
  node.classList.add('locbar-code');
  node.dataset.code = code;
  return node;
}

// Codes already on screen switch in place; nothing is fetched again.
function redrawCodes() {
  for (const node of output.querySelectorAll('.locbar-code')) node.replaceWith(codeElement(node.dataset.code));
  // Printing is for barcode labels: only offered while barcodes are shown.
  for (const node of output.querySelectorAll('.locbar-print')) node.hidden = !(barcodesAllowed && barcodesInput.checked);
}

async function refreshBarcodeAccess() {
  barcodesAllowed = await isFeatureAllowed('locationBarcodes');
  barcodesLabel.hidden = !barcodesAllowed;
  redrawCodes();
}

barcodesInput.addEventListener('change', () => {
  saveOptions();
  redrawCodes();
});

// Another profile logged in: its own right decides.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[SESSION_KEY]) refreshBarcodeAccess();
});

/* ---------- River ticket statuses ---------- */

function renderRiverStatuses() {
  riverStatusesEl.replaceChildren(
    el('span', null, 'River ticketları:'),
    ...RIVER_STATUSES.map(({ key, label }) => {
      const wrapper = el('label', 'checkbox-label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = riverStatuses.has(key);
      box.addEventListener('change', () => {
        if (box.checked) riverStatuses.add(key);
        else riverStatuses.delete(key);
        saveOptions();
        // Tickets already read are filtered again, without a new request.
        for (const node of output.querySelectorAll('.pending-info')) node.redrawTickets();
      });
      wrapper.append(box, ` ${label}`);
      return wrapper;
    })
  );
}

// Each "Göster" is a new run; product fetches of an older run stop.
let runId = 0;

document.querySelector('.tab[data-tab="location"]').addEventListener('click', () => input.focus());

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function setStatus(text, level = 'info') {
  statusEl.className = `locbar-status locbar-${level}`;
  statusEl.textContent = text;
  statusEl.hidden = !text;
}

/* ---------- pending özeti: kişi / tool ---------- */

// The list on screen: { run, range, sections, shelves, cards, report, … }.
let view = null;

function isShown(card) {
  return !card.hidden && !card.classList.contains('pending-filtered-out');
}

// Shelf headings count the bins shown; a shelf or aisle without one is hidden.
function updateShelves() {
  for (const shelf of view.shelves) {
    const shown = shelf.cards.filter(isShown).length;
    shelf.title.textContent = `Raf ${shelf.shelf} · ${shown} bin`;
    shelf.group.hidden = shown === 0;
  }
  for (const section of view.sections) {
    section.hidden = [...section.querySelectorAll('.locbar-shelf')].every((shelf) => shelf.hidden);
  }
}

/** Attributed units of a product on screen; [] when not pending or not read yet. */
function unitRowsOf(product) {
  return (product.pendingInfo?.unitRows() ?? []).map((row) => ({ ...row, bin: product.bin, code: product.item.code }));
}

// Recounts people / tools and applies the ticks, from what is on screen.
function updateReport() {
  if (!view) return;
  const { report } = view;
  const products = [...output.querySelectorAll('.locbar-product')];
  const filtering = report.isFiltering();
  for (const product of products) {
    const matches = !filtering || unitRowsOf(product).some((row) => matchesSelection(row, report.selection));
    product.classList.toggle('pending-filtered-out', !matches);
  }
  for (const card of view.cards) {
    // With a person / tool picked only bins holding their products stay; a
    // bin that couldn't be read holds none of them (shown again without a pick).
    const keep = !filtering || card.querySelector('.locbar-product:not(.pending-filtered-out)');
    card.classList.toggle('pending-filtered-out', !keep);
  }
  updateShelves();
  report.render(
    products.flatMap(unitRowsOf),
    products.filter((product) => product.pendingInfo && !product.pendingInfo.unitRows()).length
  );
}

// Answers come one by one; they are counted together.
let reportTimer = null;
function scheduleReport() {
  reportTimer ??= setTimeout(() => {
    reportTimer = null;
    updateReport();
  }, 100);
}

/* ---------- CSV ---------- */

function ticketCells(pendingInfo) {
  const answer = pendingInfo.ticketAnswer();
  if (!answer) return { openTickets: '', tickets: 'henüz okunmadı' };
  if (answer.status !== 'ok' && answer.status !== 'partial_failure') return { openTickets: '', tickets: 'okunamadı' };
  const open = (answer.tickets ?? []).filter((ticket) => ticket.statusKey !== 'closed');
  const texts = open.map((t) => [t.status, t.title, t.po && `PO ${t.po}`, t.id].filter(Boolean).join(' - '));
  if (answer.status === 'partial_failure') texts.push('(tamamı okunamadı)');
  return { openTickets: open.length, tickets: texts.join(' | ') };
}

/** CSV rows of a product: one per move that explains its units. */
function csvRowsOf(product) {
  const { bin, item, info, lookups, productOf, pendingInfo } = product;
  const base = {
    bin,
    code: item.code,
    asin: item.asin,
    title: item.title ?? info?.title ?? '',
    hrv: info?.highValue === true ? 'Evet' : info?.highValue === false ? 'Hayır' : '',
  };
  if (!pendingInfo) return [{ ...base, pending: 'Hayır', units: item.quantity }];
  const rows =
    pendingInfo.unitRows()?.filter((row) => matchesSelection(row, view.report.selection)) ??
    lookups.map((lookup) => ({ lookup, units: lookup.quantity, missing: 'History henüz okunmadı' }));
  const tickets = ticketCells(pendingInfo);
  return rows.map(({ lookup, missing, ...row }) => {
    const skt = describeSkt(productOf(lookup));
    return {
      ...base,
      ...tickets,
      ...row,
      pending: 'Evet',
      fcSku: lookup.fcSku,
      skt: skt.date,
      sktNote: skt.label,
      note: missing ?? '',
    };
  });
}

// Exports the products shown, with the person / tool ticks applied.
function exportCsv() {
  updateReport();
  const products = [...output.querySelectorAll('.locbar-product:not(.pending-filtered-out)')];
  const rows = products.flatMap(csvRowsOf);
  if (rows.length === 0) {
    view.exportNote.textContent = 'Listede ürün yok; önce ürünleri getirin.';
    return;
  }
  const waiting = products.filter(
    ({ pendingInfo }) => pendingInfo && !(pendingInfo.unitRows() && pendingInfo.ticketAnswer())
  ).length;
  const place = view.range.replace(/[^\w-]+/g, '_');
  downloadCsv(`lokasyon_${place}_${new Date().toLocaleDateString('en-CA')}.csv`, productsToCsv(rows));
  view.exportNote.textContent =
    `${rows.length} satır indirildi.` +
    (waiting > 0 ? ` ${waiting} ürünün pending / River bilgisi henüz gelmemişti; tamamlanınca yeniden indirin.` : '');
}

/* ---------- product barcodes of one bin ---------- */

/**
 * @param {{ pending?: boolean, lpn?: boolean, hrv?: boolean } | null} filters - product
 *   filters; when one is on, a bin without a matching product is hidden
 */
async function loadProducts(card, bin, filters) {
  const filtered = Boolean(filters);
  const box = card.querySelector('.locbar-products');
  const button = card.querySelector('.locbar-products-button');
  const run = runId;
  button.disabled = true;
  box.replaceChildren(el('div', 'hint', 'Ürünler getiriliyor…'));
  try {
    const response = await chrome.runtime.sendMessage({ type: 'BIN_INVENTORY', bin: bin.id, filters });
    if (!response) throw new Error('Arka plan betiğinden yanıt alınamadı.');
    if (response.status !== 'ok' && response.status !== 'no_data' && response.status !== 'not_found') {
      throw new Error(response.message ?? `Inventory okunamadı: ${response.status}${response.httpStatus ? ` (HTTP ${response.httpStatus})` : ""}. "Ürünler" ile tekrar deneyin.`);
    }
    showLiveCounts(card, bin, response.records ?? []);
    const records = filtered
      ? filterProductRecords(response.records, filters, highValueAsins(response.products))
      : response.records;
    const barcodes = productBarcodes(records);
    const upper = (value) => (value ?? '').trim().toUpperCase();
    const products = response.products ?? [];
    const productByAsin = new Map(products.map((p) => [upper(p.asin), p]));
    const productByFcSku = new Map(products.filter((p) => p.fcSku).map((p) => [p.fcSku, p]));
    const productOf = (lookup) => productByFcSku.get(lookup.fcSku);
    card.dataset.state = barcodes.length > 0 ? 'found' : 'none';
    card.dataset.items = String(barcodes.length);
    card.dataset.units = String(barcodes.reduce((sum, item) => sum + item.quantity, 0));
    if (filtered) {
      // No matching product here: the bin drops out of the list.
      card.hidden = barcodes.length === 0;
    } else {
      card.classList.toggle('locbar-now-empty', barcodes.length === 0);
    }
    if (barcodes.length === 0) {
      box.replaceChildren(el('div', 'hint', "Inventory'de bu binde ürün yok (StowMap dosyası eski olabilir)."));
    } else {
      const pending = pendingLookups(records);
      box.replaceChildren(
        ...barcodes.map((item) => {
          const lookups = pending.get(item.code) ?? [];
          const info = productByAsin.get(upper(item.asin));
          const row = productBarcodeRow(item, info, {
            badges: lookups.length > 0 ? ['PENDING_RESEARCH'] : [],
            codeElement,
          });
          Object.assign(row, { bin: bin.id, item, info, lookups, productOf });
          if (lookups.length > 0) {
            row.pendingInfo = createPendingInfo({
              bin: bin.id,
              asin: item.asin,
              lookups,
              productOf,
              selectedStatuses: riverStatuses,
              isCurrent: () => run === runId,
              onHistory: scheduleReport,
            });
            row.querySelector('.locbar-product-body').append(row.pendingInfo);
          }
          return row;
        })
      );
    }
    button.textContent = 'Yenile';
  } catch (error) {
    // A failed bin stays on screen (with the error) so it isn't silently lost.
    card.dataset.state = 'error';
    card.hidden = false;
    box.replaceChildren(el('div', 'locbar-error', `✖ ${error?.message ?? error}`));
  } finally {
    button.disabled = false;
    card.onLoaded?.();
    scheduleReport();
  }
}

// The StowMap CSV is a snapshot from when it was downloaded; once a bin's
// Inventory is read its live units / ASIN count replace it.
function showLiveCounts(card, bin, records) {
  const units = records.reduce((sum, r) => sum + (Number.parseInt(r.quantity, 10) || 0), 0);
  const asins = new Set(records.map((r) => (r.asin ?? '').trim().toUpperCase()).filter(Boolean)).size;
  const node = card.querySelector('.locbar-units');
  node.textContent = `FC: ${units} adet · ${asins} çeşit`;
  const differs = units !== bin.totalUnits || asins !== bin.unique;
  node.classList.toggle('locbar-units-changed', differs);
  node.title = `StowMap CSV'de: ${bin.totalUnits} adet · ${bin.unique} çeşit` + (differs ? ' (CSV eski)' : '');
}

function binCard(bin, filters) {
  const card = el('article', 'locbar-bin');
  const head = el('div', 'locbar-bin-head');
  const counts = el('span', 'locbar-units', `StowMap: ${bin.totalUnits} adet · ${bin.unique} çeşit`);
  counts.title = "StowMap CSV'sindeki sayı (CSV indirildiği andaki). Ürünler getirilince FC'deki güncel sayı yazılır.";
  head.append(counts);
  const button = el('button', 'small-button locbar-products-button', 'Ürünler');
  button.type = 'button';
  button.addEventListener('click', () => loadProducts(card, bin, filters));
  head.append(button);
  card.append(codeElement(bin.id), head, el('div', 'locbar-products'));
  card.loadProducts = () => loadProducts(card, bin, filters);
  card.dataset.state = 'waiting';
  // With a product filter a bin is hidden until it shows a matching product.
  if (filters) card.hidden = true;
  return card;
}

async function loadAllProducts(cards, progress, run = runId, cancelButton = null) {
  if (cancelButton) cancelButton.hidden = false;
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < cards.length && run === runId) {
      const card = cards[next++];
      await card.loadProducts();
      done += 1;
      progress.textContent = `Ürünler getiriliyor… ${done}/${cards.length} bin`;
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_BINS, cards.length) }, worker));
  progress.textContent = '';
  if (cancelButton && run === runId) cancelButton.hidden = true;
  // Cancelled: the bins that were already on their way have arrived now.
  if (view?.cancelled && view.cards === cards) updateCancelledStatus(view);
}

// İptal / Esc: stops asking for more bins and pending details. Bins already on
// their way still finish; the rest stay on screen with their own "Ürünler" button.
function cancelSearch(shownView) {
  if (shownView !== view || shownView.cancelButton.hidden) return;
  runId += 1;
  shownView.cancelled = true;
  shownView.cancelButton.hidden = true;
  for (const card of shownView.cards) {
    if (card.dataset.state === 'waiting') card.hidden = false;
  }
  updateShelves();
  updateCancelledStatus(shownView);
}

function updateCancelledStatus(shownView) {
  const checked = shownView.cards.filter((card) => card.dataset.state !== 'waiting').length;
  const total = shownView.cards.length;
  setStatus(
    `${shownView.range}: arama iptal edildi · ${checked}/${total} bin kontrol edildi. ` +
      `Kalan binleri "Ürünler" ile tek tek açabilir ya da "Göster" ile aramayı yeniden başlatabilirsiniz. (${shownView.source})`,
    'warn'
  );
}

/* ---------- search ---------- */

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('tr-TR');
}

// Product filter on (PENDING_RESEARCH / LPN'li / HRV): redrawn after every bin, so
// the shelf headings, the summary and the status line count the bins found so far.
function updateFilteredView(shownView) {
  if (shownView !== view) return;
  updateShelves();
  const checked = view.cards.filter((card) => card.dataset.state !== 'waiting').length;
  const foundCards = view.cards.filter((card) => card.dataset.state === 'found');
  const found = foundCards.length;
  const items = foundCards.reduce((sum, card) => sum + Number(card.dataset.items || 0), 0);
  const units = foundCards.reduce((sum, card) => sum + Number(card.dataset.units || 0), 0);
  const failed = view.cards.filter((card) => card.dataset.state === 'error').length;
  const failedNote = failed > 0 ? ` · ${failed} bin okunamadı` : '';
  const total = view.cards.length;
  const searching = checked < total && !view.cancelled;
  view.summary.replaceChildren(
    el('span', null, view.baseSummary),
    document.createTextNode(' · '),
    el(
      'strong',
      found > 0 ? 'locbar-summary-pending' : null,
      searching
        ? `${view.label}: ${found} bin (kontrol ediliyor ${checked}/${total})`
        : checked < total
        ? `${view.label}: ${found} bin (iptal edildi, ${checked}/${total} kontrol edildi)`
        : `${view.label}: ${found} bin${found > 0 ? ` · ${units} adet · ${items} çeşit` : ''}`
    ),
    document.createTextNode(failedNote)
  );
  if (view.cancelled) {
    updateCancelledStatus(view);
  } else if (checked < total) {
    setStatus(
      `${view.range}: ${view.label} ürün aranıyor… ${checked}/${total} bin · ${found} binde bulundu${failedNote}. (${view.source})`,
      'info'
    );
  } else {
    setStatus(
      found > 0
        ? `${view.range}: ${total} dolu binden ${found} tanesinde ${view.label} ürün var${failedNote}. (${view.source})`
        : `${view.range}: ${total} dolu binde ${view.label} ürün yok${failedNote}. (${view.source})`,
      found > 0 ? 'ok' : failed > 0 ? 'warn' : 'info'
    );
  }
}

async function show() {
  const run = ++runId;
  view = null;
  const query = parseLocationQuery(input.value);
  output.replaceChildren();
  if (query.error) {
    setStatus(query.error, 'warn');
    return;
  }
  chrome.storage.local.set({ [QUERY_KEY]: input.value.trim() });

  const data = await chrome.storage.local.get([FLOORS_KEY, floorKey(query.floor)]);
  if (run !== runId) return;
  const stored = data[floorKey(query.floor)];
  if (!stored?.bins?.length) {
    setStatus(`⚠ Kat ${query.floor} için StowMap CSV'si yüklenmemiş. StowMap sekmesinden o katın BinStatus_Report dosyasını yükleyin.`, 'warn');
    return;
  }

  const bins = filledBins(stored.bins.map(expandBin), query, { hrvOnly: hrvInput.checked });
  const meta = data[FLOORS_KEY]?.[query.floor] ?? stored;
  const source = `StowMap: ${meta.fileName ?? 'dosya'}${meta.importedAt ? ` · ${formatDate(meta.importedAt)}` : ''}`;
  const range = describeLocationQuery(query);

  const productFilter = { pending: pendingInput.checked, lpn: lpnInput.checked, hrv: hrvProductInput.checked };
  const filterLabel = describeProductFilter(productFilter);
  const filters = filterLabel ? productFilter : null;
  const hrvNote = hrvInput.checked ? ' (sadece HRV alabilen)' : '';
  if (bins.length === 0) {
    setStatus(`${range}: dolu bin yok${hrvNote}. (${source})`, 'info');
    return;
  }
  // StowMap counts: units and Unique ASIN Count added up over the bins.
  const totalUnits = bins.reduce((sum, bin) => sum + bin.totalUnits, 0);
  const totalVariety = bins.reduce((sum, bin) => sum + bin.unique, 0);
  const baseSummary = `${bins.length} dolu bin · ${totalUnits} adet · ${totalVariety} çeşit (StowMap CSV'ye göre)${hrvNote}`;
  setStatus(`${range}: ${baseSummary}. (${source})`, 'ok');

  const cards = [];
  const shelves = [];
  const sections = groupBins(bins).map((aisle) => {
    const section = el('section', 'locbar-aisle');
    section.append(el('h3', null, `Koridor ${aisle.aisle}`));
    for (const shelf of aisle.shelves) {
      const group = el('div', 'locbar-shelf');
      const title = el('h4', null, `Raf ${shelf.shelf} · ${shelf.bins.length} bin`);
      group.append(title);
      const grid = el('div', 'locbar-grid');
      const shelfCards = [];
      for (const bin of shelf.bins) {
        const card = binCard(bin, filters);
        cards.push(card);
        shelfCards.push(card);
        grid.append(card);
      }
      shelves.push({ shelf: shelf.shelf, title, group, cards: shelfCards });
      group.append(grid);
      section.append(group);
    }
    return section;
  });

  const toolbar = el('div', 'locbar-toolbar');
  const progress = el('span', 'locbar-progress');
  const cancelButton = el('button', 'btn-danger locbar-cancel', 'İptal');
  cancelButton.type = 'button';
  cancelButton.title = 'Aramayı durdur (Esc)';
  cancelButton.hidden = true;
  cancelButton.addEventListener('click', () => cancelSearch(shownView));
  // Prints the barcode labels; offered only while barcodes are shown.
  const printButton = el('button', 'locbar-print', 'Barkodları yazdır');
  printButton.type = 'button';
  printButton.hidden = !(barcodesAllowed && barcodesInput.checked);
  printButton.addEventListener('click', () => {
    document.body.classList.add('printing-locbar');
    window.print();
    document.body.classList.remove('printing-locbar');
  });
  const csvButton = el('button', null, "Excel'e aktar (CSV)");
  csvButton.type = 'button';
  csvButton.title = 'Ekrandaki ürünler; kişi / tool seçimi varsa yalnız ona uyanlar.';
  csvButton.addEventListener('click', exportCsv);
  toolbar.append(csvButton, cancelButton, printButton, progress);
  const exportNote = el('div', 'locbar-export-note');
  const report = createPendingReport({ onChange: updateReport });

  // Under the buttons: bins, units and variety; with a product filter also
  // how many bins hold a matching product.
  const summary = el('div', 'locbar-summary', baseSummary);

  output.replaceChildren(toolbar, exportNote, summary, report.element, ...sections);
  const shownView = { range, source, sections, shelves, cards, summary, baseSummary, label: filterLabel, report, exportNote, cancelButton, cancelled: false };
  view = shownView;

  if (filters) {
    for (const card of cards) card.onLoaded = () => updateFilteredView(shownView);
    updateFilteredView(shownView);
  }

  // PENDING_RESEARCH / LPN are only in Inventory (HRV in FC Research), so a product filter always fetches.
  if (autoProductsInput.checked || filters) {
    const ok =
      cards.length <= AUTO_PRODUCTS_CONFIRM_ABOVE ||
      window.confirm(
        `${cards.length} binin ürünleri getirilecek: ${cards.length} Inventory isteği + ${filters ? 'filtreye uyan' : 'her'} yeni ürün için bir FC Research isteği. ` +
          'PENDING_RESEARCH ürünler için ayrıca Inventory History ve River sorgulanır. ' +
          'Bu biraz sürebilir; raf raf (ör. P-1-A219D) aramak daha hızlıdır. Devam edilsin mi?'
      );
    if (!ok) {
      if (filters) {
        // Not fetched: show every bin so its "Ürünler" button can be used one by one.
        for (const card of cards) card.hidden = false;
        updateShelves();
        setStatus(`${range}: ${filterLabel} için ürünler getirilmedi. Binleri tek tek "Ürünler" ile açabilirsiniz. (${source})`, 'warn');
      }
      return;
    }
    await loadAllProducts(cards, progress, run, cancelButton);
  }
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && view && !tabPanelHidden()) cancelSearch(view);
});

function tabPanelHidden() {
  return document.getElementById('tab-location')?.hidden ?? false;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  show();
});

setStatus('');
chrome.storage.local.get([QUERY_KEY, OPTIONS_KEY]).then((data) => {
  input.value = data[QUERY_KEY] ?? '';
  hrvInput.checked = data[OPTIONS_KEY]?.hrvOnly === true;
  autoProductsInput.checked = data[OPTIONS_KEY]?.autoProducts === true;
  pendingInput.checked = data[OPTIONS_KEY]?.pendingOnly === true;
  lpnInput.checked = data[OPTIONS_KEY]?.lpnOnly === true;
  hrvProductInput.checked = data[OPTIONS_KEY]?.hrvProductsOnly === true;
  barcodesInput.checked = data[OPTIONS_KEY]?.showBarcodes === true;
  const storedStatuses = data[OPTIONS_KEY]?.riverStatuses;
  if (Array.isArray(storedStatuses)) {
    riverStatuses.clear();
    for (const { key } of RIVER_STATUSES) if (storedStatuses.includes(key)) riverStatuses.add(key);
  }
  renderRiverStatuses();
  refreshBarcodeAccess();
});
