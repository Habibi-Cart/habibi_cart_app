/** Retain identities of unchanged JSON-like API data so idle polling does not rebuild reports.
 * Compare every own field, including edits that do not change an order's fingerprint/date. */
export function reuseOrderData<T>(previous: T | undefined, next: T): T {
  if (Object.is(previous, next)) return previous as T;
  if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object') return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    let values: unknown[] | undefined = previous.length === next.length ? undefined : next.slice();
    for (let index = 0; index < next.length; index++) {
      const value = reuseOrderData(previous[index], next[index]);
      if (!Object.is(value, previous[index]) && !values) {
        values = next.slice();
        for (let earlier = 0; earlier < index; earlier++) values[earlier] = previous[earlier];
      }
      if (values) values[index] = value;
    }
    return (values ?? previous) as T;
  }
  if (Array.isArray(previous) || Array.isArray(next)) return next;
  if (Object.getPrototypeOf(previous) !== Object.prototype || Object.getPrototypeOf(next) !== Object.prototype) return next;
  const before = previous as Record<string, unknown>, after = next as Record<string, unknown>;
  const keys = Object.keys(after), beforeKeys = Object.keys(before);
  let values: Record<string, unknown> | undefined = keys.length === beforeKeys.length ? undefined : { ...after };
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    const exists = Object.hasOwn(before, key);
    const value = exists ? reuseOrderData(before[key], after[key]) : after[key];
    if ((!exists || !Object.is(value, before[key])) && !values) {
      values = { ...after };
      for (let earlier = 0; earlier < index; earlier++) values[keys[earlier]] = before[keys[earlier]];
    }
    if (values) values[key] = value;
  }
  return (values ?? previous) as T;
}
