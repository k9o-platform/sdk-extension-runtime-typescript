/**
 * Type narrowing helpers for RuntimeKError ergonomics.
 *
 * Extension authors catch errors from k9o.* calls and use these helpers
 * to narrow the error type before inspecting `e.code`:
 *
 *   try {
 *     const docs = await k9o.documents.read("orders");
 *   } catch (e) {
 *     if (isKError(e) && e.code === "EXTENSION_PERMISSION_DENIED") {
 *       // handle gracefully
 *     }
 *     throw e;
 *   }
 */

import { RuntimeKError } from "./kerror.ts";

/** Returns true when `e` is a RuntimeKError instance. */
export function isKError(e: unknown): e is RuntimeKError {
  return e instanceof RuntimeKError;
}

/**
 * Asserts that `e` is a RuntimeKError.
 * Throws `TypeError` if not — use in contexts where a KError is
 * structurally guaranteed and a non-KError indicates a programming error.
 */
export function assertKError(e: unknown): asserts e is RuntimeKError {
  if (!(e instanceof RuntimeKError)) {
    throw new TypeError(
      `Expected KError but received: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
