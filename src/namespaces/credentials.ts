/**
 * k9o.credentials.send — authenticated_send, the extension's half.
 *
 * Asks the platform to send ONE request to the destination bound to one of the extension's declared credential roles,
 * signed with that role's credential. The extension never sees the secret; the platform checks the grant, the binding,
 * the destination pins and the credential version, and drops a response that carries the credential back.
 *
 * Manifest requirement: a `(egress, authenticated_send, <role>)` permission for every role named here, and a
 * `requires` entry for the role. Without the grant the route refuses and `send` throws that refusal (a RuntimeKError
 * with the route's own code, message and context). Nothing here retries, falls back to `k9o.fetch`, or answers
 * for the platform: every refusal reaches the caller as the route gave it (K9O_EXTENSION_PERMISSION_DENIED,
 * K9O_INVALID_FIELD_VALUE, K9O_RATE_LIMITED, K9O_ACCESS_DENIED for a reflected credential, K9O_UPSTREAM_UNAVAILABLE ...).
 *
 * Name the destination one of two ways, never both: `url`, the full destination as bound for the role (the route
 * resolves it against the binding's pins and refuses anything outside them); or `path` (with its query), for a role
 * bound by origin, where the platform supplies the host from the binding and refuses a `url`. A `string` body is sent
 * as UTF-8; bytes are sent as base64 (`bodyEncoding: "base64"`). The answer's `body` is decoded from the route's base64.
 */

import { base64ToBytes, bytesToBase64 } from "../base64.ts";
import type { Transport } from "../http.ts";
import { RuntimeKError } from "../kerror.ts";

export type CredentialSendRequest = {
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | (string & {});
  headers?: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  /**
   * A push send only: the `deviceLease` carried by the push frame. The platform inserts the device's token into the
   * request and chooses the host from the device's environment, so the extension never holds either. A role that sends
   * push notifications is refused without it (`K9O_ACCESS_DENIED`, reason `push_lease_required`). The lease is passed
   * on exactly as received.
   */
  deviceLease?: string;
} & ({ url: string; path?: never } | { path: string; url?: never });

export type CredentialSendResult = {
  status: number;
  /** The destination's response headers, after the platform's filter. */
  headers: Record<string, string>;
  /** The response body, decoded from base64. */
  body: Uint8Array;
};

export type CredentialsNamespace = {
  send(role: string, request: CredentialSendRequest): Promise<CredentialSendResult>;
};

type SendData = { status: number; headers: Record<string, string>; body: string; body_encoding: "base64" };

const malformed = (role: string, why: string): RuntimeKError =>
  new RuntimeKError("K9O_UPSTREAM_UNAVAILABLE", `The authenticated send answer was not usable: ${why}`, { role, reason: "malformed_send_answer" }, null);

export function makeCredentials(transport: Transport, projectSlug: string, extensionSlug: string): CredentialsNamespace {
  return {
    async send(role, request) {
      const body: Record<string, unknown> =
        request.path !== undefined ? { method: request.method, path: request.path } : { method: request.method, url: request.url };
      if (request.headers !== undefined) body.headers = request.headers;
      if (request.deviceLease !== undefined) body.device_lease = request.deviceLease;
      if (request.body !== undefined) {
        if (typeof request.body === "string") body.body = request.body;
        else {
          body.body = bytesToBase64(request.body instanceof ArrayBuffer ? new Uint8Array(request.body) : request.body);
          body.body_encoding = "base64";
        }
      }
      const res = await transport.post<SendData>(
        `/@${projectSlug}/extensions/${extensionSlug}/credentials/${encodeURIComponent(role)}/send`,
        body,
      );
      const d = res.data;
      if (d === undefined || d === null || typeof d.status !== "number" || typeof d.body !== "string" || d.body_encoding !== "base64") {
        throw malformed(role, "missing status or base64 body");
      }
      let decoded: Uint8Array;
      try {
        decoded = base64ToBytes(d.body);
      } catch {
        throw malformed(role, "body is not base64");
      }
      return { status: d.status, headers: d.headers ?? {}, body: decoded };
    },
  };
}
