import {
  STOW_CATEGORIES,
  binCategory,
  binsOfCategory,
  categoryLabel,
  expandBin,
  findCandidates,
  inRanges,
  isStowablePosition,
  isUnlimited,
  maxText,
  parseAisleSpec,
  parseBinId,
  parseStowMapCsv,
  summarizeCategories,
  summarizeCategory,
  summarizeTowers,
  walkingOrder,
} from '../shared/stowMap.js';
import { initStowMapExport } from './stowMapExportUi.js';

// Storage layout (chrome.storage.local, needs "unlimitedStorage"; a floor is ~2 MB):
//   stowMap:floor:<n>  -> { fileName, importedAt, bins: stored bin arrays }
//   stowMap:marks:<n>  -> { [binId]: { added: number, full?: boolean } }
//   stowMap:floors     -> { [n]: { fileName, importedAt, count } }
//   stowMap:criteria   -> last selection
const FLOORS_KEY = 'stowMap:floors';
const CRITERIA_KEY = 'stowMap:criteria';
const floorKey = (floor) => `stowMap:floor:${floor}`;
const marksKey = (floor) => `stowMap:marks:${floor}`;

const fileInput = document.getElementById('stowmap-file');
const floorsEl = document.getElementById('stowmap-floors');
const criteriaForm = document.getElementById('stowmap-criteria');
const categorySelect = document.getElementById('stowmap-category');
const floorSelect = document.getElementById('stowmap-floor');
const towerSelect = document.getElementById('stowmap-tower');
const dropzoneSelect = document.getElementById('stowmap-dropzone');
const aislesInput = document.getElementById('stowmap-aisles');
const positionsInput = document.getElementById('stowmap-positions');
const shelvesEl = document.getElementById('stowmap-shelves');
const hrvInput = document.getElementById('stowmap-hrv');
const skipEmptyInput = document.getElementById('stowmap-skip-empty');
const resultEl = document.getElementById('stowmap-result');
const exportEl = document.getElementById('stowmap-export');
const reportEl = document.getElementById('stowmap-report');
const reportSummaryEl = document.getElementById('stowmap-report-summary');
const reportBodyEl = document.getElementById('stowmap-report-body');
const reportCsvButton = document.getElementById('stowmap-report-csv');
const reportPrintButton = document.getElementById('stowmap-report-print');

let floorsMeta = {};
let savedCriteria = {};
// Every loaded floor: expanded bins and this session's records, per floor.
// Bin ids carry their floor (P-1-...), so records of all floors can be
// merged into one lookup. The search always covers every loaded floor;
// Kat / Pick Tower / Dropzone / Ürün türü only narrow it.
const store = { bins: {}, marks: {} };
let bins = [];
// "Atla" is only for this session; it isn't saved.
const skipped = new Set();
// Last actions, so a mis-click can be undone.
const undoStack = [];
// Doluluk raporu drill-down: product type, then floor|tower.
const reportPath = { category: null, tower: null };
// The table on screen in the report, for "CSV indir" / "Yazdır".
let reportTable = null;

