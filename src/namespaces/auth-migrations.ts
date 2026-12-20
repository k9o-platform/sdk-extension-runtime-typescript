/**
 * k9o.authMigrations — the sign-in migration extension's three calls: register a run, read it, and have the platform
 * create the run's users.
 *
 * Only an installed sign-in migration extension calls these, with its plugin token; the platform refuses any other
 * extension with `K9O_EXTENSION_PERMISSION_DENIED`. The source vendor comes from the extension, never from the caller, and
 * the source account is read from the credential bound to `credentialRole` and pinned to the run. The platform sends back
 * a run without any hash, seed or credential. The extension sends user ids and addresses only; the vendor's password
 * export, the hash parameters, rollback, finalize and end are a project admin's, not an extension's.
 *
 * Refusals reach the caller as the route gave them (`K9O_NOT_FOUND` for a run id that does not exist or belongs to another
 * extension, `K9O_EXTENSION_PERMISSION_DENIED`,
 * `K9O_INVALID_FIELD_VALUE`). A value the route documents a hard limit for is checked here first and refused with
 * `K9O_INVALID_FIELD_VALUE`, with no network call.
 *
 * Gateway routes:
 *   POST /@{projectSlug}/auth-migrations                    body CreateRunBody, 201 with the run
 *   GET  /@{projectSlug}/auth-migrations/{runId}            the run
 *   POST /@{projectSlug}/auth-migrations/{runId}/users      body { users }, 200 with { users } (one result per user)
 */

import { camelKeys } from "../wire.ts";
import type { Transport } from "../http.ts";
import { RuntimeKError } from "../kerror.ts";

/** The most users one `createUsers` call takes. */
export const AUTH_MIGRATIONS_MAX_USERS_PER_CALL = 1000;
/** The most days unused imported hashes can be kept. */
export const AUTH_MIGRATIONS_HASH_EXPIRY_MAX_DAYS = 365;
/** The most days the rollback snapshot can be kept after cutover. */
export const AUTH_MIGRATIONS_ROLLBACK_RETENTION_MAX_DAYS = 365;

export type AuthMigrationSource = "auth0" | "clerk" | "firebase" | "supabase" | "stytch";
export type AuthMigrationPasswordHandling = "hash_import" | "reset";

export type AuthMigrationsCreateRunBody = {
  /** `hash_import` keeps users' passwords (the platform refuses it for Auth0 and Stytch for now); `reset` has them set a new one. */
  passwordHandling: AuthMigrationPasswordHandling;
  /** The manifest credential role bound to the source vendor's API credential: 1 to 64 characters of a-z, 0-9 and `-`. */
  credentialRole: string;
  /** Days until unused imported hashes are deleted, 1 to 365 (default 90). */
  hashExpiresInDays?: number;
  /** Days the rollback snapshot is kept after cutover, 1 to 365 (default 90). */
  rollbackRetentionDays?: number;
};

/** A sign-in migration run. It never carries a hash, a seed or a credential. */
export type AuthMigrationRun = {
  /** The run's id (`amr_...`). */
  id: string;
  /** The vendor the users come from, set by the installed extension. */
  source: AuthMigrationSource;
  /** The migration extension that registered the run. */
  extensionSlug: string;
  /** The extension's credential role whose bound credential identifies the source account. */
  credentialRole: string;
  passwordHandling: AuthMigrationPasswordHandling;
  /** The source account the run is pinned to, read from the credential when the run was created. */
  sourceAccount: string;
  /** `per_row`: each row's hash is accepted when its format is one the platform verifies. `awaiting_format_ruling`: this source's hashes are not imported yet. */
  hashImport: "per_row" | "awaiting_format_ruling";
  /** Whether authenticator-app seeds carry over from this source. `none`: those users enrol again. */
  totpCarryOver: "none" | "awaiting_format_ruling";
  /** Whether a rollback can restore authenticator-app factors at the source. */
  rollbackRestoresTotp: boolean;
  /** Firebase only: whether the project's hash parameters are entered. */
  hashParametersSet: boolean;
  /** ISO 8601 date-time when unused imported hashes are deleted; those users then reset their passwords. */
  hashExpiresAt: string;
  /** How long the rollback snapshot is kept, counted from cutover, 1 to 365 days. */
  rollbackRetentionDays: number;
  /** When the first secrets upload ran, or null before it. */
  cutoverAt: string | null;
  /** When the rollback snapshot is deleted, or null when there is none. */
  snapshotExpiresAt: string | null;
  /** `held`: a rollback can run. `pin_changed`: the source credential changed, so the snapshot can only be deleted. */
  snapshotState: "none" | "held" | "pin_changed" | "pushed" | "deleted";
  status: "open" | "finalized" | "rolled_back" | "ended";
  createdAt: string;
  updatedAt: string;
};

