/**
 * k9o.bff — BFF (Backend-for-Frontend) handler registration namespace.
 *
 * Extension authors register BFF endpoint handlers via `k9o.bff.handle(path, handler)`.
 * The gateway forwarder sends a `BffRequest` and wraps nothing around the
 * response: when the endpoint declares `version_attribute`, the gateway spreads `version` at the
 * top of the JSON body next to the handler's own keys; there is no
 * `data` wrapper. A handler returning its own top-level `version` is
 * `K9O_EXTENSION_BFF_VERSION_COLLISION`.
 *
 * Extensions declare BFF endpoints in `manifest.externalEndpoints[]`;
 * `k9o.bff.handle` registers the runtime implementation. Handler path collisions (two
 * `handle()` calls for the same path) overwrite the first registration — last-write-wins.
 *
 * The operator JWT is never sent to the extension; the gateway verifies it and passes the
 * verified claims as `req.operator`.
 */

import type { DispatchContext } from "../dispatch-context.ts";

/** Verified-claims caller, minimal: no email or name unless the endpoint declares it. */
export type BffOperator = {
  /** Subject identity — typically `user_id`. */
  sub: string;
  roles: string[];
  org_id: string;
  project_id: string;
  request_id: string;
};

export type BffHandler = (
  req: BffRequest,
  /** Per-dispatch context: build the callback client from `ctx.client`, never from load-time env. */
  ctx: DispatchContext,
) => Promise<BffResponse> | BffResponse;

export type BffRequest = {
  /** The matched declared path template (e.g. `/forms/:formId`), never the raw request path. */
  path: string;
  /** Values bound to the template's `:name` segments (one segment each; gateway-validated). */
  params: Record<string, string>;
  /** HTTP method from the inbound request (uppercase; e.g., `"GET"`, `"POST"`). */
  method: string;
  /** Explicit parsed query string. */
  query: Record<string, string | string[]>;
  /**
   * Inbound headers forwarded by the gateway through an allowlist: `content-type`, `accept`,
   * `accept-language`, `if-match`, `if-none-match`, `x-request-id`. Never cookies or authorization.
   */
  headers: Record<string, string>;
  /** Request body parsed as JSON (JSON only at launch), or `null` when no body is present. */
  body: unknown;
  /**
   * Verified-claims caller. Present on `operator-jwt` endpoints; absent on `anonymous` ones.
   * Branch on `req.operator?.sub`.
   */
  operator?: BffOperator;
  /**
   * Who called when no operator did, set by the gateway: another extension on an `extension` endpoint, or the
   * platform's scheduler on a `schedule` endpoint (`name` is the schedule's, from the manifest), the platform's event
   * delivery on an `event` endpoint (`name` is the declared event subscription's), or the subject-erasure process calling
   * the extension's declared erasure hook (`erasure`), the platform on a route declared `auth: "platform"` (`purpose` is `password_range` for a breached-password lookup, `setting_verify` when an admin presses Verify on an install setting that declares `verify`), a project service token, or an end user.
   */
  caller?:
    | { kind: "extension"; extensionId: string; slug: string }
    | { kind: "schedule"; name: string }
    | { kind: "event"; name: string }
    | { kind: "erasure" }
    | { kind: "platform"; purpose: "password_range" }
    | { kind: "platform"; purpose: "setting_verify" }
    | { kind: "service_token"; tokenId: string; role: string }
    | { kind: "end_user"; endUserId: string; appId: string | null; amr: string[] | null; authTime: number | null };
  /** Where the call chain started, set by the gateway: an operator, or `system` for a scheduled run. */
  origin?:
    | { kind: "operator"; userId: string; role: string; run?: { id: string; step: number } }
    | { kind: "service"; tokenId: string; role: string }
    | { kind: "end_user"; endUserId: string }
    | { kind: "system" };
};

export type BffResponse = {
  /** HTTP status code for the response (default: 200). */
  status?: number;
  /** Response body — serialised to JSON by the gateway; passes through unwrapped. */
  body: unknown;
  /**
   * Optional response headers, allowlisted by the gateway: `content-type`, `content-length`,
   * `cache-control`, `etag`, `last-modified`, `content-disposition`, and `location` only as a
   * relative path under the mount. `set-cookie` is always dropped.
   */
  headers?: Record<string, string>;
};

export type BffNamespace = {
  /**
   * Register a handler for a BFF endpoint path.
   * Registering the same path twice overwrites the first handler (last-write-wins).
   *
   * @param path   Must match a path declared in `manifest.externalEndpoints[]`.
   * @param handler  Sync or async function receiving a `BffRequest` + returning `BffResponse`.
   */
  handle(path: string, handler: BffHandler): void;
  /**
   * Invoke the registered handler for a BFF request.
   * Used by the K9O gateway runtime to route incoming BFF requests.
   * Returns `{ status: 404, body: { error: "..." } }` when no handler is registered.
   */
  dispatch(req: BffRequest, ctx: DispatchContext): Promise<BffResponse>;
  /**
   * Inspect the set of paths that have a registered handler. Returns a
   * frozen snapshot — does not reflect subsequent `handle()` calls.
   *
   * Use cases: partner-CLI simulate-time cross-check against
   * `manifest.externalEndpoints[]` (warn on declared-but-unregistered or
   * registered-but-undeclared paths); test assertions for side-effect
   * registration in bundle entry points; debugging.
   */
  registeredPaths(): readonly string[];
};

export function makeBff(): BffNamespace {
  const registry = new Map<string, BffHandler>();

  return {
    handle(path, handler) {
      registry.set(path, handler);
    },

    async dispatch(req, ctx) {
      const handler = registry.get(req.path);
      if (!handler) {
        return {
          status: 404,
          body: { error: `No BFF handler registered for path: ${req.path}` },
        };
      }
      return await handler(req, ctx);
    },

    registeredPaths() {
      return Object.freeze([...registry.keys()]);
    },
  };
}
