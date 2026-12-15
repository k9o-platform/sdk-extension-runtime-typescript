/**
 * HTTP transport for the @k9o/extension-runtime runtime SDK.
 *
 * Wraps fetch with:
 *   - Bearer token injection (scoped plugin token)
 *   - JSON request serialisation + response deserialisation
 *   - RuntimeKError throw on any non-2xx response
 *
 * `fetchFn` is dependency-injected so tests supply a mock without monkey-
 * patching globalThis.fetch.
 */

import { camelKeys } from "./wire.ts";
import { bytesToBase64 } from "./base64.ts";
import {
  checkBaseUrlTransport,
  fetchWithRedirectPolicy,
  redirectRefusal,
  resolveInsecureHttpOptIn,
  type RedirectRefusal,
} from "./insecure-http.ts";
import { RuntimeKError } from "./kerror.ts";
import type { ApiResponse, KErrorPayload } from "./types.ts";

export type FetchFn = typeof globalThis.fetch;

export type Transport = {
  get<T>(path: string): Promise<ApiResponse<T>>;
  /**
   * `extraHeaders` — for the rare route that requires a caller-supplied credential
   * OUTSIDE the standard Authorization bearer (e.g.'s
   * `X-K9O-Compliance-Delegate`). Never used to override Authorization/Content-Type/
   * Accept — those stay platform-controlled; extraHeaders is additive only.
   */
  post<T>(path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>>;
  /** A POST that also reports the HTTP status, for the route whose 201 and 200 mean different things. */
  postWithStatus<T>(path: string, body?: unknown): Promise<{ status: number; body: ApiResponse<T> }>;
  /**
   * A POST whose 2xx answer is raw bytes, not a JSON envelope. Returns the body bytes and the response headers.
   * A non-2xx answer is still the JSON KError body and throws a RuntimeKError; the plain-http and redirect policy apply.
   */
  postBytes(path: string, body?: unknown): Promise<{ status: number; bytes: Uint8Array; headers: Headers }>;
  patch<T>(path: string, body?: unknown): Promise<ApiResponse<T>>;
  delete_(path: string): Promise<void>;
  /**
   * One call to another extension's declared route. Returns the callee's own answer (any status) when the gateway marks
   * it with `x-k9o-extension-response`; an unmarked non-2xx answer is the gateway's own refusal and throws a RuntimeKError.
   * The plain-http and redirect policy apply as for every call.
   */
  callExtension(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown; headers: Headers }>;
  /** Raw fetch through the platform egress proxy — returns the platform-proxied Response. */
  proxyFetch(
    url: string,
    options?: RequestInit,
  ): Promise<Response>;
};

/**
 * Encode a `fetch` request body for the JSON envelope the egress proxy receives.
 * Strings pass through unchanged. Binary bodies are base64-encoded and flagged with
 * `bodyEncoding: "base64"` so the proxy can restore the exact bytes; a plain `JSON.stringify`
 * of a `Uint8Array` silently produces `{"0":1,...}`. Body types that cannot be carried
 * faithfully (streams, Blob, FormData) throw instead of being corrupted.
 */
export function encodeProxyBody(body: RequestInit["body"]): { bodyB64?: string } {
  if (body === undefined || body === null) return {};
  const b64 = (bytes: Uint8Array) => ({ bodyB64: bytesToBase64(bytes) });
  if (typeof body === "string" || body instanceof URLSearchParams) return b64(new TextEncoder().encode(body.toString()));
  if (body instanceof ArrayBuffer) return b64(new Uint8Array(body));
  if (ArrayBuffer.isView(body)) return b64(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  throw new TypeError(
    "k9o.fetch supports string, URLSearchParams, ArrayBuffer and typed-array request bodies; convert Blob, FormData and streams to bytes first",
  );
}

/** Response header the gateway sets on every answer that came from the called extension. */
/** The guest's egress listener on the callback base URL; its request body is `{ url, method, headers, bodyB64 }` and it refuses any other key. */
export const GUEST_EGRESS_PATH = "/_k9o/v1/egress";
export const EXTENSION_RESPONSE_HEADER = "x-k9o-extension-response";

/** Response header the egress proxy sets on every pass-through of an upstream response. */
export const EGRESS_PROXIED_HEADER = "x-k9o-egress";

export type TransportOptions = {
  /**
   * Allow plain `http:` to a host that is not loopback. `true` or `false` wins over the `K9O_ALLOW_INSECURE_HTTP`
   * environment variable (`1` or `true`); left unset, the environment decides. Never stored. A platform service sets it on
   * the one client that needs it, not the environment process-wide.
   */
  allowInsecureHttp?: boolean;
};

const refusalError = (r: RedirectRefusal): RuntimeKError =>
  new RuntimeKError(r.code, r.message, r.context, r.recommendation === null ? null : { hint: r.recommendation });

export function createTransport(
  baseUrl: string,
  pluginToken: string,
  fetchFn: FetchFn = globalThis.fetch,
  transportOptions: TransportOptions = {},
): Transport {
  // Plain http off loopback is refused when the client is built, unless the caller opts in on purpose.
  const check = checkBaseUrlTransport(baseUrl, { allowInsecureHttp: transportOptions.allowInsecureHttp });
  if (check.refusal !== null) {
    throw new RuntimeKError(check.refusal.code, check.refusal.message, check.refusal.context, {
      hint: check.refusal.recommendation,
    });
  }
  const allowInsecureHttp = resolveInsecureHttpOptIn(transportOptions.allowInsecureHttp);
  const headers = (): Record<string, string> => ({
    Authorization: `Bearer ${pluginToken}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  });

  /** Sends one request through the redirect policy and throws a RuntimeKError on any non-2xx answer. */
  async function send(
    method: string,
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> | undefined,
    accept?: string,
  ): Promise<Response> {
    const url = `${baseUrl}${path}`;
    const baseHeaders = accept === undefined ? headers() : { ...headers(), Accept: accept };
    const init: RequestInit = {
      method,
      headers: extraHeaders === undefined ? baseHeaders : { ...baseHeaders, ...extraHeaders },
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    // Redirects are followed by hand: a same-origin hop keeps its headers and a hop to another origin is refused.
    const res = await fetchWithRedirectPolicy(
      fetchFn,
      url,
      init as Parameters<typeof fetchWithRedirectPolicy>[2],
      { allowInsecureHttp, makeError: refusalError },
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({
        code: "UNKNOWN_ERROR",
        message: `HTTP ${res.status}`,
        context: {},
        recommendation: null,
      }))) as KErrorPayload;
      throw new RuntimeKError(err.code, err.message, err.context, err.recommendation);
    }
    return res;
  }

  async function requestWithStatus<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; body: T }> {
    const res = await send(method, path, body, extraHeaders);
    if (res.status === 204) {
      return { status: 204, body: undefined as T };
    }
    const parsed = (await res.json()) as T & { meta?: unknown };
    if (parsed !== null && typeof parsed === "object" && parsed.meta !== undefined) parsed.meta = camelKeys(parsed.meta);
    return { status: res.status, body: parsed };
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    return (await requestWithStatus<T>(method, path, body, extraHeaders)).body;
  }

  return {
    get: <T>(path: string) => request<ApiResponse<T>>("GET", path),
    post: <T>(path: string, body?: unknown, extraHeaders?: Record<string, string>) =>
      request<ApiResponse<T>>("POST", path, body, extraHeaders),
    postWithStatus: <T>(path: string, body?: unknown) =>
      requestWithStatus<ApiResponse<T>>("POST", path, body),
    async postBytes(path, body) {
      const res = await send("POST", path, body, undefined, "application/octet-stream");
      return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    },
    async callExtension(method, path, body) {
      const init: RequestInit = { method, headers: headers(), redirect: "manual" };
      if (body !== undefined) init.body = JSON.stringify(body);
      // Never followed: the callee's answer is its own, so no redirect is ever a reason to send the token on. A marked 3xx is
      // the callee's answer and is returned; an unmarked 3xx came from somewhere else and is refused.
      const res = await fetchFn(`${baseUrl}${path}`, init);
      const marked = res.headers.get(EXTENSION_RESPONSE_HEADER) !== null;
      if (!marked && ((res.status >= 300 && res.status <= 399) || res.type === "opaqueredirect")) {
        const location = res.headers.get("location");
        let origin: string | null = null;
        try {
          origin = location === null ? null : new URL(location, baseUrl).origin;
        } catch {
          origin = null;
        }
        throw refusalError(redirectRefusal(res.status, origin, "not_a_redirect"));
      }
      if (!marked && !res.ok) {
        const raw = (await res.json().catch(() => null)) as Partial<KErrorPayload> | null;
        const ok = raw !== null && typeof raw === "object" && typeof raw.code === "string";
        throw new RuntimeKError(
          ok ? raw.code! : "EXTENSION_CALL_REFUSED",
          ok && typeof raw.message === "string" ? raw.message : `HTTP ${res.status}`,
          ok && raw.context !== null && typeof raw.context === "object" ? raw.context : {},
          ok && raw.recommendation !== null && typeof raw.recommendation === "object" ? raw.recommendation : null,
        );
      }
      const text = await res.text();
      let parsed: unknown = text.length === 0 ? null : text;
      if (text.length > 0 && (res.headers.get("content-type") ?? "").includes("json")) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      return { status: res.status, body: parsed, headers: res.headers };
    },
    patch: <T>(path: string, body?: unknown) =>
      request<ApiResponse<T>>("PATCH", path, body),
    delete_: (path: string) => request<void>("DELETE", path),

    async proxyFetch(url, options) {
      // Headers may be a `Headers` instance or tuple array; JSON.stringify would drop both.
      // `forEach`, not `Object.fromEntries(headers)`: a consumer compiling with lib DOM but not DOM.Iterable
      // (k9o-salesforce) cannot iterate a `Headers`, and the SDK source is typechecked in the consumer.
      let headerRecord: Record<string, string> | undefined;
      if (options?.headers !== undefined) {
        headerRecord = {};
        const target = headerRecord;
        new Headers(options.headers).forEach((value, key) => {
          target[key] = value;
        });
      }
      const proxyBody = {
        url,
        method: options?.method ?? "GET",
        headers: headerRecord,
        ...encodeProxyBody(options?.body),
      };
      // `redirect: "manual"`, never followed: a proxied UPSTREAM 3xx (marked below) is the caller's data and is returned as it is,
      // and a 3xx the proxy endpoint itself sends is refused, so the bearer token is never sent on.
      const res = await fetchFn(`${baseUrl}${GUEST_EGRESS_PATH}`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(proxyBody),
        redirect: "manual",
      });
      if (res.headers.get(EGRESS_PROXIED_HEADER) !== "proxied" && ((res.status >= 300 && res.status <= 399) || res.type === "opaqueredirect")) {
        const location = res.headers.get("location");
        let origin: string | null = null;
        try {
          origin = location === null ? null : new URL(location, baseUrl).origin;
        } catch {
          origin = null;
        }
        throw refusalError(redirectRefusal(res.status, origin, "not_a_redirect"));
      }
      // The proxy marks every pass-through of an UPSTREAM response with `x-k9o-egress: proxied`, so an
      // upstream 4xx/5xx (an S3 SlowDown, a vendor 500) reaches the caller with its own status, body and
      // headers. An unmarked non-2xx/3xx response was produced by the proxy itself (grant or binding
      // denied, SSRF-blocked, timeout, size cap) and is thrown as a KError.
      if (res.headers.get(EGRESS_PROXIED_HEADER) === "proxied" || res.ok) return res;
      const err = (await res.json().catch(() => ({
        code: "EGRESS_PROXY_ERROR",
        message: `Egress proxy returned HTTP ${res.status}`,
        context: {},
        recommendation: null,
      }))) as KErrorPayload;
      // A guest refusal carries `{ code, reason }` and nothing else.
      const reason = (err as { reason?: string }).reason;
      throw new RuntimeKError(
        err.code,
        err.message ?? `The outbound request was refused${reason === undefined ? "" : `: ${reason}`}`,
        err.context ?? (reason === undefined ? {} : { reason }),
        err.recommendation ?? null,
      );
    },
  };
}
