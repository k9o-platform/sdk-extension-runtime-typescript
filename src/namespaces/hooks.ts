/**
 * k9o.hooks — lifecycle-hook handler registration ("Hook delivery").
 *
 * An extension declares which hooks it serves in `manifest.hooks` (`{ enable: "POST /hooks/enable" }`)
 * and registers the implementation here: `k9o.hooks.handle("enable", (payload, ctx) => { ... })`.
 *
 * Delivery inside the sandbox: the gateway sends the hook through the same dispatcher as a request,
 * with the platform as actor, and sets the frame `context.kind = "hook"` plus `context.hook_name` (the
 * event name, one of `HOOK_EVENTS`). The discriminator routes to this namespace ONLY on that
 * gateway-set field; the declared path is not a route here and the payload cannot select a hook.
 * Delivery inside the sandbox needs no HMAC (`hookSecret` applies only to a delivery that crosses to
 * an external host, none is specified for v2).
 *
 * Delivery is at-least-once: `purge` fires before teardown and a stranded-purge sweep may deliver it
 * again, and critical hooks are retried, so every handler MUST be idempotent.
 *
 * `call_decided` is not a lifecycle event: it carries the outcome of a call the Warden held for approval, sent only to
 * the install that made the call, once the call has ended. Serve it with `onCallDecided`, which validates the payload
 * and hands the handler a typed {@link CallDecided}. A delivery the handler acknowledges collects the result: the
 * platform deletes it. Throw `HookRejectedError` to refuse it without a retry (the result then stays readable at
 * `GET /@<project>/mcp/calls/:callId` until it expires); throw anything else and it is retried.
 *
 * Failure semantics follow: a handler that throws is a 5xx (the gateway retries critical
 * hooks); a handler that wants to refuse throws `HookRejectedError` with a 4xx status (application-level
 * rejection, no retry). A hook the manifest declares but no handler serves fails loudly (5xx), never a
 * silent success.
 */

import { camelKeys } from "../wire.ts";
import type { HookEvent } from "@k9o/extension-manifest";
import type { DispatchContext } from "../dispatch-context.ts";

export type { HookEvent };

/** The closed v2 hook-event enum, and `call_decided`. */
export const HOOK_EVENTS = ["enable", "configure", "activate", "deactivate", "purge", "monitor", "data_export", "call_decided"] as const satisfies readonly HookEvent[];

/** How a held call ended. `done` carries the tool's result; the others ran nothing, or nothing that answered. */
export type CallDecidedOutcome = "done" | "refused" | "rejected" | "expired";
const CALL_DECIDED_OUTCOMES: readonly CallDecidedOutcome[] = ["done", "refused", "rejected", "expired"];

/** The `call_decided` payload, as the gateway builds it. */
export type CallDecided = {
  event: "call_decided";
  extensionId: string;
  projectId: string;
  /** The id the held answer named (the approval id). */
  callId: string;
  outcome: CallDecidedOutcome;
  /** A fixed reason word (for example `token_revoked`, `approval_window_closed`, `tool_error`), or null. */
  reason: string | null;
  /** ISO 8601. */
  endedAt: string | null;
  /** The tool's answer when `outcome` is `done`, else null. */
  result: unknown;
};

export type CallDecidedHandler = (call: CallDecided, ctx: DispatchContext) => Promise<unknown> | unknown;

/** A `call_decided` body this SDK can type, or null. */
function asCallDecided(body: Record<string, unknown>): CallDecided | null {
  const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  const nullableStr = (v: unknown): v is string | null => v === null || typeof v === "string";
  const outcome = body["outcome"];
  if (!str(body["callId"]) || !str(body["extensionId"]) || !str(body["projectId"])) return null;
  if (typeof outcome !== "string" || !(CALL_DECIDED_OUTCOMES as readonly string[]).includes(outcome)) return null;
  if (!nullableStr(body["reason"] ?? null) || !nullableStr(body["endedAt"] ?? null)) return null;
  return {
    event: "call_decided",
    extensionId: body["extensionId"],
    projectId: body["projectId"],
    callId: body["callId"],
    outcome: outcome as CallDecidedOutcome,
    reason: (body["reason"] as string | null | undefined) ?? null,
    endedAt: (body["endedAt"] as string | null | undefined) ?? null,
    result: outcome === "done" ? (body["result"] ?? null) : null,
  };
}

