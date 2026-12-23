// Lokasyon tab: who made the listed PENDING_RESEARCH units pending and
// with which tool, counted and filtered, and the CSV of the listed products.
import { toExcelCsv } from './csv.js';
import { classifyExpiration, parseExpirationDate } from './expiration.js';

/**
 * The pending units of one lookup, split over the moves that explain them.
 * `units` are units in the bin now, so they add up to the pending units
 * listed; `movedQuantity` is what the person moved, which can be more (the
 * rest is in another bin or no longer pending).
 *
 * @param {{ quantity: number }} lookup - from pendingLookups()
 * @param {{ status: string, events?: object[] }} response - PENDING_HISTORY answer
 */
export function attributeUnits(lookup, response) {
  const read = response.status === 'ok' || response.status === 'partial_failure';
  let left = lookup.quantity || 0;
  const arrival = response.arrivals?.[0] ?? null;
  const brought = {
    broughtBy: arrival?.person ?? null,
    broughtTool: arrival?.tool ?? null,
    broughtAt: arrival?.at ?? '',
    broughtFrom: arrival?.from ?? null,
  };
  const rows = (response.events ?? []).map((event) => {
    const units = Math.min(left, Math.abs(event.quantity ?? 0));
    left -= units;
    return {
      units,
      person: event.person || null,
      tool: event.tool || null,
      at: event.at ?? '',
      movedQuantity: event.quantity ?? null,
      container: event.container ?? null,
      missing: null,
      ...brought,
    };
  });
  if (left > 0 || rows.length === 0) {
    rows.push({
      units: left,
      person: null,
      tool: null,
      at: '',
      movedQuantity: null,
      container: null,
      missing: read ? 'Kayıt bulunamadı' : 'History okunamadı',
      ...brought,
    });
  }
  return rows;
}

/** What a row is listed under; units nobody was found for are listed too. */
export function facetValue(row, field) {
  return row[field] ?? `(${row.missing ?? 'Yazmıyor'})`;
}

/**
 * @param {{ person: Set<string>, tool: Set<string> }} selection - facet values;
 *   an empty set doesn't filter. Several people = any of them; people and
 *   tools together = both.
 */
export function matchesSelection(row, selection) {
  return ['person', 'tool'].every(
    (field) => selection[field].size === 0 || selection[field].has(facetValue(row, field))
  );
}

/**
 * Units and products per person (or tool), most units first. The other
 * field's selection applies, so picking a person shows only their tools.
 *
 * @param {object[]} rows - attributeUnits() rows with `bin` and `code`
 * @param {'person'|'tool'} field
 * @returns {{ value: string, units: number, products: number, by: { value: string, units: number }[] }[]}
 *   by: the units split over the other field
 */
export function summarizeBy(rows, field, selection) {
  const other = field === 'person' ? 'tool' : 'person';
  const newGroup = () => ({ units: 0, products: new Set(), by: new Map() });
  // A ticked name stays listed, so it can be unticked.
  const groups = new Map([...selection[field]].map((value) => [value, newGroup()]));
  for (const row of rows) {
    if (!matchesSelection(row, { ...selection, [field]: new Set() })) continue;
    const value = facetValue(row, field);
    if (!groups.has(value)) groups.set(value, newGroup());
    const group = groups.get(value);
    group.units += row.units;
    group.products.add(`${row.bin}|${row.code}`);
    const otherValue = facetValue(row, other);
    group.by.set(otherValue, (group.by.get(otherValue) ?? 0) + row.units);
  }
  const byUnits = (a, b) => b.units - a.units || a.value.localeCompare(b.value, 'tr');
  return [...groups]
    .map(([value, group]) => ({
      value,
      units: group.units,
      products: group.products.size,
      by: [...group.by].map(([name, units]) => ({ value: name, units })).sort(byUnits),
    }))
    .sort(byUnits);
}

const SKT_LABELS = { expired: 'geçmiş', near: '3 aydan az' };

/**
 * SKT of a lot from its FC Research product answer (asked by FCSku).
 * @returns {{ date: string, state: string, label: string }} date DD.MM.YYYY;
 *   state 'expired' | 'near' | 'ok' | 'missing' | 'unreadable' | 'failed'
 */
export function describeSkt(product, now = new Date()) {
  if (!product?.fcSku) return { date: '', state: 'missing', label: 'FCSku yok' };
  if (product.status !== 'ok') return { date: '', state: 'failed', label: 'okunamadı' };
  const state = classifyExpiration(product.expirationDate, now);
  if (state === 'missing') return { date: '', state, label: "FC Research'te yok" };
  const date = parseExpirationDate(product.expirationDate);
  if (!date) return { date: product.expirationDate, state, label: 'tarih okunamadı' };
  const [year, month, day] = date.toISOString().slice(0, 10).split('-');
  return { date: `${day}.${month}.${year}`, state, label: SKT_LABELS[state] ?? '' };
}

const COLUMNS = [
  ['bin', 'Bin'],
  ['code', 'Kod'],
  ['asin', 'ASIN'],
  ['fcSku', 'FCSku'],
  ['title', 'Ürün adı'],
  ['pending', 'PENDING_RESEARCH'],
  ['units', 'Adet'],
  ['skt', 'SKT'],
  ['sktNote', 'SKT durumu'],
  ['hrv', 'HRV'],
  ['person', "Pending'e çeken"],
  ['at', 'Pending tarihi'],
  ['tool', 'Tool'],
  ['movedQuantity', 'Çekilen adet'],
  ['container', 'Çekildiği yer'],
  ['broughtBy', 'Bu bine getiren'],
  ['broughtAt', 'Getirme tarihi'],
  ['broughtTool', 'Getirme tool'],
  ['broughtFrom', 'Getirildiği yer'],
  ['openTickets', 'Açık River ticket'],
  ['tickets', 'River ticketları'],
  ['note', 'Not'],
];

export function productsToCsv(rows) {
  return toExcelCsv(COLUMNS, rows);
}
