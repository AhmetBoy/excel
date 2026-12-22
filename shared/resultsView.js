import { displayOrMissing } from './normalize.js';

export const COLUMNS = [
  // Image URL comes with the FC Research product lookup that HRV already
  // makes, so showing it costs no extra request. Hidden by the checkbox.
  { key: 'image', label: 'Görsel', toggle: 'images', placeFirst: true },
  { key: 'dropZone', label: 'DropZone' },
  { key: 'consumer', label: 'Consumer' },
  { key: 'disposition', label: 'Disposition' },
  // "Sellable'a çek" button (tote scans only); filled by the panel.
  { key: 'sellableAction', label: 'İşlem', toteOnly: true },
  { key: 'binDescription', label: 'Bin Description' },
  { key: 'hrv', label: 'HRV' },
  { key: 'prep', label: 'Prep', productOnly: true },
  { key: 'container', label: 'Container' },
  { key: 'asin', label: 'ASIN' },
  { key: 'fnSku', label: 'FNSku' },
  { key: 'lpn', label: 'LPN' },
  { key: 'title', label: 'Title' },
  // amazon.com.tr price, filled by the panel after the lookup when the
  // "Amazon fiyatı" box is ticked; hidden otherwise.
  { key: 'amazonPrice', label: 'Amazon Fiyat', toggle: 'amazonPrice' },
  { key: 'quantity', label: 'Quantity' },
  { key: 'owner', label: 'Owner' },
  { key: 'expirationDate', label: 'Expiration Date' },
  { key: 'dataStatus', label: 'Veri Durumu' },
];

const SOURCE_STATUS_LABELS = {
  pending: 'Bekliyor',
  ok: 'Başarılı',
  not_found: 'Veri bulunamadı',
  no_data: 'Veri bulunamadı',
  skipped_no_asin: 'ASIN yok, atlandı',
  partial_failure: 'Kısmen başarısız',
  no_datelot_screen: 'Datelot bilgisi gösterilmedi',
  no_datelot_items: 'SKT takipli ürün yok',
  no_qt_tab: 'QT sekmesi açık değil',
  content_script_unreachable: 'QT sekmesine ulaşılamadı',
  auth_required: 'Oturum gerekli',
  request_failed: 'İstek başarısız',
  network_error: 'İstek başarısız',
  error: 'İstek başarısız',
  unexpected_response: 'Beklenmeyen yanıt (oturum açık mı?)',
  graphql_error: 'Atlas hata döndürdü',
  config_missing: 'Atlas sorgu hash değeri tanımlı değil',
};

/**
 * @param {string} status
 * @returns {string}
 */
export function describeSourceStatus(status) {
  return SOURCE_STATUS_LABELS[status] ?? status ?? 'Bilinmiyor';
}

const ROW_PANDASH_WARNINGS = {
  multiple_matches: 'Pandash: Birden fazla kayıt',
  unfound: 'Pandash: Not in catalog',
  not_in_response: 'Pandash: Bulunamadı',
};

const ROW_QT_WARNINGS = {
  ambiguous: 'QT: Eşleşme doğrulanamadı',
  no_fcsku: 'QT: FCSku yok',
  no_qt_data: 'QT: Veri yok',
  qt_only_unmatched: 'QT: Envanterle eşleşmedi',
};

/**
 * Builds the "Veri Durumu" text for a single result row from its
 * per-source match statuses, without claiming certainty where there is
 * none (e.g. an ambiguous QT match is reported as such, not merged).
 * @param {object} row
 * @returns {string}
 */
export function describeDataStatus(row) {
  const warnings = [
    ROW_PANDASH_WARNINGS[row.pandashStatus],
    ROW_QT_WARNINGS[row.qtMatchStatus],
  ].filter(Boolean);

  return warnings.length > 0 ? warnings.join(', ') : 'Tam';
}

/**
 * HRV column text: "HRV" when FC Research marks the product High Value,
 * "-" when it says no, "?" when the field couldn't be read.
 * @param {object} row
 * @returns {string}
 */
