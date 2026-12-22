/**
 * createExtensionClient — the @k9o/extension-runtime runtime client factory.
 *
 * Returns the `k9o` object extensions call from inside the WASM/Bun or
 * Firecracker sandbox. Reads sandbox context from env vars by default;
 * accepts an override map for tests and local-dev harness.
 *
 * Usage (in extension runtime code):
 *
 *   import { createExtensionClient } from "@k9o/extension-runtime";
 *   const k9o = createExtensionClient();
 *
 *   const docs = await k9o.documents.read("orders");
 *   const user = await k9o.identity.current();
 *
 * The singleton `k9o` export is a pre-configured instance that reads from
 * env on first access — useful for simple extensions that don't need
 * dependency injection.
 */

import { resolveContext } from "./context.ts";
import { createTransport, type FetchFn } from "./http.ts";
import type { SandboxContext } from "./types.ts";
import { makeDocuments, type DocumentsNamespace } from "./namespaces/documents.ts";
import { makeCollections, type CollectionsNamespace } from "./namespaces/collections.ts";
import { makeAttributes, type AttributesNamespace } from "./namespaces/attributes.ts";
import { makeIdentity, type IdentityNamespace } from "./namespaces/identity.ts";
import { makePolicy, type PolicyNamespace } from "./namespaces/policy.ts";
import { makeKibo, type KiboNamespace } from "./namespaces/kibo.ts";
import { makeAudit, type AuditNamespace } from "./namespaces/audit.ts";
import { makeAi, type AiNamespace } from "./namespaces/ai.ts";
import { makeWorkflow, type WorkflowNamespace } from "./namespaces/workflow.ts";
import { makeExtensions, type ExtensionsNamespace } from "./namespaces/extensions.ts";
import { makeEgress, type EgressNamespace } from "./namespaces/egress.ts";
import { makeCredentials, type CredentialsNamespace } from "./namespaces/credentials.ts";
import { makeBff, type BffNamespace } from "./namespaces/bff.ts";
import { makeTables, type TablesNamespace } from "./namespaces/tables.ts";
import { makeStreaming, type StreamingNamespace, type StreamingTransport } from "./namespaces/streaming.ts";
import { makeVectors, type VectorsNamespace } from "./namespaces/vectors.ts";
import { makeFunctions, type FunctionsNamespace } from "./namespaces/functions.ts";
import { makeHooks, type HooksNamespace } from "./namespaces/hooks.ts";
import { makeWebhookIngress, type WebhookIngressNamespace } from "./namespaces/webhook-ingress.ts";
import { makeCompliance, type ComplianceNamespace } from "./namespaces/compliance.ts";
import { makeFiles, type FilesNamespace } from "./namespaces/files.ts";
import { makeAuthMigrations, type AuthMigrationsNamespace } from "./namespaces/auth-migrations.ts";
import { makeAnalytics, type AnalyticsNamespace } from "./namespaces/analytics.ts";

