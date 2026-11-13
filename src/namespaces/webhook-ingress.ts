/**
 * k9o.webhookIngress — handler registration for verified inbound webhooks and CometD events
 * ("Webhook and CometD delivery", RULED 2026-10-04).
 *
 * The name mirrors the manifest key (`webhookIngress[]`) and deliberately does not reuse
 * `webhooks`: `webhooks.subscribe` is the platform-event consumer (a permission domain), while this is
 * the vendor-facing ingress. Register by the declared `webhookIngress[].path` (for a CometD entry, the
 * channel path):
 *
 *   k9o.webhookIngress.handle("/events", async (delivery, ctx) => { ... });
 *
 * Delivery: the gateway verifies the signature BEFORE enqueueing, then sends a frame with the gateway-set
 * `context.kind = "webhook"` and `context.webhookPath` (the registration key). The discriminator routes
 * here only on that field, never to `bff.dispatch` or a hook handler, and a bff or hook frame never
 * reaches this table. The handler never re-verifies and never receives the per-path HMAC secret or an
 * OAuth credential. Frames go only to an ENABLED install.
 *
 * Semantics: any normal return acknowledges (the gateway treats any 2xx as an ack); a throw is a 5xx
 * and the delivery is retried from the outbox, so handlers MUST be idempotent. `delivery.deliveryId`
 * is the idempotency key (the vendor's id where the scheme has one, else a content hash; for CometD
 * `cometd:<channel>:<replayId>`). Delivery is at-least-once, serial per channel.
 */

import type { DispatchContext } from "../dispatch-context.ts";

/** The gateway-built delivery payload. Unknown extra fields pass through untouched. */
export type WebhookDelivery = {
  /** The declared `webhookIngress` path, or the CometD channel. */
  path: string;
  /** Idempotency key. */
  deliveryId: string;
  scheme: string;
  /** ISO 8601 receipt time. */
  receivedAt?: string;
  contentType?: string;
  /** Allowlisted headers only: the declared timestamp and signature header names and `content-type`. */
  headers?: Record<string, string>;
  /** The raw body as a string. */
  body: string;
  /** The parsed JSON when the content type is JSON. */
  json?: unknown;
  /** CometD only. */
  replayId?: number | string;
  [extra: string]: unknown;
};

export type WebhookHandler = (delivery: WebhookDelivery, ctx: DispatchContext) => Promise<unknown> | unknown;

export type WebhookIngressNamespace = {
  /** Register the handler for one declared path (or CometD channel). Last write wins. */
  handle(path: string, handler: WebhookHandler): void;
  /**
   * Deliver to the handler registered for `path`. Used by the invoke server for `context.kind ===
   * "webhook"` frames. `deliveryId` is the gateway-set idempotency key from the frame context and is
   * REQUIRED: a frame without one is not delivered. Rejects (5xx, retried) when no
   * handler is registered, the payload is not an object, or the payload disagrees with the gateway-set
   * context about the path or delivery id.
   */
  dispatch(path: string, payload: unknown, ctx: DispatchContext, deliveryId: string): Promise<unknown>;
  /** Paths that have a handler. Frozen snapshot. */
  registeredPaths(): readonly string[];
};

export function makeWebhookIngress(): WebhookIngressNamespace {
  const registry = new Map<string, WebhookHandler>();

  return {
    handle(path, handler) {
      if (typeof path !== "string" || path.length === 0) throw new RangeError("webhookIngress path must be a non-empty string");
      registry.set(path, handler);
    },

    async dispatch(path, payload, ctx, expectedDeliveryId) {
      if (typeof expectedDeliveryId !== "string" || expectedDeliveryId.length === 0) {
        throw new Error("webhook frame has no gateway-set deliveryId");
      }
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("webhook payload must be an object");
      }
      const body = payload as Record<string, unknown>;
      // The context is gateway-set and trusted; a payload that disagrees with it is not delivered.
      if (body["path"] !== undefined && body["path"] !== path) {
        throw new Error("webhook payload path does not match the delivered path");
      }
      if (body["deliveryId"] !== undefined && body["deliveryId"] !== expectedDeliveryId) {
        throw new Error("webhook payload deliveryId does not match the frame");
      }
      const handler = registry.get(path);
      if (handler === undefined) throw new Error("no webhook handler is registered for this path");
      const result = await handler({ ...body, path, deliveryId: expectedDeliveryId } as WebhookDelivery, ctx);
      return result ?? null;
    },

    registeredPaths() {
      return Object.freeze([...registry.keys()]);
    },
  };
}
