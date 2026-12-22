/**
 * Shared types for the @k9o/extension-runtime runtime SDK.
 *
 * The wire is snake_case JSON; these typed objects are camelCase and are mapped in `wire.ts`.
 */

/** Platform response envelope */
export type ApiResponse<T> = {
  data: T;
  meta: Meta;
};

/**
 * — the compliance-export fetch response. Kibo's own bundle type
 * (`kibo-ledger`'s doc-referenced `CredentialAttestationBundle`) is NOT a fixed
 * struct on the signing side either — it's canonicalized+signed as an opaque
 * `serde_json::Value`, and the gateway forwards it byte-identical, never parses
 * or re-shapes it. Deliberately untyped here rather than asserting field names
 * this SDK has never verified against the real crypto side — the extension
 * author (or the 3-step external verifier) is the one who interprets it.
 */
export type CredentialAttestationBundle = Record<string, unknown>;

export type Meta = {
  cursor: { next: string | null } | null;
  subscription: { isInitial: boolean } | null;
  idempotency: { replayed: boolean } | null;
  warnings: string[] | null;
};

/** KError wire shape + */
export type KErrorPayload = {
  code: string;
  message: string;
  context: Record<string, unknown>;
  recommendation: Record<string, unknown> | null;
};

/** Sandbox context injected by the K9O runtime per the platform's env-injection contract. */
export type SandboxContext = {
  /** Scoped plugin token + — actor: "extension". */
  pluginToken: string;
  /** Platform API base URL (e.g. https://api.k9o.io/v2). */
  baseUrl: string;
  /** Bound project ID per enable (e.g. proj_abc123) — immutable data-model identity. */
  projectId: string;
  /**
   * Bound project slug — the `@<projectSlug>` path segment used in all gateway
   * URL construction (e.g. "my-project" → `/@my-project/...`). Gateway resolves
   * slug→id server-side; only the URL grammar uses the slug
   * (the canonical path rule).
   */
  projectSlug: string;
  /** Extension slug — used in egress routing + audit attribution. */
  extensionSlug: string;
  /** True when running inside k9o partner dev; absent in production. */
  devMode?: boolean;
  /** SHA256 fingerprint of the synthetic dev key — present when devMode is true. */
  devModeKeyFingerprint?: string;
};

// --- Data types ---

export type Document = Record<string, unknown>;

export type DocumentFilter = {
  /** Simple equality filter map — each key/value pair is an AND condition. */
  eq?: Record<string, unknown>;
  limit?: number;
  cursor?: string;
};

export type Collection = {
  id: string;
  slug: string;
  name: string;
  createdAt: string;
};

export type AttributeMap = Record<string, unknown>;

// --- Identity ---

export type IdentityClaims = {
  userId: string;
  orgId: string;
  projectId: string;
  roles: string[];
  extensionId: string;
  extensionSlug: string;
};

// --- Policy (Maker-Checker) ---

export type PolicyResult =
  | { pending: false; allowed: boolean }
  | { pending: true; pendingId: string; estimatedResolutionAt: string | null };

// --- Kibo Vault ---

export type KiboEncryptResult = { ciphertext: string; keyId: string };
export type KiboDecryptResult = { plaintext: string };

// --- AI text generation ---

export type GenerateOptions = {
  /** 1 to 32000. */
  maxTokens?: number;
  /** 0 to 2. */
  temperature?: number;
  /** Metering label for the call. */
  usageType?: string;
  /** Defaults to the organisation's default language model if omitted. */
  model?: string;
};

export type GenerateResult = {
  modelId: string;
  content: string;
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  usageType: string;
};

/** `k9o.ai.embed()` options. The model defaults to the platform's; it is the only one today. */
export type EmbedOptions = { model?: string };

/** One vector per input, in input order; every vector is `dimensions` wide. */
export type EmbedResult = {
  embeddings: number[][];
  model: string;
  dimensions: number;
};

// --- Workflow ---

export type WorkflowTriggerResult = { runId: string };
export type WorkflowRunStatus = {
  runId: string;
  status: "running" | "completed" | "failed" | "cancelled";
  output: Record<string, unknown> | null;
  error: KErrorPayload | null;
};
