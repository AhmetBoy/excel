// "Pending özeti" above the bins: units per person and per tool. Ticking a
// name keeps only the products it explains; nothing is asked again.
import { matchesSelection, summarizeBy } from '../shared/pendingReport.js';

const GROUPS = [
  { field: 'person', title: 'Kişi' },
  { field: 'tool', title: 'Tool' },
];

const OPEN_KEY = 'pendingReportOpen'; // localStorage, per viewer

function readOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function saveOpen(open) {
  try {
    localStorage.setItem(OPEN_KEY, open ? '1' : '0');
  } catch {
    // kept for this list only
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {{ onChange: () => void }} options - called when a tick changes
 * @returns {{ element: HTMLElement, selection: object, isFiltering: () => boolean,
 *   render: (rows: object[], waiting: number) => void }}
 */
export function createPendingReport({ onChange }) {
  const selection = { person: new Set(), tool: new Set() };
  const isFiltering = () => selection.person.size > 0 || selection.tool.size > 0;

  // Opens and closes; closed it still shows the totals in its title line.
  const element = el('details', 'pending-report');
  element.hidden = true;
  element.open = readOpen();
  element.addEventListener('toggle', () => saveOpen(element.open));
  const total = el('span', 'pending-report-total');
  const clear = el('button', 'small-button', 'Seçimi temizle');
  clear.type = 'button';
  clear.addEventListener('click', () => {
    selection.person.clear();
    selection.tool.clear();
    onChange();
  });
  const head = el('summary', 'pending-report-head');
  head.append(el('strong', null, 'Pending özeti'), ' · ', total);
  element.append(head, clear);

  const lists = GROUPS.map(({ field, title }) => {
    const list = el('div', 'pending-report-list');
    element.append(el('div', 'pending-title', title), list);
    // Lines are kept while answers arrive, so a click is never lost.
    return { field, list, lines: new Map() };
  });

  function lineOf({ field, lines }, value) {
    if (!lines.has(value)) {
      const label = el('label', 'checkbox-label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => {
        if (box.checked) selection[field].add(value);
        else selection[field].delete(value);
        onChange();
      });
      const text = el('span');
      label.append(box, ' ', text);
      lines.set(value, { label, box, text });
    }
    return lines.get(value);
  }

  function render(rows, waiting) {
    element.hidden = rows.length === 0 && waiting === 0;
    clear.hidden = !isFiltering();
    const matching = rows.filter((row) => matchesSelection(row, selection));
    const units = matching.reduce((sum, row) => sum + row.units, 0);
    const products = new Set(matching.map((row) => `${row.bin}|${row.code}`)).size;
    total.textContent =
      `${isFiltering() ? 'Seçime uyan' : 'Listede'}: ${units} pending adet · ${products} ürün` +
      (waiting > 0 ? ` · ${waiting} ürünün geçmişi bakılıyor…` : '');

    for (const group of lists) {
      const labels = summarizeBy(rows, group.field, selection).map((item) => {
        const line = lineOf(group, item.value);
        line.box.checked = selection[group.field].has(item.value);
        // Units nobody was found for are under the same name in both lists.
        const by = item.by.filter((other) => other.value !== item.value).map((other) => `${other.value}: ${other.units}`).join(', ');
        line.text.replaceChildren(
          el('strong', null, item.value),
          ` · ${item.units} adet · ${item.products} ürün${by ? ` (${by})` : ''}`
        );
        return line.label;
      });
      const shown = [...group.list.children];
      if (labels.length !== shown.length || labels.some((label, i) => label !== shown[i])) {
        group.list.replaceChildren(...labels);
      }
    }
  }

  return { element, selection, isFiltering, render };
}