export type AuthMigrationUser = {
  /** The user's id at the source, 1 to 256 characters. */
  sourceId: string;
  /** The user's address, 3 to 254 characters. */
  email: string;
};

export type AuthMigrationsCreateUsersOptions = {
  /** 1 to 1000 users. */
  users: AuthMigrationUser[];
};

export type AuthMigrationUserResult = {
  /** The user's id at the source. */
  sourceId: string;
  /** The end user created for it (`eu_...`), or null when refused. */
  endUserId: string | null;
  /** `email_exists`: an end user already has this address; it is never mapped and gets no imported credential. */
  status: "created" | "already_created" | "email_exists";
};

export type AuthMigrationsCreateUsersResult = {
  users: AuthMigrationUserResult[];
};

export type AuthMigrationsNamespace = {
  createRun(body: AuthMigrationsCreateRunBody): Promise<AuthMigrationRun>;
  getRun(runId: string): Promise<AuthMigrationRun>;
  createUsers(runId: string, options: AuthMigrationsCreateUsersOptions): Promise<AuthMigrationsCreateUsersResult>;
};

const invalidField = (field: string, message: string, extra: Record<string, unknown> = {}): RuntimeKError =>
  new RuntimeKError("K9O_INVALID_FIELD_VALUE", message, { field, ...extra });

function checkDays(field: string, value: unknown, max: number): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw invalidField(field, `${field} must be a whole number of days from 1 to ${max}`, { max });
  }
}

function checkRunId(runId: unknown): asserts runId is string {
  if (typeof runId !== "string" || runId.length === 0) throw invalidField("runId", "runId must be a non-empty string");
}

export function makeAuthMigrations(transport: Transport, projectSlug: string): AuthMigrationsNamespace {
  const base = `/@${projectSlug}/auth-migrations`;
  return {
    async createRun(body) {
      const { passwordHandling, credentialRole, hashExpiresInDays, rollbackRetentionDays } = body;
      if (passwordHandling !== "hash_import" && passwordHandling !== "reset") {
        throw invalidField("passwordHandling", 'passwordHandling must be "hash_import" or "reset"');
      }
      if (typeof credentialRole !== "string" || !/^[a-z0-9-]{1,64}$/.test(credentialRole)) {
        throw invalidField("credentialRole", "credentialRole must be 1 to 64 characters of a-z, 0-9 and -");
      }
      checkDays("hashExpiresInDays", hashExpiresInDays, AUTH_MIGRATIONS_HASH_EXPIRY_MAX_DAYS);
      checkDays("rollbackRetentionDays", rollbackRetentionDays, AUTH_MIGRATIONS_ROLLBACK_RETENTION_MAX_DAYS);
      const res = await transport.post<AuthMigrationRun>(base, {
        password_handling: passwordHandling,
        credential_role: credentialRole,
        ...(hashExpiresInDays !== undefined ? { hash_expires_in_days: hashExpiresInDays } : {}),
        ...(rollbackRetentionDays !== undefined ? { rollback_retention_days: rollbackRetentionDays } : {}),
      });
      return camelKeys<AuthMigrationRun>(res.data);
    },

    async getRun(runId) {
      checkRunId(runId);
      const res = await transport.get<AuthMigrationRun>(`${base}/${encodeURIComponent(runId)}`);
      return camelKeys<AuthMigrationRun>(res.data);
    },

    async createUsers(runId, options) {
      checkRunId(runId);
      const users = options.users;
      if (!Array.isArray(users) || users.length < 1) throw invalidField("users", "users must hold at least 1 user");
      if (users.length > AUTH_MIGRATIONS_MAX_USERS_PER_CALL) {
        throw invalidField("users", `users takes at most ${AUTH_MIGRATIONS_MAX_USERS_PER_CALL} users per call; send more in further calls`, {
          max: AUTH_MIGRATIONS_MAX_USERS_PER_CALL,
        });
      }
      users.forEach((u, i) => {
        if (typeof u?.sourceId !== "string" || u.sourceId.length < 1 || u.sourceId.length > 256) {
          throw invalidField(`users[${i}].sourceId`, "sourceId must be 1 to 256 characters");
        }
        if (typeof u.email !== "string" || u.email.length < 3 || u.email.length > 254) {
          throw invalidField(`users[${i}].email`, "email must be 3 to 254 characters");
        }
      });
      const res = await transport.post<AuthMigrationsCreateUsersResult>(`${base}/${encodeURIComponent(runId)}/users`, {
        users: users.map((u) => ({ source_id: u.sourceId, email: u.email })),
      });
      return camelKeys<AuthMigrationsCreateUsersResult>(res.data);
    },
  };
}
