// Rapor › "Kalite sütunları": DPMO and the defect types Atlas returns in the
// same answer as the unit counts (defectMap of each associate row), so
// showing them costs no extra request. Off by default.
//
// Atlas names the defect types in plain words ("Bin Collision" is seen in a
// saved response). The others are matched loosely (case, spaces and
// punctuation ignored) until a live answer confirms their exact names.

export const QUALITY_COLUMNS = [
  { id: 'dpmo', label: 'DPMO', title: 'Hata / Opportunities × 1.000.000' },
  { id: 'pc99', label: 'PC99 to DropZone', match: ['pc99todropzone', 'pc99todz', 'pc99'] },
  { id: 'sips', label: 'SIPS Over & Short', match: ['sipsoverandshort', 'sipsovershort', 'sips'] },
  { id: 'damage', label: 'Damage', match: ['damage', 'damaged'] },
  { id: 'machineGun', label: 'Machine Gun', match: ['machinegun'] },
  { id: 'scanOutOfSequence', label: 'Scan Out Of Sequence', match: ['scanoutofsequence', 'outofsequence'] },
  { id: 'binCollision', label: 'Bin Collision', match: ['bincollision'] },
];

const DEFECT_COLUMNS = QUALITY_COLUMNS.filter((column) => column.match);

const squash = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The column an Atlas defect name belongs to, or null. Exact names win over partial ones. */
export function columnOfDefect(name) {
  const key = squash(name);
  if (!key) return null;
  for (const column of DEFECT_COLUMNS) if (column.match.includes(key)) return column.id;
  for (const column of DEFECT_COLUMNS) if (column.match.some((m) => key.includes(m))) return column.id;
  return null;
}

/** DPMO from the summed counts; null without opportunities. */
export function dpmo(totalDefects, opportunities) {
  return opportunities > 0 ? Math.round((totalDefects / opportunities) * 1_000_000) : null;
}

/**
 * One table row's quality values: { dpmo, pc99, sips, … } (counts; DPMO as
 * defects per million opportunities).
 * @param {{ opportunities?: number, totalDefects?: number, defects?: Record<string, number> }} quality
 */
export function qualityValues({ opportunities = 0, totalDefects = 0, defects = {} } = {}) {
  const values = Object.fromEntries(DEFECT_COLUMNS.map((column) => [column.id, 0]));
  for (const [name, count] of Object.entries(defects)) {
    const id = columnOfDefect(name);
    if (id) values[id] += count;
  }
  values.dpmo = dpmo(totalDefects, opportunities);
  return values;
}

/** Adds one Atlas row's counts into a running quality sum. */
export function addQuality(target, row) {
  target.opportunities = (target.opportunities ?? 0) + (row.opportunities ?? 0);
  target.totalDefects = (target.totalDefects ?? 0) + (row.totalDefects ?? 0);
  target.defects ??= {};
  for (const [name, count] of Object.entries(row.defects ?? {})) target.defects[name] = (target.defects[name] ?? 0) + count;
  return target;
}

/** Defect names Atlas sent that none of the columns take (shown so the mapping can be checked). */
export function unmatchedDefects(rows) {
  const names = new Set();
  for (const row of rows) for (const name of Object.keys(row.quality?.defects ?? {})) if (!columnOfDefect(name)) names.add(name);
  return [...names].sort();
}
