import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultConfig, CONFIG_KEY, SESSION_KEY } from '../shared/access.js';

// The Lokasyon tab against the real panel HTML, with chrome.* faked.
const BIN = 'P-1-A219D220';
const ticket = (status, statusKey) => ({ id: status, title: 'Barcode links wrong item', status, statusKey, messageCount: 0 });

let session;
let local;
let changeListeners;
let sent;

function area(store) {
  return {
    get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in store).map((k) => [k, store[k]])),
    set: async (values) => Object.assign(store, values),
  };
}

const answers = {
  BIN_INVENTORY: {
    status: 'ok',
    products: [{ asin: 'B0AAAAAAAA', fcSku: 'ZZ1', highValue: true, expirationDate: '2020-01-31', status: 'ok' }],
    records: [
      { asin: 'B0AAAAAAAA', fcSku: 'ZZ1', quantity: '2', consumer: 'PENDING_RESEARCH' },
      { asin: 'B0BBBBBBBB', fcSku: 'ZZ2', quantity: '1', consumer: 'UNOWNED' },
    ],
  },
  PENDING_HISTORY: {
    status: 'ok',
    complete: true,
    others: [],
    events: [{ at: '10.12.2026 13:00', person: 'aft-person', quantity: 2, tool: 'SomeTool', container: BIN }],
  },
  RIVER_TICKETS: { status: 'ok', tickets: [ticket('Pending', 'pending'), ticket('Resolved', 'closed')] },
};

async function login(role) {
  session[SESSION_KEY] = { role };
  for (const listener of changeListeners) listener({ [SESSION_KEY]: { newValue: { role } } }, 'session');
  await vi.waitFor(() =>
    expect(document.getElementById('locbar-barcodes-label').hidden).toBe(role !== 'admin')
  );
}

