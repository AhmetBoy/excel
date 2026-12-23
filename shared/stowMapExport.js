// StowMap Excel lists: a saved list is an ordered set of "sections", each
// one a bin selection (floor, tower, aisles, positions, shelves...) with
// its own sort order. The list keeps only the layout; the bins are read
// from the latest imported CSV every time it is downloaded.

import {
  binsOfCategory,
  categoryLabel,
  effectiveUnique,
  inRanges,
  isStowablePosition,
  isUnlimited,
  parseAisleSpec,
} from './stowMap.js';
import { XLSX_STYLE, columnLetter } from './xlsxWriter.js';

export const SORT_ORDERS = {
  'aisle-position-shelf': { label: 'Koridor › Sıra › Bin', keys: ['aisle', 'position', 'shelf'] },
  'shelf-aisle-position': { label: 'Bin › Koridor › Sıra', keys: ['shelf', 'aisle', 'position'] },
  'aisle-shelf-position': { label: 'Koridor › Bin › Sıra', keys: ['aisle', 'shelf', 'position'] },
};
export const DEFAULT_SORT = 'aisle-position-shelf';

function compareBy(keys) {
  return (a, b) => {
    for (const key of keys) {
      const x = a[key];
      const y = b[key];
      const diff = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
      if (diff !== 0) return diff;
    }
    return 0;
  };
}

/**
 * Bins of one section, in the section's sort order.
 *
 * @param {object[]} bins - expanded bins of the section's floor
 * @param {Record<string, {added?: number, full?: boolean}>} marks
 * @param {{ tower?: string, aisles?: string, positions?: string, shelves?: string[],
 *   dropzone?: string, hrvOnly?: boolean, skipEmpty?: boolean, onlyAvailable?: boolean, sort?: string }} section
 * @returns {Array<object & { effectiveUnique: number, free: number }>}
 */
export function selectSectionBins(bins, marks, section) {
  const aisles = parseAisleSpec(section.aisles);
  const positions = parseAisleSpec(section.positions);
  const shelfSet = section.shelves?.length > 0 ? new Set(section.shelves) : null;
  // Floor and tower first: a product-type section spans every floor.
  const keys = ['floor', 'tower', ...(SORT_ORDERS[section.sort] ?? SORT_ORDERS[DEFAULT_SORT]).keys];
  const source = section.category ? binsOfCategory(bins, section.category) : bins;

  return source
    .filter(
      (bin) =>
        isStowablePosition(bin) &&
        (!section.floor || section.floor === '*' || bin.floor === section.floor) &&
        (!section.tower || bin.tower === section.tower) &&
        (!shelfSet || shelfSet.has(bin.shelf)) &&
        (!section.dropzone || bin.dropzone === section.dropzone) &&
        (!section.hrvOnly || bin.canHoldHrv) &&
        inRanges(aisles, bin.aisle) &&
        inRanges(positions, bin.position)
    )
    .map((bin) => {
      const used = effectiveUnique(bin, marks?.[bin.id]);
      return { ...bin, effectiveUnique: used, free: bin.locked ? 0 : bin.max - used };
    })
    .filter((bin) => !section.onlyAvailable || section.category === 'locked' || (!bin.locked && bin.free > 0))
    .filter((bin) => !section.skipEmpty || bin.effectiveUnique > 0)
    .sort(compareBy(keys));
}

