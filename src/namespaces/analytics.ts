/**
 * k9o.analytics — a Data Bridge's inbound write into, and paged read out of, Pulse Analytics
 * (`databridge` resource, `write_analytics` / `read_analytics` actions, `p.databridge.writeAnalytics()` /
 * `readAnalytics()` in `@k9o/extension-manifest`).
 *
 * Rides the governed ingestion write route (`POST /@<proj>/analytics/<slug>/write`) — every source
 * adapter funnels through it, so schema conformance, region derivation, classification, metering,
 * and audit are enforced once, there. `rows` is sent as a JSON array body (the route also accepts NDJSON; this client always
 * sends the array form — simplest for the batch sizes a connector's own polling/webhook cadence
 * produces).
 */

import { camelKeys } from "../wire.ts";
import type { Transport } from "../http.ts";
import type { Meta } from "../types.ts";

export type AnalyticsWriteOnError = "skip" | "reject";

export type AnalyticsWriteOptions = {
  /** Non-conforming rows: "skip" (default; skipped-and-reported) or "reject" (any bad row → 400, nothing ingested). */
  onError?: AnalyticsWriteOnError;
};

export type AnalyticsWriteResult = {
  ingested: number;
  skipped: number;
  skippedDetails: ReadonlyArray<{ index: number; reason: string }>;
  partitionsTouched: ReadonlyArray<string>;
  bytes: number;
  bytesWritten?: number;
};

/** One partition-column constraint: a scalar, an `in` list, or a `gte`/`lte` range. */
export type AnalyticsPartitionScalar = string | number | boolean;
export type AnalyticsPartitionConstraint =
  | AnalyticsPartitionScalar
  | { in: ReadonlyArray<AnalyticsPartitionScalar> }
  | { gte?: AnalyticsPartitionScalar; lte?: AnalyticsPartitionScalar };

/**
 * Structured, SQL-free part pruning over the dataset's declared partition columns and `region` only. It selects
 * which stored parts are scanned; it is NOT a row-level predicate.
 */
export type AnalyticsPartitionFilter = Readonly<Record<string, AnalyticsPartitionConstraint>>;

export type AnalyticsReadOptions = {
  partitionFilter?: AnalyticsPartitionFilter;
  /** Opaque, server-issued. Pass the previous page's `nextCursor` to continue, or a stored one to read only what was written since. */
  cursor?: string;
  /** Default 1000, hard max 10000 (a larger value is clamped by the server, not rejected). */
  limit?: number;
};

export type AnalyticsReadSchemaColumn = { name: string; type: string };

export type AnalyticsReadPage = {
  /**
   * Rows rendered per the dataset's declared column types: int64/decimal and any integer outside the JS safe range
   * arrive as strings, timestamps/dates as ISO-8601 UTC strings, bytes as base64 strings. Each row carries
   * `_k9o_row_id`, stable across re-reads and unique within the dataset: dedup and join on it.
   */
  rows: ReadonlyArray<Record<string, unknown>>;
  /** `null` once exhausted. Drive paging off this, never off `rows.length === limit`: a page can be short and still have more. */
  nextCursor: string | null;
  /** The dataset's declared columns; present on the first page only (no `cursor` sent). */
  schema?: ReadonlyArray<AnalyticsReadSchemaColumn>;
  /** Server warnings, e.g. `query_limit_clamped` when `limit` exceeded the maximum and was reduced. */
  warnings?: ReadonlyArray<string>;
};

/** The platform list envelope the transport already unwraps: rows are `data`, the next cursor is `meta.cursor.next`, and `meta.schema` rides the first page only. */
type AnalyticsReadMeta = Meta & { schema?: ReadonlyArray<AnalyticsReadSchemaColumn> };

export type AnalyticsNamespace = {
  /** Write rows into the named dataset. `datasetSlug` must match a `databridge`/`write_analytics`
   *  manifest grant (exact slug, or a wildcard qualifier). */
  write(
    datasetSlug: string,
    rows: ReadonlyArray<Record<string, unknown>>,
    opts?: AnalyticsWriteOptions,
  ): Promise<AnalyticsWriteResult>;
  /**
   * Read one page of the named dataset. `datasetSlug` must match a `databridge`/`read_analytics` manifest grant.
   * Cursor-paginated and non-SQL; persist `nextCursor` to resume incrementally (parts are append-only, so only
   * rows written since are returned). Authorisation is re-derived server-side on every page; the cursor is not a credential.
   */
  read(datasetSlug: string, opts?: AnalyticsReadOptions): Promise<AnalyticsReadPage>;
};

export function makeAnalytics(transport: Transport, projectSlug: string): AnalyticsNamespace {
  return {
    async write(datasetSlug, rows, opts) {
      const onError = opts?.onError ?? "skip";
      const res = await transport.post<AnalyticsWriteResult>(
        `/@${projectSlug}/analytics/${datasetSlug}/write?on_error=${onError}`,
        rows,
      );
      return camelKeys<AnalyticsWriteResult>(res.data);
    },
    async read(datasetSlug, opts) {
      if (opts?.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1)) {
        throw new TypeError(`analytics.read: limit must be a positive integer (got ${String(opts.limit)})`);
      }
      const body: { partition_filter?: AnalyticsPartitionFilter; cursor?: string; limit?: number } = {};
      if (opts?.partitionFilter !== undefined) body.partition_filter = opts.partitionFilter;
      if (opts?.cursor !== undefined) body.cursor = opts.cursor;
      if (opts?.limit !== undefined) body.limit = opts.limit;
      const res = await transport.post<ReadonlyArray<Record<string, unknown>>>(
        `/@${projectSlug}/analytics/${encodeURIComponent(datasetSlug)}/read`,
        body,
      );
      const meta = res.meta as AnalyticsReadMeta;
      return {
        rows: res.data,
        nextCursor: meta.cursor?.next ?? null,
        ...(meta.schema !== undefined ? { schema: meta.schema } : {}),
        ...(meta.warnings !== null && meta.warnings !== undefined && meta.warnings.length > 0
          ? { warnings: meta.warnings }
          : {}),
      };
    },
  };
}