beforeEach(async () => {
  const html = readFileSync(join(process.cwd(), 'sidepanel/sidepanel.html'), 'utf-8');
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  session = { [SESSION_KEY]: { role: 'tam' } };
  local = {
    [CONFIG_KEY]: await createDefaultConfig(),
    // Ticked earlier by an admin on this machine.
    locationBarcodeOptions: { showBarcodes: true },
    locationBarcodeQuery: 'P-1-A219D',
    'stowMap:floors': { 1: { fileName: 'BinStatus.csv' } },
  };
  changeListeners = [];
  sent = [];
  vi.stubGlobal('chrome', {
    storage: { local: area(local), session: area(session), onChanged: { addListener: (fn) => changeListeners.push(fn) } },
    runtime: {
      sendMessage: async (message) => {
        sent.push(message);
        return answers[message.type];
      },
    },
  });
  vi.resetModules();
  vi.doMock('../shared/stowMap.js', async (original) => ({ ...(await original()), expandBin: (bin) => bin }));
  local['stowMap:floor:1'] = {
    bins: [{ id: BIN, floor: '1', tower: 'A', aisle: 219, shelf: 'D', position: 220, totalUnits: 3, unique: 2, canHoldHrv: false }],
  };
  await import('../sidepanel/locationBarcodeTab.js');
  await vi.waitFor(() => expect(document.querySelectorAll('#locbar-river-statuses input')).toHaveLength(5));
  document.getElementById('locbar-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector('.locbar-bin')).not.toBeNull());
});

afterEach(() => {
  vi.doUnmock('../shared/stowMap.js');
  vi.unstubAllGlobals();
});

describe('Lokasyon', () => {
  it('is its own tab, no longer inside Barkod', () => {
    expect(document.querySelector('.tab[data-tab="location"]').textContent).toBe('Lokasyon');
    expect(document.querySelector('#tab-location #locbar-form')).not.toBeNull();
    expect(document.querySelector('#tab-barcode #barcode-form')).not.toBeNull();
    expect(document.querySelector('#tab-barcode #locbar-form')).toBeNull();
  });

  it('shows codes as text; only admin can see barcodes', async () => {
    const barcodes = () => document.querySelectorAll('#locbar-output .barcode').length;
    expect(barcodes()).toBe(0);
    expect(document.querySelector('.locbar-code').textContent).toBe(BIN);
    await login('admin');
    expect(barcodes()).toBe(1);
    const box = document.getElementById('locbar-barcodes');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(barcodes()).toBe(0);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(barcodes()).toBe(1);
    await login('tam');
    expect(barcodes()).toBe(0);
  });

  it('adds who made it pending and the River tickets to pending products only', async () => {
    document.querySelector('.locbar-products-button').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.river-ticket')).toHaveLength(1));
    expect(document.querySelectorAll('.locbar-product')).toHaveLength(2);
    expect(document.querySelectorAll('.pending-info')).toHaveLength(1);
    expect(document.querySelector('.pending-event').textContent).toBe('aft-person · 10.12.2026 13:00 · 2 adet · SomeTool');
    expect(document.querySelector('.pending-info').textContent).toContain('Seçim dışı: 1 kapalı ticket.');
    expect(sent).toContainEqual({ type: 'PENDING_HISTORY', bin: BIN, query: 'ZZ1', asin: 'B0AAAAAAAA', quantity: 2 });
    expect(sent).toContainEqual({ type: 'RIVER_TICKETS', asin: 'B0AAAAAAAA' });

    // Changing the statuses filters what was read, without a new request.
    const count = sent.length;
    const closed = [...document.querySelectorAll('#locbar-river-statuses input')].at(-1);
    closed.checked = true;
    closed.dispatchEvent(new Event('change'));
    expect(document.querySelectorAll('.river-ticket')).toHaveLength(2);
    expect(sent).toHaveLength(count);
    expect(local.locationBarcodeOptions.riverStatuses).toContain('closed');
  });

  it('does not search when an option is ticked, only with Göster', async () => {
    const card = document.querySelector('.locbar-bin');
    const box = document.getElementById('locbar-pending');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('.locbar-bin')).toBe(card);
    expect(sent).toEqual([]);
    expect(local.locationBarcodeOptions.pendingOnly).toBe(true);
  });

  it('cancels a long search with İptal or Esc', async () => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    chrome.runtime.sendMessage = async (message) => {
      sent.push(message);
      if (message.type === 'BIN_INVENTORY') await held;
      return answers[message.type];
    };
    expect(document.querySelector('.locbar-cancel').hidden).toBe(true);
    // Products are fetched by "Göster" with "Ürün bilgilerini otomatik getir" on.
    document.getElementById('locbar-auto-products').checked = true;
    document.getElementById('locbar-form').requestSubmit();
    await vi.waitFor(() => expect(document.querySelector('.locbar-cancel').hidden).toBe(false));
    const cancel = document.querySelector('.locbar-cancel');
    // Esc only counts while the Lokasyon tab is on screen.
    const tab = document.getElementById('tab-location');
    tab.hidden = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cancel.hidden).toBe(false);
    tab.hidden = false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cancel.hidden).toBe(true);
    expect(document.getElementById('locbar-status').textContent).toContain('arama iptal edildi · 0/1 bin');

    // The bin already asked for still arrives, but nothing more is asked.
    release();
    await vi.waitFor(() => expect(document.querySelector('.pending-info').textContent).toContain('Arama iptal edildi'));
    expect(sent.some((m) => m.type === 'PENDING_HISTORY' || m.type === 'RIVER_TICKETS')).toBe(false);
    expect(document.getElementById('locbar-status').textContent).toContain('1/1 bin kontrol edildi');

    // "Ürünler" afterwards works normally.
    document.querySelector('.locbar-products-button').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.river-ticket')).toHaveLength(1));
  });

  it('counts people and tools, filters by them and exports what is shown', async () => {
    let blob;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (value) => ((blob = value), 'blob:x'), revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const exportRows = async () => {
      [...document.querySelectorAll('.locbar-toolbar button')].find((b) => b.textContent.includes('CSV')).click();
      const text = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsText(blob);
      });
      return text.trim().split('\r\n').slice(1);
    };

    document.querySelector('.locbar-products-button').click();
    await vi.waitFor(() => expect(document.querySelectorAll('.pending-report input')).toHaveLength(2));
    expect(document.querySelector('.pending-report').textContent).toContain('aft-person · 2 adet · 1 ürün (SomeTool: 2)');
    expect(document.querySelector('.pending-skt').textContent).toBe('SKT: 31.01.2020 (geçmiş)');
    expect(await exportRows()).toHaveLength(2);

    const shown = () => document.querySelectorAll('.locbar-product:not(.pending-filtered-out)').length;
    const count = sent.length;
    document.querySelector('.pending-report input').click();
    expect(shown()).toBe(1);
    const rows = await exportRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('P-1-A219D220;B0AAAAAAAA;B0AAAAAAAA;ZZ1;;Evet;2;31.01.2020;geçmiş;Evet;aft-person;10.12.2026 13:00;SomeTool;2;');
    document.querySelector('.pending-report button').click();
    expect(shown()).toBe(2);
    expect(sent).toHaveLength(count);
    click.mockRestore();
  });
});
