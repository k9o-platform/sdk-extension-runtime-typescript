/**
 * k9o.ai.agentRuntime — singleton runtime contract for type-(b) AI agents.
 *
 * Binding shape (sourced verbatim from the compliance-audit and hr-onboarding
 * agent extensions). Three load-bearing facts:
 *
 *  1. `audit.read({ limit, orderBy })` is the Compliance Audit Agent primary
 *     read path. Gov Records + Insurance Underwriting also consume.
 *  2. `ai.generate({ model?, prompt, maxTokens })` returns `{ text }` envelope
 *     (NOT bare-string text). `maxTokens` is binding for gateway
 *     tier-gated metering The gateway's `content`, `usage.totalTokens`,
 *     `finishReason` and `modelId` are mapped to `text`, `tokensUsed`, `finishReason` and `modelUsed`.
 *  3. `data.write.propose()` returns `{ pending_change_id, status }`. The
 *     gateway queues every proposal for a person (, `forceQueue`), so
 *     `status` is always `"pending"`; nothing is written until it is approved.
 *
 * Production gateway routes (canonical `@<projectSlug>` path form):
 *   - `GET  /@{projectSlug}/extensions/{slug}/audit/events?limit=&orderBy=`
 *   - `POST /@{projectSlug}/ai/generate`             (same route as k9o.ai.generate)
 *   - `POST   /@{projectSlug}/data/{collection}/propose`        (insert; the record is the body)
 *   - `PATCH  /@{projectSlug}/data/{collection}/{id}/propose`   (update; the fields are the body)
 *   - `DELETE /@{projectSlug}/data/{collection}/{id}/propose`   (delete; no body)
 *   Each needs `documents propose <collection>`, or the write (delete) grant it proposes.
 */

import { camelKeys } from "../wire.ts";
import type { Transport } from "../http.ts";
import { segment } from "./documents.ts";

export type AuditEvent = {
  /** ISO-8601 timestamp. */
  occurredAt: string;
  /** Dotted action vocab (e.g., `"data.write.documents.create"`). */
  action: string;
  /** Subject identity (`user_id` / `extension_id`). */
  actor: string;
  /** Collection / document ID or file path. */
  resource: string;
};

export type AuditReadOptions = {
  /** Default 500 in agent code; callers can override. */
  limit: number;
  orderBy: "occurredAt_desc" | "occurredAt_asc";
};

export type GenerateOptions = {
  /** Optional; defaults to the organisation's default language model. */
  model?: string;
  prompt: string;
  /** Binding for gateway tier-gated metering */
  maxTokens: number;
};

/**
 * `GenerateResult` envelope (binding source: agent
 * authoring). The `text` field is the load-bearing payload; `tokensUsed` /
 * `finishReason` / `modelUsed` are forward-compat metadata fields that the
 * gateway may populate when available (metering envelope).
 *
 * Consumers should branch on field presence (`result.tokensUsed != null`)
 * rather than asserting presence — the gateway populates these incrementally
 * as the metering substrate matures.
 */
export type GenerateResult = {
  /** Raw LLM output; agents parse into structured shape per their narrative schema. */
  text: string;
  /** Total token count consumed (input + output). Forward-compat */
  tokensUsed?: number;
  /**
   * Reason the call terminated, as the gateway reports it (for example `"stop"` for natural completion or
   * `"length"` when `maxTokens` was hit).
   */
  finishReason?: string;
  /**
   * Actual model that served the call. May differ from `GenerateOptions.model`
   * when the organisation's default resolved server-side.
   */
  modelUsed?: string;
};

/** A proposed write. `operation` defaults to `"insert"`. */
export type WriteProposal =
  | { collection: string; operation?: "insert"; document: Record<string, unknown> }
  | { collection: string; operation: "update"; id: string; document: Record<string, unknown> }
  | { collection: string; operation: "delete"; id: string };

export type WriteProposalResult = {
  /** The approval case's id. snake_case wire shape. */
  pending_change_id: string;
  /** Always `"pending"`: the gateway queues every proposal, and a person decides it in Approvals. */
  status: "pending";
};

/** The gateway's 202 body for a proposal (`collection-records.ts` `gateSingleRecordWrite`). */
type QueuedProposal = { id: string; status: string; operation: string; makerId: string; targetRecordId: string | null };

export type AgentRuntime = {
  audit: {
    read(options: AuditReadOptions): Promise<readonly AuditEvent[]>;
  };
  ai: {
    generate(options: GenerateOptions): Promise<GenerateResult>;
  };
  data: {
    write: {
      propose(proposal: WriteProposal): Promise<WriteProposalResult>;
    };
  };
};

export function makeAgentRuntime(
  transport: Transport,
  projectSlug: string,
  extensionSlug: string,
): AgentRuntime {
  return {
    audit: {
      async read(options) {
        const params = new URLSearchParams({
          limit: String(options.limit),
          order_by: options.orderBy,
        });
        const res = await transport.get<readonly AuditEvent[]>(
          `/@${projectSlug}/extensions/${extensionSlug}/audit/events?${params.toString()}`,
        );
        return camelKeys<readonly AuditEvent[]>(res.data, { opaque: ["payload"] });
      },
    },
    ai: {
      async generate(options) {
        const res = await transport.post<{
          modelId: string;
          content: string;
          finishReason?: string;
          usage?: { totalTokens?: number };
        }>(`/@${projectSlug}/ai/generate`, {
          prompt: options.prompt,
          ...(options.model !== undefined ? { model: options.model } : {}),
          max_tokens: options.maxTokens,
        });
        const data = camelKeys<typeof res.data>(res.data);
        // exactOptionalPropertyTypes: only attach optional fields when present.
        const result: GenerateResult = { text: data.content };
        if (data.usage?.totalTokens !== undefined) result.tokensUsed = data.usage.totalTokens;
        if (data.finishReason !== undefined) result.finishReason = data.finishReason;
        if (data.modelId !== undefined) result.modelUsed = data.modelId;
        return result;
      },
    },
    data: {
      write: {
        async propose(proposal) {
          const base = `/@${projectSlug}/data/${segment("collection", proposal.collection)}`;
          let res: { data: QueuedProposal };
          if (proposal.operation === "update") {
            res = await transport.patch<QueuedProposal>(`${base}/${segment("id", proposal.id)}/propose`, proposal.document);
          } else if (proposal.operation === "delete") {
            // The gateway answers a proposed delete with a body (202), which the transport returns as is.
            res = (await transport.delete_(`${base}/${segment("id", proposal.id)}/propose`)) as unknown as { data: QueuedProposal };
          } else {
            res = await transport.post<QueuedProposal>(`${base}/propose`, proposal.document);
          }
          if (res?.data?.status !== "pending_approval" || typeof res.data.id !== "string") {
            throw new TypeError("data.write.propose: the gateway did not queue the proposal");
          }
          return { pending_change_id: res.data.id, status: "pending" };
        },
      },
    },
  };
}
