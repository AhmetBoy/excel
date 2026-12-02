// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { containerTypeOf, filterByContainerType, summarizeContainers } from '../shared/containerTypes.js';
import { renderContainerFilter } from '../sidepanel/productExtras.js';

const rows = [
  { container: 'tsXSA902124', quantity: '2' },
  { container: 'csXhbyjrsav', quantity: '3' },
  { container: 'csXhbyjrsav', quantity: '1' },
  { container: 'csXhhniwq73', quantity: '5' },
  { container: 'paX123', quantity: '10' },
  { container: 'P-1-A200A100', quantity: '1' },
  { container: 'vttsXSA902124', quantity: '1' },
  { container: 'ws-rcv-04-05', quantity: '1' },
  { container: null, quantity: '9' },
];

describe('container types', () => {
  it('tells the kinds apart', () => {
    expect(rows.map((r) => containerTypeOf(r.container))).toEqual(['ts', 'cs', 'cs', 'cs', 'pa', 'bin', 'vt', 'other', null]);
  });

  it('counts distinct containers and units, and filters', () => {
    const summary = summarizeContainers(rows);
    expect(summary).toMatchObject({ containers: 7, units: 24 });
    expect(summary.types.find((t) => t.key === 'cs')).toEqual({ key: 'cs', label: 'csX', containers: 2, units: 9 });
    expect(filterByContainerType(rows, new Set(['cs', 'pa']))).toHaveLength(4);
    expect(filterByContainerType(rows, new Set())).toBe(rows);
  });

  it('chips toggle the choice', () => {
    const target = document.createElement('div');
    const selected = new Set();
    const onChange = vi.fn();
    renderContainerFilter(target, rows, selected, onChange);
    const csx = () => [...target.querySelectorAll('button')].find((b) => b.textContent.startsWith('csX'));
    csx().click();
    expect([...selected]).toEqual(['cs']);
    expect(csx().classList.contains('active')).toBe(true);
    csx().click();
    expect(selected.size).toBe(0);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
