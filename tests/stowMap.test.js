import { describe, expect, it } from 'vitest';
import {
  binCategory,
  binsOfCategory,
  compressRanges,
  summarizeCategories,
  summarizeCategory,
  effectiveUnique,
  expandBin,
  findCandidates,
  parseAisleSpec,
  parseBinId,
  isStowablePosition,
  occupancyPercent,
  parseStowMapCsv,
  summarizeBins,
  unavailableReason,
} from '../shared/stowMap.js';

const HEADER =
  'Bin Id,Bin Type,Total Units,Bin Size,Available Bin Volume,Bin Usage,Floor,Mod,Utilization %,Bay Id,Shelf,Dropzone,Aisle,InUse,IsLocked,Can Hold High Value Asins,Can Hold Full Case Asins,Can Hold Non Conveyable Asins,Can Hold Sortable,Unique Asin Count,Max Unique Asin Count';
const line = (id, { unique = 0, max = 6, locked = 'false', hrv = 'false', dz = 'dz-P-1A', type = 'DRAWER' } = {}) =>
  `${id},${type},3,1x1x1,10.5,PRIME,1,A,1.0,BAY-${id},X,${dz},200,true,${locked},${hrv},true,true,true,${unique},${max}`;

describe('parseBinId', () => {
  it('splits a bin address', () => {
    expect(parseBinId('P-1-A202D110')).toEqual({ floor: '1', tower: 'A', aisle: 202, shelf: 'D', position: 110 });
    expect(parseBinId('BAY-P-1')).toBeNull();
  });
});

describe('parseStowMapCsv', () => {
  it('reads comma files and groups by floor', () => {
    const csv = [HEADER, line('P-1-A200A100'), line('P-2-B201C110'), '', 'garbage'].join('\n');
    const result = parseStowMapCsv(csv);
    expect(Object.keys(result.floors)).toEqual(['1', '2']);
    expect(result.skipped).toBe(1);
  });

  it('reads Excel semicolon files with broken decimals and trailing null bytes', () => {
    const csv =
      HEADER.replaceAll(',', ';') +
      '\r\nP-1-A202D110;GROCERIES-MEDIUM;23;15.7480x17.5197x20.4724;-4.124.099;PRIME_PUTBACK;1;A;11.011.784;BAY-P-1-A202A110;D;dz-P-1A;202;true;false;true;true;true;true;5;6\r\n\u0000\u0000';
    const { floors } = parseStowMapCsv(csv);
    expect(expandBin(floors['1'][0])).toMatchObject({
      id: 'P-1-A202D110',
      binType: 'GROCERIES-MEDIUM',
      unique: 5,
      max: 6,
      canHoldHrv: true,
      locked: false,
      tower: 'A',
      shelf: 'D',
    });
  });

  it('reports missing columns', () => {
    expect(parseStowMapCsv('a,b\n1,2').error).toMatch(/Eksik sütun/);
  });
});

describe('parseAisleSpec', () => {
  it('accepts single aisles, ranges and lists', () => {
    expect(parseAisleSpec('215')).toEqual([[215, 215]]);
    expect(parseAisleSpec('205 - 209')).toEqual([[205, 209]]);
    expect(parseAisleSpec('209-205, 215')).toEqual([[205, 209], [215, 215]]);
    expect(parseAisleSpec('  ')).toBeNull();
  });
});

describe('findCandidates', () => {
  const bins = parseStowMapCsv(
    [
      HEADER,
      line('P-1-A206B101', { unique: 2 }),
      line('P-1-A206C100', { unique: 6 }), // full
      line('P-1-A205B100', { unique: 1 }),
      line('P-1-A205C100', { locked: 'true' }),
      line('P-1-A215A100', { hrv: 'true' }),
      line('P-1-D205B100'),
    ].join('\n')
  ).floors['1'].map(expandBin);

  it('returns bins with room in walking order, skipping full and locked ones', () => {
    const ids = findCandidates(bins, {}, { tower: 'A' }).map((b) => b.id);
    expect(ids).toEqual(['P-1-A205B100', 'P-1-A206B101', 'P-1-A215A100']);
  });

  it('filters by aisle range, shelves and HRV', () => {
    expect(findCandidates(bins, {}, { tower: 'A', aisles: [[205, 206]], shelves: ['B'] }).map((b) => b.id)).toEqual([
      'P-1-A205B100',
      'P-1-A206B101',
    ]);
    expect(findCandidates(bins, {}, { hrvOnly: true }).map((b) => b.id)).toEqual(['P-1-A215A100']);
  });

  it('applies session records and skips', () => {
    const marks = { 'P-1-A205B100': { added: 5 }, 'P-1-A206B101': { full: true } };
    const ids = findCandidates(bins, marks, { tower: 'A', skip: new Set(['P-1-A215A100']) }).map((b) => b.id);
    expect(ids).toEqual([]);
    expect(effectiveUnique({ unique: 1, max: 6 }, { added: 2 })).toBe(3);
  });
});

