const KEY_NAMES = new Set(['d', 'privateKey', 'pkcs8', 'jwk']);

/**
 * True when any object in the body, at any depth, has an own key named like private key material.
 * The input is a parsed JSON value: only own enumerable string keys are read. Symbols,
 * non-enumerable keys, Map and Date are out of scope.
 * Iterative with a visited set, so a very deep, cyclic or shared body ends and cannot overflow the stack.
 */
export function hasKeyMaterial(body: unknown): boolean {
  const stack: unknown[] = [body];
  const seen = new WeakSet<object>();
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null || seen.has(v)) continue;
    seen.add(v);
    for (const k of Object.keys(v)) {
      if (KEY_NAMES.has(k)) return true;
      stack.push((v as Record<string, unknown>)[k]);
    }
  }
  return false;
}