export function describeHrv(row) {
  if (row.highValue === true) return 'HRV';
  if (row.highValue === false) return '-';
  return row.asin ? '?' : '-';
}

/**
 * Prep column text: the instruction as written in Prep Instructions Manager,
 * "-" when none is set, "?" when the page couldn't be read.
 * @param {object} row
 * @returns {string}
 */
export function describePrep(row) {
  if (row.prep) return row.prep;
  if (row.prep === '') return '-';
  return row.asin ? '?' : '-';
}

/**
 * Columns shown for a kind of scan: Prep is only fetched for a product scan.
 * @param {{key: string, label: string, productOnly?: boolean}[]} columns
 * @param {string} kind - 'container' | 'location' | 'product'
 */
/**
 * @param {{ showImages?: boolean, showAmazonPrice?: boolean }} [options] -
 *   showImages false drops the Görsel column; showAmazonPrice true adds
 *   the Amazon Fiyat column
 */
export function columnsForKind(columns, kind, { showImages = true, showAmazonPrice = false } = {}) {
  return columns.filter(
    (column) =>
      (kind === 'product' || !column.productOnly) &&
      (kind === 'container' || !column.toteOnly) &&
      (showImages || column.toggle !== 'images') &&
      (showAmazonPrice || column.toggle !== 'amazonPrice')
  );
}

/** True when any product of the result is High Value. */
export function hasHighValue(rows) {
  return (rows ?? []).some((row) => row.highValue === true);
}

const CELL_RENDERERS = {
  dataStatus: describeDataStatus,
  hrv: describeHrv,
  prep: describePrep,
};

// Columns whose cells are pictures or buttons: nothing to copy.
const NOT_COPYABLE = new Set(['image', 'sellableAction']);

/** True when a click on the column's header can copy its values. */
export function isCopyableColumn(key) {
  return !NOT_COPYABLE.has(key);
}

const EMPTY_COPY_VALUES = new Set(['', '-', '—', '?']);

/**
 * The values of one column, one per row in row order, as the table shows
 * them; empty, "-" and "?" cells are left out.
 * @param {object[]} rows
 * @param {string} key
 * @param {(row: object) => string|null} [textOf] - text for a column the
 *   panel draws itself (e.g. Amazon Fiyat)
 * @returns {string[]}
 */
export function columnValues(rows, key, textOf = null) {
  if (!isCopyableColumn(key)) return [];
  const renderCell = CELL_RENDERERS[key];
  return (rows ?? [])
    .map((row) => {
      if (textOf) return textOf(row);
      return renderCell ? renderCell(row) : displayOrMissing(row[key]);
    })
    .map((text) => String(text ?? '').trim())
    .filter((text) => !EMPTY_COPY_VALUES.has(text));
}

/**
 * Suppresses repeated DropZone display for rows sharing the same FNSku
 * (e.g. two inventory lines/lots of the same product in one tote), so the
 * same DropZone value doesn't visually repeat on every duplicate row.
 * This only affects what's rendered - the underlying row objects (and
 * their real dropZone data) are untouched, preserving each source record
 * per spec section 3 ("kayıtları gelişigüzel birleştirme" - don't merge
 * records arbitrarily, this is presentation only).
 * @param {object[]} rows
 * @returns {object[]}
 */
export function dedupeDropZoneDisplay(rows) {
  const seenFnSku = new Set();
  return rows.map((row) => {
    if (!row.fnSku) return row;
    if (seenFnSku.has(row.fnSku)) {
      return { ...row, dropZone: null, dropZoneHidden: true };
    }
    seenFnSku.add(row.fnSku);
    return row;
  });
}

/**
 * Rearranges COLUMNS according to a user-chosen key order (persisted
 * separately, e.g. in chrome.storage.local). Any key in storedKeyOrder
 * that no longer exists in COLUMNS is ignored, and any COLUMNS entry not
 * present in storedKeyOrder (e.g. a column added after the order was
 * saved) is appended at the end in its default position - so a stale or
 * partial saved order never hides a column.
 * @param {string[]|null|undefined} storedKeyOrder
 * @returns {{key: string, label: string}[]}
 */
