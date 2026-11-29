import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { AgentRuntimesDoc } from "./_generated/docs";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import agentRuntimesSpec, {
  AgentRuntimeForbiddenError,
  InvalidAgentRuntimeError,
} from "./agentRuntimes.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  type AgentRuntimeCapabilities,
  type AgentRuntimeHostScope,
  type AgentRuntimeKind,
  type AgentRuntimeStatus,
  type AgentRuntimeTransportConfig,
  canManageTeamRole,
  redactFleetSecrets,
} from "./shared/schemas";

const RUNTIME_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,159}$/;

const isProjectedNativeRuntimeId = (runtimeId: string): boolean =>
  runtimeId === "native:openagents" || runtimeId.startsWith("native:acct:");

const sanitizeShortText = (raw: string, maxLen: number): string =>
  redactFleetSecrets(raw.replace(/[\r\n\0]+/g, " ").trim()).slice(0, maxLen);

const listByTeamForAccount = (
  accountId: string,
  teamId: string,
): Effect.Effect<Array<AgentRuntimesDoc>, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const trimmedTeam = teamId.trim();
    if (trimmedTeam.length === 0) return [];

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

    const docs = yield* reader
      .table("agentRuntimes")
      .index("by_teamId", (q) => q.eq("teamId", trimmedTeam))
      .collect()
      .pipe(Effect.orDie);

    return [...docs].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  });

