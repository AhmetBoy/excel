import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeShiftItems } from '../shared/shiftItems.js';

// Analiz › Vardiya ürünleri against the real panel HTML, chrome.* faked.
const now = new Date();
const min = (m) => new Date(now.getTime() - m * 60_000).toISOString();
const row = (time, person, extra = {}) => ({
  time, op: 'M', person, asin: 'B0AAAAAAAA', fnSku: 'X0AAAAAAAA', lpn: null, quantity: 1,
  oldBin: 'tsXSA9000001', newBin: 'P-1-A219B151', oldOwner: 'inventory', newOwner: 'inventory',
  tool: 'FCStowAppWebsite', ...extra,
});

let local;
let sent;

beforeEach(async () => {
  const html = readFileSync(join(process.cwd(), 'sidepanel/sidepanel.html'), 'utf-8');
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  local = {
    stowReportSettings: { users: 'Ali ali\nVeli veli', startTime: '15:00', endTime: '23:00' },
    rozetScanState: { lastScanAt: min(2) },
    shiftItems: mergeShiftItems(
      undefined,
      [
        { login: 'ali', items: [row(min(1), 'ali'), row(min(2), 'ali', { lpn: 'LPNUIN00000001', quantity: 2 })] },
        { login: 'veli', items: [row(min(3), 'veli'), row(min(4), 'veli', { tool: 'MoveItemsApp', newBin: 'tsXSA9000002' })] },
      ],
      now
    ),
  };
  sent = [];
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in local).map((k) => [k, local[k]])) },
      onChanged: { addListener: () => {} },
    },
    runtime: { sendMessage: async (m) => sent.push(m) },
  });
  vi.resetModules();
  await import('../sidepanel/shiftItemsPanel.js');
});

afterEach(() => vi.unstubAllGlobals());

const rows = () => [...document.querySelectorAll('#ua-items-body tr')].map((tr) => [...tr.children].map((td) => td.textContent));

describe('Vardiya ürünleri', () => {
  it('opens with its own button, lists stows and filters LPN, person and tool', async () => {
    expect(document.getElementById('ua-items').hidden).toBe(true);
    document.getElementById('ua-items-button').click();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    // Reading stored rows only: nothing is asked of the background.
    expect(sent).toEqual([]);
    expect(rows()[1].slice(1, 7)).toEqual(['Ali', 'Stow', 'LPNUIN00000001', 'X0AAAAAAAA', 'B0AAAAAAAA', '2']);
    expect(document.getElementById('ua-items-info').textContent).toContain('3 satır · 4 adet · 2 LPN');

    const lpn = document.getElementById('ua-items-lpn');
    lpn.checked = true;
    lpn.dispatchEvent(new Event('change'));
    expect(rows()).toHaveLength(1);
    lpn.checked = false;
    lpn.dispatchEvent(new Event('change'));

    // Clicking a name in the summary shows only that person.
    const veli = [...document.querySelectorAll('#ua-items-summary tr')].find((tr) => tr.textContent.includes('veli'));
    veli.click();
    expect(rows().map((r) => r[1])).toEqual(['Veli']);

    const type = document.getElementById('ua-items-type');
    type.value = 'MoveItemsApp';
    type.dispatchEvent(new Event('change'));
    expect(rows()[0][2]).toBe('Taşıma · M');
    expect([...document.getElementById('ua-items-shift').options].map((o) => o.value)).toEqual(['current', 'previous', 'report']);
  });
});
