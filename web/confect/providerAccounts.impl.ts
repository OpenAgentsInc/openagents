import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type {
  ProviderAccountSecretsDoc,
  ProviderAccountsDoc,
} from "./_generated/docs";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import providerAccountsSpec, {
  InvalidProviderAccountError,
  ProviderAccountForbiddenError,
} from "./providerAccounts.spec";
import {
  canManageTeamRole,
  DEFAULT_REFRESH_LOCK_TTL_MS,
  isValidHostId,
  type LocalDiscoveredProviderAccountInput,
  MAINTENANCE_DELETE_BATCH_SIZE,
  MANAGED_PROVIDER_ACCOUNT_ID,
  MAX_REFRESH_LOCK_TTL_MS,
  PENDING_OAUTH_SECRET_PREFIX,
  redactFleetSecrets,
  sanitizeProviderModels,
} from "./shared/schemas";

const isPendingOAuthKey = (providerAccountId: string): boolean =>
  providerAccountId.startsWith(PENDING_OAUTH_SECRET_PREFIX);

const isReservedProviderAccountId = (providerAccountId: string): boolean =>
  isPendingOAuthKey(providerAccountId) ||
  providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID;

const sanitizeShortText = (raw: string, maxLen: number): string =>
  redactFleetSecrets(raw.replace(/[\r\n\0]+/g, " ").trim()).slice(0, maxLen);

const clampLockTtlMs = (raw: number | undefined): number =>
  raw !== undefined && Number.isFinite(raw) && raw >= 1_000
    ? Math.min(Math.floor(raw), MAX_REFRESH_LOCK_TTL_MS)
    : DEFAULT_REFRESH_LOCK_TTL_MS;

const listAccessibleAccounts = (
  accountId: string,
  teamId?: string,
): Effect.Effect<
  Array<ProviderAccountsDoc>,
  never,
  DatabaseReader
> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const trimmedTeam = teamId?.trim();

    if (trimmedTeam && trimmedTeam.length > 0) {
      const membership = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", trimmedTeam).eq("accountId", accountId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(membership)) {
        return [];
      }
      const teamDocs = yield* reader
        .table("providerAccounts")
        .index("by_teamId", (q) => q.eq("teamId", trimmedTeam))
        .collect()
        .pipe(Effect.orDie);
      return [...teamDocs].sort((a, b) => b.updatedMs - a.updatedMs);
    }

    const [ownDocs, memberships] = yield* Effect.all([
      reader
        .table("providerAccounts")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie),
      reader
        .table("teamMembers")
        .index("by_account", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie),
    ]);

    const personalDocs = ownDocs.filter((d) => d.teamId === undefined);
    const seen = new Set<string>(personalDocs.map((d) => d.providerAccountId));
    const merged: Array<ProviderAccountsDoc> = [...personalDocs];

    for (const m of memberships) {
      const teamDocs = yield* reader
        .table("providerAccounts")
        .index("by_teamId", (q) => q.eq("teamId", m.teamId))
        .collect()
        .pipe(Effect.orDie);
      for (const doc of teamDocs) {
        if (!seen.has(doc.providerAccountId)) {
          seen.add(doc.providerAccountId);
          merged.push(doc);
        }
      }
    }

    return merged.sort((a, b) => b.updatedMs - a.updatedMs);
  });

const findAccessibleAccount = (
  accountId: string,
  providerAccountId: string,
): Effect.Effect<ProviderAccountsDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    if (isReservedProviderAccountId(providerAccountId)) {
      return null;
    }
    const reader = yield* DatabaseReader;

    const byId = yield* reader
      .table("providerAccounts")
      .index("by_providerAccountId", (q) =>
        q.eq("providerAccountId", providerAccountId),
      )
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(byId)) {
      return null;
    }

    const doc = byId.value;
    if (doc.teamId !== undefined) {
      const teamId = doc.teamId;
      const membership = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", teamId).eq("accountId", accountId),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(membership) ? doc : null;
    }

    return doc.accountId === accountId ? doc : null;
  });

