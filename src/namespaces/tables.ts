/**
 * k9o.tables — extension-owned schema row access.
 *
 * Extensions that declare `schema.tables` in their manifest get partner-owned
 * SQL tables with explicit migrations. Runtime access is row-oriented
 * (`insert` / `upsert` / `query` / `update` / `delete`), NOT document-oriented like `k9o.documents`.
 *
 * Gateway route: `POST /@{projectSlug}/extensions/{slug}/tables/{tableName}/{op}`, with
 * `op` one of `query | insert | upsert | update | delete`. The request and response shapes below
 * are the gateway's own: `values`, `set`, `where` conditions, `conflictTarget`, `rows`, `rowCount`, `cursor`.
 *
 * Consumed by Long Tail Pattern B connectors (e.g., `k9o-gitlab` materialising
 * `gitlab_mrs` / `gitlab_pipelines` rows from webhook events; `k9o-asana`,
 * `k9o-vercel`, GDPR SAR, HIPAA Audit Exporter follow the same pattern).
 */

import type { Transport } from "../http.ts";

export type TableRow = Record<string, unknown>;

/** Comparison operators the gateway accepts on extension tables. */
export type TableFilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "like";

export type TableCondition = { field: string; op: TableFilterOp; value: unknown };

/**
 * Which rows to match. Either a list of conditions, or a plain object of column values.
 * A plain object matches rows where every column is equal to the given value; an array value
 * means "is one of those values".
 */
export type TableFilter = TableCondition[] | Record<string, unknown>;

export type TableOrder = { field: string; dir: "asc" | "desc" };

export type TablesUpsertOptions = {
  /** Columns of a UNIQUE or PRIMARY KEY constraint; a matching row is updated instead of inserted. */
  conflictTarget: string[];
  /**
   * Columns to update on conflict. Default: every inserted column that is not in `conflictTarget`. `[]` updates
   * nothing: a matching row is left as it is and is not returned, so `rows` holds only the rows inserted.
   */
  update?: string[];
  /**
   * Column → integer step, added in the same statement (`col = col + n`; NULL counts as 0). On an insert the column
   * starts at n. Integer and numeric columns only, |n| ≤ 2147483647; a column named here may not also be in the values,
   * `update` or `conflictTarget`.
   */
  increment?: Record<string, number>;
  /** Column → floor for an incremented column. A result below it is refused (409, `floor_reached`) and nothing is written. */
  min?: Record<string, number>;
};

export type TablesUpdateOptions = {
  /** Column → integer step, as on `upsert`. A column named here may not also be in `set`. */
  increment?: Record<string, number>;
  /** Column → floor for an incremented column, as on `upsert`. */
  min?: Record<string, number>;
  /** The exact number of rows the update must touch; any other count is refused (409, `guard_failed`) and nothing is written. */
  expectRows?: number;
};

export type TablesQueryOptions = {
  /** Columns to return. Default: all. */
  select?: string[];
  order?: TableOrder[];
  /** Row cap; the gateway applies a default of 100 and a ceiling of 1000. */
  limit?: number;
  /** The `cursor` of the previous page. */
  cursor?: string;
};

export type TablesWriteResult = { rows: TableRow[]; rowCount: number };

export type TablesNamespace = {
  insert(tableName: string, values: TableRow | TableRow[]): Promise<TablesWriteResult>;
  upsert(
    tableName: string,
    values: TableRow | TableRow[],
    opts: TablesUpsertOptions,
  ): Promise<TablesWriteResult>;
  query(
    tableName: string,
    filter?: TableFilter,
    opts?: TablesQueryOptions,
  ): Promise<{ rows: TableRow[]; cursor: string | null }>;
  /** `set` may be `{}` when `opts.increment` names what changes. */
  update(tableName: string, set: TableRow, filter: TableFilter, opts?: TablesUpdateOptions): Promise<TablesWriteResult>;
  delete(tableName: string, filter: TableFilter): Promise<TablesWriteResult>;
};

/** Turn a plain object into the gateway's condition list. A condition list passes through unchanged. */
export function toConditions(filter: TableFilter | undefined): TableCondition[] {
  if (filter === undefined) return [];
  if (Array.isArray(filter)) return filter;
  return Object.entries(filter).map(([field, value]) => ({
    field,
    op: Array.isArray(value) ? "in" : "eq",
    value,
  }));
}

function requireConditions(op: string, filter: TableFilter): TableCondition[] {
  const where = toConditions(filter);
  if (where.length === 0) {
    throw new Error(`tables.${op} needs at least one condition; the gateway refuses an unscoped ${op}.`);
  }
  return where;
}

export function makeTables(
  transport: Transport,
  projectSlug: string,
  extensionSlug: string,
): TablesNamespace {
  const url = (tableName: string, op: string) =>
    `/@${projectSlug}/extensions/${extensionSlug}/tables/${tableName}/${op}`;

  const write = async (tableName: string, op: string, body: object): Promise<TablesWriteResult> => {
    const res = await transport.post<{ rows: TableRow[]; row_count: number }>(url(tableName, op), body);
    return { rows: res.data.rows, rowCount: res.data.row_count };
  };

  return {
    insert: (tableName, values) => write(tableName, "insert", { values }),

    upsert(tableName, values, opts) {
      if (!Array.isArray(opts?.conflictTarget) || opts.conflictTarget.length === 0) {
        throw new Error("tables.upsert needs opts.conflictTarget: the columns of a UNIQUE or PRIMARY KEY constraint.");
      }
      return write(tableName, "upsert", {
        values,
        conflict_target: opts.conflictTarget,
        ...(opts.update !== undefined ? { update: opts.update } : {}),
        ...(opts.increment !== undefined ? { increment: opts.increment } : {}),
        ...(opts.min !== undefined ? { min: opts.min } : {}),
      });
    },

    async query(tableName, filter, opts) {
      const res = await transport.post<{ rows: TableRow[]; cursor: string | null }>(url(tableName, "query"), {
        where: toConditions(filter),
        ...(opts?.select !== undefined ? { select: opts.select } : {}),
        ...(opts?.order !== undefined ? { order: opts.order } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
        ...(opts?.cursor !== undefined ? { cursor: opts.cursor } : {}),
      });
      return { rows: res.data.rows, cursor: res.data.cursor ?? null };
    },

    update(tableName, set, filter, opts) {
      const hasSet = Object.keys(set).length > 0;
      if (!hasSet && opts?.increment === undefined) {
        throw new Error("tables.update needs columns in `set` or an `increment`; there is nothing to change.");
      }
      return write(tableName, "update", {
        ...(hasSet ? { set } : {}),
        where: requireConditions("update", filter),
        ...(opts?.increment !== undefined ? { increment: opts.increment } : {}),
        ...(opts?.min !== undefined ? { min: opts.min } : {}),
        ...(opts?.expectRows !== undefined ? { expect_rows: opts.expectRows } : {}),
      });
    },

    delete: (tableName, filter) => write(tableName, "delete", { where: requireConditions("delete", filter) }),
  };
}
