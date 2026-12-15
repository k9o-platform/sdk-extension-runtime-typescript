/**
 * k9o.vectors — pre-computed vector upsert + KNN search.
 *
 * Batch-upserts pre-computed embedding rows into an extension-owned derived
 * collection, and searches over them by cosine/euclidean/dot similarity. The
 * `collection` argument MUST be the extension's own `_`-prefixed derived
 * collection slug (gateway enforces ownership; opaque substrate access is
 * retired guard). SDK enforces the `_`-prefix rule before
 * making any network call — K9O_VECTORS_COLLECTION_GUARD is thrown
 * synchronously on violation, same message pattern for both verbs.
 *
 * `subjectIds` (write-contract v1) — required
 * IFF the row derives from a subject-bearing source; exempt for a provably
 * `shared` (non-PII) source collection. Cardinality-1, `eu_<base62>` format
 * when present. The gateway itself is schema-optional + handler-enforced
 * (fail-closed: unresolvable/unclassed source = required) so a generic shape
 * error never masks the specific `K9O_VECTOR_SUBJECT_ATTRIBUTION_REQUIRED`
 * code — the SDK type mirrors that conditionality rather than over-requiring.
 *
 * The general `from.vectorSearch` builder is a separate,
 * broader gateway surface and is not part of this namespace — `vectors.search`
 * is the derived-collection retrieval sibling of `vectors.upsert`.
 *
 * `fromRead` (upsert option) — rows derived from one `files.read` carry that read's `readId` instead of `subjectIds`;
 * see `VectorsUpsertOptions`.
 *
 * Gateway routes:
 *   POST /@{projectSlug}/vectors/{collection}/upsert
 *   POST /@{projectSlug}/vectors/{collection}/search
 *   POST /@{projectSlug}/vectors/{collection}/delete
 *   POST /@{projectSlug}/vectors/{collection}/hashes
 *
 * Primary consumer: context-retrieval extensions (vector ingestion + retrieval).
 */

import { camelKeys } from "../wire.ts";
import type { Transport } from "../http.ts";
import { RuntimeKError } from "../kerror.ts";

export type VectorRow = {
  /** Optional caller-assigned stable ID for idempotent upsert. */
  id?: string;
  /** Pre-computed embedding as a float array. Dimension must match the collection schema. */
  vector: number[];
  /** Source provenance — links the vector back to the originating document chunk. */
  _source: {
    /** Document handle (collection-scoped document identifier). */
    handle: string;
    /** Zero-indexed chunk position within the document. */
    chunkIndex: number;
  };
  /**
   * The chunk's source text. The platform computes a keyed hash of it (`rows[].contentHash` on the upsert result), so send it
   * when you want to skip re-embedding unchanged chunks. There is no `contentHash` to send: the gateway no longer takes one.
   */
  text?: string;
  /**
   * The row's owning subject — write-contract v1
   * grammar. Cardinality-1: exactly `[ownerColumnValue]`, format
   * `eu_<base62>`. Scopes per-subject seal-and-erase (text DEK, blind-index
   * linkage-delete, vector epoch-drop). Read at embed time from the source
   * row's already-fail-closed `ownerColumn` — zero NLP, zero recall risk.
   *
   * Omit ONLY when the row derives from a provably `shared` (non-PII) source
   * collection — the gateway exempts that case (C1-EXEMPT). Any other
   * omission (including an unresolvable/unclassed source) is rejected with
   * `400 K9O_VECTOR_SUBJECT_ATTRIBUTION_REQUIRED` — the gateway's default is
   * fail-closed, not fail-open.
   */
  subjectIds?: [string];
  /** Arbitrary extension-defined metadata stored alongside the vector. */
  metadata?: Record<string, unknown>;
};

export type VectorsUpsertResult = {
  /** Number of rows written (inserted or replaced). */
  upserted: number;
  /**
   * One entry per row sent, in the order sent: the chunk's id (the one sent, or the `rec_...` id the platform minted) and its
   * keyed content hash. The hash is 64 lowercase hex, the same for the same `text` in the same collection, and not comparable
   * across collections or projects. It is `null` for a row sent without `text`. Compare it with the hash you stored to skip
   * re-embedding an unchanged chunk.
   */
  rows: { id: string; contentHash: string | null }[];
  /** Collection slug the rows were written to. */
  collection: string;
};

export type VectorSearchQuery = {
  /** Query embedding. Must match the collection's stored vector dimension. */
  queryVector: number[];
  /** Max results, 1..1000. Default 10, server-capped. */
  topK?: number;
  /** Similarity floor — results with `score < minScore` are excluded. */
  minScore?: number;
  /** Similarity metric. Default `"cosine"` (the RAG-standard for embeddings). */
  metric?: "cosine" | "euclidean" | "dot";
  /**
   * Equality filters on non-vector columns, bound-param safe. Keys:
   * `id`, `contentHash`, `source.<key>` (→ `_source->>key`), `metadata.<key>`
   * (→ `metadata->>key`). An unlisted path → 400 `K9O_INVALID_FIELD_VALUE`.
   */
  filters?: Record<string, string>;
};

