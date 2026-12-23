// StowMap "BinStatus_Report" CSV -> bin list, and the stow-location
// suggestion logic. One CSV covers one floor (all pick towers on it).

// P-1-A202D110 = floor 1, pick tower A, aisle 202, shelf (bin) D, position 110.
const BIN_ID_PATTERN = /^P-(\d+)-([A-Z])(\d{3})([A-Z])(\d{3})$/;

/**
 * @param {string} binId
 * @returns {{ floor: string, tower: string, aisle: number, shelf: string, position: number } | null}
 */
export function parseBinId(binId) {
  const m = BIN_ID_PATTERN.exec((binId ?? '').trim().toUpperCase());
  if (!m) return null;
  return { floor: m[1], tower: m[2], aisle: Number(m[3]), shelf: m[4], position: Number(m[5]) };
}

// Columns used; the rest (volume, utilization…) are ignored. Those are the
// ones Excel breaks when it re-saves the file with Turkish number format.
const COLUMNS = {
  id: 'bin id',
  binType: 'bin type',
  totalUnits: 'total units',
  dropzone: 'dropzone',
  locked: 'islocked',
  canHoldHrv: 'can hold high value asins',
  unique: 'unique asin count',
  max: 'max unique asin count',
};

const toInt = (value) => {
  const n = Number.parseInt(String(value ?? '').replace(/\./g, ''), 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * A stored bin is a compact array to keep ~40k bins per floor small:
 * [id, binType, dropzone, totalUnits, unique, max, locked(0/1), canHoldHrv(0/1)]
 */
function toStored(fields) {
  return [
    fields.id,
    fields.binType,
    fields.dropzone,
    toInt(fields.totalUnits),
    toInt(fields.unique),
    toInt(fields.max),
    fields.locked === 'true' ? 1 : 0,
    fields.canHoldHrv === 'true' ? 1 : 0,
  ];
}

/**
 * Parses a BinStatus_Report CSV (comma or semicolon separated).
 *
 * @param {string} text
 * @returns {{ floors: Record<string, Array<Array>>, skipped: number, error?: string }}
 *   bins grouped by floor (taken from the Bin Id), in the stored array form
 */
export function parseStowMapCsv(text) {
  const lines = String(text ?? '')
    .replace(/^﻿/, '')
    .replace(/\u0000/g, '')
    .split(/\r?\n/);
  const header = lines[0] ?? '';
  const delimiter = header.split(';').length > header.split(',').length ? ';' : ',';
  const names = header.split(delimiter).map((h) => h.trim().toLowerCase());

  const index = {};
  for (const [field, name] of Object.entries(COLUMNS)) index[field] = names.indexOf(name);
  const missing = Object.entries(index).filter(([, i]) => i < 0).map(([f]) => COLUMNS[f]);
  if (missing.length > 0) {
    return { floors: {}, skipped: 0, error: `Eksik sütun: ${missing.join(', ')}` };
  }

  const floors = {};
  let skipped = 0;
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = line.split(delimiter);
    const fields = Object.fromEntries(
      Object.entries(index).map(([field, i]) => [field, (cells[i] ?? '').trim()])
    );
    fields.id = fields.id.toUpperCase();
    fields.locked = fields.locked.toLowerCase();
    fields.canHoldHrv = fields.canHoldHrv.toLowerCase();
    const parsed = parseBinId(fields.id);
    if (!parsed || cells.length < names.length) {
      skipped++;
      continue;
    }
    (floors[parsed.floor] ??= []).push(toStored(fields));
  }
  return { floors, skipped };
}

/** Expands a stored bin array into an object with its location parts. */
export function expandBin(stored) {
  const [id, binType, dropzone, totalUnits, unique, max, locked, canHoldHrv] = stored;
  return {
    id,
    binType,
    dropzone,
    totalUnits,
    unique,
    max,
    locked: locked === 1,
    canHoldHrv: canHoldHrv === 1,
    ...parseBinId(id),
  };
}

/**
 * Aisle filter text -> list of [from, to] ranges. Accepts "215",
 * "205-209" and lists like "205-209, 215". Empty = no filter (null).
 * @param {string} text
 * @returns {Array<[number, number]> | null}
 */
export function parseAisleSpec(text) {
  const parts = String(text ?? '')
    .replace(/\s*-\s*/g, '-') // "205 - 209" -> "205-209"
    .split(/[,;\s]+/)
    .filter(Boolean);
  if (parts.length === 0) return null;

  const ranges = [];
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    ranges.push([Math.min(a, b), Math.max(a, b)]);
  }
  return ranges.length > 0 ? ranges : null;
}