export function reorderColumns(storedKeyOrder) {
  if (!Array.isArray(storedKeyOrder) || storedKeyOrder.length === 0) return COLUMNS;

  const byKey = new Map(COLUMNS.map((column) => [column.key, column]));
  const ordered = storedKeyOrder.map((key) => byKey.get(key)).filter(Boolean);
  const orderedKeys = new Set(ordered.map((column) => column.key));

  const remaining = COLUMNS.filter((column) => !orderedKeys.has(column.key));

  // Columns missing from the saved order go to the end, except a thumbnail
  // column (Görsel, added later), which belongs in front.
  const front = remaining.filter((column) => column.placeFirst);
  const back = remaining.filter((column) => !column.placeFirst);
  return [...front, ...ordered, ...back];
}

const FILTERABLE_FIELDS = ['asin', 'fnSku', 'fcSku', 'owner', 'dropZone', 'binDescription', 'expirationDate'];

/**
 * Filters rows by a free-text query matched against ASIN, SKU, Owner,
 * DropZone, and Expiration Date fields (case-insensitive substring match).
 * @param {object[]} rows
 * @param {string} query
 * @returns {object[]}
 */
export function filterRows(rows, query) {
  const normalizedQuery = (query ?? '').trim().toLowerCase();
  if (normalizedQuery.length === 0) return rows;

  return rows.filter((row) =>
    FILTERABLE_FIELDS.some((field) =>
      (row[field] ?? '').toString().toLowerCase().includes(normalizedQuery)
    )
  );
}

/**
 * Renders rows into a <tbody> element, using `columns` for cell order so
 * the body always matches whatever order the header is currently showing
 * (see reorderColumns). Pure DOM mutation - kept separate from
 * filterRows/describeDataStatus so the latter stay unit-testable without
 * a browser-specific DOM dependency beyond what jsdom provides.
 * @param {HTMLTableSectionElement} tbody
 * @param {object[]} rows
 * @param {{key: string, label: string}[]} [columns]
 * @param {(row: object, columnKey: string) => string|null} [getCellClass]
 *   optional extra CSS class per cell (e.g. to highlight a value that
 *   triggered a stow-readiness rule)
 */
function imageCell(row) {
  if (!row.imageUrl) {
    const none = document.createElement('span');
    none.className = 'image-missing';
    none.textContent = '—';
    return none;
  }
  const img = document.createElement('img');
  img.src = row.imageUrl;
  img.alt = row.title ?? row.asin ?? '';
  img.loading = 'lazy';
  img.addEventListener('error', () => {
    const none = document.createElement('span');
    none.className = 'image-missing';
    none.textContent = '—';
    img.replaceWith(none);
  });
  return img;
}

/**
 * @param {(row: object, key: string) => Node|null} [getCellNode] - content
 *   for a cell the panel builds itself (e.g. a button); null leaves it empty
 */
export function renderRows(tbody, rows, columns = COLUMNS, getCellClass = null, getCellNode = null) {
  tbody.replaceChildren();

  if (rows.length === 0) {
    const emptyRow = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = columns.length;
    cell.textContent = 'Sonuç bulunamadı.';
    cell.className = 'empty-state';
    emptyRow.appendChild(cell);
    tbody.appendChild(emptyRow);
    return;
  }

  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const column of columns) {
      const td = document.createElement('td');
      if (column.key === 'image') {
        td.appendChild(imageCell(row));
      } else if (column.key === 'sellableAction' || column.key === 'amazonPrice') {
        const node = getCellNode?.(row, column.key);
        if (node) td.appendChild(node);
      } else {
        const renderCell = CELL_RENDERERS[column.key];
        td.textContent = renderCell ? renderCell(row) : displayOrMissing(row[column.key]);
      }
      const cellClass = getCellClass?.(row, column.key);
      if (cellClass) td.className = cellClass;
      if (column.key === 'image') td.classList.add('cell-image');
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}