export type VectorSearchResultRow = {
  id: string;
  /** Monotone similarity — higher is closer, for all three metrics. */
  score: number;
  _source: { handle: string; chunkIndex: number; [k: string]: unknown };
  /** The keyed content hash the platform computed from the row's `text` at upsert: 64 lowercase hex, or `null` when no `text` was sent. */
  contentHash?: string | null;
  /** Convenience field: `= metadata.model ?? null` (no first-class model column). */
  model?: string | null;
  /** Convenience field: `= _source.chunkIndex ?? null` — a chunk *index*, not chunk text. */
  chunk?: number | null;
  metadata?: Record<string, unknown>;
};

export type VectorSearchResult = {
  results: VectorSearchResultRow[];
  collection: string;
};

export type VectorsDeleteQuery = {
  /**
   * Equality filters. At least one `metadata.<key>` equality is required
   * (a call without one is refused with 400 `K9O_INVALID_FIELD_VALUE`,
   * `filter_required` or `metadata_equality_required`). You can narrow
   * further with `source.handle`, `id` or `contentHash`.
   */
  filters: Record<string, string | number | boolean>;
};

export type VectorsDeleteResult = {
  /** Number of rows removed. */
  deleted: number;
  /** Collection slug the rows were removed from. */
  collection: string;
};

export type VectorsHashesQuery = {
  /** The `_source.handle` the rows were upserted with, matched exactly (no prefix or pattern). */
  sourceHandle: string;
  /** The `nextCursor` of the previous page, for the same collection and `sourceHandle`. Opaque: a cursor from another collection or handle is refused. */
  cursor?: string;
  /** The most chunks one page returns, 1..1000. Default 1000. */
  limit?: number;
};

export type VectorsHashesResult = {
  /** The source's chunks the caller can read: id and keyed content hash only, no text, metadata or vectors. `contentHash` is `null` for a row stored without `text`. */
  rows: { id: string; contentHash: string | null }[];
  /** Send as `cursor` for the next page; `null` on the last page. */
  nextCursor: string | null;
  collection: string;
};

export type VectorsUpsertOptions = {
  /**
   * The `readId` of the `files.read` these rows were derived from (`evt_...`). The platform then sets every row's subject
   * from that read, so no row may carry `subjectIds`: the call is refused before any request when one does. The read must be
   * at most one hour old and made by this extension install; one read id may serve several upserts about the same object.
   */
  fromRead?: string;
  /**
   * Other end users the chunks are also about, besides the read's subject (`eu_...`). One to 31 ids, each an active end user of
   * the project. Only with `fromRead`. The platform refuses it from an end-user caller and on a shared derived collection.
   */
  alsoAbout?: string[];
  /**
   * The shared source collection these chunks were derived from. Required by the platform when the target is a shared derived
   * collection, and refused on a per-subject target. It never goes with `fromRead`, `alsoAbout` or per-row `subjectIds`.
   */
  sourceCollection?: string;
};

const END_USER_ID = /^eu_[0-9A-Za-z]+$/;

export type VectorsNamespace = {
  upsert(collection: string, rows: VectorRow[], options?: VectorsUpsertOptions): Promise<VectorsUpsertResult>;
  search(collection: string, query: VectorSearchQuery): Promise<VectorSearchResult>;
  /** Deletes the rows matching `filters`. Needs the manifest's `vectors write` grant on the collection. */
  delete(collection: string, query: VectorsDeleteQuery): Promise<VectorsDeleteResult>;
  /**
   * The content hashes of one source's chunks, so a re-ingest can skip chunks whose text is unchanged (compare each `contentHash` with the
   * one `upsert` returned). The same grant and caller rules as `search`. A handle with no chunks the caller can see, and an unknown handle,
   * answer the same empty page. Page with `nextCursor` until it is `null`.
   */
  hashes(collection: string, query: VectorsHashesQuery): Promise<VectorsHashesResult>;
};

function assertOwnCollection(verb: "upsert" | "search" | "delete" | "hashes", collection: string): void {
  if (!collection.startsWith("_")) {
    throw new Error(
      `K9O_VECTORS_COLLECTION_GUARD: vectors.${verb} may only ${verb === "search" || verb === "hashes" ? "read" : verb === "delete" ? "delete from" : "write to"} ` +
        `extension-owned derived collections (must start with '_'); ` +
        `got '${collection}'.`,
    );
  }
}