/** True when no ranges are given (no filter) or `value` falls in one of them. */
export function inRanges(ranges, value) {
  return !ranges || ranges.some(([a, b]) => value >= a && value <= b);
}

// Bin ids that are listed in the StowMap report but don't physically
// exist (cross aisles, stairs). They are left out of suggestions, counts
// and Excel lists. One entry per rule; ranges are inclusive.
//   floors / towers / aisles: where it applies (left out = everywhere)
//   positions: the missing positions
// Floors 2 and 3 tower A start at 090; 100-105 and 190-195 are cross
// aisles; aisles 203, 204, 217 and 218 have stairs from position 270 on.
export const UNAVAILABLE_LOCATIONS = [
  { floors: ['2', '3'], towers: ['A'], positions: [[0, 89]], reason: 'mevcut değil' },
  { floors: ['2', '3'], towers: ['A'], positions: [[100, 109]], reason: 'ara koridor' },
  { floors: ['2', '3'], towers: ['A'], positions: [[190, 195]], reason: 'ara koridor' },
  {
    floors: ['2', '3'],
    towers: ['A'],
    aisles: [203, 204, 217, 218],
    positions: [[270, 999]],
    reason: 'merdiven',
  },
];

/** The rule that makes a bin id nonexistent, or null when the bin is real. */
export function unavailableReason(bin) {
  const rule = UNAVAILABLE_LOCATIONS.find(
    (r) =>
      (!r.floors || r.floors.includes(String(bin.floor))) &&
      (!r.towers || r.towers.includes(bin.tower)) &&
      (!r.aisles || r.aisles.includes(bin.aisle)) &&
      inRanges(r.positions, bin.position)
  );
  return rule?.reason ?? null;
}

/** False for bin ids that don't physically exist (see UNAVAILABLE_LOCATIONS). */
export function isStowablePosition(bin) {
  return unavailableReason(bin) === null;
}

/** Used share of the ASIN slots, 0-100 with one decimal (null when there are none). */
export function occupancyPercent(used, capacity) {
  return capacity > 0 ? Math.round((used / capacity) * 1000) / 10 : null;
}

/**
 * Unique ASIN count after this session's records ("Stow yapıldı" adds 1,
 * "Dolu" fills the bin).
 * @param {{ unique: number, max: number }} bin
 * @param {{ added?: number, full?: boolean } | undefined} mark
 */
export function effectiveUnique(bin, mark) {
  if (mark?.full) return bin.max;
  return Math.min(bin.max, bin.unique + (mark?.added ?? 0));
}

/**
 * Bins that can still take another distinct ASIN, in walking order
 * (aisle, then position, then shelf), filtered by the chosen criteria.
 *
 * @param {object[]} bins - expanded bins (expandBin)
 * @param {Record<string, {added?: number, full?: boolean}>} marks
 * @param {{ tower?: string, aisles?: Array<[number, number]>|null,
 *   positions?: Array<[number, number]>|null, shelves?: string[],
 *   dropzone?: string, hrvOnly?: boolean, skipEmpty?: boolean, skip?: Set<string> }} criteria
 * @returns {Array<object & { free: number, effectiveUnique: number }>}
 */
