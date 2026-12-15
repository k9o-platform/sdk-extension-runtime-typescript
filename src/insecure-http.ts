// The shared client helper for plain http off loopback, the same in every TypeScript client. Keep it identical to the helper in the k9o-core client package; only this first line differs.
/**
 * Plain http off loopback: the one rule every TypeScript client takes.
 *
 * A base URL that is `http:` and whose host is not loopback is refused when a client is built, unless the caller opts in
 * on purpose. Loopback is a string match on the host, never a DNS answer: `localhost`, `127.0.0.1`, `[::1]` and any
 * `*.localhost`. `localhost.evil.com` is not loopback, and neither is `127.0.0.2`.
 *
 * The opt-in is the environment variable `K9O_ALLOW_INSECURE_HTTP` set to exactly `1` or `true`, or the client option
 * `allowInsecureHttp: true`. An explicit option wins over the environment in either direction. The opt-in is never
 * read from or written to a stored profile. When it lets a non-loopback http host through, one warning per process per
 * host names the host and nothing else.
 *
 * Redirects follow one policy (see {@link classifyRedirect} and {@link fetchWithRedirectPolicy}): a redirect to plain
 * http off loopback is refused unless the hop is http to http under the opt-in, an https to http hop is always
 * refused, a redirect to another origin is refused (`K9O_REDIRECT_REFUSED`, reason `cross_origin`, naming the origin
 * only), and a same-origin hop keeps every header. The one exception is a presigned read ({@link PRESIGNED_READ_ROUTES},
 * {@link isPresignedReadPath} and the `presignedRead` option): its one hop to the object store is followed as a GET with
 * no body and only the headers on a short allow-list.
 *
 * This module imports nothing, so a package that cannot depend on the whole of `@k9o/core` can bundle it alone.
 * Callers wrap {@link InsecureHttpRefusal} and {@link RedirectRefusal} in their own error class.
 */

/** The environment variable that opts a process in to plain http off loopback. Only `1` and `true` turn it on. */
export const INSECURE_HTTP_ENV = "K9O_ALLOW_INSECURE_HTTP";

/** The fixed hint on a refused base URL. It names the opt-in and carries no part of the URL. */
export const INSECURE_HTTP_HINT =
  "Use an https:// base URL. An install that serves only plain http can opt in with K9O_ALLOW_INSECURE_HTTP=1 or the client option allowInsecureHttp: true; credentials and tokens then travel unencrypted.";

/** The error code on a refused base URL (the existing base-URL code). */
export const INSECURE_HTTP_CODE = "K9O_INVALID_BASE_URL";

/** The error code on a refused redirect. */
export const REDIRECT_REFUSED_CODE = "K9O_REDIRECT_REFUSED";

/** The most redirects a single request follows. */
export const MAX_REDIRECTS = 5;

/**
 * True when `hostname` is a loopback host by name: `localhost`, `127.0.0.1`, `[::1]`, or a name ending in `.localhost`
 * with at least one label before it. A string match only: nothing is resolved. Case-insensitive.
 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]") return true;
  return h.length > ".localhost".length && h.endsWith(".localhost") && !h.startsWith(".");
}

/** True only for the exact strings `1` and `true`. Anything else, including `yes`, `TRUE`, `0` and an empty string, is off. */
export function parseInsecureHttpOptIn(value: string | null | undefined): boolean {
  return value === "1" || value === "true";
}

type EnvLike = Readonly<Record<string, string | undefined>>;

function processEnv(): EnvLike | undefined {
  const p = (globalThis as { process?: { env?: EnvLike } }).process;
  return p !== undefined && p !== null && typeof p.env === "object" && p.env !== null ? p.env : undefined;
}

/** The opt-in as the environment states it (`K9O_ALLOW_INSECURE_HTTP`). False where there is no environment (a browser). */
export function insecureHttpOptInFromEnv(env: EnvLike | undefined = processEnv()): boolean {
  return parseInsecureHttpOptIn(env?.[INSECURE_HTTP_ENV]);
}

/**
 * The effective opt-in for one client. An explicit `true` or `false` wins over the environment. Left unset, the
 * environment decides. Any other value (a string, a number, null) is off: the opt-in fails closed.
 */
export function resolveInsecureHttpOptIn(option: unknown, env: EnvLike | undefined = processEnv()): boolean {
  if (option === true) return true;
  if (option !== undefined) return false;
  return insecureHttpOptInFromEnv(env);
}

