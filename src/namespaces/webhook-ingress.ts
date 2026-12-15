/**
 * k9o.webhookIngress — handler registration for verified inbound webhooks and CometD events
 * ("Webhook and CometD delivery", RULED 2026-10-04).
 *
 * The name mirrors the manifest key (`webhook_ingress[]`) and deliberately does not reuse
 * `webhooks`: `webhooks.subscribe` is the platform-event consumer (a permission domain), while this is
 * the vendor-facing ingress. Register by the declared `webhook_ingress[].path` (for a CometD entry, the
 * channel path):
 *
 *   k9o.webhookIngress.handle("/events", async (delivery, ctx) => { ... });
 *
 * Delivery: the gateway verifies the signature BEFORE enqueueing, then sends a frame with the gateway-set
 * `context.kind = "webhook"` and `context.webhook_path` (the registration key). The discriminator routes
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

/** The delivery a handler receives: the gateway-built payload (wire keys, snake_case) under idiomatic names; the delivery id is the gateway-set one. Unknown extra fields pass through untouched. */
export type WebhookDelivery = {
  /** The declared `webhook_ingress` path, or the CometD channel. */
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
      if (typeof path !== "string" || path.length === 0) throw new RangeError("webhook_ingress path must be a non-empty string");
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
      // The payload is wire-shaped (snake_case). A payload that names a delivery id must agree with the frame's, in either spelling.
      for (const key of ["delivery_id", "deliveryId"]) {
        if (body[key] !== undefined && body[key] !== expectedDeliveryId) {
          throw new Error("webhook payload deliveryId does not match the frame");
        }
      }
      const handler = registry.get(path);
      if (handler === undefined) throw new Error("no webhook handler is registered for this path");
      // The handler gets the idiomatic names for the wire keys, set from the gateway's keys only. Any payload copy of the delivery id
      // (either spelling), of the routing key (`webhook_path`), or of a name this step sets is dropped, so what reaches the handler
      // under those names is the gateway-set value.
      const {
        delivery_id: _wireId, deliveryId: _id, webhook_path: _wp, webhookPath: _wpc,
        received_at: receivedAt, content_type: contentType, replay_id: replayId,
        receivedAt: _r, contentType: _c, replayId: _rp,
        ...rest
      } = body;
      const delivery = {
        ...rest,
        path,
        deliveryId: expectedDeliveryId,
        ...(receivedAt !== undefined ? { receivedAt } : {}),
        ...(contentType !== undefined ? { contentType } : {}),
        ...(replayId !== undefined ? { replayId } : {}),
      } as WebhookDelivery;
      const result = await handler(delivery, ctx);
      return result ?? null;
    },

    registeredPaths() {
      return Object.freeze([...registry.keys()]);
    },
  };
}
