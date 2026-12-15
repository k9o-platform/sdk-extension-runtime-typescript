/**
 * k9o.identity — the calling user's JWT claims, and the project's identity providers (read only).
 *
 * `current()`: the platform propagates the end-user's JWT claims into the sandbox context
 * so extensions can personalise responses and attribute actions. The claims
 * reflect the user who triggered the extension invocation (hook caller or
 * runtime API caller), not the extension itself.
 *
 * Per — extension tokens carry actor: "extension" + extensionId;
 * the user context is forwarded as a separate propagated claim.
 *
 * `providers.list()`: the project's configured end-user identity providers, so an extension can LIST
 * and PICK one (Gate Studio's flow editor). **Read only by ruling**:
 * create, edit, test and directory sync stay in the Console under the operator's own scope, so this
 * namespace has no write call and the type below carries no secret field. Requires the
 * `identities.read` grant (qualifier `"*"`); the gateway rejects an extension token on every other
 * identity-provider route.
 */

import { camelResponse } from "../wire.ts";
import type { Transport } from "../http.ts";
import type { ApiResponse, IdentityClaims } from "../types.ts";

/**
 * One configured project identity provider, exactly the gateway's read shape (`shapeIdpConfig`).
 * Secrets are write-only on the platform: a read carries only the presence boolean `clientSecretSet`,
 * never the secret, its handle, or a directory-sync service-account key.
 */
export type IdentityProviderConfig = {
  id: string;
  projectId: string;
  /** The gateway's closed provider set (for example `google`, `microsoft`, `ldap`); kept a string so a new provider is not a breaking change here. */
  idpProvider: string;
  displayName: string;
  clientId: string;
  /** Whether a client secret is stored. The secret itself is never returned. */
  clientSecretSet: boolean;
  redirectUri: string;
  metadataUrl: string | null;
  attributeMap: Record<string, unknown>;
  tierGating: string;
  enabled: boolean;
  allowedRedirectUris: string[];
  directoryPullEnabled: boolean;
  directorySyncSubject: string | null;
  directorySyncIntervalMins: number | null;
  directorySyncLastRunAt: string | null;
  directorySyncLastStatus: string | null;
  createdAt: string;
  updatedAt: string | null;
};

// Compile-time pin (the package's tsc does not compile the tests, so this lives here): the read type must never gain
// a write-only secret field. Adding one makes `_noSecretFields` fail to typecheck.
type WriteOnlySecretFields = "clientSecretRef" | "clientSecret" | "serviceAccountKey";
type NoSecretFields = [Extract<keyof IdentityProviderConfig, WriteOnlySecretFields>] extends [never] ? true : never;
const _noSecretFields: NoSecretFields = true;
void _noSecretFields;

export type ListIdentityProvidersOptions = {
  /** Opaque cursor from the previous page's `meta.cursor.next`. */
  cursor?: string;
  /** Page size, a positive integer; the gateway applies its own maximum. */
  limit?: number;
};

export type IdentityProvidersNamespace = {
  /**
   * List the project's identity providers, newest first. Returns the platform envelope: rows in `data`,
   * the next page's cursor in `meta.cursor.next` (null on the last page).
   */
  list(options?: ListIdentityProvidersOptions): Promise<ApiResponse<IdentityProviderConfig[]>>;
};

export type IdentityNamespace = {
  current(): Promise<ApiResponse<IdentityClaims>>;
  providers: IdentityProvidersNamespace;
};

export function makeIdentity(transport: Transport, projectSlug: string): IdentityNamespace {
  return {
    current: async () => camelResponse<IdentityClaims>(await transport.get("/identity/me")),
    providers: {
      list: async (options) => {
        const params = new URLSearchParams();
        if (options?.limit !== undefined) {
          if (!Number.isInteger(options.limit) || options.limit < 1) {
            throw new RangeError("identity.providers.list: limit must be a positive integer");
          }
          params.set("limit", String(options.limit));
        }
        if (options?.cursor !== undefined && options.cursor !== "") params.set("cursor", options.cursor);
        const qs = params.size > 0 ? `?${params.toString()}` : "";
        const res = await transport.get(`/@${encodeURIComponent(projectSlug)}/identity-providers${qs}`);
        return camelResponse<IdentityProviderConfig[]>(res, { opaque: ["attribute_map"] });
      },
    },
  };
}