/** What the rule says about a base URL. */
export type BaseUrlTransport = "allowed" | "refused" | "allowed-with-warning";

/**
 * Classify a base URL under the rule. `https:` is allowed for any host. `http:` is allowed for a loopback host, allowed
 * with a warning for any other host when `optIn` is true, and refused otherwise. A URL that does not parse, or names
 * another scheme, is refused. Pure.
 */
export function classifyBaseUrlTransport(baseUrl: string, optIn: boolean): BaseUrlTransport {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return "refused";
  }
  if (u.protocol === "https:") return "allowed";
  if (u.protocol !== "http:") return "refused";
  if (isLoopbackHost(u.hostname)) return "allowed";
  return optIn ? "allowed-with-warning" : "refused";
}

/** The fields of a refused base URL, for the caller's own error class. `context.host` is the host as typed (with its port). */
export type InsecureHttpRefusal = {
  code: typeof INSECURE_HTTP_CODE;
  message: string;
  recommendation: string;
  context: { host: string };
};

/** The refusal for `host` (hostname and port, never a path, query or credential). */
export function insecureHttpRefusal(host: string): InsecureHttpRefusal {
  return {
    code: INSECURE_HTTP_CODE,
    message: `Plain http to ${host} is refused: it is not a loopback host, so credentials and tokens would travel unencrypted.`,
    recommendation: INSECURE_HTTP_HINT,
    context: { host },
  };
}

/** The one warning line for `host`. It names the host and nothing else. */
export function insecureHttpWarning(host: string): string {
  return `warning: ${host} is reached over plain http; credentials and tokens travel unencrypted. Set up TLS where you can.`;
}

const WARNED_KEY = Symbol.for("k9o.insecure-http.warned-hosts");

function warnedHosts(): Set<string> {
  const g = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  let s = g[WARNED_KEY];
  if (s === undefined) {
    s = new Set<string>();
    g[WARNED_KEY] = s;
  }
  return s;
}

/** Standard error where the runtime has one (Node, Bun, the CLI), else `console.warn` (a browser, React Native). */
function defaultWarn(line: string): void {
  const p = (globalThis as { process?: { stderr?: { write?: (s: string) => unknown } } }).process;
  if (p !== undefined && p !== null && typeof p.stderr?.write === "function") {
    p.stderr.write(`${line}\n`);
    return;
  }
  // eslint-disable-next-line no-console
  console.warn(line);
}

/**
 * Print {@link insecureHttpWarning} for `host` once per process (to standard error, or `console.warn` where there is none). The set of warned hosts lives on `globalThis`, so two
 * copies of this module in one process (a bundled one and an installed one) still warn once. Returns true when it printed.
 */
export function warnInsecureHttpOnce(host: string, sink: (line: string) => void = defaultWarn): boolean {
  const key = host.toLowerCase();
  const seen = warnedHosts();
  if (seen.has(key)) return false;
  seen.add(key);
  sink(insecureHttpWarning(host));
  return true;
}

/** Tests only: forget which hosts were warned about. */
export function _resetInsecureHttpWarningsForTest(): void {
  warnedHosts().clear();
}

/** Options for {@link checkBaseUrlTransport}. */
export type BaseUrlTransportOptions = {
  /** The client option. `true` or `false` wins over the environment; unset, the environment decides. */
  allowInsecureHttp?: boolean | undefined;
  /** The environment to read; defaults to `process.env` where there is one. */
  env?: EnvLike | undefined;
  /** Where the warning goes; defaults to `console.warn`. */
  warn?: ((line: string) => void) | undefined;
};

/** The outcome of {@link checkBaseUrlTransport}. `refusal` is set exactly when `verdict` is `refused`. */
export type BaseUrlTransportCheck = {
  verdict: BaseUrlTransport;
  /** Hostname and port of the base URL as parsed; empty when it does not parse. */
  host: string;
  refusal: InsecureHttpRefusal | null;
};

/**
 * Apply the rule to a base URL at client construction: classify it, print the once-per-host warning when the opt-in
 * lets a non-loopback http host through, and return the refusal (not thrown) otherwise. A URL that does not parse is
 * left to the caller's shape check: the verdict is `refused` with a refusal naming an empty host.
 */
