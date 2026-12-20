/**
 * Sandbox context resolution for @k9o/extension-runtime.
 *
 * The K9O runtime injects context via environment variables for both
 * runtime_tier: "wasm" (Bun WASM sandbox) and runtime_tier: "container"
 * (Firecracker microVM). Extensions call createExtensionClient() with no
 * args and the context is resolved automatically.
 *
 * Env vars injected by the sandbox:
 *   K9O_PLUGIN_TOKEN              — scoped plugin token
 *   K9O_BASE_URL                  — platform API base, e.g. https://<orgSlug>.api.k9o.io (no path, no version — version in K9o-API-Version header)
 *   K9O_PROJECT_ID                — bound project ID (e.g. proj_abc123) — data-model identity
 *   K9O_PROJECT_SLUG              — bound project slug (e.g. my-project) — `@<slug>` URL path position
 *   K9O_EXTENSION_SLUG            — extension's slug
 *   K9O_DEV_MODE                  — "true" when running inside k9o partner dev
 *   K9O_DEV_MODE_KEY_FINGERPRINT  — SHA256 fingerprint of the synthetic dev key
 */

import type { SandboxContext } from "./types.ts";

export function resolveContext(override?: Partial<SandboxContext>): SandboxContext {
  const pluginToken =
    override?.pluginToken ?? process.env["K9O_PLUGIN_TOKEN"] ?? "";
  const baseUrl =
    override?.baseUrl ??
    process.env["K9O_BASE_URL"] ??
    "";
  const projectId =
    override?.projectId ?? process.env["K9O_PROJECT_ID"] ?? "";
  const projectSlug =
    override?.projectSlug ?? process.env["K9O_PROJECT_SLUG"] ?? "";
  const extensionSlug =
    override?.extensionSlug ?? process.env["K9O_EXTENSION_SLUG"] ?? "";
  const devMode =
    override?.devMode ?? (process.env["K9O_DEV_MODE"] === "true" ? true : undefined);
  const devModeKeyFingerprint =
    override?.devModeKeyFingerprint ?? process.env["K9O_DEV_MODE_KEY_FINGERPRINT"];

  if (!pluginToken) {
    throw new Error(
      "K9O_PLUGIN_TOKEN is not set. The K9O runtime must inject this before extension code runs.",
    );
  }
  if (!baseUrl) {
    throw new Error(
      "K9O_BASE_URL is not set. The K9O runtime must inject this before extension code runs. " +
      "Canonical form: https://<orgSlug>.api.k9o.io (no path segment; version in K9o-API-Version header).",
    );
  }
  if (!projectId) {
    throw new Error(
      "K9O_PROJECT_ID is not set. The K9O runtime must inject this before extension code runs.",
    );
  }
  if (!projectSlug) {
    throw new Error(
      "K9O_PROJECT_SLUG is not set. The K9O runtime must inject this before extension code runs.",
    );
  }

  return {
    pluginToken,
    baseUrl,
    projectId,
    projectSlug,
    extensionSlug,
    ...(devMode !== undefined ? { devMode } : {}),
    ...(devModeKeyFingerprint !== undefined ? { devModeKeyFingerprint } : {}),
  };
}