const fmt = (n) => n.toLocaleString('tr-TR');
const fmtPercent = (p) => (p === null || p === undefined ? '-' : `%${p.toLocaleString('tr-TR')}`);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, className, onClick) {
  const b = el('button', className, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

const allFloors = () => Object.keys(floorsMeta).sort((a, b) => Number(a) - Number(b));
const allMarks = () => Object.assign({}, ...Object.values(store.marks));

async function loadAll() {
  const missing = allFloors().filter((f) => !store.bins[f]);
  if (missing.length > 0) {
    const data = await chrome.storage.local.get(missing.flatMap((f) => [floorKey(f), marksKey(f)]));
    for (const floor of missing) {
      store.bins[floor] = (data[floorKey(floor)]?.bins ?? []).map(expandBin);
      store.marks[floor] = data[marksKey(floor)] ?? {};
    }
  }
  bins = allFloors().flatMap((f) => store.bins[f] ?? []);
}

function formatDate(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderFloors() {
  const floors = allFloors();
  if (floors.length === 0) {
    floorsEl.textContent = "Her kat için StowMap BinStatus_Report CSV'si yükleyin.";
  } else {
    floorsEl.textContent =
      'Yüklü: ' +
      floors.map((f) => `Kat ${f} (${fmt(floorsMeta[f].count)}, ${formatDate(floorsMeta[f].importedAt)})`).join(' · ') +
      '. Bir katı yeniden yüklemek o katın kayıtlarını sıfırlar.';
  }
  criteriaForm.hidden = floors.length === 0;
  exportEl.hidden = floors.length === 0;
  reportEl.hidden = floors.length === 0;
}

// ---------------------------------------------------------------------------
// Selection

function selectedShelves() {
  return [...shelvesEl.querySelectorAll('input:checked')].map((input) => input.value);
}

function readCriteria() {
  return {
    category: categorySelect.value,
    floor: floorSelect.value,
    tower: towerSelect.value,
    dropzone: dropzoneSelect.value,
    aisles: aislesInput.value,
    positions: positionsInput.value,
    shelves: selectedShelves(),
    hrvOnly: hrvInput.checked,
    skipEmpty: skipEmptyInput.checked,
  };
}

function saveCriteria() {
  savedCriteria = readCriteria();
  chrome.storage.local.set({ [CRITERIA_KEY]: savedCriteria });
}

const uniqueSorted = (values, numeric = false) =>
  [...new Set(values)].filter(Boolean).sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b)));

/** Fills a select with "Hepsi" + values, keeping the current choice when it still exists. */
function fillSelect(select, values, label = (v) => v) {
  const keep = select.value;
  select.replaceChildren(new Option('Hepsi', ''), ...values.map((v) => new Option(label(v), v)));
  if (values.includes(keep)) select.value = keep;
}

// Each choice narrows the next: type -> floor -> tower -> dropzone -> shelves.
function typeBins(category) {
  return category ? binsOfCategory(bins, category) : bins.filter(isStowablePosition);
}

function fillOptions() {
  const byType = typeBins(categorySelect.value);
  fillSelect(floorSelect, uniqueSorted(byType.map((b) => b.floor), true), (f) => `Kat ${f}`);
  const byFloor = byType.filter((b) => !floorSelect.value || b.floor === floorSelect.value);
  fillSelect(towerSelect, uniqueSorted(byFloor.map((b) => b.tower)), (t) => `Tower ${t}`);
  const byTower = byFloor.filter((b) => !towerSelect.value || b.tower === towerSelect.value);
  fillSelect(dropzoneSelect, uniqueSorted(byTower.map((b) => b.dropzone)));
  const byZone = byTower.filter((b) => !dropzoneSelect.value || b.dropzone === dropzoneSelect.value);

  const checked = new Set(selectedShelves().length ? selectedShelves() : savedCriteria.shelves ?? []);
  shelvesEl.replaceChildren(
    ...uniqueSorted(byZone.map((b) => b.shelf)).map((shelf) => {
      const label = el('label', 'shelf-option');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = shelf;
      input.checked = checked.has(shelf);
      label.append(input, ` ${shelf}`);
      return label;
    })
  );
}

/** The bins the selection covers (before "has room" / skip). */
function scopeBins(criteria) {
  const aisles = parseAisleSpec(criteria.aisles);
  const positions = parseAisleSpec(criteria.positions);
  const shelves = criteria.shelves.length > 0 ? new Set(criteria.shelves) : null;
  return typeBins(criteria.category).filter(
    (bin) =>
      (!criteria.floor || bin.floor === criteria.floor) &&
      (!criteria.tower || bin.tower === criteria.tower) &&
      (!criteria.dropzone || bin.dropzone === criteria.dropzone) &&
      inRanges(aisles, bin.aisle) &&
      inRanges(positions, bin.position) &&
      (!shelves || shelves.has(bin.shelf)) &&
      (!criteria.hrvOnly || bin.canHoldHrv)
  );
}