export function checkBaseUrlTransport(baseUrl: string, options: BaseUrlTransportOptions = {}): BaseUrlTransportCheck {
  const optIn = resolveInsecureHttpOptIn(options.allowInsecureHttp, options.env ?? processEnv());
  const verdict = classifyBaseUrlTransport(baseUrl, optIn);
  let host = "";
  try {
    host = new URL(baseUrl).host;
  } catch {
    host = "";
  }
  if (verdict === "allowed-with-warning") warnInsecureHttpOnce(host, options.warn);
  return { verdict, host, refusal: verdict === "refused" ? insecureHttpRefusal(host) : null };
}

/**
 * The headers a cross-origin redirect hop keeps. Everything else is dropped: `authorization`, `dpop`, `cookie`,
 * `proxy-authorization`, `x-api-key`, every `x-k9o-*` header (step-up proofs, reveal challenges, org and project
 * context) and any header this list does not name. An allow-list, so a credential header added later is dropped too.
 */
export const REDIRECT_KEEP_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "pragma",
  "if-none-match",
  "if-modified-since",
  "if-match",
  "if-unmodified-since",
  "if-range",
  "range",
  "user-agent",
  "traceparent",
  "tracestate",
  "k9o-api-version",
]);

/** True for any header a cross-origin hop drops: every name not on {@link REDIRECT_KEEP_HEADERS}. Case-insensitive. */
export function isCredentialHeader(name: string): boolean {
  return !REDIRECT_KEEP_HEADERS.has(name.toLowerCase());
}

type HeaderSource = Headers | ReadonlyArray<readonly [string, string]> | Readonly<Record<string, string>> | undefined;

function headerEntries(h: HeaderSource): Array<[string, string]> {
  if (h === undefined) return [];
  if (typeof Headers !== "undefined" && h instanceof Headers) {
    const out: Array<[string, string]> = [];
    h.forEach((v, k) => out.push([k, v]));
    return out;
  }
  if (Array.isArray(h)) return (h as ReadonlyArray<readonly [string, string]>).map(([k, v]) => [k, v]);
  return Object.entries(h as Record<string, string>);
}

/** A copy of `headers` with only the {@link REDIRECT_KEEP_HEADERS} names, lower-cased. */
export function stripCredentialHeaders(headers: HeaderSource): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of headerEntries(headers)) {
    const n = k.toLowerCase();
    if (!isCredentialHeader(n)) out[n] = v;
  }
  return out;
}

/** What to do with one redirect hop. */
export type RedirectDecision = "follow-keep-credentials" | "follow-drop-credentials" | "refuse";

/**
 * Decide one redirect hop from `from` to `to` (both absolute). Pure.
 *   - `to` that does not parse, is not http(s), or carries userinfo: refuse.
 *   - `https:` to `http:`: refuse, whatever the host (a downgrade).
 *   - `http:` to `http:` off loopback: refuse unless `optIn`.
 *   - Otherwise follow; keep credentials only when the origin (scheme, host, port) is unchanged.
 */
export function classifyRedirect(from: string, to: string, optIn: boolean): RedirectDecision {
  let f: URL;
  let t: URL;
  try {
    f = new URL(from);
    t = new URL(to);
  } catch {
    return "refuse";
  }
  if (t.protocol !== "https:" && t.protocol !== "http:") return "refuse";
  if (t.username !== "" || t.password !== "") return "refuse";
  if (t.protocol === "http:") {
    if (f.protocol !== "http:") return "refuse";
    if (!isLoopbackHost(t.hostname) && !optIn) return "refuse";
  }
  return f.origin === t.origin ? "follow-keep-credentials" : "follow-drop-credentials";
}

/**
 * The decision for one hop of an ordinary call: a hop to another origin is refused instead of followed without
 * credentials. Same-origin hops decide as {@link classifyRedirect} does. Pure.
 */
export function classifySameOriginRedirect(from: string, to: string, optIn: boolean): RedirectDecision {
  const decision = classifyRedirect(from, to, optIn);
  return decision === "follow-drop-credentials" ? "refuse" : decision;
}

/**
 * The routes whose answer is a redirect to a presigned object URL on another origin: the only calls that follow a
 * redirect to another origin. Each route is a list of segment patterns: `@` is one segment starting with `@` followed by
 * at least one character (a project root), `*` is one non-empty segment, `**` is one or more non-empty segments, and
 * any other entry is a literal segment.
 */
export const PRESIGNED_READ_ROUTES: ReadonlyArray<ReadonlyArray<string>> = [
  // GET /@<projectSlug>/storage/public/<bucket>/<object key>: the public storage read.
  ["@", "storage", "public", "*", "**"],
];

