import { describe, expect, it } from 'vitest';
import {
  keepFromMs,
  listItems,
  mergeRows,
  mergeShiftItems,
  packRow,
  reportRange,
  shiftChoices,
  summarizeItems,
  toolsInRows,
  TYPE_ANY,
  TYPE_STOW,
} from '../shared/shiftItems.js';

// Tuesday 2026-12-22 16:00 local: Akşam shift 15:00-23:00, previous Sabah 07:00-15:00.
const NOW = new Date(2026, 11, 22, 16, 0);
const at = (h, m) => new Date(2026, 11, 22, h, m).toISOString();

const stow = (time, extra = {}) => ({
  time,
  op: 'M',
  person: 'ali',
  asin: 'B0AAAAAAAA',
  fnSku: 'X0AAAAAAAA',
  lpn: null,
  quantity: 1,
  oldBin: 'tsXSA9000001',
  newBin: 'P-1-A219B151',
  oldOwner: 'inventory',
  newOwner: 'inventory',
  tool: 'FCStowAppWebsite',
  ...extra,
});

describe('shiftItems', () => {
  it('packs only the login’s own rows and marks stows and failed stows', () => {
    expect(packRow(stow(at(15, 5), { person: 'other' }), 'ali')).toBeNull();
    const ok = packRow(stow(at(15, 5)), 'ali');
    expect(ok[9]).toBe(1);
    expect(ok[10]).toBe(0);
    const failed = packRow(stow(at(15, 6), { oldOwner: 'PROBLEM_SOLVE', newOwner: 'PROBLEM_SOLVE' }), 'ali');
    expect(failed[10]).toBe(1);
    const move = packRow(stow(at(15, 7), { tool: 'MoveItemsApp', newBin: 'tsXSA9000002' }), 'ali');
    expect(move[9]).toBe(0);
  });

  it('merges repeated scans without doubling rows, keeps true duplicates once each', () => {
    const a = packRow(stow(at(15, 5)), 'ali');
    const b = packRow(stow(at(15, 6)), 'ali');
    const from = keepFromMs(NOW);
    expect(mergeRows([a, b], [a, b], from)).toHaveLength(2);
    // The same unit twice in one second: kept twice, not four times.
    expect(mergeRows([a, a], [a, a, b], from)).toHaveLength(3);
    // Older than the previous shift: dropped.
    const old = packRow(stow(new Date(2026, 11, 21, 20, 0).toISOString()), 'ali');
    expect(mergeRows([old], [a], from)).toEqual([a]);
  });

  it('builds the stored value from scan results', () => {
    const first = mergeShiftItems(undefined, [{ login: 'ali', items: [stow(at(15, 5))] }], NOW);
    const second = mergeShiftItems(first, [{ login: 'ali', items: [stow(at(15, 5)), stow(at(15, 9))] }, { login: 'veli', items: [] }], NOW);
    expect(second.users.ali).toHaveLength(2);
    expect(second.users.veli).toBeUndefined();
    expect(second.fromMs).toBe(new Date(2026, 11, 22, 7, 0).getTime());
  });

  it('offers this shift, the previous one and the Rapor hours', () => {
    const choices = shiftChoices(NOW, { startTime: '15:00', endTime: '23:00' });
    expect(choices.map((c) => c.id)).toEqual(['current', 'previous', 'report']);
    expect(choices[0].fromMs).toBe(new Date(2026, 11, 22, 15, 0).getTime());
    expect(choices[1].fromMs).toBe(new Date(2026, 11, 22, 7, 0).getTime());
    expect(choices[1].toMs).toBe(choices[0].fromMs);
    // A range past midnight that has not started today is yesterday's.
    const night = reportRange('23:00', '07:00', NOW);
    expect(new Date(night.fromMs)).toEqual(new Date(2026, 11, 21, 23, 0));
    expect(new Date(night.toMs)).toEqual(new Date(2026, 11, 22, 7, 0));
    expect(reportRange('', '07:00', NOW)).toBeNull();
  });

  it('lists stows (or a tool), LPN only, and sums per person', () => {
    const stored = mergeShiftItems(
      undefined,
      [
        {
          login: 'ali',
          items: [
            stow(at(15, 5)),
            stow(at(15, 6), { lpn: 'LPNUIN00000001', fnSku: 'B0AAAAAAAA', quantity: 2 }),
            stow(at(15, 7), { tool: 'MoveItemsApp', newBin: 'tsXSA9000002' }),
            stow(at(10, 0)),
          ],
        },
        { login: 'veli', items: [stow(at(15, 8), { person: 'veli' })] },
      ],
      NOW
    ).users;
    const shift = { fromMs: new Date(2026, 11, 22, 15, 0).getTime(), toMs: Infinity };
    const stows = listItems(stored, { ...shift, logins: ['ali', 'veli'], type: TYPE_STOW });
    expect(stows.map((i) => i.login)).toEqual(['veli', 'ali', 'ali']);
    const lpn = listItems(stored, { ...shift, logins: ['ali'], type: TYPE_STOW, lpnOnly: true });
    expect(lpn).toHaveLength(1);
    // The FNSku column repeats the B ASIN here: no X ASIN.
    expect(lpn[0]).toMatchObject({ lpn: 'LPNUIN00000001', xAsin: null, bAsin: 'B0AAAAAAAA', quantity: 2 });
    expect(listItems(stored, { ...shift, logins: ['ali'], type: 'MoveItemsApp' })).toHaveLength(1);
    expect(listItems(stored, { ...shift, logins: ['ali'], type: TYPE_ANY })).toHaveLength(3);
    expect(summarizeItems(stows)).toEqual([
      { login: 'ali', rows: 2, units: 3, lpnUnits: 2, failedUnits: 0 },
      { login: 'veli', rows: 1, units: 1, lpnUnits: 0, failedUnits: 0 },
    ]);
    expect(toolsInRows(stored)[0]).toBe('FCStowAppWebsite');
  });
});