export function findCandidates(bins, marks, criteria = {}) {
  const { tower, aisles, positions, shelves, dropzone, hrvOnly, skipEmpty, skip } = criteria;
  const shelfSet = shelves && shelves.length > 0 ? new Set(shelves) : null;
  const inAisles = (aisle) => inRanges(aisles, aisle);
  const inPositions = (position) => inRanges(positions, position);

  return bins
    .filter(
      (bin) =>
        !bin.locked &&
        isStowablePosition(bin) &&
        (!tower || bin.tower === tower) &&
        (!shelfSet || shelfSet.has(bin.shelf)) &&
        (!dropzone || bin.dropzone === dropzone) &&
        (!hrvOnly || bin.canHoldHrv) &&
        !skip?.has(bin.id) &&
        inAisles(bin.aisle) &&
        inPositions(bin.position)
    )
    .map((bin) => {
      const used = effectiveUnique(bin, marks[bin.id]);
      return { ...bin, effectiveUnique: used, free: bin.max - used };
    })
    // skipEmpty: leave out bins nothing has been stowed into yet (0/6).
    .filter((bin) => bin.free > 0 && (!skipEmpty || bin.effectiveUnique > 0))
    .sort(walkingOrder);
}

/** Floor, tower, then aisle / position / shelf: the order a stower walks. */
export function walkingOrder(a, b) {
  return (
    Number(a.floor) - Number(b.floor) ||
    String(a.tower).localeCompare(String(b.tower)) ||
    a.aisle - b.aisle ||
    a.position - b.position ||
    a.shelf.localeCompare(b.shelf)
  );
}

// StowMap writes 2147483647 (int max) as Max Unique for bins with no ASIN
// limit (KIVA pods, stickered totes, half pallets ...).
export const UNLIMITED_MAX = 1_000_000;
export const isUnlimited = (bin) => bin.max >= UNLIMITED_MAX;
/** "6" or "sınırsız", for the Max Unique ASIN of a bin. */
export const maxText = (bin) => (isUnlimited(bin) ? 'sınırsız' : String(bin.max));

function emptyGroup(key) {
  return { key, total: 0, available: 0, freeSlots: 0, locked: 0, unlimited: 0, used: 0, capacity: 0 };
}

// Occupancy (used / capacity) counts the ASIN slots of unlocked bins only;
// bins without a limit are counted (total, available, unlimited) but left
// out of the slot math, or one of them would swamp the percentage.
function addTo(groups, key, bin, free) {
  const g = groups.get(key) ?? emptyGroup(key);
  g.total++;
  if (bin.locked) g.locked++;
  else if (isUnlimited(bin)) {
    g.unlimited++;
    if (free > 0) g.available++;
  } else {
    g.used += bin.max - free;
    g.capacity += bin.max;
    if (free > 0) {
      g.available++;
      g.freeSlots += free;
    }
  }
  groups.set(key, g);
}

const withOccupancy = (g) => ({ ...g, occupancy: occupancyPercent(g.used, g.capacity) });

/**
 * Counts for the "Detay" panel: how many bins of the selection still have
 * room, broken down per shelf (bin letter), aisle and bin type. The shelf
 * filter is left out on purpose so every shelf's numbers can be compared;
 * `selectedShelves` only decides which shelves the `selection` totals sum.
 *
 * @param {object[]} bins - expanded bins
 * @param {Record<string, {added?: number, full?: boolean}>} marks
 * @param {{ tower?: string, aisles?: Array<[number, number]>|null,
 *   positions?: Array<[number, number]>|null, dropzone?: string,
 *   hrvOnly?: boolean, shelves?: string[] }} criteria
 */
export function summarizeBins(bins, marks, criteria = {}) {
  const { tower, aisles, positions, dropzone, hrvOnly, shelves } = criteria;
  const byShelf = new Map();
  const byAisle = new Map();
  const byBinType = new Map();

  for (const bin of bins) {
    if (!isStowablePosition(bin)) continue;
    if (tower && bin.tower !== tower) continue;
    if (dropzone && bin.dropzone !== dropzone) continue;
    if (hrvOnly && !bin.canHoldHrv) continue;
    if (!inRanges(aisles, bin.aisle) || !inRanges(positions, bin.position)) continue;
    const free = bin.max - effectiveUnique(bin, marks[bin.id]);
    addTo(byShelf, bin.shelf, bin, free);
    addTo(byAisle, bin.aisle, bin, free);
    addTo(byBinType, bin.binType, bin, free);
  }

  const sorted = (map, compare) => [...map.values()].map(withOccupancy).sort(compare);
  const shelfList = sorted(byShelf, (a, b) => a.key.localeCompare(b.key));
  const selectedSet = shelves && shelves.length > 0 ? new Set(shelves) : null;
  const selection = emptyGroup('selection');
  delete selection.key;
  for (const g of shelfList) {
    if (selectedSet && !selectedSet.has(g.key)) continue;
    for (const field of Object.keys(selection)) selection[field] += g[field];
  }

  return {
    selection: withOccupancy(selection),
    byShelf: shelfList,
    byAisle: sorted(byAisle, (a, b) => a.key - b.key),
    byBinType: sorted(byBinType, (a, b) => b.available - a.available || a.key.localeCompare(b.key)),
  };
}