/**
 * True when a request path is one of {@link PRESIGNED_READ_ROUTES}. The query and fragment are ignored. The path must be
 * absolute with no empty segment and no `.` or `..` segment (percent-encoded or not), so an object key or slug cannot
 * turn another route into a match. The match is exact and case-sensitive. Pure.
 */
export function isPresignedReadPath(path: string): boolean {
  const p = path.split(/[?#]/, 1)[0]!;
  if (!p.startsWith("/")) return false;
  const segs = p.slice(1).split("/");
  if (segs.some((x) => x === "" || [".", ".."].includes(x.replace(/%2e/gi, ".")))) return false;
  return PRESIGNED_READ_ROUTES.some((route) => {
    if (route[route.length - 1] === "**" ? segs.length < route.length : segs.length !== route.length) return false;
    return route.every((pat, i) => (pat === "@" ? segs[i]!.length > 1 && segs[i]!.startsWith("@") : pat === "*" || pat === "**" ? true : segs[i] === pat));
  });
}

/** The fields of a refused redirect, for the caller's own error class. Names the status and the Location's origin, never its path or query. */
export type RedirectRefusal = {
  code: typeof REDIRECT_REFUSED_CODE;
  message: string;
  recommendation: string | null;
  context: { status: number; locationOrigin: string | null; reason: RedirectRefusalReason };
  status: number;
};

/** Why a redirect was refused. */
export type RedirectRefusalReason =
  | "no_location"
  | "bad_location"
  | "downgrade"
  | "insecure_http"
  | "body_cross_origin"
  | "presigned_one_hop"
  | "loop"
  | "too_many"
  | "not_a_redirect"
  | "opaque"
  | "runtime_followed"
  | "cross_origin"
  | "refused_here";

function originOf(location: string, base: string): string | null {
  try {
    const u = new URL(location, base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : u.protocol;
  } catch {
    return null;
  }
}

/** Build the refusal for a hop. */
export function redirectRefusal(status: number, locationOrigin: string | null, reason: RedirectRefusalReason): RedirectRefusal {
  const where = locationOrigin === null ? "no usable Location" : `Location ${locationOrigin}`;
  const why: Record<RedirectRefusalReason, string> = {
    no_location: "the response has no Location",
    bad_location: "the Location is not an http(s) URL",
    downgrade: "it leaves https for plain http",
    insecure_http: "it goes to plain http off loopback",
    body_cross_origin: "it would send the request body to another origin",
    loop: "it loops",
    too_many: `more than ${MAX_REDIRECTS} redirects`,
    not_a_redirect: "this status is not a redirect the client follows",
    opaque: "this runtime hides the redirect from the client",
    refused_here: "this route's answer is never followed as a redirect: it would send the request to a host the route chose",
    runtime_followed: "the runtime followed it on its own, to a target the policy refuses or with credentials to another origin",
    cross_origin: "it goes to another origin, and this call stays on one origin",
    presigned_one_hop: "a presigned read follows one redirect, as a GET without a body",
  };
  return {
    code: REDIRECT_REFUSED_CODE,
    message: `The server answered ${status === 0 ? "with a redirect" : status} (${where}); not followed: ${why[reason]}.`,
    recommendation: reason === "downgrade" || reason === "insecure_http" ? "Serve the redirect target over https." : null,
    context: { status, locationOrigin, reason },
    status,
  };
}

const FOLLOWED = new Set([301, 302, 303, 307, 308]);

/** The request a {@link fetchWithRedirectPolicy} hop sends. */
export type PolicyRequestInit = {
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal | null | undefined;
  [extra: string]: unknown;
};

/** Options for {@link fetchWithRedirectPolicy}. */
export type RedirectPolicyOptions = {
  /** The effective opt-in for this client (already resolved). */
  allowInsecureHttp: boolean;
  /** Turns a refusal into the caller's error. Defaults to a plain `Error` carrying the fields. */
  makeError?: ((refusal: RedirectRefusal) => Error) | undefined;
  /** Defaults to {@link MAX_REDIRECTS}. */
  maxRedirects?: number | undefined;
  /** Refuse every redirect, including one the runtime followed on its own. For routes whose answer is the extension's own. */
  refuseRedirects?: boolean | undefined;
  /**
   * A presigned read ({@link isPresignedReadPath}): one hop to another origin is followed, as a GET with no body and only
   * {@link REDIRECT_KEEP_HEADERS}; no redirect after it is followed. Every other call refuses a redirect to another origin.
   */
  presignedRead?: boolean | undefined;
};

function defaultMakeError(r: RedirectRefusal): Error {
  return Object.assign(new Error(r.message), r);
}

/** A copy of `h` without the named headers (case-insensitive). Other names keep their case. */
function withoutHeaders(h: Record<string, string>, names: ReadonlyArray<string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (!names.includes(k.toLowerCase())) out[k] = v;
  return out;
}

/**
 * Send a request and follow redirects under the policy, by hand (`redirect: "manual"`), so the runtime never forwards
 * a header on its own. Per hop:
 *   - 301, 302, 303, 307, 308 with an http(s) `Location` are decided by {@link classifySameOriginRedirect}: a hop to
 *     another origin is refused (`cross_origin`). Under `presignedRead` one such hop is followed as a GET with no body,
 *     keeping only {@link REDIRECT_KEEP_HEADERS}; a hop that would send a body is refused, and nothing after it is
 *     followed. 303 (and 301/302 after a POST) become a GET without a body; 307 and 308 keep the method and body.
 *   - 304 and every non-3xx response are returned as they are.
 *   - Any other 3xx, a missing or unusable `Location`, a loop, or more than `maxRedirects` hops is refused with
 *     {@link REDIRECT_REFUSED_CODE}, naming the status and the Location's origin only.
 *   - A browser hides a manual redirect (`opaqueredirect`). A GET or HEAD that carries no header outside the allow-list
 *     and no body is then sent again with the browser following, and its final URL is checked against the policy;
 *     anything else is refused.
 *   - A runtime that follows redirects itself despite `manual` (React Native, or a caller's `fetch` that drops the
 *     `redirect` option) is caught after the fact from `response.redirected`, or from a `response.url` on another
 *     origin: the answer is refused when the hop breaks the policy or took credentials to another origin. The request
 *     (its headers, the credential included, and its body) has then already been sent to the redirect target; only the
 *     answer is withheld. A `fetchImpl` must therefore honour `redirect: "manual"` and return a 3xx unfollowed.
 */
export async function fetchWithRedirectPolicy(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init: PolicyRequestInit,
  options: RedirectPolicyOptions,
): Promise<Response> {
  const makeError = options.makeError ?? defaultMakeError;
  const max = options.maxRedirects ?? MAX_REDIRECTS;
  let current = url;
  let method = init.method.toUpperCase();
  let headers: Record<string, string> = { ...init.headers };
  let body = init.body;
  const visited = new Set<string>([current]);
  let leftOrigin = false;
  for (let hop = 0; ; hop++) {
    const reqInit: Record<string, unknown> = { ...init, method, headers, redirect: "manual" };
    if (body === undefined) delete reqInit["body"];
    else reqInit["body"] = body;
    const res = await fetchImpl(current, reqInit as Parameters<typeof fetchImpl>[1]);

    if (res.type === "opaqueredirect") {
      if (options.refuseRedirects === true) throw makeError(redirectRefusal(0, null, "refused_here"));
      const credentialFree = (method === "GET" || method === "HEAD") && body === undefined && Object.keys(headers).every((k) => !isCredentialHeader(k));
      if (!credentialFree) throw makeError(redirectRefusal(0, null, "opaque"));
      const followed = await fetchImpl(current, { ...reqInit, redirect: "follow" } as Parameters<typeof fetchImpl>[1]);
      const finalUrl = typeof followed.url === "string" && followed.url !== "" ? followed.url : current;
      if (options.presignedRead !== true && classifyRedirect(current, finalUrl, options.allowInsecureHttp) === "follow-drop-credentials") {
        throw makeError(redirectRefusal(followed.status, originOf(finalUrl, current), "cross_origin"));
      }
      if (classifyRedirect(current, finalUrl, options.allowInsecureHttp) === "refuse") {
        throw makeError(redirectRefusal(followed.status, originOf(finalUrl, current), new URL(current).protocol === "https:" ? "downgrade" : "insecure_http"));
      }
      return followed;
    }

    if (res.status < 300 || res.status > 399 || res.status === 304) {
      // A runtime that ignores `redirect: "manual"` (React Native's fetch) follows on its own and reports where it ended.
      // The hop has already happened, so this can only refuse the answer: a refused hop, or a cross-origin hop that took
      // credentials with it, is an error rather than a response.
      // A caller's fetch that ignores `redirect: "manual"` may not set `redirected`; an answer whose `url` names another
      // origin was reached by a redirect all the same.
      const reached = typeof res.url === "string" && res.url !== "" && res.url !== current ? res.url : null;
      if (reached !== null && (res.redirected === true || originOf(reached, current) !== originOf(current, current))) {
        if (options.refuseRedirects === true) throw makeError(redirectRefusal(0, originOf(res.url, current), "refused_here"));
        const decision = classifyRedirect(current, res.url, options.allowInsecureHttp);
        if (options.presignedRead !== true && decision === "follow-drop-credentials") throw makeError(redirectRefusal(0, originOf(res.url, current), "cross_origin"));
        const carried = Object.keys(headers).some((k) => isCredentialHeader(k)) || body !== undefined;
        if (decision === "refuse" || (decision === "follow-drop-credentials" && carried)) {
          throw makeError(redirectRefusal(0, originOf(res.url, current), "runtime_followed"));
        }
      }
      return res;
    }

    const location = res.headers.get("location");
    if (options.refuseRedirects === true) throw makeError(redirectRefusal(res.status, location === null ? null : originOf(location, current), "refused_here"));
    if (!FOLLOWED.has(res.status)) {
      throw makeError(redirectRefusal(res.status, location === null ? null : originOf(location, current), "not_a_redirect"));
    }
    if (location === null || location.trim() === "") throw makeError(redirectRefusal(res.status, null, "no_location"));
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw makeError(redirectRefusal(res.status, null, "bad_location"));
    }
    const nextOrigin = originOf(next.toString(), current);
    const decision = classifyRedirect(current, next.toString(), options.allowInsecureHttp);
    if (decision === "refuse") {
      const badShape = (next.protocol !== "http:" && next.protocol !== "https:") || next.username !== "" || next.password !== "";
      const reason: RedirectRefusalReason = badShape
        ? "bad_location"
        : new URL(current).protocol === "https:"
          ? "downgrade"
          : "insecure_http";
      throw makeError(redirectRefusal(res.status, nextOrigin, reason));
    }
    if (leftOrigin) throw makeError(redirectRefusal(res.status, nextOrigin, "presigned_one_hop"));
    if (decision === "follow-drop-credentials" && options.presignedRead !== true) throw makeError(redirectRefusal(res.status, nextOrigin, "cross_origin"));
    if (hop + 1 > max) throw makeError(redirectRefusal(res.status, nextOrigin, "too_many"));
    const nextUrl = next.toString();
    if (visited.has(nextUrl)) throw makeError(redirectRefusal(res.status, nextOrigin, "loop"));
    visited.add(nextUrl);

    // Method and body, as fetch does: 303 → GET (HEAD stays HEAD); 301/302 after a POST → GET; 307/308 unchanged.
    if ((res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      headers = withoutHeaders(headers, ["content-type", "content-length"]);
    }
    if (decision === "follow-drop-credentials") {
      if (body !== undefined) throw makeError(redirectRefusal(res.status, nextOrigin, "body_cross_origin"));
      if (method !== "GET") throw makeError(redirectRefusal(res.status, nextOrigin, "presigned_one_hop"));
      headers = stripCredentialHeaders(headers);
      leftOrigin = true;
    }
    // Drain the redirect's body so the connection can be reused; a failure here does not matter.
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    current = nextUrl;
  }
}

/**
 * Wrap a fetch so every hop of one read stays on `origin` (a signing-key set: keys read from another origin are not the
 * keys asked for). Use it as the `fetchImpl` of {@link fetchWithRedirectPolicy}, which already refuses a downgrade and
 * plain http off loopback. Per hop:
 *   - a request to another origin is never sent;
 *   - a 3xx whose `Location` names another origin is refused before it is followed;
 *   - an answer the runtime reached on its own (a browser's followed redirect, React Native's fetch) is refused when its
 *     `url` is another origin.
 * A refusal is `makeError(redirectRefusal(status, locationOrigin, "cross_origin"))`.
 */
export function sameOriginOnlyFetch(
  fetchImpl: typeof globalThis.fetch,
  origin: string,
  makeError: (refusal: RedirectRefusal) => Error = defaultMakeError,
): typeof globalThis.fetch {
  const originOrNull = (u: string, base?: string): string | null => {
    try {
      return new URL(u, base).origin;
    } catch {
      return null;
    }
  };
  return (async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const targetOrigin = originOrNull(target);
    if (targetOrigin !== origin) throw makeError(redirectRefusal(0, targetOrigin, "cross_origin"));
    const res = await fetchImpl(input, init);
    if (res.status >= 300 && res.status <= 399 && res.status !== 304) {
      const location = res.headers.get("location");
      const next = location === null ? null : originOrNull(location, target);
      if (next !== null && next !== origin) throw makeError(redirectRefusal(res.status, next, "cross_origin"));
    }
    if (typeof res.url === "string" && res.url !== "") {
      const reached = originOrNull(res.url);
      if (reached !== origin) throw makeError(redirectRefusal(0, reached, "cross_origin"));
    }
    return res;
  }) as typeof globalThis.fetch;
}

/**
 * Wrap a fetch so a route that answers only at its home region can be followed to that region, once, and nowhere else.
 * Use it as the `fetchImpl` of {@link fetchWithRedirectPolicy}. It is for a route whose answer is a `308` to the home
 * region's host (the request, with its body and its credential, must go there), where the general policy would drop the
 * credential or refuse the body on a hop to another origin.
 *
 * Per call:
 *   - a `308` is followed exactly once, by this wrapper, with the same method, headers (the credential included) and body;
 *   - the target must be `https`, carry no userinfo, port or fragment, keep the request's path and query exactly, sit on a
 *     host other than the one asked, and be accepted by `isHomeHost(askedHostname, targetHostname)`, which the caller
 *     defines as "the same organization's gateway host family". Anything else is refused with the credential unsent;
 *   - any other redirect, a second `308`, and an opaque redirect are refused. The general policy never sees a redirect.
 * A refusal names the target's origin only, never its path or query.
 */
export function homeRegionFetch(
  fetchImpl: typeof globalThis.fetch,
  isHomeHost: (askedHostname: string, targetHostname: string) => boolean,
  makeError: (refusal: RedirectRefusal) => Error = defaultMakeError,
): typeof globalThis.fetch {
  const refuse = (status: number, origin: string | null, reason: RedirectRefusalReason, why: string): Error => {
    const r = redirectRefusal(status, origin, reason);
    return makeError({ ...r, message: `The server answered ${status === 0 ? "with a redirect" : status} (${origin === null ? "no usable Location" : `Location ${origin}`}); not followed: ${why}.`, recommendation: null });
  };
  const target = (asked: string, location: string | null): { url: string } | { origin: string | null; why: string; reason: RedirectRefusalReason } => {
    if (location === null || location.trim() === "") return { origin: null, why: "the response has no Location", reason: "no_location" };
    let from: URL;
    let to: URL;
    try {
      from = new URL(asked);
      to = new URL(location, asked);
    } catch {
      return { origin: null, why: "the Location is not a URL", reason: "bad_location" };
    }
    const origin = to.protocol === "http:" || to.protocol === "https:" ? to.origin : to.protocol;
    if (to.protocol !== "https:" || to.username !== "" || to.password !== "" || to.port !== "" || to.hash !== "") {
      return { origin, why: "the target is not a plain https gateway host", reason: "bad_location" };
    }
    if (to.hostname === from.hostname || to.pathname + to.search !== from.pathname + from.search || !isHomeHost(from.hostname, to.hostname)) {
      return { origin, why: "the target is not this organization's home-region gateway host for the same request", reason: "cross_origin" };
    }
    return { url: to.toString() };
  };
  let followed = false;
  const wrapped = (async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
    const asked = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const res = await fetchImpl(input, init);
    if (res.type === "opaqueredirect") throw refuse(0, null, "opaque", "this runtime hides the redirect from the client");
    if (res.status < 300 || res.status > 399 || res.status === 304) return res;
    const location = res.headers.get("location");
    if (res.status !== 308 || followed) {
      const o = (() => { try { return location === null ? null : new URL(location, asked).origin; } catch { return null; } })();
      throw refuse(res.status, o, followed ? "too_many" : "not_a_redirect", followed ? "a second redirect is not followed" : "only the 308 to the home region is followed");
    }
    const t = target(asked, location);
    if (!("url" in t)) throw refuse(308, t.origin, t.reason, t.why);
    followed = true;
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    return wrapped(t.url, init);
  }) as typeof globalThis.fetch;
  return wrapped;
}
