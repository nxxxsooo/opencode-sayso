/** An rpc payload is JSON, which has no `undefined`: a field without a value is left out of it. */
export function defined<T extends Record<string, unknown>>(value: T): T {
  const kept = { ...value }
  for (const key in kept) if (kept[key] === undefined) delete kept[key]
  return kept
}
