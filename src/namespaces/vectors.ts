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
 * Gateway routes:
 *   POST /@{projectSlug}/vectors/{collection}/upsert
 *   POST /@{projectSlug}/vectors/{collection}/search
 *
 * Primary consumer: context-retrieval extensions (vector ingestion + retrieval).
 */

import type { Transport } from "../http.ts";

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
  /** SHA-256 of the chunk text; used by the gateway for dedup / change detection. */
  contentHash?: string;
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
  contentHash?: string;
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

export type VectorsNamespace = {
  upsert(collection: string, rows: VectorRow[]): Promise<VectorsUpsertResult>;
  search(collection: string, query: VectorSearchQuery): Promise<VectorSearchResult>;
};

function assertOwnCollection(verb: "upsert" | "search", collection: string): void {
  if (!collection.startsWith("_")) {
    throw new Error(
      `K9O_VECTORS_COLLECTION_GUARD: vectors.${verb} may only ${verb === "upsert" ? "write to" : "read"} ` +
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
    async upsert(collection, rows) {
      assertOwnCollection("upsert", collection);
      const res = await transport.post<VectorsUpsertResult>(
        `/@${projectSlug}/vectors/${collection}/upsert`,
        { rows },
      );
      return { upserted: res.data.upserted, collection: res.data.collection };
    },
    async search(collection, query) {
      assertOwnCollection("search", collection);
      const res = await transport.post<VectorSearchResult>(
        `/@${projectSlug}/vectors/${collection}/search`,
        query,
      );
      return { results: res.data.results, collection: res.data.collection };
    },
  };
}