export type ExtensionClient = {
  /** Read, write, and delete documents in project collections. */
  documents: DocumentsNamespace;
  /** Read collection metadata; update mutable collection properties. */
  collections: CollectionsNamespace;
  /** Read and write the per-collection attribute key/value store. */
  attributes: AttributesNamespace;
  /** Propagated calling-user JWT claims. */
  identity: IdentityNamespace;
  /** Maker-Checker policy evaluation */
  policy: PolicyNamespace;
  /** Kibo Vault encrypt / decrypt / rotate per ch08. */
  kibo: KiboNamespace;
  /** Audit-trail event emission */
  audit: AuditNamespace;
  /** Gateway-mediated AI inference */
  ai: AiNamespace;
  /** Workflow trigger and polling per ch07. */
  workflow: WorkflowNamespace;
  /** Call another extension's declared API route (grant `extensions` / `invoke` naming the callee). */
  extensions: ExtensionsNamespace;
  /** Manifest-allowlisted egress fetch proxy */
  fetch: EgressNamespace["fetch"];
  /** Send one request signed with a declared credential role; the extension never sees the secret (authenticated_send). */
  credentials: CredentialsNamespace;
  /** BFF endpoint handler registration. */
  bff: BffNamespace;
  /** Extension-owned schema row writes. */
  tables: TablesNamespace;
  /** Async fanout streaming subscriptions via the canonical StreamingTransport interface. */
  streaming: StreamingNamespace;
  /** Pre-computed vector upsert into extension-owned derived collections. */
  vectors: VectorsNamespace;
  /** Platform-tier function handler registration — the SDK counterpart to k9o-init's `:8081` reverse proxy per ch07. */
  functions: FunctionsNamespace;
  /** Lifecycle-hook handler registration: enable, configure, activate, deactivate, purge, monitor, data_export. */
  hooks: HooksNamespace;
  /** Verified inbound webhook and CometD handler registration by declared path. Not `webhooks.subscribe`. */
  webhookIngress: WebhookIngressNamespace;
  /** compliance-export fetch (delegate-token authed) — see namespaces/compliance.ts for the mint/fetch split. */
  compliance: ComplianceNamespace;
  /** Data Bridge inbound write into Pulse Analytics. */
  analytics: AnalyticsNamespace;
  /** Read the bytes of an object in a project storage bucket, in ranges of at most 8 MiB. */
  files: FilesNamespace;
  /** The sign-in migration extension's calls: register a run, read it, and have the platform create its users. */
  authMigrations: AuthMigrationsNamespace;
};

export type CreateExtensionClientOptions = {
  /** Partial context override — useful for tests + local-dev harness. */
  context?: Partial<SandboxContext>;
  /** Override the fetch implementation — useful for tests. */
  fetchFn?: FetchFn;
  /**
   * Streaming transport injection. Production: the platform gateway-backed
   * WebSocket/SSE transport. Dev/test: `createStubStreamingTransport()`
   * from `@k9o/extension-platform`. If omitted, `client.streaming`
   * returns a placeholder that throws on subscribe/publish.
   */
  streamingTransport?: StreamingTransport;
  /**
   * Allow plain `http:` to a host that is not loopback. `true` or `false` wins over `K9O_ALLOW_INSECURE_HTTP`
   * (`1` or `true`). Off by default: a base URL that is `http:` off loopback throws `K9O_INVALID_BASE_URL`.
   */
  allowInsecureHttp?: boolean;
};

export function createExtensionClient(
  options: CreateExtensionClientOptions = {},
): ExtensionClient {
  const ctx = resolveContext(options.context);
  const transport = createTransport(
    ctx.baseUrl,
    ctx.pluginToken,
    options.fetchFn,
    options.allowInsecureHttp === undefined ? {} : { allowInsecureHttp: options.allowInsecureHttp },
  );

  return {
    documents: makeDocuments(transport, ctx.projectSlug),
    collections: makeCollections(transport, ctx.projectSlug),
    attributes: makeAttributes(transport, ctx.projectSlug),
    identity: makeIdentity(transport, ctx.projectSlug),
    policy: makePolicy(transport, ctx.projectSlug),
    kibo: makeKibo(transport, ctx.projectSlug),
    audit: makeAudit(transport, ctx.projectSlug, ctx.extensionSlug),
    ai: makeAi(transport, ctx.projectSlug, ctx.extensionSlug),
    workflow: makeWorkflow(transport, ctx.projectSlug),
    extensions: makeExtensions(transport, ctx.projectSlug),
    fetch: makeEgress(transport).fetch,
    credentials: makeCredentials(transport, ctx.projectSlug, ctx.extensionSlug),
    bff: makeBff(),
    tables: makeTables(transport, ctx.projectSlug, ctx.extensionSlug),
    streaming: makeStreaming(options.streamingTransport),
    vectors: makeVectors(transport, ctx.projectSlug),
    functions: makeFunctions(),
    hooks: makeHooks(),
    webhookIngress: makeWebhookIngress(),
    compliance: makeCompliance(transport, ctx.projectSlug, ctx.extensionSlug),
    analytics: makeAnalytics(transport, ctx.projectSlug),
    files: makeFiles(transport, ctx.projectSlug),
    authMigrations: makeAuthMigrations(transport, ctx.projectSlug),
  };
}
