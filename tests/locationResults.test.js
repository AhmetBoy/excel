// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { productIds, renderLocationResults } from '../sidepanel/locationResults.js';

const row = (overrides) => ({ container: 'P-1-A200A100', asin: 'B0TEST0001', fnSku: 'B0TEST0001', lpn: null, quantity: '1', ...overrides });

describe('product ids in a bin card', () => {
  it('LPN first, then X ASIN, then the B ASIN', () => {
    const rows = [row({ fnSku: 'X00TEST001', quantity: '2' }), row({ lpn: 'LPNUIN1', fnSku: 'X00TEST001' })];
    expect(productIds({ asin: 'B0TEST0001', rows }).map((i) => i.code)).toEqual(['LPNUIN1', 'X00TEST001', 'B0TEST0001']);
  });

  it('only the B ASIN when that is all there is', () => {
    expect(productIds({ asin: 'B0TEST0001', rows: [row({})] }).map((i) => i.label)).toEqual(['ASIN']);
  });

  it('the card heading shows the highest-priority id', () => {
    const target = document.createElement('div');
    renderLocationResults(target, {
      kind: 'location',
      toteNumber: 'P-1-A200A100',
      rows: [row({ fnSku: 'X00TEST001', quantity: '3' })],
      locationHistory: [],
      sourceStatus: { history: 'ok' },
    });
    expect(target.querySelector('.product-head strong').textContent).toBe('X ASIN: X00TEST001');
    expect(target.querySelector('.product-ids').textContent).toBe('ASIN: B0TEST0001');
  });
});