describe('summarizeBins', () => {
  const bins = parseStowMapCsv(
    [
      HEADER,
      line('P-1-A205B100', { unique: 1 }), // 5 free
      line('P-1-A205B101', { unique: 6 }), // full
      line('P-1-A205C100', { locked: 'true' }),
      line('P-1-A206C100', { unique: 4 }), // 2 free
      line('P-1-D205B100'),
    ].join('\n')
  ).floors['1'].map(expandBin);

  it('counts bins with room per shelf, aisle and the selected shelves', () => {
    const summary = summarizeBins(bins, { 'P-1-A206C100': { added: 1 } }, { tower: 'A', shelves: ['B'] });
    // B: 1 + 6 of 12 slots used; C: locked bin left out, 5 of 6 used.
    expect(summary.selection).toEqual({
      total: 2, available: 1, freeSlots: 5, locked: 0, unlimited: 0, used: 7, capacity: 12, occupancy: 58.3,
    });
    expect(summary.byShelf).toEqual([
      { key: 'B', total: 2, available: 1, freeSlots: 5, locked: 0, unlimited: 0, used: 7, capacity: 12, occupancy: 58.3 },
      { key: 'C', total: 2, available: 1, freeSlots: 1, locked: 1, unlimited: 0, used: 5, capacity: 6, occupancy: 83.3 },
    ]);
    expect(summary.byAisle.map((g) => [g.key, g.available])).toEqual([[205, 1], [206, 1]]);
  });
});

describe('nonexistent locations on floors 2 / 3 tower A', () => {
  const ids = [
    'P-2-A200A085', 'P-2-A200A090', 'P-2-A200A095', 'P-2-A200A100', 'P-2-A200A105', 'P-2-A200A110',
    'P-2-A200A185', 'P-2-A200A190', 'P-2-A200A195', 'P-2-A200A200',
    'P-2-A203A270', 'P-2-A203A275', 'P-2-A205A275', 'P-2-B200A100',
  ];
  const bins = parseStowMapCsv([HEADER, ...ids.map((id) => line(id))].join('\n')).floors['2'].map(expandBin);

  it('skips positions before 090, cross aisles and stairs', () => {
    expect(findCandidates(bins, {}, { tower: 'A' }).map((b) => b.id)).toEqual([
      'P-2-A200A090', 'P-2-A200A095', 'P-2-A200A110', 'P-2-A200A185', 'P-2-A200A200',
      'P-2-A205A275',
    ]);
    expect(summarizeBins(bins, {}, { tower: 'A' }).selection.total).toBe(6);
    expect(unavailableReason({ floor: '2', tower: 'A', aisle: 217, position: 270 })).toBe('merdiven');
    expect(unavailableReason({ floor: '3', tower: 'A', aisle: 200, position: 105 })).toBe('ara koridor');
    expect(unavailableReason({ floor: '3', tower: 'A', aisle: 218, position: 280 })).toBe('merdiven');
  });

  it('keeps other towers and floor 1 as they are', () => {
    expect(findCandidates(bins, {}, { tower: 'B' }).map((b) => b.id)).toEqual(['P-2-B200A100']);
    expect(isStowablePosition({ floor: '1', tower: 'A', aisle: 203, position: 100 })).toBe(true);
    expect(isStowablePosition({ floor: '1', tower: 'A', aisle: 203, position: 280 })).toBe(true);
  });
});

describe('occupancyPercent', () => {
  it('rounds to one decimal and handles empty capacity', () => {
    expect(occupancyPercent(1, 3)).toBe(33.3);
    expect(occupancyPercent(0, 0)).toBeNull();
  });
});