// ---------------------------------------------------------------------------
// Product types ("Ürün türü"): find room for e.g. an oxidizer without
// knowing which floor / tower holds them. A bin's type comes from its
// dropzone; in the plain pick-tower dropzones (dz-P-1A, dz-P-02-C ...) the
// GROCERIES-* and PET-* bin types are Grocery and Pet food, the rest Mix.
// Other dropzones (TopShelf, Shoes, FlatApparelDrawer, PRIME ...) are "other".

export const STOW_CATEGORIES = [
  { id: 'mix', label: 'Mix' },
  { id: 'misc_health', label: 'Misc Health Haz', dropzone: 'MISC_HEALTH_HAZ' },
  { id: 'corrosive', label: 'Corrosive', dropzone: 'CORROSIVE' },
  { id: 'restricted_hazmat', label: 'Restricted Hazmat', dropzone: 'RESTRICTED_HAZMAT' },
  { id: 'oxidizers', label: 'Oxidizers', dropzone: 'OXIDIZERS' },
  { id: 'pet', label: 'Pet Food' },
  { id: 'damage', label: 'Damage', dropzone: 'DAMAGE' },
  { id: 'flammables', label: 'Flammables', dropzone: 'FLAMMABLES' },
  { id: 'flam_aerosols', label: 'Flam Aerosols', dropzone: 'FLAM_AEROSOLS' },
  { id: 'aerosols', label: 'Aerosols', dropzone: 'AEROSOLS' },
  { id: 'hrv', label: 'HRV', dropzone: 'HRV' },
  { id: 'grocery', label: 'Grocery', dropzone: 'GROCERY' },
  // Not a product type: the locked bins of every dropzone (nothing can be stowed there).
  { id: 'locked', label: 'Locked (kilitli)' },
];

const CATEGORY_BY_DROPZONE = new Map(
  STOW_CATEGORIES.filter((c) => c.dropzone).map((c) => [c.dropzone, c.id])
);
// dz-P-1A, dz-P-01-A, dz-P-2B ...: a floor's pick tower.
const TOWER_DROPZONE = /^\d+-?[A-Z]$/;

export function categoryLabel(id) {
  return STOW_CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

/** The product type a bin belongs to (a STOW_CATEGORIES id, or 'other'). Ignores locking. */
export function binCategory(bin) {
  const zone = String(bin.dropzone ?? '').replace(/^dz-P-/i, '').toUpperCase();
  const byZone = CATEGORY_BY_DROPZONE.get(zone);
  if (byZone) return byZone;
  if (TOWER_DROPZONE.test(zone)) {
    const type = String(bin.binType ?? '').toUpperCase();
    if (type.startsWith('GROCERIES')) return 'grocery';
    if (type.startsWith('PET')) return 'pet';
    return 'mix';
  }
  return 'other';
}

/** Bins of a product type ('locked' = every locked bin), real positions only. */
export function binsOfCategory(bins, id) {
  const match = id === 'locked' ? (bin) => bin.locked : (bin) => binCategory(bin) === id;
  return bins.filter((bin) => match(bin) && isStowablePosition(bin));
}

/** [205, 206, 207, 212] -> "205-207, 212" */
export function compressRanges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? String(sorted[i]) : `${sorted[i]}-${sorted[j]}`);
    i = j;
  }
  return parts.join(', ');
}


/**
 * Occupancy of every product type over all the given bins (all loaded
 * floors): the "Doluluk raporu" overview. 'locked' counts the locked bins.
 */
