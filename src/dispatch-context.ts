/**
 * Per-dispatch client context.
 *
 * The plugin token and base URL are minted per invocation and ride the frame `context`, NOT the
 * environment: a client built once at module load from `K9O_PLUGIN_TOKEN` holds a stale token on the
 * second request in a warm sandbox. Handlers build their callback client per request:
 *
 *   bff.handle("/x", (req, ctx) => {
 *     const k9o = createExtensionClient({ context: ctx.client });
 *     ...
 *   });
 */

import type { SandboxContext } from "./types.ts";

/** What a handler receives alongside the request for the current dispatch. */
export type DispatchContext = {
  /** Gateway-set discriminator for this frame. */
  kind: string;
  /** Override map for `createExtensionClient({ context })`, built from this dispatch's frame context. */
  client: Partial<SandboxContext>;
  /** Plugin-token expiry (ISO 8601) when the gateway supplies it. */
  expiresAt?: string;
};

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * Build the per-dispatch context from the frame's `context`, whose keys are snake_case on the wire. The plugin token MUST come from the
 * frame; there is no env fallback here, so a missing token is an error rather than a stale one.
 * `base_url`, `project_id` and `project_slug` are taken from the frame when the gateway supplies them
 * and otherwise fall back to the sandbox env in `createExtensionClient`.
 */
export function dispatchContextFromFrame(frameContext: unknown): DispatchContext {
  if (frameContext === null || typeof frameContext !== "object" || Array.isArray(frameContext)) {
    throw new Error("dispatch context missing: the frame carries no context object");
  }
  const c = frameContext as Record<string, unknown>;
  const pluginToken = str(c["plugin_token"]);
  if (pluginToken === undefined) throw new Error("dispatch context has no plugin_token");
  const client: Partial<SandboxContext> = { pluginToken };
  const baseUrl = str(c["base_url"]);
  const projectId = str(c["project_id"]);
  const projectSlug = str(c["project_slug"]);
  const extensionSlug = str(c["extension_slug"]);
  if (baseUrl !== undefined) client.baseUrl = baseUrl;
  if (projectId !== undefined) client.projectId = projectId;
  if (projectSlug !== undefined) client.projectSlug = projectSlug;
  if (extensionSlug !== undefined) client.extensionSlug = extensionSlug;
  const expiresAt = str(c["expires_at"]);
  return {
    kind: String(c["kind"] ?? ""),
    client,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}
