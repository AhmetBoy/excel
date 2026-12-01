// amazon.com.tr prices kept in chrome.storage.local, so they survive the
// service worker being stopped (Chrome stops it after ~30 s idle, which
// emptied the old in-memory cache). One key per ASIN, so two prices
// written at the same time never overwrite each other.

const KEY_PREFIX = 'amazonPrice:';

/**
 * @param {object} deps
 * @param {chrome.storage.StorageArea} deps.storage - chrome.storage.local
 * @param {number} deps.ttlMs - how long an answer is kept
 * @param {() => number} [deps.now]
 */
export function createAmazonPriceCache({ storage, ttlMs, now = Date.now }) {
  return {
    /** @returns {Promise<object|null>} the cached result, null when missing or old */
    async get(asin) {
      const key = KEY_PREFIX + asin;
      const entry = (await storage.get(key))[key];
      if (!entry || now() - entry.at >= ttlMs) return null;
      return entry.result;
    },

    async set(asin, result) {
      await storage.set({ [KEY_PREFIX + asin]: { at: now(), result } });
    },

    /** Removes expired prices (run once when the service worker starts). */
    async prune() {
      const all = await storage.get(null);
      const old = Object.keys(all).filter((key) => key.startsWith(KEY_PREFIX) && !(now() - all[key]?.at < ttlMs));
      if (old.length > 0) await storage.remove(old);
      return old.length;
    },
  };
}
