// Every FC Research request goes through here. A Lokasyon search, the
// pending histories and the Rozet scan together sent too many requests at
// once and some came back as errors (request_failed, 2026-12-23): some bins
// read, some didn't. So:
//   - at most MAX_PARALLEL requests are in flight, the rest wait their turn;
//   - an answer that means "busy" (429, 5xx) or a dropped connection is
//     asked again after a short pause (Retry-After is respected).

const MAX_PARALLEL = 6;
const RETRY_DELAYS_MS = [1000, 2500, 5000];
const MAX_RETRY_AFTER_MS = 10_000;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

let running = 0;
const waiting = [];

async function slot() {
  if (running < MAX_PARALLEL) {
    running += 1;
    return;
  }
  await new Promise((resolve) => waiting.push(resolve));
}

function release() {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

function retryDelay(response, attempt) {
  const seconds = Number(response?.headers?.get?.('Retry-After'));
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  // A little jitter so the waiting requests don't all come back together.
  return RETRY_DELAYS_MS[attempt] + Math.floor(Math.random() * 300);
}

/**
 * fetch() for FC Research with a shared limit and retries.
 * @param {string} url
 * @param {RequestInit} init
 * @param {{ wait?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<Response>} the last answer; throws the last network error
 */
export async function fcResearchFetch(url, init, { wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    await slot();
    let response;
    let error;
    try {
      response = await fetch(url, init);
    } catch (e) {
      error = e;
    } finally {
      release();
    }
    const retry = error ? true : RETRY_STATUSES.has(response.status);
    if (!retry || attempt >= RETRY_DELAYS_MS.length) {
      if (error) throw error;
      return response;
    }
    await wait(retryDelay(response, attempt));
  }
}