function selectionText(criteria) {
  return [
    criteria.category ? categoryLabel(criteria.category) : 'Tüm türler',
    criteria.floor ? `Kat ${criteria.floor}` : 'tüm katlar',
    criteria.tower ? `Tower ${criteria.tower}` : null,
    criteria.dropzone || null,
    criteria.aisles.trim() ? `Koridor ${criteria.aisles.trim()}` : null,
    criteria.positions.trim() ? `Sıra ${criteria.positions.trim()}` : null,
    criteria.shelves.length > 0 ? `Bin ${criteria.shelves.join(', ')}` : null,
    criteria.hrvOnly ? 'HRV alabilen' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------------------------------------------------------------------------
// Records

const floorOf = (binId) => parseBinId(binId)?.floor;

function saveMarks(floor) {
  chrome.storage.local.set({ [marksKey(floor)]: store.marks[floor] });
}

function record(binId, change) {
  const floor = floorOf(binId);
  const marks = (store.marks[floor] ??= {});
  undoStack.push({ floor, binId, before: marks[binId] ? { ...marks[binId] } : null, skipped: change === 'skip' });
  if (change === 'skip') {
    skipped.add(binId);
  } else {
    const mark = marks[binId] ?? { added: 0 };
    if (change === 'stowed') mark.added = (mark.added ?? 0) + 1;
    if (change === 'full') mark.full = true;
    marks[binId] = mark;
    saveMarks(floor);
  }
  render();
}

function undo() {
  const last = undoStack.pop();
  if (!last) return;
  if (last.skipped) {
    skipped.delete(last.binId);
  } else {
    const marks = (store.marks[last.floor] ??= {});
    if (last.before) marks[last.binId] = last.before;
    else delete marks[last.binId];
    saveMarks(last.floor);
  }
  render();
}

// ---------------------------------------------------------------------------
// Suggestion

function renderSuggestion(bin, total) {
  const card = el('article', 'stowmap-card');
  card.append(
    el('div', 'stowmap-count', `Uygun lokasyon: ${fmt(total)}`),
    el('div', 'stowmap-bin', bin.id),
    el('div', 'stowmap-parts', `Kat ${bin.floor} · Tower ${bin.tower} · Koridor ${bin.aisle} · Sıra ${bin.position} · Bin ${bin.shelf}`),
    el(
      'div',
      'stowmap-meta',
      (isUnlimited(bin)
        ? `Unique ASIN: ${bin.effectiveUnique}/sınırsız`
        : `Unique ASIN: ${bin.effectiveUnique}/${bin.max} · ${bin.free} farklı ASIN daha atılabilir`) +
        ` · ${bin.binType || 'Bin Type yok'} · ${bin.dropzone}${bin.canHoldHrv ? ' · HRV alabilir' : ''}`
    )
  );
  const mark = store.marks[bin.floor]?.[bin.id];
  if (mark?.added) card.append(el('div', 'stowmap-note', `Bu oturumda ${mark.added} stow kaydedildi`));
  const actions = el('div', 'stowmap-actions');
  actions.append(
    button('Stow yapıldı (+1)', 'btn-stowed', () => record(bin.id, 'stowed')),
    button('Dolu', 'btn-full', () => record(bin.id, 'full')),
    button('Atla', 'btn-skip', () => record(bin.id, 'skip'))
  );
  card.append(actions);
  return card;
}

function binTable(list, { first = 1, columns }) {
  const table = el('table', 'stowmap-next-table');
  const head = el('tr');
  for (const [label] of columns) head.append(el('th', null, label));
  table.appendChild(el('thead')).appendChild(head);
  const body = el('tbody');
  list.forEach((bin, index) => {
    const row = el('tr');
    for (const [label, value] of columns) {
      row.append(el('td', label === 'Lokasyon' ? 'bin-id' : null, String(value(bin, index + first))));
    }
    body.append(row);
  });
  table.append(body);
  const wrap = el('div', 'stowmap-next-wrap');
  wrap.append(table);
  return wrap;
}

/** "Aranan yer": one short line per floor / tower / dropzone the search covers. */
function renderAreas(criteria, scope, marks) {
  const { areas } = summarizeCategory(scope, marks);
  const box = el('details', 'stowmap-areas');
  box.open = areas.length <= 3;
  box.append(el('summary', null, `Aranan yer: ${selectionText(criteria)} · ${areas.length} bölge`));
  if (areas.length === 0) {
    box.append(el('div', 'hint', "Bu seçimde lokasyon yok. Gerekirse ilgili katın CSV'sini yükleyin."));
    return box;
  }
  const list = el('ul');
  for (const area of areas) {
    list.append(
      el(
        'li',
        null,
        criteria.category === 'locked'
          ? `${area.key} · Koridor ${area.aisles} · ${fmt(area.locked)} kilitli`
          : `${area.key} · Koridor ${area.aisles} · ${fmt(area.available)}/${fmt(area.total)} boş · doluluk ${fmtPercent(area.occupancy)}`
      )
    );
  }
  box.append(list);
  return box;
}

function render() {
  renderFloors();
  if (reportEl.open) renderReport();
  if (bins.length === 0) {
    resultEl.replaceChildren();
    return;
  }
  const criteria = readCriteria();
  const marks = allMarks();
  const scope = scopeBins(criteria);
  const children = [renderAreas(criteria, scope, marks)];

  if (criteria.category === 'locked') {
    const locked = [...scope].sort(walkingOrder);
    children.push(
      el('div', 'stowmap-next-title', `Kilitli lokasyonlar (${fmt(locked.length)}): buralara stow yapılamaz`),
      binTable(locked, {
        columns: [
          ['#', (b, i) => i],
          ['Lokasyon', (b) => b.id],
          ['Dropzone', (b) => b.dropzone],
          ['Dolu / Max', (b) => `${b.unique}/${maxText(b)}`],
        ],
      })
    );
  } else {
    const candidates = findCandidates(scope, marks, { skipEmpty: criteria.skipEmpty, skip: skipped });
    if (candidates.length === 0) {
      children.push(el('div', 'empty-state', 'Bu seçime uygun boş lokasyon kalmadı.'));
    } else {
      children.push(renderSuggestion(candidates[0], candidates.length));
      const next = candidates.slice(1);
      if (next.length > 0) {
        children.push(
          el('div', 'stowmap-next-title', `Sıradakiler (${fmt(next.length)})`),
          binTable(next, {
            first: 2,
            columns: [
              ['#', (b, i) => i],
              ['Lokasyon', (b) => b.id],
              ['Dolu / Max', (b) => `${b.effectiveUnique}/${maxText(b)}`],
              ['Bin Type', (b) => b.binType ?? ''],
            ],
          })
        );
      }
    }
  }
  if (undoStack.length > 0) children.push(button('Son işlemi geri al', 'btn-undo', undo));
  resultEl.replaceChildren(...children);
}

// ---------------------------------------------------------------------------
// Doluluk raporu: product types -> their pick towers -> aisles and A-E bins.

function occupancyClass(percent) {
  if (percent === null || percent === undefined) return '';
  if (percent >= 90) return 'occ-high';
  if (percent >= 70) return 'occ-mid';
  return 'occ-low';
}

/** One clickable line: name, a bar, the percentage and "x / y boş". */
function occupancyRow(name, g, onClick, note = null) {
  const row = el(onClick ? 'button' : 'div', `occ-row ${occupancyClass(g.occupancy)}`);
  if (onClick) {
    row.type = 'button';
    row.addEventListener('click', onClick);
  }
  const bar = el('span', 'occ-bar');
  const fill = el('span', 'occ-fill');
  fill.style.width = `${Math.min(100, g.occupancy ?? 0)}%`;
  bar.append(fill);
  row.append(
    el('span', 'occ-name', name),
    bar,
    el('span', 'occ-percent', fmtPercent(g.occupancy)),
    el('span', 'occ-free', note ?? `${fmt(g.available)} / ${fmt(g.total)} boş`),
    el('span', 'occ-go', onClick ? '›' : '')
  );
  return row;
}

function crumbs(parts) {
  const nav = el('div', 'occ-crumbs');
  parts.forEach(([label, onClick], i) => {
    if (i > 0) nav.append(' › ');
    nav.append(onClick ? button(label, 'link-button', onClick) : el('strong', null, label));
  });
  return nav;
}

function goReport(category, tower) {
  reportPath.category = category;
  reportPath.tower = tower;
  renderReport();
}

const tableRowsOf = (groups, name) =>
  groups.map((g) => [name(g), g.occupancy === null ? '' : `%${g.occupancy.toLocaleString('tr-TR')}`, g.available, g.total]);

function renderReport() {
  const marks = allMarks();
  const overview = summarizeCategories(bins, marks);
  const stowable = overview.filter((g) => g.key !== 'locked');
  const used = stowable.reduce((s, g) => s + g.used, 0);
  const capacity = stowable.reduce((s, g) => s + g.capacity, 0);
  const total = capacity > 0 ? Math.round((used / capacity) * 1000) / 10 : null;
  reportSummaryEl.textContent = `Doluluk raporu · depo geneli ${fmtPercent(total)}`;

  const { category, tower } = reportPath;
  const children = [];

  if (!category) {
    children.push(crumbs([['Tüm türler']]), el('div', 'hint', 'Bir türe tıklayın: pick tower bazında doluluk açılır.'));
    const listed = overview.filter((g) => g.total > 0);
    for (const g of listed) {
      if (g.key === 'locked') children.push(occupancyRow(g.label, { occupancy: null }, null, `${fmt(g.locked)} kilitli lokasyon`));
      else children.push(occupancyRow(g.key === 'other' ? 'Diğer' : g.label, g, () => goReport(g.key, null)));
    }
    reportTable = {
      title: 'Ürün türlerine göre doluluk',
      head: ['Ürün türü', 'Doluluk', 'Boş yeri olan', 'Toplam'],
      rows: tableRowsOf(listed.filter((g) => g.key !== 'locked'), (g) => g.label),
    };
  } else {
    const name = category === 'other' ? 'Diğer' : categoryLabel(category);
    const ofType = category === 'other' ? bins.filter((b) => isStowablePosition(b) && binCategory(b) === 'other') : binsOfCategory(bins, category);
    const towers = summarizeTowers(ofType, marks);
    const typeTotal = summarizeCategory(ofType, marks).total;

    if (!tower) {
      children.push(
        crumbs([['Tüm türler', () => goReport(null, null)], [name]]),
        el('div', 'occ-headline', `${name} genel doluluk ${fmtPercent(typeTotal.occupancy)} · ${fmt(typeTotal.available)} / ${fmt(typeTotal.total)} lokasyonda boş yer`)
      );
      for (const t of towers) {
        children.push(occupancyRow(`Kat ${t.floor} · Pick Tower ${t.tower}`, t, () => goReport(category, t.key)));
      }
      reportTable = {
        title: `${name} · pick tower bazında doluluk`,
        head: ['Kat · Pick Tower', 'Doluluk', 'Boş yeri olan', 'Toplam'],
        rows: tableRowsOf(towers, (t) => `Kat ${t.floor} · Tower ${t.tower}`),
      };
    } else {
      const [floor, towerLetter] = tower.split('|');
      const towerBins = ofType.filter((b) => b.floor === floor && b.tower === towerLetter);
      const detail = summarizeCategory(towerBins, marks);
      const place = `Kat ${floor} · Pick Tower ${towerLetter}`;
      children.push(
        crumbs([['Tüm türler', () => goReport(null, null)], [name, () => goReport(category, null)], [place]]),
        el('div', 'occ-headline', `${name} · ${place}: doluluk ${fmtPercent(detail.total.occupancy)} · ${fmt(detail.total.available)} / ${fmt(detail.total.total)} lokasyonda boş yer`),
        button('Burada boş lokasyon ara', 'small-button occ-search', () => {
          categorySelect.value = category === 'other' ? '' : category;
          fillOptions();
          floorSelect.value = floor;
          fillOptions();
          towerSelect.value = towerLetter;
          dropzoneSelect.value = '';
          fillOptions();
          saveCriteria();
          render();
          resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        })
      );

      // Bin letters across the whole tower, then one line per aisle with its A-E bins.
      const shelfLine = el('div', 'occ-shelves');
      for (const g of detail.byShelf) {
        const chip = el('span', `occ-chip ${occupancyClass(g.occupancy)}`, `${g.key} binleri ${fmtPercent(g.occupancy)}`);
        chip.title = `${fmt(g.available)} / ${fmt(g.total)} lokasyonda boş yer`;
        shelfLine.append(chip);
      }
      children.push(shelfLine);

      const table = el('table', 'stowmap-detail-table occ-table');
      const head = el('tr');
      for (const label of ['Koridor', 'Doluluk', 'Boş', ...detail.shelves]) head.append(el('th', null, label));
      table.appendChild(el('thead')).appendChild(head);
      const body = el('tbody');
      const aisleRows = [];
      for (const aisle of detail.byAisle) {
        const cells = detail.grid.find((r) => r.key === aisle.key)?.cells ?? {};
        const tr = el('tr');
        tr.append(
          el('td', null, aisle.key.replace(/^P-\d+-[A-Z]/, '')),
          el('td', occupancyClass(aisle.occupancy), fmtPercent(aisle.occupancy)),
          el('td', null, `${fmt(aisle.available)}/${fmt(aisle.total)}`)
        );
        for (const shelf of detail.shelves) {
          const g = cells[shelf];
          const td = el('td', g ? occupancyClass(g.occupancy) : null, g ? fmtPercent(g.occupancy) : '');
          if (g) td.title = `${aisle.key} ${shelf} binleri: ${fmt(g.available)} / ${fmt(g.total)} lokasyonda boş yer`;
          tr.append(td);
        }
        body.append(tr);
        aisleRows.push([
          aisle.key,
          fmtPercent(aisle.occupancy),
          `${aisle.available}/${aisle.total}`,
          ...detail.shelves.map((s) => (cells[s] ? fmtPercent(cells[s].occupancy) : '')),
        ]);
      }
      table.append(body);
      const wrap = el('div', 'stowmap-grid-wrap');
      wrap.append(table);
      children.push(wrap);
      reportTable = {
        title: `${name} · ${place} · koridor ve bin doluluğu`,
        head: ['Koridor', 'Doluluk', 'Boş / Toplam', ...detail.shelves],
        rows: [
          ['Tümü', fmtPercent(detail.total.occupancy), `${detail.total.available}/${detail.total.total}`, ...detail.shelves.map((s) => fmtPercent(detail.byShelf.find((g) => g.key === s)?.occupancy))],
          ...aisleRows,
        ],
      };
    }
  }
  reportBodyEl.replaceChildren(...children);
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadReportCsv() {
  if (!reportTable) return;
  const lines = [reportTable.title, reportTable.head, ...reportTable.rows].map((row) =>
    (Array.isArray(row) ? row : [row]).map(csvCell).join(';')
  );
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const link = document.createElement('a');
  link.href = url;
  link.download = `StowMap-doluluk-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printReport() {
  if (!reportTable) return;
  const win = window.open('', '_blank');
  if (!win) return;
  const doc = win.document;
  doc.title = 'StowMap doluluk raporu';
  const style = doc.createElement('style');
  style.textContent =
    'body{font:12px Arial,sans-serif;margin:16px}h1{font-size:15px}' +
    'table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:2px 6px;text-align:right}' +
    'th:first-child,td:first-child{text-align:left}th{background:#f0f0f0}';
  doc.head.append(style);
  const h1 = doc.createElement('h1');
  h1.textContent = `${reportTable.title} · ${new Date().toLocaleString('tr-TR')}`;
  const table = doc.createElement('table');
  for (const [i, row] of [reportTable.head, ...reportTable.rows].entries()) {
    const tr = doc.createElement('tr');
    for (const value of row) {
      const cell = doc.createElement(i === 0 ? 'th' : 'td');
      cell.textContent = String(value ?? '');
      tr.append(cell);
    }
    table.append(tr);
  }
  doc.body.append(h1, table);
  win.focus();
  win.print();
}

// ---------------------------------------------------------------------------
// Import and events

async function importFiles(files) {
  const messages = [];
  const updates = {};
  for (const file of files) {
    const parsed = parseStowMapCsv(await file.text());
    if (parsed.error) {
      messages.push(`${file.name}: ${parsed.error}`);
      continue;
    }
    for (const [floor, floorBins] of Object.entries(parsed.floors)) {
      const importedAt = Date.now();
      updates[floorKey(floor)] = { fileName: file.name, importedAt, bins: floorBins };
      // New data from StowMap is the truth again: drop this floor's records.
      updates[marksKey(floor)] = {};
      delete store.bins[floor];
      delete store.marks[floor];
      floorsMeta[floor] = { fileName: file.name, importedAt, count: floorBins.length };
      messages.push(`${file.name}: Kat ${floor}, ${fmt(floorBins.length)} lokasyon`);
    }
    if (parsed.skipped > 0) messages.push(`${file.name}: ${parsed.skipped} satır okunamadı, atlandı`);
  }
  updates[FLOORS_KEY] = floorsMeta;
  await chrome.storage.local.set(updates);
  undoStack.length = 0;
  skipped.clear();
  await loadAll();
  fillOptions();
  render();
  resultEl.prepend(el('div', 'stowmap-import-note', messages.join(' · ')));
}

fileInput.addEventListener('change', async () => {
  const files = [...fileInput.files];
  fileInput.value = '';
  if (files.length === 0) return;
  resultEl.replaceChildren(el('div', null, 'Yükleniyor...'));
  try {
    await importFiles(files);
  } catch (error) {
    resultEl.replaceChildren(el('div', 'empty-state', `Yüklenemedi: ${error?.message ?? error}`));
  }
});

for (const select of [categorySelect, floorSelect, towerSelect, dropzoneSelect]) {
  select.addEventListener('change', () => {
    fillOptions();
    saveCriteria();
    render();
  });
}
for (const input of [aislesInput, positionsInput, hrvInput, skipEmptyInput]) {
  input.addEventListener(input.type === 'text' ? 'input' : 'change', () => {
    saveCriteria();
    render();
  });
}
shelvesEl.addEventListener('change', () => {
  saveCriteria();
  render();
});

reportEl.addEventListener('toggle', () => {
  if (reportEl.open) renderReport();
});
reportCsvButton.addEventListener('click', downloadReportCsv);
reportPrintButton.addEventListener('click', printReport);

async function init() {
  const data = await chrome.storage.local.get([FLOORS_KEY, CRITERIA_KEY]);
  floorsMeta = data[FLOORS_KEY] ?? {};
  savedCriteria = data[CRITERIA_KEY] ?? {};
  aislesInput.value = savedCriteria.aisles ?? '';
  positionsInput.value = savedCriteria.positions ?? '';
  hrvInput.checked = Boolean(savedCriteria.hrvOnly);
  skipEmptyInput.checked = Boolean(savedCriteria.skipEmpty);
  categorySelect.replaceChildren(
    new Option('Hepsi', ''),
    ...STOW_CATEGORIES.map((c) => new Option(c.label, c.id))
  );
  await loadAll();
  // Restore the last choice step by step: each list depends on the one before.
  const restore = [
    [categorySelect, savedCriteria.category],
    [floorSelect, savedCriteria.floor],
    [towerSelect, savedCriteria.tower],
    [dropzoneSelect, savedCriteria.dropzone],
  ];
  for (const [select, value] of restore) {
    fillOptions();
    if (value && [...select.options].some((o) => o.value === value)) select.value = value;
  }
  fillOptions();
  render();
}

/** Bins + records of every loaded floor, for the Excel list. */
async function floorData() {
  await loadAll();
  return { bins, marks: allMarks() };
}

initStowMapExport({ readCriteria, floorData });
init();
