/**
 * k9o.audit — audit-trail emit audit-attribution path.
 *
 * Extensions emit structured audit events attributed to the extension's
 * identity, marked as the extension's own statement. The platform stamps the
 * event type with the extension's slug; the extension supplies the bare name:
 *   "submission_created"  ->  "extensions.forms.submission_created"
 */

import { camelKeys } from "../wire.ts";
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
  outcome: "ok" | "fail" | "denied" | null;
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

/** Optional fields of an emitted event. */
export type AuditEmitOptions = {
  /** `^[a-z0-9_:.-]{1,128}$`. Shown as asserted by the extension. */
  targetKind?: string;
  /** `^[a-z0-9_:.-]{1,128}$`. Shown as asserted by the extension. */
  targetId?: string;
  /** A UUID, unique per install: a repeat answers with the stored row and writes nothing new, so a retry never duplicates. */
  eventId?: string;
};

/** The event name the platform accepts: one to four dot-separated segments of `[a-z0-9_]{1,32}`. */
export const AUDIT_EVENT_NAME_PATTERN = /^[a-z0-9_]{1,32}(\.[a-z0-9_]{1,32}){0,3}$/;

export type AuditNamespace = {
  /**
   * Write one event to the extension's own audit trail (`POST /@<project>/extensions/<slug>/audit/events`; needs the
   * `audit` `write` `_self` permission). `event` is the bare name, such as `"inference.completed"`: the platform stores
   * it as `extensions.<slug>.<event>`, and the row is marked as the extension's own statement.
   *
   * The payload is a JSON object of at most 8 KiB and depth 4. It must hold no personal data, no secret and no prompt
   * or completion: the audit log is append-only and subject erasure does not reach it. Put ids, counts, enums and
   * model names in it.
   *
   * A gateway that does not serve the route answers 404, and the call throws. An audit failure after a paid provider
   * call should flag the answer (`audit: "failed"`), not fail it, so the caller's retry does not pay twice.
   */
  emit(event: string, payload: Record<string, unknown>, options?: AuditEmitOptions): Promise<void>;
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
      for (const [k, wire] of [["after", "after"], ["before", "before"], ["eventType", "event_type"], ["cursor", "cursor"]] as const) {
        const v = query[k];
        if (v !== undefined) params.set(wire, v);
      }
      if (query.limit !== undefined) params.set("limit", String(query.limit));
      const path = query.scope === "project" ? "project-events" : "events";
      const qs = params.toString();
      return transport
        .get(`/@${projectSlug}/extensions/${encodeURIComponent(extensionSlug)}/audit/${path}${qs === "" ? "" : `?${qs}`}`)
        .then((res) => {
          // The project feed calls the actor's type `actor_kind` on the wire.
          const data = camelKeys<Record<string, unknown>[]>(res.data, { opaque: ["payload"] });
          return {
            ...res,
            data: path === "events" ? data : data.map(({ actorKind, ...e }) => ({ ...e, actorType: actorKind })),
          };
        });
    }) as AuditNamespace["events"],
    async emit(event, payload, options = {}) {
      if (extensionSlug === "") throw new Error("audit.emit needs the extension's slug");
      if (event.startsWith("extensions.")) {
        throw new Error(`audit.emit: event "${event}" must be the bare name; the platform adds the extensions.<slug>. prefix`);
      }
      if (!AUDIT_EVENT_NAME_PATTERN.test(event)) {
        throw new Error(`audit.emit: event "${event}" must be 1-4 dot-separated segments of [a-z0-9_] (1-32 chars each); the platform adds the extensions.<slug>. prefix`);
      }
      const body: Record<string, unknown> = { event, payload };
      if (options.targetKind !== undefined) body["target_kind"] = options.targetKind;
      if (options.targetId !== undefined) body["target_id"] = options.targetId;
      if (options.eventId !== undefined) body["event_id"] = options.eventId;
      await transport.post(`/@${projectSlug}/extensions/${encodeURIComponent(extensionSlug)}/audit/events`, body);
    },
  };
}
