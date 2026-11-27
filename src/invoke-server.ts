/**
 * ch07 `:8081` extension invoke server — the SDK counterpart to k9o-init's
 * reverse proxy.
 *
 * k9o-init reverse-proxies `POST /invoke` from its vsock:8000 listener to
 * `K9O_INVOKE_LISTEN` (default `127.0.0.1:8081`) inside the guest — nothing
 * served that port until now, so a booted Path-A (`runtime_tier: "container"`)
 * guest returned a clean 503 on every invoke. This module is that server.
 *
 * Wire contract matches `runPlatformInvocation()` in
 * `k9o-core/services/gateway/src/routes/invoke.ts` verbatim (read directly
 * from source, not guessed):
 *
 *   Request:  POST /invoke
 *     { functionName, version?, rootfsKey?, invocationId, payload, context? }
 *   Response: JSON body — the gateway's `decodeResult()` JSON.parses it
 *     (falls back to base64 wrapping if the body isn't valid JSON), so this
 *     server always emits `application/json`.
 *     - 200–399 → success; body is the function handler's return value
 *     - ≥500    → maps to `K9O_FUNCTION_RUNTIME_ERROR` at the gateway
 *     - ≥400    → maps to `K9O_FUNCTION_DEPLOYMENT_FAILED` (e.g. an
 *                 unregistered `functionName` — the rootfs/manifest is
 *                 inconsistent with what's actually registered at runtime)
 *
 * Extension authors don't call this directly in most cases — the container
 * entrypoint calls `startInvokeServer(k9o.functions)` once at boot, having
 * already registered handlers via `k9o.functions.handle(name, fn)`.
 */

import type { FunctionsNamespace, FunctionInvocationRequest } from "./namespaces/functions.ts";
import type { BffNamespace, BffRequest } from "./namespaces/bff.ts";
import type { HooksNamespace } from "./namespaces/hooks.ts";
import type { WebhookIngressNamespace } from "./namespaces/webhook-ingress.ts";
import { routeExtensionInvocation } from "./bff-hook-discriminator.ts";
import { dispatchContextFromFrame } from "./dispatch-context.ts";

/** Fields a handler may rely on even if the gateway omits an empty one. */
const BFF_REQUEST_DEFAULTS = { headers: {}, query: {}, params: {}, body: null } as const;

const DEFAULT_HOSTNAME = "127.0.0.1";
const DEFAULT_PORT = 8081;

function invokeListenAddr(): { hostname: string; port: number } {
  const raw = process.env["K9O_INVOKE_LISTEN"];
  if (!raw) return { hostname: DEFAULT_HOSTNAME, port: DEFAULT_PORT };
  const idx = raw.lastIndexOf(":");
  if (idx <= 0) return { hostname: DEFAULT_HOSTNAME, port: DEFAULT_PORT };
  const hostname = raw.slice(0, idx) || DEFAULT_HOSTNAME;
  const port = parseInt(raw.slice(idx + 1), 10);
  return { hostname, port: Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT };
}

function isFunctionInvocationRequest(body: unknown): body is FunctionInvocationRequest {
  return (
    body !== null &&
    typeof body === "object" &&
    typeof (body as Record<string, unknown>)["functionName"] === "string" &&
    typeof (body as Record<string, unknown>)["invocationId"] === "string" &&
    "payload" in (body as Record<string, unknown>)
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export type InvokeServerOptions = {
  /** The `k9o.bff` namespace serving `context.kind === "bff"` frames. Without it BFF frames fail (500). */
  bff?: BffNamespace;
  /** The `k9o.hooks` namespace serving `context.kind === "hook"` frames. Without it hook frames fail (500). */
  hooks?: HooksNamespace;
  /** The `k9o.webhookIngress` namespace serving `context.kind === "webhook"` frames. Without it they fail (500). */
  webhookIngress?: WebhookIngressNamespace;
};

export type InvokeServerHandle = {
  stop(): void;
  readonly hostname: string;
  readonly port: number;
};

/**
 * Start the `:8081` invoke server, dispatching every `POST /invoke` through
 * `routeExtensionInvocation()`: only the gateway-set `context.kind` selects the route (`bff`, `hook`,
 * `invoke`, `trigger`), and a frame with no or unknown context is refused. Binds to `K9O_INVOKE_LISTEN` (default
 * `127.0.0.1:8081`, matching k9o-init's proxy target).
 */
export function startInvokeServer(
  functions: FunctionsNamespace,
  options: InvokeServerOptions = {},
): InvokeServerHandle {
  const { hostname, port } = invokeListenAddr();

  const server = Bun.serve({
    hostname,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== "POST" || url.pathname !== "/invoke") {
        return jsonResponse(404, { error: "not found" });
      }

      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return jsonResponse(400, { error: "invalid JSON body" });
      }

      if (!isFunctionInvocationRequest(body)) {
        return jsonResponse(400, { error: "malformed invocation request" });
      }

      try {
        const result = await routeExtensionInvocation(body, {
          dispatchBff: async (bffReq, frame) => {
            if (options.bff === undefined) throw new Error("no BFF namespace is bound to this invoke server");
            const normalised = { ...BFF_REQUEST_DEFAULTS, ...bffReq } as BffRequest;
            return options.bff.dispatch(normalised, dispatchContextFromFrame(frame.context));
          },
          dispatchHook: async (hookName, frame) => {
            if (options.hooks === undefined) throw new Error("no hooks namespace is bound to this invoke server");
            return options.hooks.dispatch(hookName, frame.payload, dispatchContextFromFrame(frame.context));
          },
          dispatchWebhook: async (webhookPath, frame) => {
            if (options.webhookIngress === undefined) throw new Error("no webhookIngress namespace is bound to this invoke server");
            const c = frame.context as Record<string, unknown>;
            return options.webhookIngress.dispatch(webhookPath, frame.payload, dispatchContextFromFrame(frame.context), c["deliveryId"] as string);
          },
          dispatchFunction: (frame) => functions.dispatch(frame),
        });
        return jsonResponse(result.status, result.body);
      } catch (e) {
        // A deliberate application-level rejection (HookRejectedError, 4xx) keeps its status so the
        // gateway does not retry it; every other failure is a 5xx.
        const status = e instanceof Error && e.name === "HookRejectedError" ? (e as Error & { status: number }).status : 500;
        return jsonResponse(status, { error: e instanceof Error ? e.message : String(e) });
      }
    },
  });

  return {
    stop: () => server.stop(),
    hostname,
    port,
  };
}
