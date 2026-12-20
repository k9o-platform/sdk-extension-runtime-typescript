/**
 * k9o.workflow — workflow trigger + await.
 *
 * trigger: fires a named workflow and returns the runId immediately
 *   (non-blocking; the workflow executes async on the compute pillar).
 *
 * await: polls the run status until completion, failure, or timeout.
 *   timeoutMs defaults to 30 000 ms (30 s); poll interval is 500 ms.
 *   On timeout, throws RuntimeKError with code WORKFLOW_AWAIT_TIMEOUT.
 *
 * Endpoint paths are provisional until the platform confirms canonical paths.
 */

import { camelResponse } from "../wire.ts";
import { RuntimeKError } from "../kerror.ts";
import type { Transport } from "../http.ts";
import type { ApiResponse, WorkflowRunStatus, WorkflowTriggerResult } from "../types.ts";

const POLL_INTERVAL_MS = 500;
const DEFAULT_TIMEOUT_MS = 30_000;

export type WorkflowNamespace = {
  trigger(
    workflowId: string,
    input?: Record<string, unknown>,
  ): Promise<ApiResponse<WorkflowTriggerResult>>;
  await(
    workflowId: string,
    runId: string,
    options?: { timeoutMs?: number },
  ): Promise<ApiResponse<WorkflowRunStatus>>;
};

export function makeWorkflow(
  transport: Transport,
  projectSlug: string,
): WorkflowNamespace {
  const runBase = (wfId: string, runId: string) =>
    `/@${projectSlug}/workflows/${wfId}/runs/${runId}`;

  return {
    trigger: async (workflowId, input = {}) =>
      camelResponse<WorkflowTriggerResult>(await transport.post(`/@${projectSlug}/workflows/${workflowId}/trigger`, { input })),

    async await(workflowId, runId, options) {
      const deadline = Date.now() + (options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      while (Date.now() < deadline) {
        const res = camelResponse<WorkflowRunStatus>(await transport.get(runBase(workflowId, runId)), {
          opaque: ["output", "context"],
        });
        if (res.data.status !== "running") {
          return res;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
      throw new RuntimeKError(
        "WORKFLOW_AWAIT_TIMEOUT",
        `Workflow run ${runId} did not complete within ${options?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`,
        { workflowId, runId },
      );
    },
  };
}
