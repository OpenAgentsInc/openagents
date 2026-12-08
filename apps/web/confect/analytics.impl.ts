import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import analyticsSpec, {
  type ExportedTurnStatus,
  type ExportedTurnSummary,
} from "./analytics.spec";
import {
  DESKTOP_STDOUT_INLINE_CAP_BYTES,
  INLINE_PAYLOAD_CAP_BYTES,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  utf8ByteLength,
} from "./shared/schemas";

const DEFAULT_EXPORT_LIMIT = 200;
const MAX_EXPORT_LIMIT = 500;

const clampExportLimit = (limit: number | undefined): number => {
  if (limit === undefined || !Number.isFinite(limit) || limit < 1) {
    return DEFAULT_EXPORT_LIMIT;
  }
  return Math.min(Math.floor(limit), MAX_EXPORT_LIMIT);
};

const terminalTurnStatus = (state: number): ExportedTurnStatus | null => {
  if (state === TURN_STATE_COMPLETED) return "completed";
  if (state === TURN_STATE_FAILED) return "failed";
  if (state === TURN_STATE_CANCELLED) return "cancelled";
  return null;
};

const isSeededTestAccountId = (accountId: string | undefined): boolean =>
  typeof accountId === "string" &&
  (accountId === "npub_277f24739bc9acea" || accountId.startsWith("acct_ui_shots_"));

const clampUtf8 = (
  value: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } => {
  if (utf8ByteLength(value) <= maxBytes) {
    return { text: value, truncated: false };
  }
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (utf8ByteLength(value.slice(0, mid)) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { text: value.slice(0, lo), truncated: true };
};

const exportCompletedTurnsInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "exportCompletedTurnsInternal",
  ({ limit, sinceMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = clampExportLimit(limit);
      const cursorMs = Number.isFinite(sinceMs) ? sinceMs : 0;
      const scanBudget = Math.min(maxRows * 4 + 1, 2001);

      const candidates = yield* reader
        .table("turns")
        .index("by_updatedMs", (q) => q.gt("updatedMs", cursorMs), "asc")
        .take(scanBudget)
        .pipe(Effect.orDie);

      const terminalDocs: Array<{
        readonly doc: (typeof candidates)[number];
        readonly status: ExportedTurnStatus;
      }> = [];

      for (const doc of candidates) {
        if (isSeededTestAccountId(doc.accountId)) continue;
        const status = terminalTurnStatus(doc.state);
        if (status !== null) {
          terminalDocs.push({ doc, status });
        }
      }

      const hasMore =
        terminalDocs.length > maxRows || candidates.length >= scanBudget;
      const page = terminalDocs.slice(0, maxRows);
      const titleCache = new Map<string, string>();
      const turns: Array<ExportedTurnSummary> = [];

      for (const { doc, status } of page) {
        const convKey = `${doc.accountId}\0${doc.conversationId}`;
        let conversationTitle = titleCache.get(convKey);
        if (conversationTitle === undefined) {
          const conv = yield* reader
            .table("conversations")
            .index("by_account_externalId", (q) =>
              q
                .eq("accountId", doc.accountId)
                .eq("externalId", doc.conversationId),
            )
            .first()
            .pipe(Effect.orDie);
          conversationTitle = Option.isSome(conv) ? conv.value.title : "";
          titleCache.set(convKey, conversationTitle);
        }

        const events = yield* reader
          .table("turnEvents")
          .index(
            "by_turn_seq",
            (q) =>
              q.eq("accountId", doc.accountId).eq("turnId", doc.turnId),
            "asc",
          )
          .collect()
          .pipe(Effect.orDie);

        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let cacheWriteTokens = 0;
        let reasoningTokens = 0;
        let ttftMs: number | null = null;
        let totalDecodeMs = 0;
        let hasDecodeMs = false;
        let toolCallEvents = 0;
        let toolResultEvents = 0;

        for (const ev of events) {
          if (ev.kind === "tool_call") {
            toolCallEvents += 1;
          } else if (ev.kind === "tool_result") {
            toolResultEvents += 1;
          }
          if (ev.usage !== null) {
            inputTokens += ev.usage.input;
            outputTokens += ev.usage.output;
            cacheReadTokens += ev.usage.cacheRead;
            cacheWriteTokens += ev.usage.cacheWrite;
            reasoningTokens += ev.usage.reasoning;
            if (
              ttftMs === null &&
              ev.usage.ttftMs !== undefined &&
              Number.isFinite(ev.usage.ttftMs) &&
              ev.usage.ttftMs > 0
            ) {
              ttftMs = ev.usage.ttftMs;
            }
            if (
              ev.usage.decodeMs !== undefined &&
              Number.isFinite(ev.usage.decodeMs) &&
              ev.usage.decodeMs > 0
            ) {
              totalDecodeMs += ev.usage.decodeMs;
              hasDecodeMs = true;
            }
          }
        }

        const toolCallCount =
          toolCallEvents > 0 ? toolCallEvents : toolResultEvents;
        const decodeMs = hasDecodeMs ? totalDecodeMs : null;
        const toksPerSec =
          decodeMs !== null && decodeMs > 0 && outputTokens > 0
            ? Math.round((outputTokens / decodeMs) * 10_000) / 10
            : null;
        const durationMs = Math.max(0, doc.updatedMs - doc.createdMs);

        turns.push({
          turnId: doc.turnId,
          accountId: doc.accountId,
          conversationId: doc.conversationId,
          conversationTitle,
          ordinal: doc.ordinal,
          status,
          model: doc.model,
          compute: doc.compute,
          costMsat: doc.costMsat,
          workspace: doc.workspace,
          stopReason: doc.stopReason,
          error: doc.error,
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          ttftMs,
          decodeMs,
          toksPerSec,
          eventCount: events.length,
          toolCallCount,
          createdMs: doc.createdMs,
          updatedMs: doc.updatedMs,
          durationMs,
        });
      }

      const nextSinceMs =
        turns.length > 0 ? turns[turns.length - 1]!.updatedMs : cursorMs;

      return {
        turns,
        nextSinceMs,
        hasMore,
      };
    }),
);

const exportDesktopAuditInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "exportDesktopAuditInternal",
  ({ limit, sinceMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = clampExportLimit(limit);
      const cursorMs = Number.isFinite(sinceMs) ? sinceMs : 0;

      const docs = yield* reader
        .table("desktopAudit")
        .index("by_createdMs", (q) => q.gt("createdMs", cursorMs), "asc")
        .take(maxRows + 1)
        .pipe(Effect.orDie);

      const filteredDocs = docs.filter((doc) => !isSeededTestAccountId(doc.accountId));
      const hasMore = filteredDocs.length > maxRows;
      const page = hasMore ? filteredDocs.slice(0, maxRows) : filteredDocs;

      const rows = page.map((doc) => ({
        id: String(doc._id),
        accountId: doc.accountId,
        hostId: doc.hostId,
        grantId: doc.grantId,
        execId: doc.execId,
        action: doc.action,
        command: doc.command,
        cwd: doc.cwd,
        outcome: doc.outcome,
        refusalCode: doc.refusalCode,
        exitCode: doc.exitCode,
        durationMs: doc.durationMs,
        createdMs: doc.createdMs,
      }));

      const nextSinceMs =
        rows.length > 0 ? rows[rows.length - 1]!.createdMs : cursorMs;

      return {
        rows,
        nextSinceMs,
        hasMore,
      };
    }),
);

const tableCountsInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "tableCountsInternal",
  () =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;

      const [
        conversations,
        turns,
        turnEvents,
        environments,
        desktopHosts,
        desktopGrants,
        desktopExecs,
        desktopAudit,
        accountBalances,
        referralStats,
      ] = yield* Effect.all([
        reader
          .table("conversations")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("turns")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("turnEvents")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("environments")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("desktopHosts")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("desktopGrants")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("desktopExecs")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("desktopAudit")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("accountBalances")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
        reader
          .table("referralStats")
          .index("by_creation_time")
          .collect()
          .pipe(Effect.map((r) => r.length), Effect.orDie),
      ]);

      return {
        conversations,
        turns,
        turnEvents,
        environments,
        desktopHosts,
        desktopGrants,
        desktopExecs,
        desktopAudit,
        accountBalances,
        referralStats,
      };
    }),
);

// ---- Idempotent Historical Backfill Mutations ----

const backfillConversationInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillConversationInternal",
  ({
    accountId,
    archived,
    createdMs,
    externalId,
    lastEventSeq,
    pinned,
    projectId,
    revision,
    sourceDevice,
    title,
    updatedMs,
    workspace,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("conversations")
        .index("by_account_externalId", (q) =>
          q.eq("accountId", accountId).eq("externalId", externalId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        if (lastEventSeq > existing.value.lastEventSeq) {
          yield* writer
            .table("conversations")
            .patch(existing.value._id, { lastEventSeq })
            .pipe(Effect.orDie);
        }
        return { inserted: false };
      }

      yield* writer
        .table("conversations")
        .insert({
          accountId,
          externalId,
          ...(projectId !== undefined ? { projectId } : {}),
          title,
          pinned,
          archived,
          revision: Math.max(1, Math.floor(revision)),
          sourceDevice,
          workspace,
          lastEventSeq: Math.max(0, Math.floor(lastEventSeq)),
          createdMs,
          updatedMs,
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillTurnEventInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillTurnEventInternal",
  ({
    accountId,
    approvalStatus,
    compute,
    conversationId,
    costMsat,
    createdMs,
    diff,
    failed,
    kind,
    model,
    options,
    question,
    sequence,
    sourceDevice,
    stopReason,
    text,
    ticket,
    toolArgs,
    toolId,
    toolName,
    turnId,
    usage,
    workspace,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("turnEvents")
        .index("by_conv_seq", (q) =>
          q
            .eq("accountId", accountId)
            .eq("conversationId", conversationId)
            .eq("sequence", sequence),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      const clampedText = clampUtf8(text, INLINE_PAYLOAD_CAP_BYTES).text;
      const remainingCap = Math.max(
        0,
        INLINE_PAYLOAD_CAP_BYTES - utf8ByteLength(clampedText),
      );
      const clampedDiff = clampUtf8(diff, remainingCap).text;
      const safeCostMsat =
        compute === "local" ? 0 : Math.max(0, Math.floor(costMsat));

      yield* writer
        .table("turnEvents")
        .insert({
          accountId,
          conversationId,
          turnId,
          sequence,
          kind,
          text: clampedText,
          toolId,
          toolName,
          toolArgs,
          diff: clampedDiff,
          failed,
          approvalStatus,
          ...(ticket !== undefined ? { ticket } : {}),
          ...(question !== undefined ? { question } : {}),
          ...(options !== undefined ? { options } : {}),
          compute,
          model,
          costMsat: safeCostMsat,
          sourceDevice,
          workspace,
          usage,
          stopReason,
          createdMs,
        })
        .pipe(Effect.orDie);

      const conv = yield* reader
        .table("conversations")
        .index("by_account_externalId", (q) =>
          q.eq("accountId", accountId).eq("externalId", conversationId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(conv) && sequence > conv.value.lastEventSeq) {
        yield* writer
          .table("conversations")
          .patch(conv.value._id, { lastEventSeq: sequence })
          .pipe(Effect.orDie);
      }

      return { inserted: true };
    }),
);

const backfillTurnInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillTurnInternal",
  ({
    accountId,
    compute,
    conversationId,
    costMsat,
    createdMs,
    digest,
    error,
    model,
    operation,
    ordinal,
    request,
    snapshot,
    state,
    stopReason,
    stopRequested,
    turnId,
    updatedMs,
    workspace,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", accountId).eq("turnId", turnId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      const safeCostMsat =
        compute === "local" ? 0 : Math.max(0, Math.floor(costMsat));

      yield* writer
        .table("turns")
        .insert({
          accountId,
          turnId,
          conversationId,
          ordinal,
          ...(operation !== undefined ? { operation } : {}),
          ...(digest !== undefined ? { digest } : {}),
          state,
          stopRequested,
          request,
          snapshot,
          model,
          compute,
          costMsat: safeCostMsat,
          workspace,
          stopReason,
          error,
          createdMs,
          updatedMs,
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillEnvironmentInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillEnvironmentInternal",
  ({
    accountId,
    description,
    envId,
    image,
    isDefault,
    name,
    repos,
    setupCommand,
    updatedMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      yield* writer
        .table("environments")
        .insert({
          accountId,
          envId,
          name,
          description,
          image,
          repos,
          setupCommand,
          isDefault,
          updatedMs,
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillGitHubConnectionInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillGitHubConnectionInternal",
  ({
    accountId,
    connected,
    expiresAtMs,
    keyVersion,
    login,
    needsReauth,
    scopes,
    tokenEnc,
    updatedMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const [existingStatus, existingToken] = yield* Effect.all([
        reader
          .table("githubStatus")
          .index("by_accountId", (q) => q.eq("accountId", accountId))
          .first()
          .pipe(Effect.orDie),
        reader
          .table("githubTokens")
          .index("by_accountId", (q) => q.eq("accountId", accountId))
          .first()
          .pipe(Effect.orDie),
      ]);

      let inserted = false;

      if (Option.isNone(existingToken)) {
        yield* writer
          .table("githubTokens")
          .insert({
            accountId,
            tokenEnc,
            keyVersion,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
            updatedMs,
          })
          .pipe(Effect.orDie);
        inserted = true;
      }

      if (Option.isNone(existingStatus)) {
        yield* writer
          .table("githubStatus")
          .insert({
            accountId,
            connected,
            ...(login !== undefined ? { login } : {}),
            scopes,
            needsReauth,
            updatedMs,
          })
          .pipe(Effect.orDie);
        inserted = true;
      }

      return { inserted };
    }),
);

const backfillDesktopHostInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillDesktopHostInternal",
  ({
    accountId,
    arch,
    capabilities,
    epoch,
    generation,
    hostId,
    hostname,
    label,
    lastSeenMs,
    platform,
    updatedMs,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      yield* writer
        .table("desktopHosts")
        .insert({
          accountId,
          hostId,
          label,
          hostname,
          platform,
          arch,
          generation,
          epoch,
          workspaceRoots,
          capabilities,
          lastSeenMs,
          updatedMs,
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillDesktopGrantInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillDesktopGrantInternal",
  ({
    accountId,
    epoch,
    expiresMs,
    grantId,
    hostId,
    issuedMs,
    revokedMs,
    rights,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("desktopGrants")
        .index("by_grantId", (q) => q.eq("grantId", grantId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      yield* writer
        .table("desktopGrants")
        .insert({
          accountId,
          hostId,
          grantId,
          epoch,
          rights,
          workspaceRoots,
          issuedMs,
          expiresMs,
          ...(revokedMs !== undefined ? { revokedMs } : {}),
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillDesktopExecInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillDesktopExecInternal",
  ({
    accountId,
    claimedBy,
    claimedMs,
    command,
    completedMs,
    createdMs,
    cwd,
    durationMs,
    epoch,
    error,
    execId,
    exitCode,
    grantId,
    hostId,
    refusalCode,
    signal,
    status,
    stderr,
    stdout,
    timeoutMs,
    truncated,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return { inserted: false };
      }

      const clampedStdout = clampUtf8(stdout, DESKTOP_STDOUT_INLINE_CAP_BYTES);
      const clampedStderr = clampUtf8(stderr, DESKTOP_STDOUT_INLINE_CAP_BYTES);

      yield* writer
        .table("desktopExecs")
        .insert({
          accountId,
          hostId,
          execId,
          grantId,
          epoch,
          status,
          command,
          cwd,
          timeoutMs,
          ...(claimedBy !== undefined ? { claimedBy } : {}),
          ...(claimedMs !== undefined ? { claimedMs } : {}),
          exitCode,
          signal,
          stdout: clampedStdout.text,
          stderr: clampedStderr.text,
          truncated:
            truncated || clampedStdout.truncated || clampedStderr.truncated,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(refusalCode !== undefined ? { refusalCode } : {}),
          ...(error !== undefined ? { error } : {}),
          createdMs,
          ...(completedMs !== undefined ? { completedMs } : {}),
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

const backfillDesktopAuditInternal = FunctionImpl.make(
  schema,
  analyticsSpec,
  "backfillDesktopAuditInternal",
  ({
    accountId,
    action,
    command,
    createdMs,
    cwd,
    durationMs,
    execId,
    exitCode,
    grantId,
    hostId,
    outcome,
    refusalCode,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const sameTimestamp = yield* reader
        .table("desktopAudit")
        .index("by_account_time", (q) =>
          q.eq("accountId", accountId).eq("createdMs", createdMs),
        )
        .collect()
        .pipe(Effect.orDie);

      const duplicate = sameTimestamp.some(
        (doc) =>
          doc.hostId === hostId &&
          doc.grantId === grantId &&
          doc.execId === execId &&
          doc.action === action &&
          doc.command === command &&
          doc.cwd === cwd &&
          doc.outcome === outcome &&
          doc.refusalCode === refusalCode &&
          doc.exitCode === exitCode &&
          doc.durationMs === durationMs,
      );

      if (duplicate) {
        return { inserted: false };
      }

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId,
          execId,
          action,
          command,
          cwd,
          outcome,
          refusalCode,
          exitCode,
          durationMs,
          createdMs,
        })
        .pipe(Effect.orDie);

      return { inserted: true };
    }),
);

export default GroupImpl.make(schema, analyticsSpec).pipe(
  Layer.provide(exportCompletedTurnsInternal),
  Layer.provide(exportDesktopAuditInternal),
  Layer.provide(tableCountsInternal),
  Layer.provide(backfillConversationInternal),
  Layer.provide(backfillTurnEventInternal),
  Layer.provide(backfillTurnInternal),
  Layer.provide(backfillEnvironmentInternal),
  Layer.provide(backfillGitHubConnectionInternal),
  Layer.provide(backfillDesktopHostInternal),
  Layer.provide(backfillDesktopGrantInternal),
  Layer.provide(backfillDesktopExecInternal),
  Layer.provide(backfillDesktopAuditInternal),
  GroupImpl.finalize,
);
