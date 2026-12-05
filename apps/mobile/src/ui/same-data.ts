/**
 * Whether two values hold the same data: equal primitives, or arrays and plain objects whose
 * entries hold the same data. Anything else (a function, a Map, a React element) is the same only
 * if it is the very same value, so a caller deciding whether to redraw redraws when unsure.
 *
 * For the live workout's rows, whose sets and figures are read afresh on every change: a row whose
 * data reads the same needn't redraw.
 */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameData(item, b[i]));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

function isPlain(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && !("$$typeof" in value);
}
