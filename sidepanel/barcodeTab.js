import { createBarcodeElement } from './barcodeDom.js';

const form = document.getElementById('barcode-form');
const input = document.getElementById('barcode-input');
const output = document.getElementById('barcode-output');
const fixedInput = document.getElementById('barcode-fixed-input');
const fixedOutput = document.getElementById('barcode-fixed-output');
const fixedSide = document.getElementById('barcode-side-fixed');
const mainTitle = document.querySelector('#barcode-side-main .barcode-side-title');
const sides = document.getElementById('barcode-sides');
const splitInput = document.getElementById('barcode-split-input');
const columnInputs = [...document.querySelectorAll('input[name="barcode-columns"]')];

const STORAGE_KEY = 'barcodeTabInput';
// "İkiye böl": the fixed side's barcodes (frequently used ones), kept.
const FIXED_STORAGE_KEY = 'barcodeTabFixedInput';
// { columns: 1|2|3, split: boolean }
const LAYOUT_STORAGE_KEY = 'barcodeTabLayout';

function parseLines(value) {
  const seen = new Set();
  return value
    .split(/[\r\n,;]+/)
    .map((line) => line.trim())
    .filter((line) => line && !seen.has(line) && seen.add(line));
}

function render() {
  output.replaceChildren(...parseLines(input.value).map(createBarcodeElement));
}

function renderFixed() {
  fixedOutput.replaceChildren(...parseLines(fixedInput.value).map(createBarcodeElement));
}

function saveAndRender() {
  chrome.storage.local.set({ [STORAGE_KEY]: input.value });
  render();
}

function saveAndRenderFixed() {
  chrome.storage.local.set({ [FIXED_STORAGE_KEY]: fixedInput.value });
  renderFixed();
}

function selectedColumns() {
  return Number(columnInputs.find((box) => box.checked)?.value ?? 1);
}

function applyLayout() {
  const columns = selectedColumns();
  const split = splitInput.checked;
  sides.classList.toggle('is-split', split);
  fixedSide.hidden = !split;
  mainTitle.hidden = !split;
  for (const grid of [output, fixedOutput]) {
    grid.classList.remove('cols-1', 'cols-2', 'cols-3');
    grid.classList.add(`cols-${columns}`);
  }
  sizeSplit();
}

// Split: the two sides fill the panel down to the footer and each gets its
// own scroll bar, so scrolling one side never moves the other.
const SPLIT_BOTTOM_GAP_PX = 8;
function sizeSplit() {
  if (!sides.classList.contains('is-split') || sides.offsetParent === null) {
    sides.style.height = '';
    return;
  }
  const footer = document.getElementById('app-footer');
  const footerHeight = footer ? footer.offsetHeight : 0;
  const top = sides.getBoundingClientRect().top;
  const height = Math.max(200, window.innerHeight - top - footerHeight - SPLIT_BOTTOM_GAP_PX);
  sides.style.height = `${height}px`;
}

window.addEventListener('resize', sizeSplit);
// The tab or sub-tab was just shown (its size was 0 while hidden).
document.addEventListener('click', (event) => {
  if (event.target.closest?.('.tab, .subtab')) requestAnimationFrame(sizeSplit);
});
// The page above the sides grew or shrank (e.g. textarea resized).
new ResizeObserver(() => sizeSplit()).observe(document.getElementById('barcode-layout-bar'));

function saveLayout() {
  chrome.storage.local.set({ [LAYOUT_STORAGE_KEY]: { columns: selectedColumns(), split: splitInput.checked } });
  applyLayout();
}

for (const box of columnInputs) box.addEventListener('change', saveLayout);
splitInput.addEventListener('change', saveLayout);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  saveAndRender();
});

// Barcodes appear as soon as something is pasted (or typed); the button
// still works for an explicit refresh.
const AUTO_RENDER_DELAY_MS = 300;
function autoRender(textarea, renderFn) {
  let timeoutId = null;
  textarea.addEventListener('input', () => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(renderFn, AUTO_RENDER_DELAY_MS);
  });
}
autoRender(input, saveAndRender);
autoRender(fixedInput, saveAndRenderFixed);

chrome.storage.local.get([STORAGE_KEY, FIXED_STORAGE_KEY, LAYOUT_STORAGE_KEY]).then((data) => {
  input.value = data[STORAGE_KEY] ?? '';
  fixedInput.value = data[FIXED_STORAGE_KEY] ?? '';
  const layout = data[LAYOUT_STORAGE_KEY] ?? {};
  const columns = [1, 2, 3].includes(layout.columns) ? layout.columns : 1;
  for (const box of columnInputs) box.checked = Number(box.value) === columns;
  splitInput.checked = layout.split === true;
  applyLayout();
  if (input.value) render();
  if (fixedInput.value) renderFixed();
});