/**
 * The canonical hook body, as the gateway builds it. Lifecycle hooks carry the delivery
 * fields; `monitor` carries only ids and correlation ids and no customer data. The gateway is
 * authoritative for the field set; unknown extra fields are passed through untouched.
 */
export type HookPayload = {
  event: HookEvent;
  extensionId: string;
  projectId: string;
  orgId?: string;
  deliveryId?: string;
  timestamp?: string;
  manifestVersion?: string;
  /** The grants just bound (enable) or in force. */
  permissionGrants?: unknown[];
  /** Current per-project configuration; empty on first enable. */
  config?: Record<string, unknown>;
  /** `monitor` correlation ids. */
  requestId?: string;
  traceId?: string;
  [extra: string]: unknown;
};

/** `monitor` must return this closed shape. */
export type MonitorResult = { healthy: boolean; message?: string; details?: Record<string, unknown> };

export type HookHandler = (payload: HookPayload, ctx: DispatchContext) => Promise<unknown> | unknown;

/** Throw from a handler to reject a delivery at application level: a 4xx is not retried. */
export class HookRejectedError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "HookRejectedError";
    if (!Number.isInteger(status) || status < 400 || status > 499) {
      throw new RangeError("HookRejectedError status must be a 4xx integer");
    }
    this.status = status;
  }
}

export type HooksNamespace = {
  /** Register the handler for one hook event. Registering the same event twice overwrites (last write wins). */
  handle(event: HookEvent, handler: HookHandler): void;
  /**
   * Serve `call_decided`: the outcome of a call this install made that the Warden held for approval. Declare
   * `hooks.call_decided` (`"POST /hooks/call-decided"`) in the manifest, or nothing is sent. Same as
   * `handle("call_decided", …)` with the payload checked and typed; a malformed one is a 4xx rejection.
   */
  onCallDecided(handler: CallDecidedHandler): void;
  /**
   * Deliver a hook to its handler. Used by the invoke server for `context.kind === "hook"` frames.
   * Rejects with `HookRejectedError` (4xx) for an unknown event or a payload whose own `event` disagrees
   * with the frame's, and with a plain `Error` (5xx) when no handler is registered or `monitor` returns
   * the wrong shape.
   */
  dispatch(event: string, payload: unknown, ctx: DispatchContext): Promise<unknown>;
  /** Events that have a handler. Frozen snapshot. */
  registeredEvents(): readonly HookEvent[];
};

function isHookEvent(v: string): v is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(v);
}

export function makeHooks(): HooksNamespace {
  const registry = new Map<HookEvent, HookHandler>();

  return {
    handle(event, handler) {
      if (!isHookEvent(event)) throw new RangeError(`unknown hook event: ${String(event)}`);
      registry.set(event, handler);
    },

    onCallDecided(handler) {
      registry.set("call_decided", (payload, ctx) => {
        const call = asCallDecided(payload as Record<string, unknown>);
        if (call === null) throw new HookRejectedError("call_decided payload is malformed", 400);
        return handler(call, ctx);
      });
    },

    async dispatch(event, payload, ctx) {
      if (!isHookEvent(event)) throw new HookRejectedError("unknown hook event", 400);
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new HookRejectedError("hook payload must be an object", 400);
      }
      const body = camelKeys<Record<string, unknown>>(payload, { wireOnly: true, opaque: ["config", "result"] });
      if (body["event"] !== undefined && body["event"] !== event) {
        throw new HookRejectedError("hook payload event does not match the delivered hook", 400);
      }
      const handler = registry.get(event);
      if (handler === undefined) throw new Error(`no handler is registered for the "${event}" hook`);
      const result = await handler({ ...body, event } as HookPayload, ctx);
      if (event === "monitor") {
        const r = result as Record<string, unknown> | null | undefined;
        if (r === null || typeof r !== "object" || typeof r["healthy"] !== "boolean") {
          throw new Error('the "monitor" hook must return { healthy: boolean, message?, details? }');
        }
      }
      return result ?? null;
    },

    registeredEvents() {
      return Object.freeze(HOOK_EVENTS.filter((e) => registry.has(e)));
    },
  };
}
