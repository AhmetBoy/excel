import { afterEach, describe, expect, it, vi } from 'vitest';
import { fcResearchFetch } from '../background/services/fcResearchFetch.js';

const answer = (status, headers = {}) => ({ status, ok: status < 400, headers: { get: (k) => headers[k] ?? null } });
const noWait = { wait: async () => {} };

afterEach(() => vi.unstubAllGlobals());

describe('fcResearchFetch', () => {
  it('asks again after a busy answer (429 / 5xx) and returns the good one', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(429)).mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200));
    vi.stubGlobal('fetch', fetch);
    expect((await fcResearchFetch('u', {}, noWait)).status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not retry an answer that will not change (403, 404) and gives up after the retries', async () => {
    const fetch = vi.fn().mockResolvedValue(answer(403));
    vi.stubGlobal('fetch', fetch);
    expect((await fcResearchFetch('u', {}, noWait)).status).toBe(403);
    expect(fetch).toHaveBeenCalledTimes(1);

    const busy = vi.fn().mockResolvedValue(answer(500));
    vi.stubGlobal('fetch', busy);
    expect((await fcResearchFetch('u', {}, noWait)).status).toBe(500);
    expect(busy).toHaveBeenCalledTimes(4);
  });

  it('keeps at most 6 requests in flight', async () => {
    let inFlight = 0;
    let most = 0;
    vi.stubGlobal('fetch', async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return answer(200);
    });
    await Promise.all(Array.from({ length: 20 }, () => fcResearchFetch('u', {}, noWait)));
    expect(most).toBe(6);
  });
});
