/**
 * k9o.kibo — encrypt/decrypt data under the project's own key.
 *
 * The gateway resolves the key from the project alone; the extension never names or
 * receives a key. `keyId` is an OPAQUE CONTEXT LABEL chosen by the caller (for example
 * `"r2-secret-access-key"`): it selects no key, it is bound into the ciphertext together
 * with the project and the calling extension, and `decrypt` succeeds only with the same
 * label from the same extension. Persist the returned `{ ciphertext, keyId }` and pass both
 * back to `decrypt`.
 *
 * Wire: `POST /@<project>/kibo/encrypt` `{ plaintext, label }` → `{ ciphertext, label }`;
 * `POST /@<project>/kibo/decrypt` `{ ciphertext, label }` → `{ plaintext }`. `plaintext` and
 * `ciphertext` are standard base64; this namespace encodes and decodes the plaintext as UTF-8
 * text. The wire field is named `label` (not `keyId`) so it cannot be read as a key selector;
 * this API keeps `keyId` for callers that already persist it.
 *
 * Requires the `kibo` `encrypt` / `decrypt` manifest permission. There is no key-rotation
 * call: a new context label is simply a new context, and key rotation is a platform concern.
 */

import { base64ToBytes, bytesToBase64 } from "../base64.ts";
import type { Transport } from "../http.ts";
import type { ApiResponse, KiboDecryptResult, KiboEncryptResult } from "../types.ts";

export type KiboNamespace = {
  encrypt(data: string, keyId: string): Promise<ApiResponse<KiboEncryptResult>>;
  decrypt(ciphertext: string, keyId: string): Promise<ApiResponse<KiboDecryptResult>>;
};

/** The label grammar the gateway enforces; checked here so a bad label fails before a network call. */
const LABEL_RE = /^[A-Za-z0-9._:/-]{1,128}$/;

function assertLabel(keyId: string): void {
  if (!LABEL_RE.test(keyId)) {
    throw new TypeError("k9o.kibo keyId is a context label: 1-128 characters from A-Z a-z 0-9 . _ : / -");
  }
}

export function makeKibo(transport: Transport, projectSlug: string): KiboNamespace {
  const base = `/@${projectSlug}/kibo`;

  return {
    async encrypt(data, keyId) {
      assertLabel(keyId);
      const res = await transport.post<{ ciphertext: string; label: string }>(`${base}/encrypt`, {
        plaintext: bytesToBase64(new TextEncoder().encode(data)),
        label: keyId,
      });
      return { ...res, data: { ciphertext: res.data.ciphertext, keyId: res.data.label } };
    },

    async decrypt(ciphertext, keyId) {
      assertLabel(keyId);
      const res = await transport.post<{ plaintext: string }>(`${base}/decrypt`, { ciphertext, label: keyId });
      // fatal: a plaintext that is not valid UTF-8 throws instead of being silently mangled.
      const plaintext = new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(res.data.plaintext));
      return { ...res, data: { plaintext } };
    },
  };
}
