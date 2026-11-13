/**
 * k9o.documents — data access namespace + ch04 data pillar.
 *
 * Composed against manifest-declared permission scope triples
 * EXTENSION_PERMISSION_DENIED (403) is thrown by RuntimeKError if the manifest
 * did not grant the required (documents, action, qualifier) triple.
 *
 * Endpoint paths: the gateway's data-plane record routes, `/@<project>/data/<collection>`.
 * That is the surface the extension grant gate classifies (`classifyForGrant`: `/data/<col>` GET is
 * `(documents, read, <col>)`, POST/PUT/PATCH is write, DELETE is delete) and the one the callback bridge
 * allow-lists. The earlier `/collections/<c>/documents` path has no gateway route.
 */

import type { Transport } from "../http.ts";
import { QueuedWriteError } from "../kerror.ts";
import type { ApiResponse, Document, DocumentFilter } from "../types.ts";

export type DocumentsNamespace = {
  read(
    collection: string,
    filter?: DocumentFilter,
  ): Promise<ApiResponse<Document[]>>;
  /** Throws `QueuedWriteError` when a project approval policy queued the write instead of applying it. */
  write(collection: string, data: Document): Promise<ApiResponse<Document>>;
  /**
   * Insert-or-ignore create with a caller-supplied row `id`, so a retry after a lost reply stores one row.
   * `created` is true when this call stored the row (201) and false when the id already existed (200): the
   * stored row comes back and `data` is NOT applied. A gateway that does not yet reject a replay whose columns differ
   * from the stored row (409, no row returned) answers 200 there too, so a differing replay keeps the first values
   * silently; on a gateway that does, that call throws `KError` with the 409. Do not rely on retry being safe against
   * a gateway without the 409. An older gateway also answers 200 for a new row, so `created` is meaningful only
   * against a gateway that answers 201 for one.
   * Throws `QueuedWriteError` when a project approval policy queued the write; a retry may queue a second case.
   */
  insert(collection: string, data: Document & { id: string }): Promise<ApiResponse<Document> & { created: boolean }>;
  /** Throws `QueuedWriteError` when a project approval policy queued the delete instead of applying it. */
  delete(collection: string, id: string): Promise<void>;
};

/** The gateway's reserved list-query keys: a filter column with one of these names would be read as a control. */
const RESERVED_QUERY_KEYS = new Set([
  "limit", "cursor", "count", "select", "order", "single", "range", "or", "aggregate", "embed",
  "textSearch", "textSearchLanguage", "textSearchType", "vectorSearch", "vectorMetric", "vectorLimit",
  "reveal", "revealPurpose", "deleted",
]);
const COLUMN = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
/** Compared case-insensitively: whether the gateway matches a reserved key exactly is not something the SDK relies on. */
const RESERVED_LOWER = new Set([...RESERVED_QUERY_KEYS].map((k) => k.toLowerCase()));

/** `eq` map to the gateway's `?<col>=<op>.<value>` filter grammar. Refuses what it cannot say exactly. */
function filterParams(eq: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  for (const [col, v] of Object.entries(eq)) {
    if (!COLUMN.test(col)) throw new TypeError(`documents.read: filter column "${col}" is not a valid column name`);
    if (RESERVED_LOWER.has(col.toLowerCase())) throw new TypeError(`documents.read: filter column "${col}" collides with a reserved list parameter`);
    if (v === null) out.push([col, "is.null"]);
    else if (typeof v === "number" && !Number.isFinite(v)) throw new TypeError(`documents.read: filter value for "${col}" must be a finite number`);
    else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out.push([col, `eq.${String(v)}`]);
    else throw new TypeError(`documents.read: filter value for "${col}" must be a string, number, boolean or null`);
  }
  return out;
}

/** A path segment must name something: `.`, `..` and the empty string are path operators or nothing, never a collection or id. */
export function segment(what: "collection" | "id", v: unknown): string {
  if (typeof v !== "string" || v === "" || v === "." || v === "..") {
    throw new TypeError(`documents: ${what} must be a non-empty name, not "." or ".."`);
  }
  return encodeURIComponent(v);
}

/** A direct write the gateway queued answers 202 `{ data: { id, status: "pending_approval" } }` (`gateSingleRecordWrite`). */
function refuseQueued(operation: string, collection: string, res: unknown): void {
  const data = (res as { data?: { id?: unknown; status?: unknown } } | undefined)?.data;
  if (data?.status === "pending_approval") {
    throw new QueuedWriteError(operation, collection, typeof data.id === "string" ? data.id : null);
  }
}

export function makeDocuments(
  transport: Transport,
  projectSlug: string,
): DocumentsNamespace {
  const base = (collection: string) => `/@${projectSlug}/data/${segment("collection", collection)}`;

  return {
    async read(collection, filter) {
      const params = new URLSearchParams();
      if (filter?.limit) params.set("limit", String(filter.limit));
      if (filter?.cursor) params.set("cursor", filter.cursor);
      if (filter?.eq) for (const [k, v] of filterParams(filter.eq)) params.append(k, v);
      const qs = params.size > 0 ? `?${params.toString()}` : "";
      return transport.get<Document[]>(`${base(collection)}${qs}`);
    },

    async write(collection, data) {
      const { id, ...rest } = data as Document & { id?: unknown };
      // A present non-string id must not fall through to a create: an intended update would insert a row.
      if (id !== undefined && typeof id !== "string") {
        throw new TypeError("documents.write: id must be a string when present");
      }
      if (typeof id === "string") {
        // The id is the path; the body carries only the fields to change.
        const res = await transport.patch<Document>(`${base(collection)}/${segment("id", id)}`, rest);
        refuseQueued("write", collection, res);
        return res;
      }
      const res = await transport.post<Document>(base(collection), data);
      refuseQueued("write", collection, res);
      return res;
    },

    async insert(collection, data) {
      const id = (data as { id?: unknown } | null)?.id;
      if (typeof id !== "string") throw new TypeError("documents.insert: id must be a string");
      segment("id", id);
      const { status, body } = await transport.postWithStatus<Document>(`${base(collection)}?onConflict=ignore`, data);
      refuseQueued("insert", collection, body);
      return { ...body, created: status === 201 };
    },

    async delete(collection, id) {
      // The transport types a DELETE as void, but the gateway answers a queued delete with a 202 body.
      const res: unknown = await transport.delete_(`${base(collection)}/${segment("id", id)}`);
      refuseQueued("delete", collection, res);
    },
  };
}
