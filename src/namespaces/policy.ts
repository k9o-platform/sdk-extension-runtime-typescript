/**
 * k9o.policy — Maker-Checker policy evaluation
 *
 * Returns a discriminated PolicyResult:
 *   { pending: false, allowed: boolean }  — synchronous decision (HTTP 200)
 *   { pending: true, pendingId, estimatedResolutionAt }  — queued for human
 *     approval (HTTP 202); extension should surface the Lookout PendingBadge
 *     pattern and retry once approved.
 *
 * EXTENSION_PERMISSION_DENIED (403) is thrown by RuntimeKError if the
 * calling extension's token lacks authority to evaluate the named policy.
 */

import type { Transport } from "../http.ts";
import type { PolicyResult } from "../types.ts";

type PolicyEvalResponseData = {
  allowed?: boolean;
  pending_id?: string;
  estimated_resolution_at?: string | null;
};

export type PolicyNamespace = {
  evaluate(
    policyId: string,
    context: Record<string, unknown>,
  ): Promise<PolicyResult>;
};

export function makePolicy(
  transport: Transport,
  projectSlug: string,
): PolicyNamespace {
  return {
    async evaluate(policyId, context) {
      const res = await transport.post<PolicyEvalResponseData>(
        `/@${projectSlug}/policies/${policyId}/evaluate`,
        { context },
      );
      if (res.data.pending_id !== undefined) {
        return {
          pending: true,
          pendingId: res.data.pending_id,
          estimatedResolutionAt: res.data.estimated_resolution_at ?? null,
        };
      }
      return { pending: false, allowed: res.data.allowed ?? false };
    },
  };
}
