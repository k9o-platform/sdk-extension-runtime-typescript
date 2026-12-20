/**
 * k9o.ai — AI gateway: `generate` (text from a prompt) and `embed`.
 *
 * Gateway-mediated: the platform routes to the curated open-source LLM
 * library (phi-3-mini / mistral-7b at v2 launch llm.compatibility).
 * Tier-gated: Base Camp → phi-3-mini only; Ascent+ → phi-3-mini + mistral-7b.
 *
 * MODEL_NOT_DECLARED enforcement: if the extension's manifest does not list
 * the requested model in `llm.compatibility[]`, the platform returns
 * MODEL_NOT_DECLARED (403) and RuntimeKError is thrown.
 *
 * `generate`: `POST /@<project>/ai/generate`. Needs the manifest grant `p.ai.generate()`. The optional `model` defaults
 * to the organisation's default language model when omitted (the gateway answers 400 when there is none).
 *
 * `embed`: `POST /@<project>/ai/embeddings` with the platform's embedding model, run in the
 * project's region. Needs the manifest grant `p.ai.embed()`; without it the gateway answers 403. At most 64 inputs and
 * 256 KiB of input per call; the platform adds nothing to the text (callers add nomic's task prefixes, e.g.
 * "search_document: " / "search_query: ", themselves).
 */

import { camelResponse } from "../wire.ts";
import type { Transport } from "../http.ts";
import type { ApiResponse, EmbedOptions, EmbedResult, GenerateOptions, GenerateResult } from "../types.ts";
import { makeAgentRuntime, type AgentRuntime } from "./ai-agent-runtime.ts";

export type AiNamespace = {
  generate(
    prompt: string,
    options?: GenerateOptions,
  ): Promise<ApiResponse<GenerateResult>>;
  embed(input: string | readonly string[], options?: EmbedOptions): Promise<ApiResponse<EmbedResult>>;
  /** Singleton AgentRuntime for type-(b) AI agents. */
  agentRuntime: AgentRuntime;
};

export function makeAi(
  transport: Transport,
  projectSlug: string,
  extensionSlug: string,
): AiNamespace {
  return {
    generate: async (prompt, options) =>
      camelResponse<GenerateResult>(await transport.post(`/@${projectSlug}/ai/generate`, {
        prompt,
        ...(options?.model !== undefined ? { model: options.model } : {}),
        ...(options?.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
        ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options?.usageType !== undefined ? { usage_type: options.usageType } : {}),
      })),
    embed: (input, options) =>
      transport.post<EmbedResult>(`/@${projectSlug}/ai/embeddings`, {
        input: typeof input === "string" ? input : [...input],
        ...(options?.model !== undefined ? { model: options.model } : {}),
      }),
    agentRuntime: makeAgentRuntime(transport, projectSlug, extensionSlug),
  };
}
