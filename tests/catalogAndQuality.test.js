import { describe, expect, it } from 'vitest';
import { matchPandashResultsToAsins, parsePandashJson } from '../shared/parsers/pandashParser.js';
import { evaluateTote } from '../shared/toteChecks.js';
import { parseLocationQuery } from '../shared/locationBarcodes.js';
import { containerTypeOf } from '../shared/containerTypes.js';
import { columnOfDefect, qualityValues, unmatchedDefects } from '../shared/reportQuality.js';
import { buildStowSheetRows, buildStowTable } from '../shared/stowReportTable.js';
import { parseAtlasProcessReports } from '../shared/parsers/atlasReportParser.js';

const row = (overrides = {}) => ({
  asin: 'B0A', fnSku: 'X0A', fcSku: 'FCA', lpn: null, quantity: '1', consumer: 'UNOWNED',
  disposition: 'SELLABLE', dropZone: 'NO_RESTRICTION', pandashStatus: 'found', qtMatchStatus: 'no_qt_data', ...overrides,
});
const text = (verdict) => verdict.findings.map((f) => `${f.level}:${f.message}`).join(' | ');

describe('Not in catalog (Pandash unfound)', () => {
  it('reads "ASIN - TR" in unfound as the ASIN', () => {
    // The shape of a real answer; the export URL is not used.
    const parsed = parsePandashJson({ total: 0, records: 0, unfound: ['B0FCWKCN7J - TR'], page: 1, rows: [], url: 'https://example.invalid/x.xlsx' });
    expect(parsed.unfound).toEqual(['B0FCWKCN7J']);
    expect(matchPandashResultsToAsins(parsed, ['B0FCWKCN7J'])[0].status).toBe('unfound');
  });

  it('tells to take it to ISS, with what the Amazon page said', () => {
    const missing = row({ asin: 'B0FCWKCN7J', dropZone: null, pandashStatus: 'unfound', amazonPage: 'missing' });
    const all = evaluateTote([missing]);
    expect(all.ready).toBe(false);
    expect(text(all)).toContain("move:Tote ISS'e gidecek — tüm ürünler Not in catalog");
    expect(text(all)).toContain("action:Not in catalog — ISS'e götürün: B0FCWKCN7J (Amazon sayfası yok)");

    const mixed = evaluateTote([row(), missing, row({ asin: 'B0C', dropZone: null })]);
    expect(text(mixed)).toContain('1 ürün NOT_PERMITTED');
    expect(text(mixed)).toContain('1 ürün Not in catalog');

    const opens = evaluateTote([row(), { ...missing, amazonPage: 'exists' }]);
    expect(text(opens)).toContain('warn:Not in catalog (Pandash TR): B0FCWKCN7J — Amazon sayfası açılıyor');
  });
});

describe('Turkish keyboard and new totes elsewhere', () => {
  it('Lokasyon reads P*1*A219D', () => {
    expect(parseLocationQuery('p*1*a219d')).toMatchObject({ floor: '1', tower: 'A' });
    expect(parseLocationQuery('p*1*a219d').error).toBeUndefined();
  });

  it('groups tsCRET / SCCRET totes in the container filter', () => {
    expect(containerTypeOf('tsCRETSELL1532')).toBe('cret');
    expect(containerTypeOf('SCCRETSELL014')).toBe('cret');
    expect(containerTypeOf('tsXSA901314')).toBe('ts');
  });
});

describe('Rapor quality columns', () => {
  it('maps Atlas defect names loosely to the columns', () => {
    expect(columnOfDefect('Bin Collision')).toBe('binCollision');
    expect(columnOfDefect('PC99 to DropZone')).toBe('pc99');
    expect(columnOfDefect('SIPS_OVER_AND_SHORT')).toBe('sips');
    expect(columnOfDefect('Scan out of sequence')).toBe('scanOutOfSequence');
    expect(columnOfDefect('Machine-Gun')).toBe('machineGun');
    expect(columnOfDefect('Damaged')).toBe('damage');
    expect(columnOfDefect('Something else')).toBeNull();
  });

  it('counts Opportunities minus Total Defects, and reads Turkish-typed logins in the user list', async () => {
    const { parseUserEntries } = await import('../shared/stowReportTable.js');
    expect(parseUserEntries('Ali ALİ\nÇetin çetın')).toEqual([{ login: 'ali', name: 'Ali' }, { login: 'cetin', name: 'Çetin' }]);
    const table = buildStowTable([[{ login: 'ali', managerId: null, opportunities: 100, totalDefects: 3 }]]);
    expect(table.rows[0].total).toBe(97);
  });

  it('sums defects over hours and computes DPMO from the totals', () => {
    const item = (opportunities, defects) => ({
      aggregationField: 'XSA9-ali',
      managerId: 'm',
      totalDefects: Object.values(defects).reduce((a, b) => a + b, 0),
      defectMap: [{ k: 'Opportunities', v: opportunities }, ...Object.entries(defects).map(([k, v]) => ({ k, v }))],
    });
    const slot = (opportunities, defects) =>
      parseAtlasProcessReports({ data: { getReportingByWarehouseId: { rawReports: [{ processPath: 'Stow', processLevelReport: [item(opportunities, defects)] }] } } }, { warehouseId: 'XSA9' }).byPath.Stow;
    const table = buildStowTable([slot(600, { 'Bin Collision': 1 }), slot(400, { 'Bin Collision': 1, 'Machine Gun': 2, Mystery: 1 })]);
    const [ali] = table.rows;
    expect(qualityValues(ali.quality)).toMatchObject({ dpmo: 5000, binCollision: 2, machineGun: 2, damage: 0 });
    expect(unmatchedDefects(table.rows)).toEqual(['Mystery']);

    const styles = { HEADER: 1, TOP: 2, FOOTER: 3, BOLD: 4 };
    const sheet = buildStowSheetRows({ table, rows: table.rows, slots: [], title: 't', quality: true }, styles);
    expect(sheet[2].map((c) => c.v)).toContain('DPMO');
    expect(sheet[3].slice(-7).map((c) => c.v)).toEqual([5000, 0, 0, 0, 2, 0, 2]);
  });
});
