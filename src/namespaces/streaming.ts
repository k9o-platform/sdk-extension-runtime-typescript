/**
 * k9o.streaming — async fanout subscriptions via the canonical StreamingTransport
 * interface.
 *
 * Extensions subscribe to source-collection mutations, webhook events, or
 * AI-agent state changes via `client.streaming.subscribe<T>(channel, opts?)`.
 * Channel naming convention: `<extensionSlug>:<collection>:<event>`
 * (e.g., `cairn:orders:mutated`, `lookout:invoices:created`).
 *
 * **Production transport is the platform gateway territory** — plugin-token-
 * authenticated subscribe over WebSocket/SSE; capability-profile-bounded
 * the platform ships the substrate; the SDK exposes the consumer surface.
 *
 * **Dev/test injection:** authors pass a transport instance via
 * `createExtensionClient({ streamingTransport })`. For local testing, use
 * `createStubStreamingTransport({ channels })` from `@k9o/extension-platform`
 * — it returns deterministic async iterables. When no transport is injected,
 * `client.streaming` returns a placeholder that throws on `subscribe` /
 * `publish` with a descriptive configuration error; `unsubscribe` is
 * no-op-tolerant (matches this package idempotency contract).
 */

/**
 * `StreamingTransport` + `SubscribeOptions` shapes are kept structurally
 * equivalent to the canonical interface in `@k9o/extension-platform`'s
 * `streaming-transport.ts`. We re-author them locally (rather than importing)
 * so `@k9o/extension-runtime` stays runtime-dep-free — partners installing the SDK
 * shouldn't have to pull in the platform package (which has Postgres etc.
 * server-side dependencies). The structural equivalence means a
 * `createStubStreamingTransport()` from this package is fully assignable to
 * `StreamingNamespace` at the SDK boundary.
 *
 * Drift risk: low — 3-method interface; both surfaces are reviewed in lockstep.
 * Discipline: any shape change to this package's StreamingTransport must mirror here.
 */

export type SubscribeOptions = {
  /** Server-side filter applied at the gateway. JSON-serialisable. */
  filter?: Readonly<Record<string, unknown>>;
};

export type StreamingTransport = {
  subscribe: <T>(channel: string, opts?: SubscribeOptions) => AsyncIterable<T>;
  publish: <T>(channel: string, message: T) => Promise<void>;
  unsubscribe: (channel: string) => Promise<void>;
};

export type StreamingNamespace = StreamingTransport;

const NOT_CONFIGURED_MESSAGE =
  "k9o.streaming: no transport configured. Inject via createExtensionClient({ streamingTransport }) " +
  "or use createStubStreamingTransport() from @k9o/extension-platform for dev/test.";

/**
 * Returns the injected `StreamingTransport` if provided, otherwise a
 * not-configured placeholder. The placeholder lets `client.streaming` stay
 * always-defined (no narrowing required on consumers) while surfacing a
 * clear error message at call-time if the transport is missing.
 *
 * `unsubscribe` on the placeholder is a tolerant no-op — extensions cleaning
 * up subscriptions in finally-blocks shouldn't have to special-case the
 * "never subscribed" path.
 */
export function makeStreaming(
  transport?: StreamingTransport,
): StreamingNamespace {
  if (transport) return transport;

  return {
    subscribe: () => {
      throw new Error(NOT_CONFIGURED_MESSAGE);
    },
    publish: async () => {
      throw new Error(NOT_CONFIGURED_MESSAGE);
    },
    unsubscribe: async () => {
      // Tolerant no-op — see header comment.
    },
  };
}
