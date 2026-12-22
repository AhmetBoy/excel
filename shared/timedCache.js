/**
 * Small in-memory cache of async reads, so the same product in several bins
 * is asked once. Calls made while a read is running share it; a result that
 * `keep` rejects (a failed request) is asked again next time.
 *
 * @param {{ ttlMs: number, max: number, keep: (result: any) => boolean, now?: () => number }} options
 */
export function createTimedCache({ ttlMs, max, keep, now = Date.now }) {
  const entries = new Map();
  return function read(key, load) {
    const cached = entries.get(key);
    if (cached && now() - cached.at < ttlMs) return cached.promise;
    entries.delete(key);
    if (entries.size >= max) entries.delete(entries.keys().next().value);

    const entry = { at: now(), promise: null };
    const forget = () => {
      if (entries.get(key) === entry) entries.delete(key);
    };
    entry.promise = Promise.resolve()
      .then(load)
      .then(
        (result) => {
          if (!keep(result)) forget();
          return result;
        },
        (error) => {
          forget();
          throw error;
        }
      );
    entries.set(key, entry);
    return entry.promise;
  };
}
