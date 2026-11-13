/**
 * k9o.audit — audit-trail emit audit-attribution path.
 *
 * Extensions emit structured audit events attributed to the extension's
 * identity (extensionId + extensionSlug) alongside the calling user's
 * propagated claims. All emissions are audit-trail logged platform-side;
 * the extension's plugin token gates what event types are permitted.
 *
 * eventType: reverse-DNS namespaced event identifier, e.g.
 *   "extensions.forms.submission_created"
 *   "extensions.lookout.view_rendered"
 */

import type { Transport } from "../http.ts";
import type { ApiResponse } from "../types.ts";

/** One of the extension's own events (`scope: "self"`, the `audit.read` `"_self"` grant). */
export type AuditOwnEvent = {
  id: string;
  type: string;
  targetKind: string | null;
  targetId: string | null;
  payload: Record<string, unknown>;
  occurredAt: string;
  requestId: string | null;
};

/**
 * One of the project's events (`scope: "project"`, the `audit.read` `"project"` grant, first-party compliance
 * extensions only). A closed projection: never a payload body. `ip` is truncated (/24, /48) for an extension reader.
 */
export type AuditProjectEvent = {
  id: string;
  actorId: string | null;
  actorType: string;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  occurredAt: string;
  outcome: "success" | "failure" | "denied" | null;
  ip: string | null;
};

export type AuditEventsQuery = {
  /** ISO 8601 bounds on `occurredAt`; the window is at most 400 days (default: the last 400 days). */
  after?: string;
  before?: string;
  /** A literal prefix of the event type. */
  eventType?: string;
  /** 1-200 (default 50). */
  limit?: number;
  /** The previous page's `meta.cursor.next`. */
  cursor?: string;
};

export type AuditNamespace = {
  emit(eventType: string, payload: Record<string, unknown>): Promise<void>;
  /**
   * Read audit events, newest first, one page at a time. `scope: "self"` (the default) reads the extension's own
   * events (`GET …/audit/events`); `scope: "project"` reads the project's events (`GET …/audit/project-events`).
   */
  events(query?: AuditEventsQuery & { scope?: "self" }): Promise<ApiResponse<AuditOwnEvent[]>>;
  events(query: AuditEventsQuery & { scope: "project" }): Promise<ApiResponse<AuditProjectEvent[]>>;
};

export function makeAudit(
  transport: Transport,
  projectSlug: string,
  extensionSlug = "",
): AuditNamespace {
  return {
    events: ((query: AuditEventsQuery & { scope?: "self" | "project" } = {}) => {
      const params = new URLSearchParams();
      for (const k of ["after", "before", "eventType", "cursor"] as const) {
        const v = query[k];
        if (v !== undefined) params.set(k, v);
      }
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      const path = query.scope === "project" ? "project-events" : "events";
      const qs = params.toString();
      return transport.get(
        `/@${projectSlug}/extensions/${encodeURIComponent(extensionSlug)}/audit/${path}${qs === "" ? "" : `?${qs}`}`,
      );
    }) as AuditNamespace["events"],
    async emit(eventType, payload) {
      await transport.post(`/@${projectSlug}/audit/events`, {
        eventType,
        payload,
      });
    },
  };
}
