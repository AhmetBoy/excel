// One product of a bin / tote: image, scannable barcode and a text line.
// Shared by Lokasyon tab and the associate lookup.
import { createBarcodeElement } from './barcodeDom.js';

const KIND_LABELS = { lpn: 'LPN', fnsku: 'X', asin: 'B' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * @param {{ code: string, kind: string, quantity: number, asin: string|null, title: string|null }} item -
 *   from shared/locationBarcodes.js productBarcodes()
 * @param {{ imageUrl?: string|null, highValue?: boolean|null }} [product]
 * @param {{ badges?: string[], codeElement?: (code: string) => HTMLElement }} [options] -
 *   badges: orange labels before the text; codeElement: how the code is drawn
 */
export function productBarcodeRow(item, product, { badges = [], codeElement = createBarcodeElement } = {}) {
  const row = el('div', 'locbar-product');
  const media = el('div', 'locbar-product-image');
  if (product?.imageUrl) {
    const img = document.createElement('img');
    img.src = product.imageUrl;
    img.alt = item.title ?? item.asin ?? '';
    img.loading = 'lazy';
    img.addEventListener('error', () => media.replaceChildren(el('span', 'image-missing', '—')));
    media.append(img);
  } else {
    media.append(el('span', 'image-missing', '—'));
  }
  const body = el('div', 'locbar-product-body');
  const meta = el('div', 'locbar-product-meta');
  if (product?.highValue === true) meta.append(el('span', 'badge-hrv', 'HRV'), ' ');
  for (const badge of badges) meta.append(el('span', 'badge-pending', badge), ' ');
  meta.append(`${KIND_LABELS[item.kind]} · ${item.quantity} adet${item.title ? ` · ${item.title}` : ''}`);
  body.append(codeElement(item.code), meta);
  row.append(media, body);
  return row;
}
