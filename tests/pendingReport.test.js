import { describe, expect, it } from 'vitest';
import { productRequests } from '../shared/locationBarcodes.js';
import { attributeUnits, describeSkt, matchesSelection, productsToCsv, summarizeBy } from '../shared/pendingReport.js';

const event = (person, tool, quantity) => ({ person, tool, quantity, at: '10.12.2026 13:00', container: 'tsX1' });
const selection = (person = [], tool = []) => ({ person: new Set(person), tool: new Set(tool) });

describe('attributeUnits', () => {
  it('counts only units in the bin now, and lists units nobody was found for', () => {
    const rows = attributeUnits({ quantity: 5 }, { status: 'ok', events: [event('ann', 'T1', 3), event('bob', 'T2', 40)] });
    expect(rows.map((r) => [r.person, r.units, r.movedQuantity])).toEqual([['ann', 3, 3], ['bob', 2, 40]]);

    const rest = attributeUnits({ quantity: 5 }, { status: 'ok', events: [event('ann', 'T1', -3)] });
    expect(rest.map((r) => [r.person, r.units, r.missing])).toEqual([['ann', 3, null], [null, 2, 'Kayıt bulunamadı']]);
    expect(attributeUnits({ quantity: 5 }, { status: 'error' })).toMatchObject([{ units: 5, missing: 'History okunamadı' }]);
  });
});

describe('summarizeBy / matchesSelection', () => {
  const rows = [
    { bin: '1', code: 'A', person: 'ann', tool: 'T1', units: 3 },
    { bin: '1', code: 'A', person: 'ann', tool: 'T2', units: 1 },
    { bin: '2', code: 'A', person: 'bob', tool: 'T1', units: 9 },
    { bin: '2', code: 'B', person: null, tool: null, units: 2, missing: 'Kayıt bulunamadı' },
  ];

  it('adds up units, products and tools per person', () => {
    expect(summarizeBy(rows, 'person', selection())).toEqual([
      { value: 'bob', units: 9, products: 1, by: [{ value: 'T1', units: 9 }] },
      { value: 'ann', units: 4, products: 1, by: [{ value: 'T1', units: 3 }, { value: 'T2', units: 1 }] },
      { value: '(Kayıt bulunamadı)', units: 2, products: 1, by: [{ value: '(Kayıt bulunamadı)', units: 2 }] },
    ]);
  });

  it('applies the other selection and keeps a ticked name listed', () => {
    expect(summarizeBy(rows, 'person', selection(['bob'], ['T2'])).map((g) => [g.value, g.units])).toEqual([['ann', 1], ['bob', 0]]);
    expect(rows.filter((r) => matchesSelection(r, selection(['ann', 'bob'], ['T1'])))).toEqual([rows[0], rows[2]]);
    expect(rows.filter((r) => matchesSelection(r, selection(['(Kayıt bulunamadı)'])))).toEqual([rows[3]]);
  });
});

describe('describeSkt', () => {
  const now = new Date('2026-12-21T09:00:00Z');
  const lot = (expirationDate, status = 'ok') => ({ fcSku: 'ZZ1', status, expirationDate });

  it('gives the date and whether it is past or near', () => {
    // FC Research writes midnight in Istanbul as the evening before in UTC.
    expect(describeSkt(lot('2029-04-16T21:00:00.000Z'), now)).toEqual({ date: '17.04.2029', state: 'ok', label: '' });
    expect(describeSkt(lot('2027-01-10'), now)).toMatchObject({ date: '10.01.2027', state: 'near' });
    expect(describeSkt(lot('2026-01-10'), now)).toMatchObject({ state: 'expired', label: 'geçmiş' });
  });

  it('tells no date, a failed read and no FCSku apart', () => {
    expect(describeSkt(lot(null), now).label).toBe("FC Research'te yok");
    expect(describeSkt(lot(null, 'timeout'), now).label).toBe('okunamadı');
    expect(describeSkt(undefined, now).label).toBe('FCSku yok');
  });
});

describe('productRequests', () => {
  const records = [
    { asin: 'B1', fcSku: 'ZZ1', consumer: 'PENDING_RESEARCH' },
    { asin: 'B1', fcSku: 'ZZ2', consumer: 'UNOWNED' },
    { asin: 'B2', fcSku: 'ZZ3', consumer: 'UNOWNED', lpn: 'LPN1' },
    { asin: 'B3', consumer: 'PENDING_RESEARCH' },
  ];
  const ids = (filters) => productRequests(records, filters).map((r) => r.id);

  it('asks pending lots by FCSku and every other product once by ASIN', () => {
    expect(ids()).toEqual(['ZZ1', 'B2', 'B3']);
  });

  it("doesn't ask products the filter drops", () => {
    expect(ids({ pending: true, hrv: true })).toEqual(['ZZ1', 'B3']);
    expect(ids({ lpn: true })).toEqual(['B2']);
  });
});

describe('productsToCsv', () => {
  it('writes ";" columns with a BOM, and no formulas', () => {
    const [header, line] = productsToCsv([{ bin: 'P-1', title: 'Şampuan; 2"', person: 'ann', units: 3, tickets: '=1+1' }])
      .split('\r\n');
    expect(header.startsWith('\uFEFFBin;Kod;ASIN;FCSku;Ürün adı;')).toBe(true);
    const cells = line.replace('"Şampuan; 2"""', 'T').split(';');
    expect(cells).toHaveLength(header.split(';').length);
    expect(cells[4]).toBe('T');
    expect(cells).toContain("'=1+1");
  });
});