const canManageAccount = (
  accountId: string,
  doc: ProviderAccountsDoc,
): Effect.Effect<boolean, never, DatabaseReader> =>
  Effect.gen(function* () {
    if (doc.teamId !== undefined) {
      const reader = yield* DatabaseReader;
      const teamId = doc.teamId;
      const membership = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", teamId).eq("accountId", accountId),
        )
        .first()
        .pipe(Effect.orDie);
      return (
        Option.isSome(membership) && canManageTeamRole(membership.value.role)
      );
    }
    return doc.accountId === accountId;
  });

interface DeletedProviderSecretSummary {
  readonly accountId: string;
  readonly providerAccountId: string;
  readonly secretEnc: string;
  readonly keyVersion: string;
}

const deleteAccountAndSecret = (
  accountId: string,
  providerAccountId: string,
): Effect.Effect<
  {
    readonly deleted: boolean;
    readonly deletedSecret?: DeletedProviderSecretSummary;
  },
  ProviderAccountForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    if (isReservedProviderAccountId(providerAccountId)) {
      return { deleted: false };
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const doc = yield* reader
      .table("providerAccounts")
      .index("by_providerAccountId", (q) =>
        q.eq("providerAccountId", providerAccountId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(doc)) {
      return { deleted: false };
    }

    const allowed = yield* canManageAccount(accountId, doc.value);
    if (!allowed) {
      return yield* ProviderAccountForbiddenError.make({
        reason: "You do not have permission to disconnect this provider account.",
      });
    }

    yield* writer.table("providerAccounts").delete(doc.value._id);

    const secretDocs = yield* reader
      .table("providerAccountSecrets")
      .index("by_providerAccountId", (q) =>
        q.eq("providerAccountId", providerAccountId),
      )
      .collect()
      .pipe(Effect.orDie);

    const matchedSecret =
      secretDocs.find((s) => s.accountId === doc.value.accountId) ??
      secretDocs[0];

    for (const s of secretDocs) {
      yield* writer.table("providerAccountSecrets").delete(s._id);
    }

    return {
      deleted: true,
      ...(matchedSecret !== undefined
        ? {
            deletedSecret: {
              accountId: matchedSecret.accountId,
              providerAccountId: matchedSecret.providerAccountId,
              secretEnc: matchedSecret.secretEnc,
              keyVersion: matchedSecret.keyVersion,
            },
          }
        : {}),
    };
  });