export function makeVectors(
  transport: Transport,
  projectSlug: string,
): VectorsNamespace {
  return {
    async upsert(collection, rows, options) {
      assertOwnCollection("upsert", collection);
      const fromRead = options?.fromRead;
      if (fromRead !== undefined) {
        if (typeof fromRead !== "string" || !fromRead.startsWith("evt_") || fromRead.length <= 4) {
          throw new RuntimeKError("K9O_INVALID_FIELD_VALUE", "fromRead must be the readId of a files.read (it starts with 'evt_')", {
            field: "fromRead",
          });
        }
        if (rows.some((row) => row.subjectIds !== undefined)) {
          throw new RuntimeKError(
            "K9O_INVALID_FIELD_VALUE",
            "Send fromRead or subjectIds, not both: fromRead sets the subject from the read",
            { field: "subjectIds", reason: "from_read_with_subject_ids" },
          );
        }
      }
      const alsoAbout = options?.alsoAbout;
      if (alsoAbout !== undefined) {
        if (fromRead === undefined) {
          throw new RuntimeKError("K9O_INVALID_FIELD_VALUE", "alsoAbout goes with fromRead: it adds subjects to the read's subject", {
            field: "alsoAbout",
            reason: "also_about_without_from_read",
          });
        }
        if (!Array.isArray(alsoAbout) || alsoAbout.length < 1 || alsoAbout.length > 31 || alsoAbout.some((id) => typeof id !== "string" || id.length > 256 || !END_USER_ID.test(id))) {
          throw new RuntimeKError("K9O_INVALID_FIELD_VALUE", "alsoAbout is one to 31 end-user ids (eu_...)", { field: "alsoAbout" });
        }
      }
      const sourceCollection = options?.sourceCollection;
      if (sourceCollection !== undefined) {
        if (typeof sourceCollection !== "string" || sourceCollection.length === 0) {
          throw new RuntimeKError("K9O_INVALID_FIELD_VALUE", "sourceCollection is the name of the collection the chunks were derived from", { field: "sourceCollection" });
        }
        if (fromRead !== undefined || alsoAbout !== undefined || rows.some((row) => row.subjectIds !== undefined)) {
          throw new RuntimeKError(
            "K9O_INVALID_FIELD_VALUE",
            "sourceCollection is for a shared derived collection: send it without fromRead, alsoAbout or subjectIds",
            { field: "sourceCollection", reason: "source_collection_with_subject" },
          );
        }
      }
      const body: Record<string, unknown> = {
        rows: rows.map(({ subjectIds, _source, ...row }) => ({
          ...row,
          _source: { handle: _source.handle, chunk_index: _source.chunkIndex },
          ...(subjectIds !== undefined ? { subject_ids: subjectIds } : {}),
        })),
      };
      if (fromRead !== undefined) body["from_read"] = fromRead;
      if (alsoAbout !== undefined) body["also_about"] = alsoAbout;
      if (sourceCollection !== undefined) body["source_collection"] = sourceCollection;
      const res = await transport.post<VectorsUpsertResult>(`/@${projectSlug}/vectors/${collection}/upsert`, body);
      return { upserted: res.data.upserted, rows: camelKeys<VectorsUpsertResult["rows"]>(res.data.rows), collection: res.data.collection };
    },
    async search(collection, query) {
      assertOwnCollection("search", collection);
      const res = await transport.post<VectorSearchResult>(
        `/@${projectSlug}/vectors/${collection}/search`,
        {
          query_vector: query.queryVector,
          ...(query.topK !== undefined ? { top_k: query.topK } : {}),
          ...(query.minScore !== undefined ? { min_score: query.minScore } : {}),
          ...(query.metric !== undefined ? { metric: query.metric } : {}),
          ...(query.filters !== undefined ? { filters: query.filters } : {}),
        },
      );
      return {
        results: camelKeys<VectorSearchResult["results"]>(res.data.results, { opaque: ["metadata"] }),
        collection: res.data.collection,
      };
    },
    async delete(collection, query) {
      assertOwnCollection("delete", collection);
      const res = await transport.post<VectorsDeleteResult>(
        `/@${projectSlug}/vectors/${collection}/delete`,
        query,
      );
      return { deleted: res.data.deleted, collection: res.data.collection };
    },
    async hashes(collection, query) {
      assertOwnCollection("hashes", collection);
      if (typeof query.sourceHandle !== "string" || query.sourceHandle.length === 0) {
        throw new RuntimeKError("K9O_INVALID_FIELD_VALUE", "sourceHandle is the _source.handle the rows were upserted with", { field: "sourceHandle" });
      }
      const res = await transport.post<VectorsHashesResult>(`/@${projectSlug}/vectors/${collection}/hashes`, {
        source_handle: query.sourceHandle,
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
      });
      const page = camelKeys<VectorsHashesResult>(res.data);
      return { rows: page.rows, nextCursor: page.nextCursor, collection: page.collection };
    },
  };
}