const listAccessibleRuntimes = (
  accountId: string,
  teamId?: string,
): Effect.Effect<Array<AgentRuntimesDoc>, never, DatabaseReader> =>
  Effect.gen(function* () {
    const trimmedTeam = teamId?.trim();
    if (trimmedTeam && trimmedTeam.length > 0) {
      return yield* listByTeamForAccount(accountId, trimmedTeam);
    }

    const reader = yield* DatabaseReader;
    const [ownDocs, memberships] = yield* Effect.all([
      reader
        .table("agentRuntimes")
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
    const seen = new Set<string>(personalDocs.map((d) => d.runtimeId));
    const merged: Array<AgentRuntimesDoc> = [...personalDocs];

    for (const m of memberships) {
      const teamDocs = yield* reader
        .table("agentRuntimes")
        .index("by_teamId", (q) => q.eq("teamId", m.teamId))
        .collect()
        .pipe(Effect.orDie);
      for (const doc of teamDocs) {
        if (!seen.has(doc.runtimeId)) {
          seen.add(doc.runtimeId);
          merged.push(doc);
        }
      }
    }

    return merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  });

const findAccessibleRuntime = (
  accountId: string,
  runtimeId: string,
): Effect.Effect<AgentRuntimesDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const cleanId = runtimeId.trim();
    if (cleanId.length === 0) return null;

    const reader = yield* DatabaseReader;
    const found = yield* reader
      .table("agentRuntimes")
      .index("by_runtimeId", (q) => q.eq("runtimeId", cleanId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(found)) return null;
    const doc = found.value;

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

const canManageRuntime = (
  accountId: string,
  doc: AgentRuntimesDoc,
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

interface UpsertRuntimeInput {
  readonly accountId: string;
  readonly runtimeId: string;
  readonly teamId?: string | undefined;
  readonly displayName: string;
  readonly kind: AgentRuntimeKind;
  readonly registryAgentId?: string | undefined;
  readonly transportConfig: AgentRuntimeTransportConfig;
  readonly hostScope: AgentRuntimeHostScope;
  readonly desktopHostId?: string | undefined;
  readonly capabilities: AgentRuntimeCapabilities;
  readonly status: AgentRuntimeStatus;
  readonly version?: string | undefined;
  readonly managedPolicyLocked?: boolean | undefined;
  readonly providerAccountId?: string | undefined;
  readonly lastCheckedAtMs?: number | undefined;
  readonly lastError?: string | undefined;
  readonly nowMs?: number | undefined;
}

const upsertRuntime = (
  input: UpsertRuntimeInput,
): Effect.Effect<
  AgentRuntimesDoc,
  AgentRuntimeForbiddenError | InvalidAgentRuntimeError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = input.runtimeId.trim();
    if (
      cleanId.length === 0 ||
      !RUNTIME_ID_RE.test(cleanId) ||
      isProjectedNativeRuntimeId(cleanId)
    ) {
      return yield* InvalidAgentRuntimeError.make({
        reason: "Invalid runtimeId.",
      });
    }

    const cleanName = sanitizeShortText(input.displayName, 120);
    if (cleanName.length === 0) {
      return yield* InvalidAgentRuntimeError.make({
        reason: "displayName must be non-empty.",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = input.nowMs ?? Date.now();
    const trimmedTeam = input.teamId?.trim() || undefined;

    if (trimmedTeam !== undefined) {
      const membership = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", trimmedTeam).eq("accountId", input.accountId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(membership) || !canManageTeamRole(membership.value.role)) {
        return yield* AgentRuntimeForbiddenError.make({
          reason:
            "Only team owners or admins can configure team-scoped agent runtimes.",
        });
      }
    }

    const existing = yield* reader
      .table("agentRuntimes")
      .index("by_runtimeId", (q) => q.eq("runtimeId", cleanId))
      .first()
      .pipe(Effect.orDie);

    const cleanRegistryAgentId = input.registryAgentId
      ? sanitizeShortText(input.registryAgentId, 80).toLowerCase() || undefined
      : undefined;
    const cleanDesktopHostId = input.desktopHostId?.trim() || undefined;
    const cleanVersion = input.version
      ? sanitizeShortText(input.version, 64) || undefined
      : undefined;
    const cleanProviderAccountId = input.providerAccountId?.trim() || undefined;
    const cleanLastError =
      input.lastError !== undefined
        ? sanitizeShortText(input.lastError, 400) || undefined
        : undefined;

    if (Option.isSome(existing)) {
      const allowed = yield* canManageRuntime(input.accountId, existing.value);
      if (!allowed) {
        return yield* AgentRuntimeForbiddenError.make({
          reason: "You do not have permission to modify this agent runtime.",
        });
      }
      if (
        (trimmedTeam !== undefined && existing.value.teamId !== trimmedTeam) ||
        (input.teamId !== undefined &&
          trimmedTeam === undefined &&
          existing.value.teamId !== undefined)
      ) {
        return yield* AgentRuntimeForbiddenError.make({
          reason: "Cannot change team ownership of an existing agent runtime.",
        });
      }

      yield* writer
        .table("agentRuntimes")
        .patch(existing.value._id, {
          displayName: cleanName,
          kind: input.kind,
          registryAgentId: cleanRegistryAgentId,
          transportConfig: input.transportConfig,
          hostScope: input.hostScope,
          desktopHostId: cleanDesktopHostId,
          capabilities: input.capabilities,
          status: input.status,
          version: cleanVersion,
          managedPolicyLocked:
            input.managedPolicyLocked ?? existing.value.managedPolicyLocked,
          providerAccountId: cleanProviderAccountId,
          lastCheckedAtMs: input.lastCheckedAtMs ?? existing.value.lastCheckedAtMs,
          lastError: cleanLastError,
          updatedAtMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("agentRuntimes")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }

    const insertedId = yield* writer
      .table("agentRuntimes")
      .insert({
        runtimeId: cleanId,
        accountId: input.accountId,
        ...(trimmedTeam !== undefined ? { teamId: trimmedTeam } : {}),
        displayName: cleanName,
        kind: input.kind,
        ...(cleanRegistryAgentId !== undefined
          ? { registryAgentId: cleanRegistryAgentId }
          : {}),
        transportConfig: input.transportConfig,
        hostScope: input.hostScope,
        ...(cleanDesktopHostId !== undefined
          ? { desktopHostId: cleanDesktopHostId }
          : {}),
        capabilities: input.capabilities,
        status: input.status,
        ...(cleanVersion !== undefined ? { version: cleanVersion } : {}),
        managedPolicyLocked: input.managedPolicyLocked === true,
        ...(cleanProviderAccountId !== undefined
          ? { providerAccountId: cleanProviderAccountId }
          : {}),
        ...(input.lastCheckedAtMs !== undefined
          ? { lastCheckedAtMs: input.lastCheckedAtMs }
          : {}),
        ...(cleanLastError !== undefined ? { lastError: cleanLastError } : {}),
        createdAtMs: now,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);

    return yield* reader
      .table("agentRuntimes")
      .get(insertedId)
      .pipe(Effect.orDie);
  });

const patchRuntimeStatus = (input: {
  readonly accountId: string;
  readonly runtimeId: string;
  readonly status: AgentRuntimeStatus;
  readonly lastError?: string | undefined;
  readonly clearLastError?: boolean | undefined;
  readonly lastCheckedAtMs?: number | undefined;
  readonly nowMs?: number | undefined;
}): Effect.Effect<
  AgentRuntimesDoc | null,
  AgentRuntimeForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = input.runtimeId.trim();
    if (cleanId.length === 0) return null;

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const found = yield* reader
      .table("agentRuntimes")
      .index("by_runtimeId", (q) => q.eq("runtimeId", cleanId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(found)) return null;

    const allowed = yield* canManageRuntime(input.accountId, found.value);
    if (!allowed) {
      return yield* AgentRuntimeForbiddenError.make({
        reason: "You do not have permission to update this agent runtime status.",
      });
    }

    const now = input.nowMs ?? Date.now();
    const nextError =
      input.clearLastError === true
        ? undefined
        : input.lastError !== undefined
          ? sanitizeShortText(input.lastError, 400) || undefined
          : found.value.lastError;

    yield* writer
      .table("agentRuntimes")
      .patch(found.value._id, {
        status: input.status,
        lastError: nextError,
        lastCheckedAtMs: input.lastCheckedAtMs ?? now,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);

    return yield* reader
      .table("agentRuntimes")
      .get(found.value._id)
      .pipe(Effect.orDie);
  });

const removeRuntime = (
  accountId: string,
  runtimeId: string,
): Effect.Effect<
  { readonly removed: boolean },
  AgentRuntimeForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = runtimeId.trim();
    if (cleanId.length === 0 || isProjectedNativeRuntimeId(cleanId)) {
      return { removed: false };
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const found = yield* reader
      .table("agentRuntimes")
      .index("by_runtimeId", (q) => q.eq("runtimeId", cleanId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(found)) {
      return { removed: false };
    }

    const allowed = yield* canManageRuntime(accountId, found.value);
    if (!allowed) {
      return yield* AgentRuntimeForbiddenError.make({
        reason: "You do not have permission to remove this agent runtime.",
      });
    }

    if (found.value.managedPolicyLocked) {
      return yield* AgentRuntimeForbiddenError.make({
        reason: "This agent runtime is locked by enterprise policy and cannot be removed.",
      });
    }

    yield* writer.table("agentRuntimes").delete(found.value._id);
    return { removed: true };
  });

// ---- Public handlers ----

const listByAccount = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "listByAccount",
  ({ teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listAccessibleRuntimes(account.accountId, teamId);
    }),
);

const listByTeam = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "listByTeam",
  ({ teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listByTeamForAccount(account.accountId, teamId);
    }),
);

const getById = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "getById",
  ({ runtimeId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* findAccessibleRuntime(account.accountId, runtimeId);
    }),
);

const upsert = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "upsert",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertRuntime({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const patchStatus = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "patchStatus",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* patchRuntimeStatus({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const remove = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "remove",
  ({ runtimeId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeRuntime(account.accountId, runtimeId);
    }),
);

// ---- Internal handlers ----

const listByAccountInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "listByAccountInternal",
  ({ accountId, teamId }) => listAccessibleRuntimes(accountId, teamId),
);

const listByTeamInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "listByTeamInternal",
  ({ accountId, teamId }) => listByTeamForAccount(accountId, teamId),
);

const getByIdInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "getByIdInternal",
  ({ accountId, runtimeId }) => findAccessibleRuntime(accountId, runtimeId),
);

const upsertInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "upsertInternal",
  (args) => upsertRuntime(args),
);

const patchStatusInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "patchStatusInternal",
  (args) => patchRuntimeStatus(args),
);

const removeInternal = FunctionImpl.make(
  schema,
  agentRuntimesSpec,
  "removeInternal",
  ({ accountId, runtimeId }) => removeRuntime(accountId, runtimeId),
);

export default GroupImpl.make(schema, agentRuntimesSpec).pipe(
  Layer.provide(listByAccount),
  Layer.provide(listByTeam),
  Layer.provide(getById),
  Layer.provide(upsert),
  Layer.provide(patchStatus),
  Layer.provide(remove),
  Layer.provide(listByAccountInternal),
  Layer.provide(listByTeamInternal),
  Layer.provide(getByIdInternal),
  Layer.provide(upsertInternal),
  Layer.provide(patchStatusInternal),
  Layer.provide(removeInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
