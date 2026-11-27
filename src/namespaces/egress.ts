/**
 * k9o.fetch — manifest-declared egress dependencies.
 *
 * Extensions CANNOT call arbitrary URLs directly; the sandbox network is
 * restricted. All outbound HTTP goes through the platform's egress proxy
 * which enforces the manifest's per-extension allowlist.
 *
 * Callers use k9o.fetch exactly like globalThis.fetch; the proxy returns
 * the upstream Response, status and headers included (marked `x-k9o-egress: proxied`).
 * A failure produced by the proxy itself (not granted, not bound, blocked target, size
 * cap, timeout) carries no such marker and is thrown as a RuntimeKError.
 *
 * Named `egress` internally to avoid collision with the `fetch` keyword;
 * exported to the k9o client object as `k9o.fetch`.
 */

import type { Transport } from "../http.ts";

export type EgressNamespace = {
  fetch(url: string, options?: RequestInit): Promise<Response>;
};

export function makeEgress(
  transport: Transport,
  projectSlug: string,
  extensionSlug: string,
): EgressNamespace {
  return {
    fetch: (url, options) => transport.proxyFetch(projectSlug, extensionSlug, url, options),
  };
}
