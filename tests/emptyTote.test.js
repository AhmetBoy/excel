// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyzeEmptyTote, findInEmptyToteVts, virtualContainerOf } from '../shared/emptyTote.js';
import { renderEmptyTote, renderVtMatches } from '../sidepanel/emptyTote.js';

const TOTE = 'tsXSA902124';
const VT = 'vttsXSA902124';
const row = (minute, overrides = {}) => ({
  time: `2026-12-02T08:${String(minute).padStart(2, '0')}:00.000Z`,
  op: 'M',
  asin: 'B0TEST0001',
  fnSku: 'X00TEST001',
  quantity: 1,
  person: 'stowerx',
  oldBin: TOTE,
  newBin: 'P-4-A219B151',
  oldOwner: 'inventory',
  newOwner: 'inventory',
  tool: 'FCStowAppWebsite',
  ...overrides,
});
const drop = (minute, overrides = {}) => row(minute, { newBin: VT, tool: 'SomeTool', person: 'dropper', ...overrides });

describe('analyzeEmptyTote', () => {
  it("lists rows into the tote's own VT, newest first", () => {
    const { vtMoves } = analyzeEmptyTote([drop(1), row(4), drop(5), drop(6, { newBin: 'vttsXSA909999' })], TOTE);
    expect(vtMoves.map((m) => [m.person, m.to])).toEqual([['dropper', VT], ['dropper', VT]]);
    expect(vtMoves[0].timeMs).toBeGreaterThan(vtMoves[1].timeMs);
  });

  it('shows the last stow, also a failed one with its extra A row', () => {
    expect(analyzeEmptyTote([row(1), row(2, { asin: 'B0LAST0001' })], TOTE).lastStow).toMatchObject({
      asin: 'B0LAST0001',
      failed: false,
    });
    const ps = { oldOwner: 'PROBLEM_SOLVE', newOwner: 'PROBLEM_SOLVE' };
    const failed = analyzeEmptyTote([row(3, { op: 'A', newBin: null, tool: 'EachStow' }), row(3, ps)], TOTE);
    expect(failed.lastStow).toMatchObject({ failed: true, to: 'P-4-A219B151' });
  });

  it('last action that is not a stow, and no rows at all', () => {
    const moved = analyzeEmptyTote([row(1), row(2, { tool: 'MoveItemsApp', newBin: 'tsXSA900001' })], TOTE);
    expect(moved.lastStow).toBeNull();
    expect(moved.lastAction).toMatchObject({ tool: 'MoveItemsApp' });
    expect(analyzeEmptyTote([], TOTE)).toEqual({ vtContainer: VT, vtMoves: [], lastStow: null, lastAction: null });
  });
});

it('virtualContainerOf prefixes a tote once', () => {
  expect(virtualContainerOf(TOTE)).toBe(VT);
  expect(virtualContainerOf(VT)).toBe(VT);
});

describe('findInEmptyToteVts / renderVtMatches', () => {
  const product = (container, quantity, extra = {}) => ({
    container, quantity, asin: 'B0TEST0001', fnSku: 'X00TEST001', title: 'Test ürünü', imageUrl: 'https://example.com/a.jpg', ...extra,
  });
  const entry = { tote: TOTE, history: analyzeEmptyTote([drop(5)], TOTE) };

  it('finds only units in the VT of a remembered tote, with who dropped them', () => {
    const rows = [product(VT, '2'), product(VT.toUpperCase(), '1'), product('vttsXSA909999', '4'), product(TOTE, '5')];
    const matches = findInEmptyToteVts(rows, [entry]);
    expect(matches).toMatchObject([{ tote: TOTE, vtContainer: VT, quantity: 3, move: { person: 'dropper', tool: 'SomeTool' } }]);
    expect(findInEmptyToteVts(rows, [])).toEqual([]);
  });

  it('works without History', () => {
    expect(findInEmptyToteVts([product(VT, '1')], [{ tote: TOTE, history: null }])).toMatchObject([{ quantity: 1, move: null }]);
  });

  it('orange box says how many units to take in from which tote', () => {
    const target = document.createElement('section');
    renderVtMatches(target, findInEmptyToteVts([product(VT, '2')], [entry]));
    const text = target.querySelector('.empty-tote-vt').textContent;
    for (const part of [`${TOTE} tote'undan 2 adet`, 'Sideline', VT, 'B0TEST0001', 'SomeTool', 'dropper']) {
      expect(text).toContain(part);
    }
    expect(target.querySelector('img').src).toBe('https://example.com/a.jpg');
  });
});

describe('renderEmptyTote', () => {
  const render = (rows, extra = {}) => {
    const target = document.createElement('section');
    renderEmptyTote(target, { status: 'ok', products: {}, ...analyzeEmptyTote(rows, TOTE), ...extra });
    return target;
  };

  it('last stow, no history and a failed request', () => {
    expect(render([row(1)]).querySelector('.empty-tote-stow').textContent).toContain('stowerx');
    expect(render([]).textContent).toContain('kaydı yok');
    expect(render([], { status: 'network_error' }).textContent).toContain('okunamadı');
    expect(render([]).textContent).toContain('ürünü okutun');
  });
});
