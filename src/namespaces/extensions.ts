/**
 * k9o.extensions — call another extension's declared API route.
 *
 * `k9o.extensions.get(slug).call(method, path, { body?, query? })` sends one request to the route the callee declares with
 * `auth: "extension"`. The caller holds the grant `(extensions, invoke, [<callee slug>])`; the gateway sets the caller and the
 * originating operator on the callee's request. The answer is the callee's own `{ status, body }`, whatever the status.
 * A refusal made by the gateway (no grant, route not declared, caller not admitted, role too low, rate limit) throws a KError.
 */

import type { Transport } from "../http.ts";
import { RuntimeKError } from "../kerror.ts";

export type ExtensionCallOptions = {
  body?: unknown;
  query?: Record<string, string | number | boolean>;
};

export type ExtensionCallResult = { status: number; body: unknown };

export type ExtensionHandle = {
  call(method: string, path: string, options?: ExtensionCallOptions): Promise<ExtensionCallResult>;
};

export type ExtensionsNamespace = {
  get(slug: string): ExtensionHandle;
};

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function makeExtensions(transport: Transport, projectSlug: string): ExtensionsNamespace {
  return {
    get(slug) {
      return {
        async call(method, path, options) {
          const verb = method.toUpperCase();
          if (!METHODS.has(verb)) {
            throw new RuntimeKError("EXTENSION_CALL_INVALID", `method must be one of ${[...METHODS].join(", ")}`, { method });
          }
          if (!/^[a-z][a-z0-9-]{1,62}$/.test(slug)) {
            throw new RuntimeKError("EXTENSION_CALL_INVALID", "the callee must be an extension slug", { slug });
          }
          const tail = path.startsWith("/") ? path : `/${path}`;
          // Plain route path only: no query or fragment, no backslash or control character, no empty segment, and no
          // dot segment in any spelling (a percent-encoded dot, slash or backslash is refused whole).
          if (
            /[?#\\\u0000-\u001f\u007f]/.test(tail) ||
            /%(?:2e|2f|5c)/i.test(tail) ||
            (tail === "/" ? [] : tail.slice(1).split("/")).some((seg) => seg === "" || seg === "." || seg === "..")
          ) {
            throw new RuntimeKError("EXTENSION_CALL_INVALID", "path must be a plain route path; pass query values in options.query", { path });
          }
          const query = new URLSearchParams();
          for (const [k, v] of Object.entries(options?.query ?? {})) query.set(k, String(v));
          const qs = query.toString();
          const url = `/@${projectSlug}/extensions/${slug}/api/${slug}${tail === "/" ? "" : tail}${qs === "" ? "" : `?${qs}`}`;
          const res = await transport.callExtension(verb, url, options?.body);
          return { status: res.status, body: res.body };
        },
      };
    },
  };
}
