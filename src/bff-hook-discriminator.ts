/**
 * Extension invocation discriminator (; hosted here). ONLY the gateway-set `context.kind` selects a route; nothing in `payload` (path,
 * operator, a `kind` field) can. A frame with no context, a non-object context or an unknown kind is
 * refused and never dispatched: the fail-closed backstop that does not depend on the gateway
 * invariant landing perfectly.
 *
 *   "bff"            -> `payload` is a BffRequest -> k9o.bff.dispatch
 *   "hook"           -> hook handler named by `context.hook_name`
 *   "webhook"        -> webhook handler registered for `context.webhook_path` (verified HTTP webhook or CometD)
 *   "invoke"/"trigger"/"messaging.send" -> the ordinary function path (messaging.send is the platform's provider send)
 */

import type { BffRequest, BffResponse } from "./namespaces/bff.ts";
import type { FunctionDispatchResult, FunctionInvocationRequest } from "./namespaces/functions.ts";

export type DispatchResult = FunctionDispatchResult;

export const DISPATCH_KINDS = ["bff", "hook", "invoke", "messaging.send", "trigger", "webhook"] as const;
export type DispatchKind = (typeof DISPATCH_KINDS)[number];

export type DiscriminatorDeps = {
  dispatchBff: (req: BffRequest, frame: FunctionInvocationRequest) => Promise<BffResponse>;
  dispatchHook: (hookName: string, frame: FunctionInvocationRequest) => Promise<unknown>;
  dispatchWebhook: (webhookPath: string, frame: FunctionInvocationRequest) => Promise<unknown>;
  dispatchFunction: (frame: FunctionInvocationRequest) => Promise<DispatchResult>;
};

export type RefuseReason = "no_context" | "unknown_kind" | "malformed_bff_payload" | "missing_hook_name" | "missing_webhook_path";

function refuse(reason: RefuseReason): DispatchResult {
  return { status: 400, body: { error: "extension invocation refused", reason } };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export async function routeExtensionInvocation(
  frame: FunctionInvocationRequest,
  deps: DiscriminatorDeps,
): Promise<DispatchResult> {
  const ctx = frame.context;
  if (!isObject(ctx)) return refuse("no_context");
  const kind = ctx["kind"];
  if (typeof kind !== "string" || !(DISPATCH_KINDS as readonly string[]).includes(kind)) {
    return refuse("unknown_kind");
  }
  switch (kind as DispatchKind) {
    case "bff": {
      if (!isObject(frame.payload)) return refuse("malformed_bff_payload");
      const resp = await deps.dispatchBff(frame.payload as unknown as BffRequest, frame);
      return { status: 200, body: resp };
    }
    case "hook": {
      const hookName = ctx["hook_name"];
      if (typeof hookName !== "string" || hookName.length === 0) return refuse("missing_hook_name");
      const result = await deps.dispatchHook(hookName, frame);
      return { status: 200, body: result ?? null };
    }
    case "webhook": {
      // Routed like "hook": by the gateway-set context only, to a dedicated table, never to bff or hook.
      const webhookPath = ctx["webhook_path"];
      if (typeof webhookPath !== "string" || webhookPath.length === 0) return refuse("missing_webhook_path");
      const result = await deps.dispatchWebhook(webhookPath, frame);
      return { status: 200, body: result ?? null };
    }
    case "invoke":
    case "messaging.send":
    case "trigger":
      return deps.dispatchFunction(frame);
  }
}