describe('product types', () => {
  const bin = (id, dropzone, binType = 'DRAWER', extra = {}) =>
    ({ ...expandBin([id, binType, dropzone, 1, 0, 6, 0, 0]), ...extra });

  it('maps dropzones and bin types to a product type', () => {
    expect(binCategory(bin('P-1-A205A110', 'dz-P-OXIDIZERS'))).toBe('oxidizers');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-FLAM_AEROSOLS'))).toBe('flam_aerosols');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-AEROSOLS'))).toBe('aerosols');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-MISC_HEALTH_HAZ'))).toBe('misc_health');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-1A', 'GROCERIES-MEDIUM'))).toBe('grocery');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-GROCERY', 'CASE-FLOW'))).toBe('grocery');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-1A', 'PET-SMALL'))).toBe('pet');
    expect(binCategory(bin('P-2-A205A110', 'dz-P-02-C', ''))).toBe('mix');
    expect(binCategory(bin('P-1-A205A110', 'dz-P-TopShelf'))).toBe('other');
  });

  it('finds room across floors in walking order and leaves locked bins to "locked"', () => {
    const bins = [
      bin('P-3-A200A110', 'dz-P-OXIDIZERS'),
      bin('P-1-A210B110', 'dz-P-OXIDIZERS'),
      bin('P-1-A205A110', 'dz-P-OXIDIZERS', 'DRAWER', { locked: true }),
      bin('P-1-A205A111', 'dz-P-1A'),
    ];
    const ids = findCandidates(binsOfCategory(bins, 'oxidizers'), {}).map((b) => b.id);
    expect(ids).toEqual(['P-1-A210B110', 'P-3-A200A110']);
    expect(binsOfCategory(bins, 'locked').map((b) => b.id)).toEqual(['P-1-A205A110']);
  });

  it('summarizes every type and one type by area, aisle, shelf and grid', () => {
    const bins = [
      { ...bin('P-1-A205A110', 'dz-P-GROCERY'), unique: 6 },
      { ...bin('P-1-A205B110', 'dz-P-GROCERY'), unique: 3 },
      { ...bin('P-1-A207A110', 'dz-P-1A', 'GROCERIES-SMALL'), unique: 0 },
      bin('P-1-A206A110', 'dz-P-HRV', 'DRAWER', { locked: true }),
    ];
    const overview = summarizeCategories(bins, {});
    const grocery = overview.find((g) => g.key === 'grocery');
    expect(grocery).toMatchObject({ total: 3, available: 2, used: 9, capacity: 18, occupancy: 50, floors: ['1'] });
    expect(overview.find((g) => g.key === 'locked')).toMatchObject({ total: 1, locked: 1 });

    const one = summarizeCategory(binsOfCategory(bins, 'grocery'), { 'P-1-A207A110': { added: 3 } });
    expect(one.total).toMatchObject({ total: 3, used: 12, occupancy: 66.7 });
    expect(one.areas.map((a) => [a.key, a.aisles])).toEqual([
      ['Kat 1 · Tower A · dz-P-1A', '207'],
      ['Kat 1 · Tower A · dz-P-GROCERY', '205'],
    ]);
    expect(one.byShelf.map((g) => [g.key, g.occupancy])).toEqual([['A', 75], ['B', 50]]);
    expect(one.byAisle.map((g) => g.key)).toEqual(['P-1-A205', 'P-1-A207']);
    expect(one.grid[0]).toMatchObject({ key: 'P-1-A205', cells: { A: { occupancy: 100 }, B: { occupancy: 50 } } });
  });

  it('compresses aisle lists into ranges', () => {
    expect(compressRanges([207, 205, 206, 212, 205])).toBe('205-207, 212');
  });
});

describe('bins without an ASIN limit', () => {
  it('are counted but kept out of the occupancy percentage', () => {
    const bins = [
      { ...expandBin(['P-1-A205A110', 'DRAWER', 'dz-P-HRV', 1, 3, 6, 0, 0]) },
      { ...expandBin(['P-1-A205B110', 'BIN-STICKERED-TOTE', 'dz-P-HRV', 1, 25, 2147483647, 0, 0]) },
    ];
    const s = summarizeCategory(binsOfCategory(bins, 'hrv'), {});
    expect(s.total).toMatchObject({ total: 2, available: 2, unlimited: 1, used: 3, capacity: 6, occupancy: 50 });
  });
});
