import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import encryptionKeysSpec from "./encryptionKeys.spec";

const getActiveTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getActiveTenantKeyInternal",
  ({ tenantScope, tenantId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const activeRows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_status", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("status", "active"),
        )
        .collect()
        .pipe(Effect.orDie);
      if (activeRows.length === 0) return null;
      return [...activeRows].sort((a, b) => b.keyEpoch - a.keyEpoch)[0] ?? null;
    }),
);

const getTenantKeyByEpochInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getTenantKeyByEpochInternal",
  ({ tenantScope, tenantId, keyEpoch }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("keyEpoch", keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listTenantKeysInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listTenantKeysInternal",
  ({ tenantScope, tenantId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q.eq("tenantScope", tenantScope).eq("tenantId", tenantId),
        )
        .collect()
        .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.keyEpoch - a.keyEpoch);
    }),
);

const listKeysNeedingRekeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listKeysNeedingRekeyInternal",
  ({ targetKmsKeyVersion, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = Math.min(Math.max(1, Math.floor(limit ?? 100)), 500);
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_kmsKeyVersion")
        .collect()
        .pipe(Effect.orDie);
      return rows
        .filter(
          (r) =>
            r.status !== "revoked" &&
            r.kmsKeyVersion !== targetKmsKeyVersion,
        )
        .slice(0, maxRows);
    }),
);

const upsertTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "upsertTenantKeyInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", args.tenantScope)
            .eq("tenantId", args.tenantId)
            .eq("keyEpoch", args.keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);

      const doc = {
        tenantScope: args.tenantScope,
        tenantId: args.tenantId,
        keyEpoch: args.keyEpoch,
        kmsProvider: args.kmsProvider,
        kmsKeyResource: args.kmsKeyResource,
        kmsKeyVersion: args.kmsKeyVersion,
        ...(args.hkdfSaltKeyVersion !== undefined
          ? { hkdfSaltKeyVersion: args.hkdfSaltKeyVersion }
          : {}),
        wrappedDekB64: args.wrappedDekB64,
        ...(args.cmkConfigId !== undefined
          ? { cmkConfigId: args.cmkConfigId }
          : {}),
        status: args.status,
        writeCountEstimate: args.writeCountEstimate,
        createdMs: Option.isSome(existing)
          ? existing.value.createdMs
          : args.createdMs,
        ...(args.rotatedAtMs !== undefined
          ? { rotatedAtMs: args.rotatedAtMs }
          : {}),
        ...(args.revokedAtMs !== undefined
          ? { revokedAtMs: args.revokedAtMs }
          : {}),
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("tenantEncryptionKeys")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("tenantEncryptionKeys")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("tenantEncryptionKeys")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader
        .table("tenantEncryptionKeys")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const rotateTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "rotateTenantKeyInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q.eq("tenantScope", args.tenantScope).eq("tenantId", args.tenantId),
        )
        .collect()
        .pipe(Effect.orDie);

      let maxEpoch = 0;
      for (const row of rows) {
        if (row.keyEpoch > maxEpoch) maxEpoch = row.keyEpoch;
        if (row.status === "active") {
          yield* writer
            .table("tenantEncryptionKeys")
            .patch(row._id, {
              status: "decrypt_only",
              rotatedAtMs: args.nowMs,
            })
            .pipe(Effect.orDie);
        }
      }

      const nextEpoch = maxEpoch + 1;
      const id = yield* writer
        .table("tenantEncryptionKeys")
        .insert({
          tenantScope: args.tenantScope,
          tenantId: args.tenantId,
          keyEpoch: nextEpoch,
          kmsProvider: args.kmsProvider,
          kmsKeyResource: args.kmsKeyResource,
          kmsKeyVersion: args.kmsKeyVersion,
          hkdfSaltKeyVersion: args.kmsKeyVersion,
          wrappedDekB64: args.wrappedDekB64,
          ...(args.cmkConfigId !== undefined
            ? { cmkConfigId: args.cmkConfigId }
            : {}),
          status: "active",
          writeCountEstimate: 0,
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("tenantEncryptionKeys")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const rekeyWrappedDekInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "rekeyWrappedDekInternal",
  ({ tenantScope, tenantId, keyEpoch, kmsKeyVersion, wrappedDekB64 }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("keyEpoch", keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return null;

      yield* writer
        .table("tenantEncryptionKeys")
        .patch(existing.value._id, {
          kmsKeyVersion,
          hkdfSaltKeyVersion:
            existing.value.hkdfSaltKeyVersion ?? existing.value.kmsKeyVersion,
          wrappedDekB64,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("tenantEncryptionKeys")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const getTeamCmkConfigInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getTeamCmkConfigInternal",
  ({ teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getCmkConfigByIdInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getCmkConfigByIdInternal",
  ({ cmkKeyId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("cmkConfigurations")
        .index("by_cmkKeyId", (q) => q.eq("cmkKeyId", cmkKeyId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertCmkConfigInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "upsertCmkConfigInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", args.teamId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        teamId: args.teamId,
        cmkKeyId: args.cmkKeyId,
        kmsProvider: args.kmsProvider,
        kmsKeyResource: args.kmsKeyResource,
        serviceAccountEmail: args.serviceAccountEmail,
        status: args.status,
        lastVerifiedMs: args.lastVerifiedMs,
        createdMs: Option.isSome(existing)
          ? existing.value.createdMs
          : args.createdMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("cmkConfigurations")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("cmkConfigurations")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("cmkConfigurations")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader
        .table("cmkConfigurations")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const updateCmkConfigStatusInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "updateCmkConfigStatusInternal",
  ({ teamId, status, lastVerifiedMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return null;

      yield* writer
        .table("cmkConfigurations")
        .patch(existing.value._id, {
          status,
          ...(lastVerifiedMs !== undefined ? { lastVerifiedMs } : {}),
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("cmkConfigurations")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const clampPageLimit = (limit: number | undefined, fallback: number, max: number): number =>
  limit !== undefined && Number.isFinite(limit) && limit >= 1
    ? Math.min(Math.floor(limit), max)
    : fallback;

const isE2eeOpaqueDoc = (doc: {
  readonly encryptionTier?: string | undefined;
  readonly ciphertextEnvelope?: string | undefined;
}): boolean =>
  doc.encryptionTier === "e2ee_pq" ||
  (typeof doc.ciphertextEnvelope === "string" &&
    doc.ciphertextEnvelope.trim().length > 0);

const listAccountsForBackfillInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listAccountsForBackfillInternal",
  ({ accountId, limit, query }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = clampPageLimit(limit, 50, 500);
      const needle = (query ?? "").trim().toLowerCase();

      const accounts =
        accountId !== undefined && accountId.trim().length > 0
          ? yield* reader
              .table("accounts")
              .index("by_accountId", (q) => q.eq("accountId", accountId.trim()))
              .take(10)
              .pipe(Effect.orDie)
          : yield* reader
              .table("accounts")
              .index("by_creation_time")
              .take(500)
              .pipe(Effect.orDie);

      const githubRows = yield* reader
        .table("githubStatus")
        .index("by_creation_time")
        .take(500)
        .pipe(Effect.orDie);

      const githubByAccount = new Map<string, string>();
      for (const gh of githubRows) {
        if (typeof gh.login === "string" && gh.login.trim().length > 0) {
          githubByAccount.set(gh.accountId, gh.login.trim());
        }
      }

      const candidateIds = new Set<string>();
      const accountById = new Map<string, (typeof accounts)[number]>();
      for (const acc of accounts) {
        accountById.set(acc.accountId, acc);
        candidateIds.add(acc.accountId);
      }
      if (accountId !== undefined && accountId.trim().length > 0) {
        candidateIds.add(accountId.trim());
      } else {
        for (const ghAccId of githubByAccount.keys()) {
          candidateIds.add(ghAccId);
        }
      }

      const results: Array<{
        readonly accountId: string;
        readonly email?: string;
        readonly displayName?: string;
        readonly githubLogin?: string;
        readonly conversationSampleCount: number;
      }> = [];

      for (const id of candidateIds) {
        const acc = accountById.get(id);
        const ghLogin = githubByAccount.get(id);
        if (needle.length > 0) {
          const hay = [
            id,
            acc?.email ?? "",
            acc?.displayName ?? "",
            ghLogin ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(needle)) continue;
        }
        const convSample = yield* reader
          .table("conversations")
          .index("by_account_externalId", (q) => q.eq("accountId", id))
          .take(500)
          .pipe(Effect.orDie);
        results.push({
          accountId: id,
          ...(acc?.email !== undefined ? { email: acc.email } : {}),
          ...(acc?.displayName !== undefined
            ? { displayName: acc.displayName }
            : {}),
          ...(ghLogin !== undefined ? { githubLogin: ghLogin } : {}),
          conversationSampleCount: convSample.length,
        });
        if (results.length >= maxRows) break;
      }

      return results;
    }),
);

const listConversationsPageForBackfillInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listConversationsPageForBackfillInternal",
  ({ accountId, cursor, externalId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const numItems = clampPageLimit(limit, 50, 200);
      const cleanAccount = accountId?.trim() ?? "";
      const cleanExternal = externalId?.trim() ?? "";

      if (cleanExternal.length > 0) {
        const docs =
          cleanAccount.length > 0
            ? yield* reader
                .table("conversations")
                .index("by_account_externalId", (q) =>
                  q.eq("accountId", cleanAccount).eq("externalId", cleanExternal),
                )
                .take(20)
                .pipe(Effect.orDie)
            : yield* reader
                .table("conversations")
                .index("by_externalId", (q) => q.eq("externalId", cleanExternal))
                .take(20)
                .pipe(Effect.orDie);
        return {
          page: [...docs],
          isDone: true,
          continueCursor: "",
        };
      }

      const paged =
        cleanAccount.length > 0
          ? yield* reader
              .table("conversations")
              .index(
                "by_account_externalId",
                (q) => q.eq("accountId", cleanAccount),
                "asc",
              )
              .paginate({ cursor: cursor ?? null, numItems })
              .pipe(Effect.orDie)
          : yield* reader
              .table("conversations")
              .index("by_creation_time", "asc")
              .paginate({ cursor: cursor ?? null, numItems })
              .pipe(Effect.orDie);

      return {
        page: [...paged.page],
        isDone: paged.isDone,
        continueCursor: paged.continueCursor,
      };
    }),
);

const listTurnsPageForBackfillInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listTurnsPageForBackfillInternal",
  ({ accountId, conversationId, cursor, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const numItems = clampPageLimit(limit, 50, 200);
      const paged = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", accountId).eq("conversationId", conversationId),
          "asc",
        )
        .paginate({ cursor: cursor ?? null, numItems })
        .pipe(Effect.orDie);
      return {
        page: [...paged.page],
        isDone: paged.isDone,
        continueCursor: paged.continueCursor,
      };
    }),
);

const listTurnEventsPageForBackfillInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listTurnEventsPageForBackfillInternal",
  ({ accountId, conversationId, cursor, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const numItems = clampPageLimit(limit, 100, 300);
      const paged = yield* reader
        .table("turnEvents")
        .index(
          "by_conv_seq",
          (q) =>
            q.eq("accountId", accountId).eq("conversationId", conversationId),
          "asc",
        )
        .paginate({ cursor: cursor ?? null, numItems })
        .pipe(Effect.orDie);
      return {
        page: [...paged.page],
        isDone: paged.isDone,
        continueCursor: paged.continueCursor,
      };
    }),
);

const patchConversationBackfillInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "patchConversationBackfillInternal",
  ({
    accountId,
    blockedQuestion,
    docId,
    expectedBlockedQuestion,
    expectedTitle,
    expectedTriageSummary,
    externalId,
    title,
    triageSummary,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("conversations")
        .get(docId)
        .pipe(Effect.option);

      if (Option.isNone(existing)) {
        return { patched: false, skippedReason: "not_found" };
      }
      const doc = existing.value;
      if (doc.accountId !== accountId || doc.externalId !== externalId) {
        return { patched: false, skippedReason: "identity_mismatch" };
      }
      if (isE2eeOpaqueDoc(doc)) {
        return { patched: false, skippedReason: "e2ee_opaque" };
      }
      if (expectedTitle !== undefined && doc.title !== expectedTitle) {
        return { patched: false, skippedReason: "concurrent_title_change" };
      }
      if (
        expectedTriageSummary !== undefined &&
        (doc.triageSummary ?? "") !== expectedTriageSummary
      ) {
        return { patched: false, skippedReason: "concurrent_triage_change" };
      }
      if (
        expectedBlockedQuestion !== undefined &&
        (doc.blockedQuestion ?? "") !== expectedBlockedQuestion
      ) {
        return { patched: false, skippedReason: "concurrent_blocked_change" };
      }

      const patch: {
        title?: string;
        triageSummary?: string;
        blockedQuestion?: string;
      } = {};
      let hasChange = false;
      if (title !== undefined && title !== doc.title) {
        patch.title = title;
        hasChange = true;
      }
      if (triageSummary !== undefined && triageSummary !== doc.triageSummary) {
        patch.triageSummary = triageSummary;
        hasChange = true;
      }
      if (
        blockedQuestion !== undefined &&
        blockedQuestion !== doc.blockedQuestion
      ) {
        patch.blockedQuestion = blockedQuestion;
        hasChange = true;
      }

      if (!hasChange) {
        return { patched: false, skippedReason: "noop" };
      }

      yield* writer
        .table("conversations")
        .patch(doc._id, patch)
        .pipe(Effect.orDie);
      return { patched: true };
    }),
);

const patchTurnsBackfillBatchInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "patchTurnsBackfillBatchInternal",
  ({ patches }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      let patchedCount = 0;
      const skippedTurnIds: Array<string> = [];

      for (const item of patches) {
        const existing = yield* reader
          .table("turns")
          .get(item.docId)
          .pipe(Effect.option);
        if (Option.isNone(existing)) {
          skippedTurnIds.push(item.turnId);
          continue;
        }
        const doc = existing.value;
        if (
          doc.accountId !== item.accountId ||
          doc.turnId !== item.turnId ||
          isE2eeOpaqueDoc(doc) ||
          doc.updatedMs !== item.expectedUpdatedMs
        ) {
          skippedTurnIds.push(item.turnId);
          continue;
        }
        const patch: {
          request?: typeof doc.request;
          workspace?: string;
          snapshot?: typeof doc.snapshot;
          error?: string;
        } = {};
        let hasChange = false;
        if (item.request !== undefined) {
          patch.request = item.request;
          hasChange = true;
        }
        if (item.workspace !== undefined && item.workspace !== doc.workspace) {
          patch.workspace = item.workspace;
          hasChange = true;
        }
        if (item.snapshot !== undefined) {
          patch.snapshot = item.snapshot;
          hasChange = true;
        }
        if (item.error !== undefined && item.error !== doc.error) {
          patch.error = item.error;
          hasChange = true;
        }
        if (!hasChange) continue;
        yield* writer.table("turns").patch(doc._id, patch).pipe(Effect.orDie);
        patchedCount += 1;
      }

      return { patchedCount, skippedTurnIds };
    }),
);

const patchTurnEventsBackfillBatchInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "patchTurnEventsBackfillBatchInternal",
  ({ patches }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      let patchedCount = 0;
      const skippedSequences: Array<number> = [];

      for (const item of patches) {
        const existing = yield* reader
          .table("turnEvents")
          .get(item.docId)
          .pipe(Effect.option);
        if (Option.isNone(existing)) {
          skippedSequences.push(item.sequence);
          continue;
        }
        const doc = existing.value;
        if (
          doc.accountId !== item.accountId ||
          doc.conversationId !== item.conversationId ||
          doc.sequence !== item.sequence ||
          isE2eeOpaqueDoc(doc)
        ) {
          skippedSequences.push(item.sequence);
          continue;
        }
        if (
          (item.expectedText !== undefined && doc.text !== item.expectedText) ||
          (item.expectedToolArgs !== undefined &&
            doc.toolArgs !== item.expectedToolArgs) ||
          (item.expectedDiff !== undefined && doc.diff !== item.expectedDiff)
        ) {
          skippedSequences.push(item.sequence);
          continue;
        }
        const patch: {
          text?: string;
          toolArgs?: string;
          diff?: string;
        } = {};
        let hasChange = false;
        if (item.text !== undefined && item.text !== doc.text) {
          patch.text = item.text;
          hasChange = true;
        }
        if (item.toolArgs !== undefined && item.toolArgs !== doc.toolArgs) {
          patch.toolArgs = item.toolArgs;
          hasChange = true;
        }
        if (item.diff !== undefined && item.diff !== doc.diff) {
          patch.diff = item.diff;
          hasChange = true;
        }
        if (!hasChange) continue;
        yield* writer
          .table("turnEvents")
          .patch(doc._id, patch)
          .pipe(Effect.orDie);
        patchedCount += 1;
      }

      return { patchedCount, skippedSequences };
    }),
);

export default GroupImpl.make(schema, encryptionKeysSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      getActiveTenantKeyInternal,
      getTenantKeyByEpochInternal,
      listTenantKeysInternal,
      listKeysNeedingRekeyInternal,
      upsertTenantKeyInternal,
      rotateTenantKeyInternal,
      rekeyWrappedDekInternal,
      getTeamCmkConfigInternal,
      getCmkConfigByIdInternal,
      upsertCmkConfigInternal,
      updateCmkConfigStatusInternal,
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      listAccountsForBackfillInternal,
      listConversationsPageForBackfillInternal,
      listTurnsPageForBackfillInternal,
      listTurnEventsPageForBackfillInternal,
      patchConversationBackfillInternal,
      patchTurnsBackfillBatchInternal,
      patchTurnEventsBackfillBatchInternal,
    ),
  ),
  GroupImpl.finalize,
);
