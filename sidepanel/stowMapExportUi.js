import {
  DEFAULT_SORT,
  SORT_ORDERS,
  buildExportRows,
  describeSection,
  exportFileName,
  selectSectionBins,
} from '../shared/stowMapExport.js';
import { buildXlsx } from '../shared/xlsxWriter.js';

// chrome.storage.local:
//   stowMap:exports     -> [{ id, name, sections, savedAt }]
//   stowMap:exportDraft -> { name, sections, editingId } (the list being built)
const DRAFT_KEY = 'stowMap:exportDraft';
// More header lines than this and freezing them would fill the screen.

const sortSelect = document.getElementById('stowmap-export-sort');
const availableInput = document.getElementById('stowmap-export-available');
const addButton = document.getElementById('stowmap-export-add');
const sectionsEl = document.getElementById('stowmap-export-sections');
const downloadButton = document.getElementById('stowmap-export-download');
const clearButton = document.getElementById('stowmap-export-clear');
const statusEl = document.getElementById('stowmap-export-status');

let draft = { sections: [] };
let readCriteria;
let floorData;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, title, onClick) {
  const b = el('button', null, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function setStatus(text) {
  statusEl.textContent = text;
}

function saveDraft() {
  chrome.storage.local.set({ [DRAFT_KEY]: draft });
}

function moveSection(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= draft.sections.length) return;
  const [section] = draft.sections.splice(index, 1);
  draft.sections.splice(target, 0, section);
  saveDraft();
  renderSections();
}

function renderSections() {
  if (draft.sections.length === 0) {
    sectionsEl.replaceChildren(el('li', 'export-sub', 'Henüz bölüm yok.'));
    return;
  }
  sectionsEl.replaceChildren(
    ...draft.sections.map((section, index) => {
      const row = el('li', 'export-row');
      const text = el('div', 'export-text');
      text.append(el('strong', null, `Bölüm ${index + 1}`), el('div', 'export-sub', describeSection(section)));
      row.append(
        text,
        button('↑', 'Yukarı taşı', () => moveSection(index, -1)),
        button('↓', 'Aşağı taşı', () => moveSection(index, 1)),
        button('✕', 'Bölümü çıkar', () => {
          draft.sections.splice(index, 1);
          saveDraft();
          renderSections();
        })
      );
      return row;
    })
  );
}

function addSection() {
  const c = readCriteria();
  // An empty floor means every loaded floor.
  draft.sections.push({
    category: c.category || undefined,
    floor: c.floor || '*',
    tower: c.tower,
    aisles: c.aisles,
    positions: c.positions,
    shelves: [...c.shelves].sort(),
    dropzone: c.dropzone,
    hrvOnly: c.hrvOnly,
    skipEmpty: c.skipEmpty,
    onlyAvailable: availableInput.checked,
    sort: sortSelect.value || DEFAULT_SORT,
  });
  saveDraft();
  renderSections();
  setStatus(`${draft.sections.length} bölüm hazır. "Excel indir" ile hepsini indirebilirsiniz.`);
}

async function download() {
  if (draft.sections.length === 0) {
    setStatus('Önce "+ Seçimi ekle" ile en az bir seçim ekleyin.');
    return;
  }
  const name = 'StowMap listesi';
  setStatus('Excel hazırlanıyor...');
  try {
    const data = await floorData();
    const parts = draft.sections.map((section) => ({
      section,
      bins: selectSectionBins(data.bins, data.marks, section),
    }));
    const now = new Date();
    const sheet = buildExportRows(name, parts, now);
    const bytes = buildXlsx({ sheetName: name, ...sheet });
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportFileName(name, now);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const total = parts.reduce((sum, p) => sum + p.bins.length, 0);
    setStatus(`İndirildi: ${parts.length} bölüm, ${total.toLocaleString('tr-TR')} lokasyon.`);
  } catch (error) {
    setStatus(`İndirilemedi: ${error?.message ?? error}`);
  }
}

/**
 * @param {{ readCriteria: () => object,
 *   floorData: (floor: string) => Promise<{ bins: object[], marks: object } | null> }} deps
 */
export async function initStowMapExport(deps) {
  ({ readCriteria, floorData } = deps);
  sortSelect.replaceChildren(
    ...Object.entries(SORT_ORDERS).map(([value, order]) => new Option(order.label, value))
  );

  const data = await chrome.storage.local.get(DRAFT_KEY);
  draft = { sections: data[DRAFT_KEY]?.sections ?? [] };

  addButton.addEventListener('click', addSection);
  downloadButton.addEventListener('click', download);
  clearButton.addEventListener('click', () => {
    draft = { sections: [] };
    saveDraft();
    renderSections();
    setStatus('');
  });

  renderSections();
}
