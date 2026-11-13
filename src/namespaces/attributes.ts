/**
 * k9o.attributes — project-level attribute key/value store + ch04.
 *
 * Attributes are a per-project, per-collection key/value store scoped to the
 * extension's permission grants. Used for extension-level config and per-
 * collection metadata the extension manages.
 */

import type { Transport } from "../http.ts";
import type { ApiResponse, AttributeMap } from "../types.ts";

export type AttributesNamespace = {
  read(collection: string, key?: string): Promise<ApiResponse<AttributeMap>>;
  write(collection: string, key: string, value: unknown): Promise<void>;
};

export function makeAttributes(
  transport: Transport,
  projectSlug: string,
): AttributesNamespace {
  const base = (slug: string) =>
    `/@${projectSlug}/attributes/${slug}`;

  return {
    async read(collection, key) {
      const path = key ? `${base(collection)}/${key}` : base(collection);
      return transport.get<AttributeMap>(path);
    },

    async write(collection, key, value) {
      await transport.patch(`${base(collection)}`, { [key]: value });
    },
  };
}
