import { describe, expect, it, vi } from 'vitest';
import {
  createPendingHistoryReader,
  findPendingEvents,
  pendingHistoryRanges,
  pendingLookups,
} from '../shared/pendingHistory.js';

const BIN = 'P-1-A219D220';
const row = (time, fields) => ({
  time,
  op: 'M',
  person: 'aft-person',
  quantity: 1,
  tool: 'SomeTool',
  oldBin: BIN,
  newBin: BIN,
  oldOwner: 'inventory',
  newOwner: 'PENDING_RESEARCH',
  ...fields,
});

describe('pendingLookups', () => {
  it('searches by LPN, then FCSku, and adds up pending rows only', () => {
    const map = pendingLookups([
      { asin: 'B0AAAAAAAA', fcSku: 'ZZ1', quantity: '2', consumer: 'PENDING_RESEARCH' },
      { asin: 'B0AAAAAAAA', fcSku: 'ZZ1', quantity: '3', consumer: 'PENDING_RESEARCH' },
      { asin: 'B0AAAAAAAA', fcSku: 'ZZ2', quantity: '9', consumer: 'UNOWNED' },
      { asin: 'B0AAAAAAAA', fcSku: 'ZZ3', lpn: 'LPNUIN1', quantity: '1', consumer: 'PENDING_RESEARCH' },
    ]);
    expect(map.get('B0AAAAAAAA')).toEqual([{ query: 'ZZ1', asin: 'B0AAAAAAAA', fcSku: 'ZZ1', quantity: 5 }]);
    expect(map.get('LPNUIN1')).toEqual([{ query: 'LPNUIN1', asin: 'B0AAAAAAAA', fcSku: 'ZZ3', quantity: 1 }]);
  });
});

describe('findPendingEvents', () => {
  it('takes the newest moves to pending that cover the quantity', () => {
    const { events, complete } = findPendingEvents(
      [row('2026-12-01T10:00:00Z', { person: 'old' }), row('2026-12-10T10:00:00Z', { person: 'new', quantity: 4 })],
      { bin: BIN, quantity: 4 }
    );
    expect(complete).toBe(true);
    expect(events.map((e) => [e.person, e.quantity, e.tool])).toEqual([['new', 4, 'SomeTool']]);
  });

  it('follows a pending move back to the tote where the units were made pending', () => {
    const { events } = findPendingEvents(
      [
        row('2026-12-02T10:00:00Z', { oldBin: 'tsXSA900001', oldOwner: 'PENDING_RESEARCH', person: 'mover' }),
        row('2026-12-01T10:00:00Z', { oldBin: 'tsXSA900001', newBin: null, person: 'editor' }),
      ],
      { bin: BIN, quantity: 1 }
    );
    expect(events.map((e) => e.person)).toEqual(['editor']);
  });

  it('reports moves to pending elsewhere separately', () => {
    const { events, others, complete } = findPendingEvents(
      [row('2026-12-02T10:00:00Z', { oldBin: 'P-2-B100A100', newBin: 'P-2-B100A100' })],
      { bin: BIN, quantity: 1 }
    );
    expect(events).toEqual([]);
    expect(others).toHaveLength(1);
    expect(complete).toBe(false);
  });
});

describe('createPendingHistoryReader', () => {
  const now = () => new Date(2026, 11, 21, 12);

  it('covers six months (180 days) backwards without gaps', () => {
    expect(pendingHistoryRanges(now()).map((r) => [r.startSearchDateString, r.endSearchDateString])).toEqual([
      ['12/15/2026', '12/21/2026'],
      ['11/22/2026', '12/14/2026'],
      ['09/23/2026', '11/21/2026'],
      ['06/25/2026', '09/22/2026'],
    ]);
  });

  it('goes further back only until found, and asks the same range once', async () => {
    const fetchPagedSection = vi
      .fn()
      .mockResolvedValueOnce({ status: 'not_found', items: [] })
      .mockResolvedValueOnce({ status: 'ok', items: [row('2026-12-01T10:00:00Z', {})] });
    const read = createPendingHistoryReader({ fetchPagedSection, now });
    const params = { bin: BIN, query: 'ZZ1', asin: 'B0AAAAAAAA', quantity: 1 };
    expect(await read(params)).toMatchObject({ status: 'ok', complete: true, recordCount: 1 });
    await read(params);
    expect(fetchPagedSection).toHaveBeenCalledTimes(2);
  });

  it('falls back to the ASIN when the FCSku has no history, and stops on a failed request', async () => {
    const seen = [];
    const read = createPendingHistoryReader({
      now,
      fetchPagedSection: async (_section, fields) => {
        seen.push(fields.s);
        return fields.s === 'ZZ1' ? { status: 'no_data', items: [] } : { status: 'auth_required', items: [] };
      },
    });
    expect((await read({ bin: BIN, query: 'ZZ1', asin: 'B0AAAAAAAA', quantity: 1 })).status).toBe('auth_required');
    expect(seen).toEqual(['ZZ1', 'ZZ1', 'ZZ1', 'ZZ1', 'B0AAAAAAAA']);
  });
});

describe('units that came into the bin already pending', () => {
  // P-2-A204D183, LPNUIN13389204: went pending at a pick in P-2-A205E143,
  // then AMNESTY_ADD_BACK moved it from vtP-2-A205E143 into this bin.
  const target = 'P-2-A204D183';
  const history = [
    row('2026-07-19T16:30:52Z', {
      person: 'enesdem', tool: 'AMNESTY_ADD_BACK', oldBin: 'vtP-2-A205E143', newBin: target,
      oldOwner: 'pending-research', newOwner: 'pending-research',
    }),
    row('2026-07-16T21:25:00Z', {
      person: 'talihurm', tool: 'FCPickCompleteService', oldBin: 'P-2-A205E143', newBin: 'vtP-2-A205E143',
    }),
  ];

  it('names who brought them here and where they first went pending', () => {
    const { events, arrivals, complete } = findPendingEvents(history, { bin: target, quantity: 1 });
    expect(arrivals.map((e) => [e.person, e.tool, e.from])).toEqual([['enesdem', 'AMNESTY_ADD_BACK', 'vtP-2-A205E143']]);
    expect(events.map((e) => [e.person, e.tool, e.container])).toEqual([['talihurm', 'FCPickCompleteService', 'vtP-2-A205E143']]);
    expect(complete).toBe(true);
  });
});
