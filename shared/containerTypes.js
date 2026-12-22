// Product scan: where the product is, per kind of container (tsX, csX, paX,
// VT, bin), as counts and as a filter of the table.

export const CONTAINER_TYPES = [
  { key: 'vt', label: 'VT', match: /^vt/i },
  { key: 'cret', label: 'tsCRET / SCCRET', match: /^(ts|sc)cret/i },
  { key: 'ts', label: 'tsX', match: /^tsx/i },
  { key: 'cs', label: 'csX', match: /^csx/i },
  { key: 'pa', label: 'paX', match: /^pax/i },
  { key: 'bin', label: 'Lokasyon', match: /^[A-Z]{1,3}-\d{1,3}-[A-Z0-9]+$/i },
];
const OTHER = { key: 'other', label: 'Diğer' };
// Panel order: totes first, then bins, VT and the rest.
const ORDER = ['ts', 'cs', 'cret', 'pa', 'bin', 'vt', 'other'];

/** 'ts' | 'cs' | 'cret' | 'pa' | 'bin' | 'vt' | 'other', null without a container. */
export function containerTypeOf(container) {
  const value = (container ?? '').trim();
  if (!value) return null;
  return (CONTAINER_TYPES.find((type) => type.match.test(value)) ?? OTHER).key;
}

/**
 * @param {object[]} rows
 * @returns {{ containers: number, units: number, types: Array<{ key: string, label: string, containers: number, units: number }> }}
 */
export function summarizeContainers(rows) {
  const groups = new Map();
  for (const row of rows ?? []) {
    const key = containerTypeOf(row.container);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { ids: new Set(), units: 0 });
    const group = groups.get(key);
    group.ids.add(row.container.trim().toUpperCase());
    const quantity = Number.parseInt(row.quantity, 10);
    if (Number.isFinite(quantity)) group.units += quantity;
  }
  const types = ORDER.filter((key) => groups.has(key)).map((key) => ({
    key,
    label: (CONTAINER_TYPES.find((type) => type.key === key) ?? OTHER).label,
    containers: groups.get(key).ids.size,
    units: groups.get(key).units,
  }));
  return {
    containers: types.reduce((sum, type) => sum + type.containers, 0),
    units: types.reduce((sum, type) => sum + type.units, 0),
    types,
  };
}

/** Rows of the chosen kinds; an empty choice keeps every row. */
export function filterByContainerType(rows, keys) {
  if (!keys || keys.size === 0) return rows;
  return rows.filter((row) => keys.has(containerTypeOf(row.container)));
}
