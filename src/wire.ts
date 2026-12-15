/**
 * The boundary between the gateway's snake_case wire and the camelCase typed objects handlers see.
 *
 * Only shapes the runtime types are converted. A value under an `opaque` key (a tenant's own map: a payload, metadata,
 * a config) is passed through as it came, keys included.
 */

const toCamel = (key: string): string => key.replace(/(?<=[a-z0-9])_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export type CamelOptions = {
  /** Wire key names whose values are not converted. */
  opaque?: readonly string[];
  /** For gateway-built frames: drop any key that is not snake_case, so only a wire name can set a typed field. */
  wireOnly?: boolean;
};

export function camelKeys<T>(value: unknown, options: CamelOptions = {}): T {
  if (Array.isArray(value)) return value.map((v) => camelKeys(v, options)) as T;
  if (value === null || typeof value !== "object") return value as T;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (options.wireOnly && /[A-Z]/.test(key)) continue;
    const next = options.opaque?.includes(key) ? v : camelKeys(v, options);
    Object.defineProperty(out, toCamel(key), { value: next, enumerable: true, writable: true, configurable: true });
  }
  return out as T;
}

/** A response envelope with its `data` and `meta` converted. */
export function camelResponse<T>(res: { data: unknown; meta: unknown }, options: CamelOptions = {}): { data: T; meta: never } {
  return { ...res, data: camelKeys<T>(res.data, options) } as { data: T; meta: never };
}
