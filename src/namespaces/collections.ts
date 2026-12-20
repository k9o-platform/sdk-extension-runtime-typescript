/**
 * k9o.collections — collection-level read/write + ch04.
 *
 * Extensions read collection metadata (slug, name) and its schema descriptor, and can update
 * mutable collection properties where the manifest grants collections/write.
 */

import { camelResponse } from "../wire.ts";
import type { Transport } from "../http.ts";
import type { ApiResponse, Collection } from "../types.ts";

/** field-level at-rest protection descriptor; `null` on a column means unprotected. */
export type ColumnProtection = {
  encrypted: boolean;
  /** `inline` = Mode C (ciphertext in the row); `vault` = Mode D (vault token). */
  store: "inline" | "vault";
  blindIndexed: boolean;
  searchable: boolean;
  /** True when a reveal gate is present (its presence, not its rule). */
  revealGated: boolean;
};

export type CollectionSchemaColumn = {
  name: string;
  type: string;
  nullable: boolean;
  isPrimary: boolean;
  isUnique: boolean;
  default: string | null;
  vectorDimension: number | null;
  /** Platform-reserved column (name begins with `_`). */
  reserved: boolean;
  /** True for the collection's per-subject owner column (RC-6 erasure attribution). */
  isOwnerColumn: boolean;
  protection: ColumnProtection | null;
};

export type CollectionSchemaIndex = {
  name: string;
  columns: string[];
  type: string;
  unique: boolean;
  status: "active" | "building" | "invalid";
};

export type CollectionSchemaRelationship = {
  column: string;
  joinAlias: string;
  joinType: string;
  targetCollection: string;
};

/** The schema-introspection descriptor for one collection. */
export type CollectionSchema = {
  name: string;
  rowCount: number;
  rowCountIsExact: boolean;
  lastMigrationSlug: string | null;
  lastMigrationAppliedAt: string | null;
  /** The per-subject owner column, or null for a shared / non-per-subject collection. */
  ownerColumn: string | null;
  columns: CollectionSchemaColumn[];
  relationships: CollectionSchemaRelationship[];
  indexes: CollectionSchemaIndex[];
};

/**
 * One protected column of the project (`GET /@<project>/schema/protected-columns`): names and protection only,
 * never a value. Needs the `schema read ["protected_columns"]` grant.
 */
export type ProtectedColumn = {
  collection: string;
  column: string;
  store: string;
  searchable: boolean;
};

export type CollectionsNamespace = {
  read(): Promise<ApiResponse<Collection[]>>;
  /**
   * Schema descriptor for one collection (`GET /@<project>/schema/collections/<name>`).
   * Protection and `ownerColumn` are platform facts: take them from here, never from a caller.
   */
  schema(name: string): Promise<ApiResponse<CollectionSchema>>;
  /** The project's protected columns, names only (`GET /@<project>/schema/protected-columns`). Needs `schema read ["protected_columns"]`. */
  protectedColumns(): Promise<ApiResponse<ProtectedColumn[]>>;
  write(id: string, updates: Partial<Pick<Collection, "name">>): Promise<ApiResponse<Collection>>;
};

export function makeCollections(
  transport: Transport,
  projectSlug: string,
): CollectionsNamespace {
  const base = `/@${projectSlug}/collections`;

  return {
    read: async () => camelResponse<Collection[]>(await transport.get(base)),
    schema: async (name) =>
      camelResponse<CollectionSchema>(await transport.get(`/@${projectSlug}/schema/collections/${encodeURIComponent(name)}`)),
    protectedColumns: () => transport.get<ProtectedColumn[]>(`/@${projectSlug}/schema/protected-columns`),
    write: async (id, updates) => camelResponse<Collection>(await transport.patch(`${base}/${id}`, updates)),
  };
}