const syncLocalDiscoveredForAccount = (opts: {
  readonly accountId: string;
  readonly desktopHostId: string;
  readonly hostLabel?: string | undefined;
  readonly accounts: ReadonlyArray<LocalDiscoveredProviderAccountInput>;
  readonly nowMs?: number | undefined;
}): Effect.Effect<
  Array<ProviderAccountsDoc>,
  InvalidProviderAccountError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanHostId = opts.desktopHostId.trim();
    if (!isValidHostId(cleanHostId)) {
      return yield* InvalidProviderAccountError.make({
        reason: "Invalid desktopHostId for local CLI discovery.",
      });
    }
    if (opts.accounts.length > 32) {
      return yield* InvalidProviderAccountError.make({
        reason: "Too many locally discovered provider accounts (max 32 per host).",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = opts.nowMs ?? Date.now();
    const hostTag = opts.hostLabel
      ? sanitizeShortText(opts.hostLabel, 48)
      : undefined;

    const existingForHost = yield* reader
      .table("providerAccounts")
      .index("by_account_desktopHostId", (q) =>
        q.eq("accountId", opts.accountId).eq("desktopHostId", cleanHostId),
      )
      .collect()
      .pipe(Effect.orDie);

    const existingLocalById = new Map<string, ProviderAccountsDoc>();
    for (const doc of existingForHost) {
      if (doc.authKind === "local_cli_discovered") {
        existingLocalById.set(doc.providerAccountId, doc);
      }
    }

    const seenIncoming = new Set<string>();
    const saved: Array<ProviderAccountsDoc> = [];

    for (const item of opts.accounts) {
      const rawId = item.providerAccountId.trim();
      if (isReservedProviderAccountId(rawId) || rawId.length > 160) {
        return yield* InvalidProviderAccountError.make({
          reason: "Invalid providerAccountId for local CLI discovery.",
        });
      }
      if (rawId.length < 3 || seenIncoming.has(rawId)) {
        continue;
      }
      seenIncoming.add(rawId);

      // Ensure local discovery NEVER overwrites an account belonging to another user or authKind
      const collision = yield* reader
        .table("providerAccounts")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", rawId))
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isSome(collision) &&
        (collision.value.accountId !== opts.accountId ||
          collision.value.authKind !== "local_cli_discovered" ||
          collision.value.desktopHostId !== cleanHostId)
      ) {
        continue;
      }

      const cleanLabel =
        sanitizeShortText(item.label, 96) ||
        `${item.provider} (Local CLI${hostTag ? ` · ${hostTag}` : ""})`;
      const cleanIdentity =
        sanitizeShortText(item.identitySummary, 160) || "Local workstation CLI";
      const cleanDetail = item.statusDetail
        ? sanitizeShortText(item.statusDetail, 240)
        : undefined;
      const cleanModels = sanitizeProviderModels(item.availableModels);
      const status = item.status ?? "connected";

      const existing = existingLocalById.get(rawId);
      if (existing) {
        yield* writer
          .table("providerAccounts")
          .patch(existing._id, {
            provider: item.provider,
            label: cleanLabel,
            // Server-enforced truthful invariants for passive CLI discovery:
            authKind: "local_cli_discovered",
            executionScope: "local_only",
            desktopHostId: cleanHostId,
            identitySummary: cleanIdentity,
            availableModels: cleanModels,
            status,
            statusDetail: cleanDetail,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("providerAccounts")
          .get(existing._id)
          .pipe(Effect.orDie);
        saved.push(updated);
      } else {
        const id = yield* writer
          .table("providerAccounts")
          .insert({
            providerAccountId: rawId,
            accountId: opts.accountId,
            provider: item.provider,
            label: cleanLabel,
            // Server-enforced truthful invariants for passive CLI discovery:
            authKind: "local_cli_discovered",
            executionScope: "local_only",
            desktopHostId: cleanHostId,
            identitySummary: cleanIdentity,
            availableModels: cleanModels,
            status,
            ...(cleanDetail !== undefined ? { statusDetail: cleanDetail } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        const inserted = yield* reader
          .table("providerAccounts")
          .get(id)
          .pipe(Effect.orDie);
        saved.push(inserted);
      }
    }

    // Prune stale local_cli_discovered rows for this (accountId, desktopHostId)
    for (const [oldId, oldDoc] of existingLocalById) {
      if (!seenIncoming.has(oldId)) {
        yield* writer.table("providerAccounts").delete(oldDoc._id);
      }
    }

    return saved.sort((a, b) => b.updatedMs - a.updatedMs);
  });

// ---- Public handlers ----

const list = FunctionImpl.make(schema, providerAccountsSpec, "list", ({ teamId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* listAccessibleAccounts(account.accountId, teamId);
  }),
);

const get = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "get",
  ({ providerAccountId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* findAccessibleAccount(account.accountId, providerAccountId);
    }),
);

const disconnect = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "disconnect",
  ({ providerAccountId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const res = yield* deleteAccountAndSecret(
        account.accountId,
        providerAccountId,
      );
      return { disconnected: res.deleted };
    }),
);

const syncLocalDiscovered = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "syncLocalDiscovered",
  ({ accounts, desktopHostId, hostLabel }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* syncLocalDiscoveredForAccount({
        accountId: account.accountId,
        desktopHostId,
        hostLabel,
        accounts,
      });
    }),
);

// ---- Internal handlers ----

const listInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "listInternal",
  ({ accountId, teamId }) => listAccessibleAccounts(accountId, teamId),
);

const getAccountInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "getAccountInternal",
  ({ accountId, providerAccountId }) =>
    findAccessibleAccount(accountId, providerAccountId),
);

const upsertAccountWithSecretInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "upsertAccountWithSecretInternal",
  ({
    accountId,
    authKind,
    availableModels,
    backend,
    desktopHostId,
    executionScope,
    expiresAtMs,
    identitySummary,
    keyVersion,
    label,
    nowMs,
    provider,
    providerAccountId,
    resetAtMs,
    secretEnc,
    status,
    statusDetail,
    teamId,
  }) =>
    Effect.gen(function* () {
      const cleanId = providerAccountId.trim();
      if (
        cleanId.length === 0 ||
        cleanId.length > 160 ||
        isReservedProviderAccountId(cleanId)
      ) {
        return yield* InvalidProviderAccountError.make({
          reason: "Invalid providerAccountId.",
        });
      }

      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const trimmedTeam = teamId?.trim() || undefined;

      if (trimmedTeam !== undefined) {
        const membership = yield* reader
          .table("teamMembers")
          .index("by_team_account", (q) =>
            q.eq("teamId", trimmedTeam).eq("accountId", accountId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(membership) || !canManageTeamRole(membership.value.role)) {
          return yield* ProviderAccountForbiddenError.make({
            reason: "Only team owners or admins can connect team-scoped provider accounts.",
          });
        }
      }

      const existingAcc = yield* reader
        .table("providerAccounts")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", cleanId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingAcc)) {
        const allowed = yield* canManageAccount(accountId, existingAcc.value);
        if (!allowed) {
          return yield* ProviderAccountForbiddenError.make({
            reason: "You do not have permission to modify this provider account.",
          });
        }
        if (
          (trimmedTeam !== undefined &&
            existingAcc.value.teamId !== trimmedTeam) ||
          (teamId !== undefined &&
            trimmedTeam === undefined &&
            existingAcc.value.teamId !== undefined)
        ) {
          return yield* ProviderAccountForbiddenError.make({
            reason:
              "You do not have permission to change team ownership of an existing provider account.",
          });
        }
      }

      const cleanLabel = sanitizeShortText(label, 96) || provider;
      const cleanIdentity = sanitizeShortText(identitySummary, 160);
      const cleanDetail =
        statusDetail !== undefined
          ? sanitizeShortText(statusDetail, 240)
          : undefined;
      const cleanModels = sanitizeProviderModels(availableModels);
      const enforcedScope =
        authKind === "local_cli_discovered" ? "local_only" : executionScope;

      let savedDoc: ProviderAccountsDoc;
      if (Option.isSome(existingAcc)) {
        yield* writer
          .table("providerAccounts")
          .patch(existingAcc.value._id, {
            provider,
            label: cleanLabel,
            authKind,
            ...(backend !== undefined ? { backend } : {}),
            executionScope: enforcedScope,
            ...(desktopHostId !== undefined ? { desktopHostId } : {}),
            identitySummary: cleanIdentity,
            availableModels: cleanModels,
            status,
            statusDetail: cleanDetail,
            resetAtMs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        savedDoc = yield* reader
          .table("providerAccounts")
          .get(existingAcc.value._id)
          .pipe(Effect.orDie);
      } else {
        const id = yield* writer
          .table("providerAccounts")
          .insert({
            providerAccountId: cleanId,
            accountId,
            ...(trimmedTeam !== undefined ? { teamId: trimmedTeam } : {}),
            provider,
            label: cleanLabel,
            authKind,
            ...(backend !== undefined ? { backend } : {}),
            executionScope: enforcedScope,
            ...(desktopHostId !== undefined ? { desktopHostId } : {}),
            identitySummary: cleanIdentity,
            availableModels: cleanModels,
            status,
            ...(cleanDetail !== undefined ? { statusDetail: cleanDetail } : {}),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        savedDoc = yield* reader
          .table("providerAccounts")
          .get(id)
          .pipe(Effect.orDie);
      }

      const ownerAccountId = Option.isSome(existingAcc)
        ? existingAcc.value.accountId
        : accountId;

      const existingSecret = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", cleanId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingSecret)) {
        yield* writer
          .table("providerAccountSecrets")
          .patch(existingSecret.value._id, {
            accountId: ownerAccountId,
            recordKind: "credential",
            secretEnc,
            keyVersion,
            expiresAtMs,
            refreshLockUntilMs: undefined,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("providerAccountSecrets")
          .insert({
            providerAccountId: cleanId,
            accountId: ownerAccountId,
            recordKind: "credential",
            secretEnc,
            keyVersion,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      return savedDoc;
    }),
);

const upsertLocalDiscoveredInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "upsertLocalDiscoveredInternal",
  ({ accountId, accounts, desktopHostId, hostLabel, nowMs }) =>
    syncLocalDiscoveredForAccount({
      accountId,
      desktopHostId,
      hostLabel,
      accounts,
      nowMs,
    }),
);

const getSecretInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "getSecretInternal",
  ({ accountId, providerAccountId }) =>
    Effect.gen(function* () {
      if (isReservedProviderAccountId(providerAccountId)) {
        return null;
      }
      const account = yield* findAccessibleAccount(accountId, providerAccountId);
      if (account === null) return null;

      const reader = yield* DatabaseReader;
      const secret = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) =>
          q.eq("providerAccountId", providerAccountId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(secret)) return null;
      if (secret.value.accountId !== account.accountId) return null;

      return { account, secret: secret.value };
    }),
);

const acquireRefreshLockInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "acquireRefreshLockInternal",
  ({ accountId, lockTtlMs, nowMs, providerAccountId }) =>
    Effect.gen(function* () {
      if (isReservedProviderAccountId(providerAccountId)) {
        return { status: "not_found" as const };
      }
      const account = yield* findAccessibleAccount(accountId, providerAccountId);
      if (account === null) {
        return { status: "not_found" as const };
      }

      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const ttl = clampLockTtlMs(lockTtlMs);

      const secretOpt = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) =>
          q.eq("providerAccountId", providerAccountId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(secretOpt)) {
        return { status: "not_found" as const };
      }
      const secret = secretOpt.value;

      if (
        secret.refreshLockUntilMs !== undefined &&
        secret.refreshLockUntilMs > now
      ) {
        return {
          status: "locked" as const,
          lockUntilMs: secret.refreshLockUntilMs,
        };
      }

      const lockUntilMs = Math.max(
        now + ttl,
        (secret.refreshLockUntilMs ?? 0) + 1,
      );
      yield* writer
        .table("providerAccountSecrets")
        .patch(secret._id, {
          refreshLockUntilMs: lockUntilMs,
        })
        .pipe(Effect.orDie);

      const updatedSecret = yield* reader
        .table("providerAccountSecrets")
        .get(secret._id)
        .pipe(Effect.orDie);

      return {
        status: "acquired" as const,
        lockUntilMs,
        secret: updatedSecret,
        account,
      };
    }),
);

const completeRefreshInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "completeRefreshInternal",
  ({
    accountId,
    availableModels,
    clearResetAt,
    clearStatusDetail,
    expectedLockUntilMs,
    expiresAtMs,
    identitySummary,
    keyVersion,
    nowMs,
    providerAccountId,
    resetAtMs,
    secretEnc,
    status,
    statusDetail,
  }) =>
    Effect.gen(function* () {
      if (isReservedProviderAccountId(providerAccountId)) return { applied: false };
      const account = yield* findAccessibleAccount(accountId, providerAccountId);
      if (account === null) return { applied: false };

      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();

      const secretOpt = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) =>
          q.eq("providerAccountId", providerAccountId),
        )
        .first()
        .pipe(Effect.orDie);

      // Lock fencing: refuse stale callers whose lock epoch was superseded or already released.
      if (expectedLockUntilMs !== undefined) {
        if (
          Option.isNone(secretOpt) ||
          secretOpt.value.refreshLockUntilMs !== expectedLockUntilMs
        ) {
          return { applied: false, account };
        }
      }

      if (Option.isSome(secretOpt)) {
        yield* writer
          .table("providerAccountSecrets")
          .patch(secretOpt.value._id, {
            recordKind: "credential",
            secretEnc,
            keyVersion,
            expiresAtMs,
            refreshLockUntilMs: undefined,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("providerAccountSecrets")
          .insert({
            providerAccountId,
            accountId: account.accountId,
            recordKind: "credential",
            secretEnc,
            keyVersion,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const nextDetail =
        clearStatusDetail === true
          ? undefined
          : statusDetail !== undefined
            ? sanitizeShortText(statusDetail, 240)
            : account.statusDetail;
      const nextResetAt =
        clearResetAt === true
          ? undefined
          : resetAtMs !== undefined
            ? resetAtMs
            : account.resetAtMs;

      yield* writer
        .table("providerAccounts")
        .patch(account._id, {
          status,
          statusDetail: nextDetail,
          resetAtMs: nextResetAt,
          ...(availableModels !== undefined
            ? { availableModels: sanitizeProviderModels(availableModels) }
            : {}),
          ...(identitySummary !== undefined
            ? { identitySummary: sanitizeShortText(identitySummary, 160) }
            : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("providerAccounts")
        .get(account._id)
        .pipe(Effect.orDie);
      return { applied: true, account: updated };
    }),
);

const releaseRefreshLockInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "releaseRefreshLockInternal",
  ({
    accountId,
    clearResetAt,
    clearStatusDetail,
    expectedLockUntilMs,
    nowMs,
    providerAccountId,
    resetAtMs,
    status,
    statusDetail,
  }) =>
    Effect.gen(function* () {
      if (isReservedProviderAccountId(providerAccountId)) return { applied: false };
      const account = yield* findAccessibleAccount(accountId, providerAccountId);
      if (account === null) return { applied: false };

      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();

      const secretOpt = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) =>
          q.eq("providerAccountId", providerAccountId),
        )
        .first()
        .pipe(Effect.orDie);

      // Lock fencing: stale callers MUST NOT clear a peer's active lock or poison account status!
      if (expectedLockUntilMs !== undefined) {
        if (
          Option.isNone(secretOpt) ||
          secretOpt.value.refreshLockUntilMs !== expectedLockUntilMs
        ) {
          return { applied: false, account };
        }
      }

      if (Option.isSome(secretOpt)) {
        yield* writer
          .table("providerAccountSecrets")
          .patch(secretOpt.value._id, {
            refreshLockUntilMs: undefined,
          })
          .pipe(Effect.orDie);
      }

      if (
        status !== undefined ||
        statusDetail !== undefined ||
        clearStatusDetail === true ||
        resetAtMs !== undefined ||
        clearResetAt === true
      ) {
        const nextDetail =
          clearStatusDetail === true
            ? undefined
            : statusDetail !== undefined
              ? sanitizeShortText(statusDetail, 240)
              : account.statusDetail;
        const nextResetAt =
          clearResetAt === true
            ? undefined
            : resetAtMs !== undefined
              ? resetAtMs
              : account.resetAtMs;

        yield* writer
          .table("providerAccounts")
          .patch(account._id, {
            ...(status !== undefined ? { status } : {}),
            statusDetail: nextDetail,
            resetAtMs: nextResetAt,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const updated = yield* reader
        .table("providerAccounts")
        .get(account._id)
        .pipe(Effect.orDie);
      return { applied: true, account: updated };
    }),
);

const updateAccountMetadataInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "updateAccountMetadataInternal",
  ({
    accountId,
    availableModels,
    clearResetAt,
    clearStatusDetail,
    identitySummary,
    label,
    nowMs,
    providerAccountId,
    resetAtMs,
    status,
    statusDetail,
  }) =>
    Effect.gen(function* () {
      if (isReservedProviderAccountId(providerAccountId)) return null;
      const account = yield* findAccessibleAccount(accountId, providerAccountId);
      if (account === null) return null;

      if (label !== undefined) {
        const allowed = yield* canManageAccount(accountId, account);
        if (!allowed) {
          return yield* ProviderAccountForbiddenError.make({
            reason:
              "Only account owners or team admins can rename a provider account.",
          });
        }
      }

      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();

      const nextDetail =
        clearStatusDetail === true
          ? undefined
          : statusDetail !== undefined
            ? sanitizeShortText(statusDetail, 240)
            : account.statusDetail;
      const nextResetAt =
        clearResetAt === true
          ? undefined
          : resetAtMs !== undefined
            ? resetAtMs
            : account.resetAtMs;

      yield* writer
        .table("providerAccounts")
        .patch(account._id, {
          ...(status !== undefined ? { status } : {}),
          statusDetail: nextDetail,
          resetAtMs: nextResetAt,
          ...(availableModels !== undefined
            ? { availableModels: sanitizeProviderModels(availableModels) }
            : {}),
          ...(label !== undefined
            ? { label: sanitizeShortText(label, 96) || account.label }
            : {}),
          ...(identitySummary !== undefined
            ? { identitySummary: sanitizeShortText(identitySummary, 160) }
            : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("providerAccounts")
        .get(account._id)
        .pipe(Effect.orDie);
    }),
);

const deleteAccountInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "deleteAccountInternal",
  ({ accountId, providerAccountId }) =>
    deleteAccountAndSecret(accountId, providerAccountId),
);

const savePendingOAuthInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "savePendingOAuthInternal",
  ({ accountId, expiresAtMs, flowId, keyVersion, nowMs, secretEnc }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const key = `${PENDING_OAUTH_SECRET_PREFIX}${flowId.trim()}`;

      const existing = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", key))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("providerAccountSecrets")
          .patch(existing.value._id, {
            accountId,
            recordKind: "pending_oauth",
            secretEnc,
            keyVersion,
            expiresAtMs,
            refreshLockUntilMs: undefined,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("providerAccountSecrets")
          .insert({
            providerAccountId: key,
            accountId,
            recordKind: "pending_oauth",
            secretEnc,
            keyVersion,
            expiresAtMs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      return { saved: true };
    }),
);

const getPendingOAuthInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "getPendingOAuthInternal",
  ({ accountId, flowId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = nowMs ?? Date.now();
      const key = `${PENDING_OAUTH_SECRET_PREFIX}${flowId.trim()}`;

      const existing = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", key))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return null;
      }

      const doc: ProviderAccountSecretsDoc = existing.value;
      if (accountId !== undefined && doc.accountId !== accountId) {
        return null;
      }
      if (doc.expiresAtMs !== undefined && doc.expiresAtMs <= now) {
        return null;
      }

      return doc;
    }),
);

const consumePendingOAuthInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "consumePendingOAuthInternal",
  ({ accountId, flowId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const key = `${PENDING_OAUTH_SECRET_PREFIX}${flowId.trim()}`;

      const existing = yield* reader
        .table("providerAccountSecrets")
        .index("by_providerAccountId", (q) => q.eq("providerAccountId", key))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return null;
      }

      const doc: ProviderAccountSecretsDoc = existing.value;
      // Do not consume or leak another user's pending flow
      if (accountId !== undefined && doc.accountId !== accountId) {
        return null;
      }

      // Single-use atomic delete
      yield* writer.table("providerAccountSecrets").delete(doc._id);

      if (doc.expiresAtMs !== undefined && doc.expiresAtMs <= now) {
        return null;
      }

      return doc;
    }),
);

const cleanupExpiredPendingOAuthInternal = FunctionImpl.make(
  schema,
  providerAccountsSpec,
  "cleanupExpiredPendingOAuthInternal",
  ({ batchSize, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const cutoffMs = nowMs ?? Date.now();
      const budget =
        batchSize !== undefined && Number.isFinite(batchSize) && batchSize >= 1
          ? Math.min(Math.floor(batchSize), 500)
          : MAINTENANCE_DELETE_BATCH_SIZE;

      const candidates = yield* reader
        .table("providerAccountSecrets")
        .index(
          "by_recordKind_expiresAtMs",
          (q) =>
            q
              .eq("recordKind", "pending_oauth")
              .gt("expiresAtMs", 0)
              .lte("expiresAtMs", cutoffMs),
          "asc",
        )
        .take(budget)
        .pipe(Effect.orDie);

      let deleted = 0;
      for (const doc of candidates) {
        if (isPendingOAuthKey(doc.providerAccountId)) {
          yield* writer.table("providerAccountSecrets").delete(doc._id);
          deleted += 1;
        }
      }

      return { deleted };
    }),
);

export default GroupImpl.make(schema, providerAccountsSpec).pipe(
  Layer.provide(list),
  Layer.provide(get),
  Layer.provide(disconnect),
  Layer.provide(syncLocalDiscovered),
  Layer.provide(listInternal),
  Layer.provide(getAccountInternal),
  Layer.provide(upsertAccountWithSecretInternal),
  Layer.provide(upsertLocalDiscoveredInternal),
  Layer.provide(getSecretInternal),
  Layer.provide(acquireRefreshLockInternal),
  Layer.provide(completeRefreshInternal),
  Layer.provide(releaseRefreshLockInternal),
  Layer.provide(updateAccountMetadataInternal),
  Layer.provide(deleteAccountInternal),
  Layer.provide(savePendingOAuthInternal),
  Layer.provide(getPendingOAuthInternal),
  Layer.provide(consumePendingOAuthInternal),
  Layer.provide(cleanupExpiredPendingOAuthInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
