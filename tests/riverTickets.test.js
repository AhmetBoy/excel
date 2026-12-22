import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRiverIssues } from '../background/services/riverService.js';
import {
  createRiverTicketReader,
  DEFAULT_RIVER_STATUSES,
  filterTickets,
  parseRiverIssues,
  riverStatusKey,
} from '../shared/riverTickets.js';

// Shape of a live answer (2026-12-21), values replaced.
const issue = (fields) => ({
  id: 'id-1',
  title: 'Barcode links wrong item',
  description:
    'Hello, details\n\nIncorrect ASIN : B0AAAAAAAA\n\nCorrect ASIN : B0BBBBBBBB\nQuantity : 405\n\nPO : 21ABCDEF\n\nISD : -\n\nPhysical location : 201 C441',
  status: 'Pending',
  createdDate: 1796893675674,
  lastModifiedDate: 1797860466584,
  conversationList: [
    { message: 'son', createdDate: 2, requester: { userId: null, name: 'login' } },
    { message: 'ilk', createdDate: 1, requester: { userId: 'Amazon Team', name: null } },
  ],
  ...fields,
});
const body = (issueList, startToken = '') => JSON.stringify({ totalSize: issueList.length, startToken, issueList });

afterEach(() => vi.unstubAllGlobals());

describe('River tickets', () => {
  it('reads the fields shown in the panel', () => {
    const { valid, tickets } = parseRiverIssues(body([issue({})]));
    expect(valid).toBe(true);
    expect(tickets[0]).toMatchObject({
      statusKey: 'pending',
      quantity: '405',
      po: '21ABCDEF',
      location: '201 C441',
      incorrectAsin: 'B0AAAAAAAA',
      correctAsin: 'B0BBBBBBBB',
      messageCount: 2,
      lastMessage: { from: 'login', text: 'son' },
    });
  });

  it('groups statuses and always shows an unknown one', () => {
    const keys = ['Work In Progress', 'WORK_IN_PROGRESS', 'Resolved', 'Closed', 'Yeni'].map(riverStatusKey);
    expect(keys).toEqual(['wip', 'wip', 'closed', 'closed', 'other']);
    const { tickets } = parseRiverIssues(body([issue({}), issue({ status: 'Resolved' }), issue({ status: 'Yeni' })]));
    const byDefault = filterTickets(tickets, new Set(DEFAULT_RIVER_STATUSES));
    expect(byDefault.shown.map((t) => t.status)).toEqual(['Pending', 'Yeni']);
    expect(byDefault).toMatchObject({ hiddenOpen: 0, hiddenClosed: 1 });
    expect(filterTickets(tickets, new Set(['closed']))).toMatchObject({ hiddenOpen: 1, hiddenClosed: 0 });
  });

  it('follows pages, caches a good answer and reports a login page', async () => {
    const fetchIssues = vi
      .fn()
      .mockResolvedValueOnce({ status: 'ok', text: '<html>login</html>' })
      .mockResolvedValueOnce({ status: 'ok', text: body([issue({})], 'next') })
      .mockResolvedValueOnce({ status: 'ok', text: body([issue({ id: 'id-2' })]) });
    const read = createRiverTicketReader({ fetchIssues });
    expect((await read('b0aaaaaaaa')).status).toBe('unexpected_response');
    expect((await read('B0AAAAAAAA')).tickets.map((t) => t.id)).toEqual(['id-1', 'id-2']);
    await read('B0AAAAAAAA');
    expect(fetchIssues).toHaveBeenCalledTimes(3);
    expect(fetchIssues).toHaveBeenLastCalledWith('B0AAAAAAAA', 'next');
  });

  it('sends the request River itself sends', async () => {
    const fetchMock = vi.fn(async () => new Response(body([]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await fetchRiverIssues('B0AAAAAAAA')).status).toBe('ok');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      filterCriteria: { locations: ['XSA9'], statuses: [], keyword: 'B0AAAAAAAA' },
      pageSize: 100,
      sortCriteria: { sortOrder: 'desc', sortBy: 'lastUpdatedDate' },
      startToken: null,
    });
  });
});