export function summarizeCategories(bins, marks) {
  const groups = new Map(STOW_CATEGORIES.map((c) => [c.id, emptyGroup(c.id)]));
  groups.set('other', emptyGroup('other'));
  const floors = new Map();
  for (const bin of bins) {
    if (!isStowablePosition(bin)) continue;
    const id = binCategory(bin);
    const free = bin.max - effectiveUnique(bin, marks[bin.id]);
    addTo(groups, id, bin, free);
    (floors.get(id) ?? floors.set(id, new Set()).get(id)).add(bin.floor);
    if (bin.locked) {
      const g = groups.get('locked');
      g.total++;
      g.locked++;
      (floors.get('locked') ?? floors.set('locked', new Set()).get('locked')).add(bin.floor);
    }
  }
  return [...groups.values()].map((g) => ({
    ...withOccupancy(g),
    label: g.key === 'other' ? 'Diğer (TopShelf, Shoes ...)' : categoryLabel(g.key),
    floors: [...(floors.get(g.key) ?? [])].sort(),
  }));
}

/**
 * Occupancy per floor + pick tower ("Kat 1 · Tower A"), in floor / tower order.
 * @returns {Array<object & { floor: string, tower: string }>}
 */
export function summarizeTowers(bins, marks) {
  const groups = new Map();
  for (const bin of bins) {
    const key = `${bin.floor}|${bin.tower}`;
    addTo(groups, key, bin, bin.max - effectiveUnique(bin, marks[bin.id]));
  }
  return [...groups.values()]
    .map((g) => {
      const [floor, tower] = g.key.split('|');
      return { ...withOccupancy(g), floor, tower };
    })
    .sort((a, b) => Number(a.floor) - Number(b.floor) || a.tower.localeCompare(b.tower));
}

/**
 * Breakdown of one product type's bins (already picked with
 * binsOfCategory and the aisle / position / shelf / HRV filters):
 * where they are (floor, tower, dropzone with its aisles), each aisle,
 * each shelf letter, and an aisle x shelf grid.
 *
 * @returns {{ total: object, areas: object[], byAisle: object[], byShelf: object[],
 *   shelves: string[], grid: Array<{ key: string, cells: Record<string, object> }> }}
 */
export function summarizeCategory(bins, marks) {
  const total = new Map();
  const areas = new Map();
  const byAisle = new Map();
  const byShelf = new Map();
  const grid = new Map();
  const areaAisles = new Map();

  for (const bin of bins) {
    const free = bin.max - effectiveUnique(bin, marks[bin.id]);
    const areaKey = `Kat ${bin.floor} · Tower ${bin.tower} · ${bin.dropzone}`;
    const aisleKey = `P-${bin.floor}-${bin.tower}${bin.aisle}`;
    addTo(total, 'total', bin, free);
    addTo(areas, areaKey, bin, free);
    addTo(byAisle, aisleKey, bin, free);
    addTo(byShelf, bin.shelf, bin, free);
    const row = grid.get(aisleKey) ?? new Map();
    addTo(row, bin.shelf, bin, free);
    grid.set(aisleKey, row);
    (areaAisles.get(areaKey) ?? areaAisles.set(areaKey, []).get(areaKey)).push(bin.aisle);
  }

  // Keys sort as floor-tower-aisle because they are built that way and
  // aisles are always three digits.
  const list = (map) => [...map.values()].map(withOccupancy).sort((a, b) => a.key.localeCompare(b.key, 'tr', { numeric: true }));
  return {
    total: withOccupancy(total.get('total') ?? emptyGroup('total')),
    areas: list(areas).map((g) => ({ ...g, aisles: compressRanges(areaAisles.get(g.key)) })),
    byAisle: list(byAisle),
    byShelf: list(byShelf),
    shelves: [...byShelf.keys()].sort(),
    grid: [...grid.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'tr', { numeric: true }))
      .map(([key, row]) => ({
        key,
        cells: Object.fromEntries([...row.entries()].map(([shelf, g]) => [shelf, withOccupancy(g)])),
      })),
  };
}