/** Short Turkish description of a section, e.g. for the list and the "Bölüm" column. */
export function describeSection(section) {
  return [
    section.category ? categoryLabel(section.category) : null,
    section.floor && section.floor !== '*' ? `Kat ${section.floor}` : 'tüm katlar',
    section.tower ? `Tower ${section.tower}` : null,
    section.aisles?.trim() ? `Koridor ${section.aisles.trim()}` : null,
    section.positions?.trim() ? `Sıra ${section.positions.trim()}` : null,
    section.shelves?.length > 0 ? `Bin ${section.shelves.join(', ')}` : 'tüm binler',
    section.dropzone || null,
    section.hrvOnly ? 'HRV alabilen' : null,
    section.skipEmpty ? 'boş (0 ürün) olanlar hariç' : null,
    section.onlyAvailable ? 'boş yeri olanlar' : 'hepsi',
    (SORT_ORDERS[section.sort] ?? SORT_ORDERS[DEFAULT_SORT]).label,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const EXPORT_COLUMNS = [
  { label: 'Lokasyon', width: 16, value: (bin) => bin.id },
  { label: 'Kat', width: 5, value: (bin) => Number(bin.floor) },
  { label: 'Tower', width: 7, value: (bin) => bin.tower },
  { label: 'Bin', width: 5, value: (bin) => bin.shelf },
  { label: 'Bin Type', width: 18, value: (bin) => bin.binType },
  { label: 'Boş yer', width: 8, value: (bin) => (isUnlimited(bin) && !bin.locked && bin.free > 0 ? 'sınırsız' : bin.free) },
];

/** Blank rows left after each section's bins. */
export const SECTION_GAP_ROWS = 2;

/**
 * Sheet rows for buildXlsx(): title, one line per section describing it,
 * then each section in list order as its own block - the same "Bölüm n: ..."
 * title, a column header and its bins - followed by SECTION_GAP_ROWS blank
 * rows. `rowBreaks` puts a page break after every section but the last, so
 * each section prints on its own page(s).
 *
 * @param {string} name
 * @param {Array<{ section: object, bins: object[], missing?: boolean }>} parts
 * @param {Date} [now]
 * @returns {{ rows: object[][], rowBreaks: number[], columnWidths: number[] }}
 */
export function buildExportRows(name, parts, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const total = parts.reduce((sum, p) => sum + p.bins.length, 0);
  const sectionTitle = (part, i) =>
    `Bölüm ${i + 1}: ${describeSection(part.section)} · ${part.bins.length} lokasyon` +
    (part.missing ? ' · KAT YÜKLÜ DEĞİL' : '');

  // Title lines are merged across all columns and wrapped: left in column A
  // alone, long text spills to the right of the table and Excel prints those
  // empty columns on extra pages.
  const rows = [];
  const merges = [];
  const rowHeights = {};
  const lastColumn = columnLetter(EXPORT_COLUMNS.length - 1);
  const charsPerLine = Math.floor(EXPORT_COLUMNS.reduce((sum, c) => sum + c.width, 0) * 0.85);
  const pushTitle = (text, style) => {
    const r = rows.length;
    rows.push([{ v: text, s: style }]);
    merges.push(`A${r + 1}:${lastColumn}${r + 1}`);
    const lines = Math.ceil(text.length / charsPerLine);
    if (lines > 1) rowHeights[r] = lines * 15;
  };

  pushTitle(`${name} · ${stamp} · ${total} lokasyon`, XLSX_STYLE.BOLD_WRAP);
  parts.forEach((part, i) => pushTitle(sectionTitle(part, i), XLSX_STYLE.WRAP));
  rows.push([]);

  const rowBreaks = [];
  parts.forEach((part, i) => {
    pushTitle(sectionTitle(part, i), XLSX_STYLE.BOLD_WRAP);
    rows.push(EXPORT_COLUMNS.map((c) => ({ v: c.label, s: XLSX_STYLE.HEADER })));
    for (const bin of part.bins) rows.push(EXPORT_COLUMNS.map((c) => ({ v: c.value(bin) })));
    for (let k = 0; k < SECTION_GAP_ROWS; k++) rows.push([]);
    if (i < parts.length - 1) rowBreaks.push(rows.length); // break after this row (1-based)
  });

  return {
    rows,
    rowBreaks,
    merges,
    rowHeights,
    print: { columns: EXPORT_COLUMNS.length },
    columnWidths: EXPORT_COLUMNS.map((c) => c.width),
  };
}

/** File-name friendly version of a list name. */
export function exportFileName(name, now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const safe = String(name || 'stowmap').trim().replace(/[\\/:*?"<>|\s]+/g, '_');
  return `${safe}_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.xlsx`;
}
