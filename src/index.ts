/**
 * @k9o/extension-runtime — runtime SDK for extensions running inside the K9O sandbox.
 *
 * Primary export: `createExtensionClient()` — factory for dependency injection.
 * Convenience export: `k9o` — singleton that reads context from env vars.
 *
 * KError: thrown on any platform error; catch with `instanceof KError`.
 */

export type { TransportOptions } from "./http.ts";
export { createExtensionClient, type ExtensionClient, type CreateExtensionClientOptions } from "./client.ts";
export type { BffNamespace, BffHandler, BffRequest, BffResponse, BffOperator } from "./namespaces/bff.ts";
export type {
  FunctionsNamespace,
  FunctionHandler,
  FunctionInvocationRequest,
  FunctionDispatchResult,
} from "./namespaces/functions.ts";
export { routeExtensionInvocation, DISPATCH_KINDS, type DispatchKind, type DiscriminatorDeps, type RefuseReason } from "./bff-hook-discriminator.ts";
export {
  makeHooks,
  HOOK_EVENTS,
  HookRejectedError,
  type HooksNamespace,
  type HookHandler,
  type HookPayload,
  type MonitorResult,
  type CallDecided,
  type CallDecidedHandler,
  type CallDecidedOutcome,
} from "./namespaces/hooks.ts";
export { makeWebhookIngress, type WebhookIngressNamespace, type WebhookHandler, type WebhookDelivery } from "./namespaces/webhook-ingress.ts";
export { dispatchContextFromFrame, type DispatchContext } from "./dispatch-context.ts";
export { startInvokeServer, type InvokeServerHandle, type InvokeServerOptions } from "./invoke-server.ts";
export { toConditions } from "./namespaces/tables.ts";
export type {
  TablesNamespace,
  TablesUpsertOptions,
  TablesUpdateOptions,
  TablesQueryOptions,
  TablesWriteResult,
  TableRow,
  TableFilter,
  TableFilterOp,
  TableCondition,
  TableOrder,
} from "./namespaces/tables.ts";
export type {
  StreamingNamespace,
  StreamingTransport,
  SubscribeOptions,
} from "./namespaces/streaming.ts";
export type {
  AgentRuntime,
  AuditEvent,
  AuditReadOptions,
  WriteProposal,
  WriteProposalResult,
  // `GenerateOptions` / `GenerateResult` from agent-runtime aliased to avoid
  // collision with the `k9o.ai.generate()` types in ./types.ts.
  // The binding shape is preserved verbatim on the AgentRuntime interface
  // itself.
  GenerateOptions as AgentGenerateOptions,
  GenerateResult as AgentGenerateResult,
} from "./namespaces/ai-agent-runtime.ts";
export { warden_gate, type WardenDecision } from "./warden.ts";
export type {
  VectorsNamespace,
  VectorRow,
  VectorsUpsertResult,
  VectorsDeleteQuery,
  VectorsDeleteResult,
  VectorSearchQuery,
  VectorSearchResult,
  VectorSearchResultRow,
  VectorsUpsertOptions,
} from "./namespaces/vectors.ts";
export type { FilesNamespace, FilesReadOptions, FilesReadResult } from "./namespaces/files.ts";
export type {
  AuthMigrationsNamespace,
  AuthMigrationsCreateRunBody,
  AuthMigrationsCreateUsersOptions,
  AuthMigrationsCreateUsersResult,
  AuthMigrationRun,
  AuthMigrationSource,
  AuthMigrationPasswordHandling,
  AuthMigrationUser,
  AuthMigrationUserResult,
} from "./namespaces/auth-migrations.ts";
export {
  AUTH_MIGRATIONS_MAX_USERS_PER_CALL,
  AUTH_MIGRATIONS_HASH_EXPIRY_MAX_DAYS,
  AUTH_MIGRATIONS_ROLLBACK_RETENTION_MAX_DAYS,
} from "./namespaces/auth-migrations.ts";
export { RuntimeKError as KError, RuntimeKError, QueuedWriteError } from "./kerror.ts";
export { isKError, assertKError } from "./guards.ts";
export type { SandboxContext } from "./types.ts";

/**
 * Host-theme helpers live in `@k9o/extension-manifest`
 * alongside `iframe-bridge` — the architecturally-correct package for
 * iframe-side helpers. Spec's `@k9o/extension-runtime` import-path mention is
 * a wording slip; the substance is unchanged (canonical authoring import
 * remains `import { createHostTheme } from "@k9o/extension-manifest"`). Mirrored here
 * for spec-import-path compliance now that the workspace dependency is
 * configured — both import paths resolve to the same
 * implementation, not a duplicate.
 */
export {
  createHostTheme,
  HOST_THEME_PROPOSE_TIMEOUT_MS,
  HOST_THEME_REJECT_REASONS,
  type DocumentSink,
  type HostTheme,
  type HostThemeOptions,
  type ProposeResult,
  type ThemeIntent,
  type ThemeIntentMessage,
  type ThemeRejectReason,
  type ThemeUpdatePayload,
} from "@k9o/extension-manifest";
export type { IdentityProviderConfig, IdentityProvidersNamespace, ListIdentityProvidersOptions } from "./namespaces/identity.ts";
export type {
  Document,
  DocumentFilter,
  Collection,
  AttributeMap,
  IdentityClaims,
  PolicyResult,
  KiboEncryptResult,
  KiboDecryptResult,
  GenerateOptions,
  GenerateResult,
  EmbedOptions,
  EmbedResult,
  WorkflowTriggerResult,
  WorkflowRunStatus,
  Meta,
  ApiResponse,
  CredentialAttestationBundle,
} from "./types.ts";
export type {
  CollectionSchema,
  ProtectedColumn,
  CollectionSchemaColumn,
  CollectionSchemaIndex,
  CollectionSchemaRelationship,
  ColumnProtection,
} from "./namespaces/collections.ts";
export type { CredentialsNamespace, CredentialSendRequest, CredentialSendResult } from "./namespaces/credentials.ts";
export type { ComplianceNamespace } from "./namespaces/compliance.ts";
export type {
  AnalyticsNamespace,
  AnalyticsPartitionConstraint,
  AnalyticsPartitionFilter,
  AnalyticsPartitionScalar,
  AnalyticsReadOptions,
  AnalyticsReadPage,
  AnalyticsReadSchemaColumn,
  AnalyticsWriteOnError,
  AnalyticsWriteOptions,
  AnalyticsWriteResult,
} from "./namespaces/analytics.ts";
