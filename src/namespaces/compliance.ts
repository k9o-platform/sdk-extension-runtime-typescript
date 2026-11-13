/**
 * k9o.compliance — compliance-export EXTENSION-CALLER path.
 *
 * The MINT (`POST .../compliance-export-delegate`) is operator-authed, not
 * extension-authed — an operator holding PROJECT_AUDITOR/PROJECT_ADMIN mints a
 * short-lived delegate token and hands it to the extension out of band (e.g. as
 * an input to the extension's own export function). This namespace is only the
 * FETCH half: the extension presents its own plugin-token bearer (standard
 * Authorization, injected by Transport) PLUS the delegate token via the
 * `X-K9O-Compliance-Delegate` header (never the bearer — a separate credential
 * per the gateway's own fail-closed checks in
 * routes/compliance-export-delegate.ts).
 *
 * Manifest requirement: the extension must declare the `compliance_bundle`
 * `export` permission — a transparency-only declaration; the actual
 * authority is the delegate token, never this manifest grant alone.
 */

import type { Transport } from "../http.ts";
import type { ApiResponse, CredentialAttestationBundle } from "../types.ts";

export type ComplianceNamespace = {
  /**
   * Fetch the compliance attestation bundle using an operator-minted delegate
   * token. `body` is forwarded byte-identical to kibo's compliance-export
   * endpoint (e.g. a window/date-range selector) — optional, shape owned by
   * the kibo side, not validated here.
   */
  export(
    delegateToken: string,
    body?: Record<string, unknown>,
  ): Promise<ApiResponse<CredentialAttestationBundle>>;
};

export function makeCompliance(
  transport: Transport,
  projectSlug: string,
  extensionSlug: string,
): ComplianceNamespace {
  const base = `/@${projectSlug}/extensions-admin/${extensionSlug}`;

  return {
    export: (delegateToken, body) =>
      transport.post<CredentialAttestationBundle>(`${base}/compliance-export`, body, {
        "X-K9O-Compliance-Delegate": delegateToken,
      }),
  };
}
