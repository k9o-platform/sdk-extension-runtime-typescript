/**
 * RuntimeKError — thrown by @k9o/extension-runtime on any platform error.
 *
 * Per (throw-on-error for TypeScript/JavaScript), every non-2xx
 * platform response is surfaced as a RuntimeKError. Callers check
 * `e instanceof KError` (the exported alias) and inspect `e.code`.
 */
export class RuntimeKError extends Error {
  readonly code: string;
  readonly context: Record<string, unknown>;
  readonly recommendation: Record<string, unknown> | null;

  constructor(
    code: string,
    message: string,
    context: Record<string, unknown> = {},
    recommendation: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = "KError";
    this.code = code;
    this.context = context;
    this.recommendation = recommendation;
  }
}

/**
 * Thrown when the gateway answers a direct record write with 202 `pending_approval`: a project approval policy
 * queued the change, so it is NOT applied. `proposalId` is the approval case a checker decides in Approvals.
 */
export class QueuedWriteError extends RuntimeKError {
  readonly proposalId: string | null;

  constructor(operation: string, collection: string, proposalId: string | null) {
    super(
      "EXTENSION_WRITE_QUEUED",
      `documents.${operation} on '${collection}' was queued for approval, not applied`,
      { collection, operation, proposalId },
    );
    this.proposalId = proposalId;
  }
}

/** Exported alias — extension authors catch `KError` examples. */
export { RuntimeKError as KError };
