import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import type memoryFactsTable from "./_generated/tables/memoryFacts";
import memorySpec, {
  InvalidMemoryInputError,
  MemoryFactNotFoundError,
  MemoryIntegrityError,
  MemorySecretDetectedError,
} from "./memory.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  deriveMemorySourceRef,
  groupMemoryConflicts,
  isFactActiveAt,
  makeMemoryFactId,
  MEMORY_GENESIS_DIGEST,
  rankMemoryFacts,
  resolveMemoryOwnerKey,
  scanMemoryWriteForSecrets,
  validateMemoryKey,
  validateMemoryText,
  validateMemoryValidityWindow,
  verifyMemoryEventChain,
  type MemoryReviseReason,
  type MemoryScope,
  type MemoryScopeTarget,
  type MemorySourceKind,
} from "./shared/memory";

type MemoryFactDoc = typeof memoryFactsTable.Doc.Type;

const resolveNowMs = (nowMs?: number | undefined): number =>
  nowMs !== undefined && Number.isFinite(nowMs) && nowMs >= 0
    ? Math.floor(nowMs)
    : Date.now();

const loadAndVerifyChainForWrite = (
  accountId: string,
  scope: MemoryScope,
  ownerKey: string,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const events = yield* reader
      .table("memoryEvents")
      .index("by_account_scope_owner_seq", (q) =>
        q
          .eq("accountId", accountId)
          .eq("scope", scope)
          .eq("ownerKey", ownerKey),
      )
      .collect()
      .pipe(Effect.orDie);

    const check = verifyMemoryEventChain(scope, ownerKey, events);
    if (!check.ok) {
      return yield* MemoryIntegrityError.make({
        status: check.status,
        index: check.index,
        reason:
          check.reason ??
          `Memory ledger integrity verification failed (${check.status} at index ${check.index}).`,
      });
    }
    return events;
  });

const rememberFactForAccount = (params: {
  readonly accountId: string;
  readonly scope: MemoryScope;
  readonly ownerKey?: string | undefined;
  readonly key: string;
  readonly text: string;
  readonly sourceKind?: MemorySourceKind | undefined;
  readonly sourceRef?: string | undefined;
  readonly sourceConversationId?: string | undefined;
  readonly sourceTurnId?: string | undefined;
  readonly citationRef?: string | undefined;
  readonly validFromMs?: number | undefined;
  readonly validUntilMs?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const keyRes = validateMemoryKey(params.scope, params.key);
    if (!keyRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_key",
        reason: keyRes.reason,
      });
    }
    const ownerRes = resolveMemoryOwnerKey(
      params.accountId,
      params.scope,
      params.ownerKey,
    );
    if (!ownerRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_owner_key",
        reason: ownerRes.reason,
      });
    }
    const textRes = validateMemoryText(params.text);
    if (!textRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_text",
        reason: textRes.reason,
      });
    }

    const nowMs = resolveNowMs(params.nowMs);
    const windowRes = validateMemoryValidityWindow({
      validFromMs: params.validFromMs,
      validUntilMs: params.validUntilMs,
      ttlMs: params.ttlMs,
      nowMs,
    });
    if (!windowRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_window",
        reason: windowRes.reason,
      });
    }

    const sourceKind: MemorySourceKind = params.sourceKind ?? "event";
    const sourceRes = deriveMemorySourceRef({
      sourceKind,
      sourceRef: params.sourceRef,
      sourceConversationId: params.sourceConversationId,
      sourceTurnId: params.sourceTurnId,
      citationRef: params.citationRef,
    });
    if (!sourceRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_source",
        reason: sourceRes.reason,
      });
    }

    // Fail-closed secret scan BEFORE any read/write mutation
    const secretCheck = scanMemoryWriteForSecrets({
      key: keyRes.key,
      text: textRes.text,
      sourceRef: sourceRes.sourceRef,
      citationRef: params.citationRef,
    });
    if (!secretCheck.ok) {
      return yield* MemorySecretDetectedError.make({
        rule: secretCheck.rule,
        field: secretCheck.field,
        reason: secretCheck.reason,
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const { key } = keyRes;
    const { ownerKey } = ownerRes;
    const { text } = textRes;
    const { validFromMs, validUntilMs } = windowRes;
    const { sourceRef } = sourceRes;

    const existingEvents = yield* loadAndVerifyChainForWrite(
      params.accountId,
      params.scope,
      ownerKey,
    );

    const existingFacts = yield* reader
      .table("memoryFacts")
      .index("by_account_scope_owner_key", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey)
          .eq("key", key),
      )
      .collect()
      .pipe(Effect.orDie);

    let maxVersion = 0;
    const liveFacts: Array<MemoryFactDoc> = [];
    for (const fact of existingFacts) {
      if (fact.version > maxVersion) maxVersion = fact.version;
      if (fact.state === "current" || fact.state === "conflict") {
        if (fact.text === text) {
          return yield* InvalidMemoryInputError.make({
            code: "same",
            reason:
              "An identical live memory fact already exists for this key.",
          });
        }
        liveFacts.push(fact);
      }
    }

    const sequence = existingEvents.length;
    const previousDigest =
      sequence > 0
        ? existingEvents[sequence - 1]!.digest
        : MEMORY_GENESIS_DIGEST;
    const contentDigest = computeMemoryContentDigest({ key, text, sourceRef });
    const digest = computeMemoryEventDigest({
      accountId: params.accountId,
      sequence,
      op: "remember",
      scope: params.scope,
      ownerKey,
      key,
      reason: "none",
      sourceKind,
      sourceRef,
      validFromMs,
      validUntilMs,
      contentDigest,
      previousDigest,
      createdMs: nowMs,
    });

    const eventId = yield* writer
      .table("memoryEvents")
      .insert({
        accountId: params.accountId,
        sequence,
        op: "remember",
        scope: params.scope,
        ownerKey,
        key,
        text,
        redacted: false,
        reason: "none",
        sourceKind,
        sourceRef,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.sourceTurnId !== undefined &&
        params.sourceTurnId.trim().length > 0
          ? { sourceTurnId: params.sourceTurnId.trim() }
          : {}),
        ...(params.citationRef !== undefined &&
        params.citationRef.trim().length > 0
          ? { citationRef: params.citationRef.trim() }
          : {}),
        validFromMs,
        validUntilMs,
        contentDigest,
        previousDigest,
        digest,
        createdMs: nowMs,
      })
      .pipe(Effect.orDie);

    const isConflict = liveFacts.length > 0;
    const conflictingFactIds: Array<string> = [];
    if (isConflict) {
      for (const live of liveFacts) {
        if (live.state !== "conflict") {
          yield* writer
            .table("memoryFacts")
            .patch(live._id, {
              state: "conflict",
              updatedMs: nowMs,
            })
            .pipe(Effect.orDie);
        }
        conflictingFactIds.push(live.factId);
      }
    }

    const version = maxVersion + 1;
    const factId = makeMemoryFactId({
      accountId: params.accountId,
      scope: params.scope,
      ownerKey,
      key,
      version,
      eventSeq: sequence,
    });

    const factDocId = yield* writer
      .table("memoryFacts")
      .insert({
        factId,
        accountId: params.accountId,
        scope: params.scope,
        ownerKey,
        key,
        version,
        text,
        state: isConflict ? "conflict" : "current",
        reason: "none",
        eventSeq: sequence,
        sourceKind,
        sourceRef,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.sourceTurnId !== undefined &&
        params.sourceTurnId.trim().length > 0
          ? { sourceTurnId: params.sourceTurnId.trim() }
          : {}),
        ...(params.citationRef !== undefined &&
        params.citationRef.trim().length > 0
          ? { citationRef: params.citationRef.trim() }
          : {}),
        validFromMs,
        validUntilMs,
        createdMs: nowMs,
        updatedMs: nowMs,
      })
      .pipe(Effect.orDie);

    if (isConflict) {
      conflictingFactIds.push(factId);
    }

    const [eventDoc, factDoc] = yield* Effect.all([
      reader.table("memoryEvents").get(eventId).pipe(Effect.orDie),
      reader.table("memoryFacts").get(factDocId).pipe(Effect.orDie),
    ]);

    return {
      ok: true as const,
      op: "remember" as const,
      fact: factDoc,
      event: eventDoc,
      conflict: isConflict,
      conflictingFactIds,
      supersededFactIds: [],
      digestPrefix: digest.slice(0, 12),
    };
  });

const reviseFactForAccount = (params: {
  readonly accountId: string;
  readonly scope: MemoryScope;
  readonly ownerKey?: string | undefined;
  readonly key: string;
  readonly text: string;
  readonly reason: MemoryReviseReason;
  readonly sourceKind?: MemorySourceKind | undefined;
  readonly sourceRef?: string | undefined;
  readonly sourceConversationId?: string | undefined;
  readonly sourceTurnId?: string | undefined;
  readonly citationRef?: string | undefined;
  readonly validFromMs?: number | undefined;
  readonly validUntilMs?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const keyRes = validateMemoryKey(params.scope, params.key);
    if (!keyRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_key",
        reason: keyRes.reason,
      });
    }
    const ownerRes = resolveMemoryOwnerKey(
      params.accountId,
      params.scope,
      params.ownerKey,
    );
    if (!ownerRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_owner_key",
        reason: ownerRes.reason,
      });
    }
    const textRes = validateMemoryText(params.text);
    if (!textRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_text",
        reason: textRes.reason,
      });
    }

    const nowMs = resolveNowMs(params.nowMs);
    const windowRes = validateMemoryValidityWindow({
      validFromMs: params.validFromMs,
      validUntilMs: params.validUntilMs,
      ttlMs: params.ttlMs,
      nowMs,
    });
    if (!windowRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_window",
        reason: windowRes.reason,
      });
    }

    const sourceKind: MemorySourceKind = params.sourceKind ?? "event";
    const sourceRes = deriveMemorySourceRef({
      sourceKind,
      sourceRef: params.sourceRef,
      sourceConversationId: params.sourceConversationId,
      sourceTurnId: params.sourceTurnId,
      citationRef: params.citationRef,
    });
    if (!sourceRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_source",
        reason: sourceRes.reason,
      });
    }

    // Fail-closed secret scan BEFORE any DB write
    const secretCheck = scanMemoryWriteForSecrets({
      key: keyRes.key,
      text: textRes.text,
      sourceRef: sourceRes.sourceRef,
      citationRef: params.citationRef,
    });
    if (!secretCheck.ok) {
      return yield* MemorySecretDetectedError.make({
        rule: secretCheck.rule,
        field: secretCheck.field,
        reason: secretCheck.reason,
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const { key } = keyRes;
    const { ownerKey } = ownerRes;
    const { text } = textRes;
    const { validFromMs, validUntilMs } = windowRes;
    const { sourceRef } = sourceRes;

    const existingEvents = yield* loadAndVerifyChainForWrite(
      params.accountId,
      params.scope,
      ownerKey,
    );

    const existingFacts = yield* reader
      .table("memoryFacts")
      .index("by_account_scope_owner_key", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey)
          .eq("key", key),
      )
      .collect()
      .pipe(Effect.orDie);

    let maxVersion = 0;
    const liveFacts: Array<MemoryFactDoc> = [];
    for (const fact of existingFacts) {
      if (fact.version > maxVersion) maxVersion = fact.version;
      if (fact.state === "current" || fact.state === "conflict") {
        liveFacts.push(fact);
      }
    }

    if (liveFacts.length === 0) {
      return yield* MemoryFactNotFoundError.make({
        scope: params.scope,
        ownerKey,
        key,
      });
    }

    const hasConflict = liveFacts.some((f) => f.state === "conflict");
    if (hasConflict && params.reason !== "resolve") {
      return yield* InvalidMemoryInputError.make({
        code: "conflict_requires_resolve",
        reason:
          'Conflicting facts for this key must be settled using revise with reason "resolve".',
      });
    }
    if (!hasConflict && liveFacts.some((f) => f.state === "current" && f.text === text)) {
      return yield* InvalidMemoryInputError.make({
        code: "same",
        reason: "Revised text matches the current live memory fact.",
      });
    }

    const sequence = existingEvents.length;
    const previousDigest =
      sequence > 0
        ? existingEvents[sequence - 1]!.digest
        : MEMORY_GENESIS_DIGEST;
    const contentDigest = computeMemoryContentDigest({ key, text, sourceRef });
    const digest = computeMemoryEventDigest({
      accountId: params.accountId,
      sequence,
      op: "revise",
      scope: params.scope,
      ownerKey,
      key,
      reason: params.reason,
      sourceKind,
      sourceRef,
      validFromMs,
      validUntilMs,
      contentDigest,
      previousDigest,
      createdMs: nowMs,
    });

    const eventId = yield* writer
      .table("memoryEvents")
      .insert({
        accountId: params.accountId,
        sequence,
        op: "revise",
        scope: params.scope,
        ownerKey,
        key,
        text,
        redacted: false,
        reason: params.reason,
        sourceKind,
        sourceRef,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.sourceTurnId !== undefined &&
        params.sourceTurnId.trim().length > 0
          ? { sourceTurnId: params.sourceTurnId.trim() }
          : {}),
        ...(params.citationRef !== undefined &&
        params.citationRef.trim().length > 0
          ? { citationRef: params.citationRef.trim() }
          : {}),
        validFromMs,
        validUntilMs,
        contentDigest,
        previousDigest,
        digest,
        createdMs: nowMs,
      })
      .pipe(Effect.orDie);

    const supersededFactIds: Array<string> = [];
    for (const live of liveFacts) {
      yield* writer
        .table("memoryFacts")
        .patch(live._id, {
          state: "superseded",
          supersededBySeq: sequence,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
      supersededFactIds.push(live.factId);
    }

    const version = maxVersion + 1;
    const factId = makeMemoryFactId({
      accountId: params.accountId,
      scope: params.scope,
      ownerKey,
      key,
      version,
      eventSeq: sequence,
    });

    const factDocId = yield* writer
      .table("memoryFacts")
      .insert({
        factId,
        accountId: params.accountId,
        scope: params.scope,
        ownerKey,
        key,
        version,
        text,
        state: "current",
        reason: params.reason,
        eventSeq: sequence,
        sourceKind,
        sourceRef,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.sourceTurnId !== undefined &&
        params.sourceTurnId.trim().length > 0
          ? { sourceTurnId: params.sourceTurnId.trim() }
          : {}),
        ...(params.citationRef !== undefined &&
        params.citationRef.trim().length > 0
          ? { citationRef: params.citationRef.trim() }
          : {}),
        validFromMs,
        validUntilMs,
        createdMs: nowMs,
        updatedMs: nowMs,
      })
      .pipe(Effect.orDie);

    const [eventDoc, factDoc] = yield* Effect.all([
      reader.table("memoryEvents").get(eventId).pipe(Effect.orDie),
      reader.table("memoryFacts").get(factDocId).pipe(Effect.orDie),
    ]);

    return {
      ok: true as const,
      op: "revise" as const,
      fact: factDoc,
      event: eventDoc,
      conflict: false,
      conflictingFactIds: [],
      supersededFactIds,
      digestPrefix: digest.slice(0, 12),
    };
  });

const forgetFactForAccount = (params: {
  readonly accountId: string;
  readonly scope: MemoryScope;
  readonly ownerKey?: string | undefined;
  readonly key: string;
  readonly sourceRef?: string | undefined;
  readonly sourceConversationId?: string | undefined;
  readonly sourceTurnId?: string | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const keyRes = validateMemoryKey(params.scope, params.key);
    if (!keyRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_key",
        reason: keyRes.reason,
      });
    }
    const ownerRes = resolveMemoryOwnerKey(
      params.accountId,
      params.scope,
      params.ownerKey,
    );
    if (!ownerRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_owner_key",
        reason: ownerRes.reason,
      });
    }

    const sourceRes = deriveMemorySourceRef({
      sourceKind: "event",
      sourceRef: params.sourceRef,
      sourceConversationId: params.sourceConversationId,
      sourceTurnId: params.sourceTurnId,
    });
    if (!sourceRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_source",
        reason: sourceRes.reason,
      });
    }

    const secretCheck = scanMemoryWriteForSecrets({
      sourceRef: sourceRes.sourceRef,
    });
    if (!secretCheck.ok) {
      return yield* MemorySecretDetectedError.make({
        rule: secretCheck.rule,
        field: secretCheck.field,
        reason: secretCheck.reason,
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const { key } = keyRes;
    const { ownerKey } = ownerRes;
    const { sourceRef } = sourceRes;
    const nowMs = resolveNowMs(params.nowMs);

    const existingEvents = yield* loadAndVerifyChainForWrite(
      params.accountId,
      params.scope,
      ownerKey,
    );

    const existingFacts = yield* reader
      .table("memoryFacts")
      .index("by_account_scope_owner_key", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey)
          .eq("key", key),
      )
      .collect()
      .pipe(Effect.orDie);

    const hasLive = existingFacts.some(
      (f) => f.state === "current" || f.state === "conflict",
    );
    if (!hasLive) {
      return yield* MemoryFactNotFoundError.make({
        scope: params.scope,
        ownerKey,
        key,
      });
    }

    const sequence = existingEvents.length;
    const previousDigest =
      sequence > 0
        ? existingEvents[sequence - 1]!.digest
        : MEMORY_GENESIS_DIGEST;
    const validFromMs = 0;
    const validUntilMs = 1;
    const contentDigest = computeMemoryContentDigest({
      key,
      text: "",
      sourceRef,
    });
    const digest = computeMemoryEventDigest({
      accountId: params.accountId,
      sequence,
      op: "forget",
      scope: params.scope,
      ownerKey,
      key,
      reason: "none",
      sourceKind: "event",
      sourceRef,
      validFromMs,
      validUntilMs,
      contentDigest,
      previousDigest,
      createdMs: nowMs,
    });

    const eventId = yield* writer
      .table("memoryEvents")
      .insert({
        accountId: params.accountId,
        sequence,
        op: "forget",
        scope: params.scope,
        ownerKey,
        key,
        text: "",
        redacted: false,
        reason: "none",
        sourceKind: "event",
        sourceRef,
        ...(params.sourceConversationId !== undefined &&
        params.sourceConversationId.trim().length > 0
          ? { sourceConversationId: params.sourceConversationId.trim() }
          : {}),
        ...(params.sourceTurnId !== undefined &&
        params.sourceTurnId.trim().length > 0
          ? { sourceTurnId: params.sourceTurnId.trim() }
          : {}),
        validFromMs,
        validUntilMs,
        contentDigest,
        previousDigest,
        digest,
        createdMs: nowMs,
      })
      .pipe(Effect.orDie);

    // Cryptographic redaction of every prior write event for (accountId, scope, ownerKey, key)
    let redactedEventCount = 0;
    for (const prev of existingEvents) {
      if (prev.op !== "forget" && prev.key === key) {
        if (!prev.redacted || prev.text !== "") {
          yield* writer
            .table("memoryEvents")
            .patch(prev._id, {
              text: "",
              redacted: true,
            })
            .pipe(Effect.orDie);
        }
        redactedEventCount += 1;
      }
    }

    // Cryptographic redaction of every materialized version of this key
    for (const fact of existingFacts) {
      const wasLive = fact.state === "current" || fact.state === "conflict";
      yield* writer
        .table("memoryFacts")
        .patch(fact._id, {
          text: "",
          state: "forgotten",
          ...(wasLive ? { supersededBySeq: sequence } : {}),
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
    }

    // Post-forget chain verification (guarantees zero exposed forgotten text & intact hash chain)
    const updatedEvents = yield* reader
      .table("memoryEvents")
      .index("by_account_scope_owner_seq", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey),
      )
      .collect()
      .pipe(Effect.orDie);

    const postCheck = verifyMemoryEventChain(
      params.scope,
      ownerKey,
      updatedEvents,
    );
    if (!postCheck.ok) {
      return yield* MemoryIntegrityError.make({
        status: postCheck.status,
        index: postCheck.index,
        reason:
          postCheck.reason ??
          "Post-forget memory chain verification failed.",
      });
    }

    const eventDoc = yield* reader
      .table("memoryEvents")
      .get(eventId)
      .pipe(Effect.orDie);

    return {
      ok: true as const,
      op: "forget" as const,
      scope: params.scope,
      ownerKey,
      key,
      event: eventDoc,
      redactedEventCount,
      forgottenFactCount: existingFacts.length,
      chainVerified: true,
      digestPrefix: digest.slice(0, 12),
    };
  });

const searchFactsForAccount = (params: {
  readonly accountId: string;
  readonly scope?: MemoryScope | undefined;
  readonly ownerKey?: string | undefined;
  readonly scopes?: ReadonlyArray<MemoryScopeTarget> | undefined;
  readonly query?: string | undefined;
  readonly nowMs?: number | undefined;
  readonly limit?: number | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const nowMs = resolveNowMs(params.nowMs);

    const targets: Array<MemoryScopeTarget> = [];
    if (params.scopes !== undefined && params.scopes.length > 0) {
      for (const s of params.scopes) {
        const cleanOwner = s.ownerKey.trim();
        if (cleanOwner.length > 0) {
          targets.push({ scope: s.scope, ownerKey: cleanOwner });
        }
      }
    } else if (params.scope !== undefined) {
      const cleanOwner = (params.ownerKey ?? "").trim();
      const resolvedOwner =
        cleanOwner.length > 0
          ? cleanOwner
          : params.scope === "user"
            ? params.accountId
            : "";
      if (resolvedOwner.length > 0) {
        targets.push({ scope: params.scope, ownerKey: resolvedOwner });
      }
    }

    const candidatesById = new Map<string, MemoryFactDoc>();

    if (targets.length > 0) {
      const seenTarget = new Set<string>();
      for (const target of targets) {
        const targetKey = `${target.scope}\0${target.ownerKey}`;
        if (seenTarget.has(targetKey)) continue;
        seenTarget.add(targetKey);

        const [currentDocs, conflictDocs] = yield* Effect.all([
          reader
            .table("memoryFacts")
            .index("by_account_scope_owner_state", (q) =>
              q
                .eq("accountId", params.accountId)
                .eq("scope", target.scope)
                .eq("ownerKey", target.ownerKey)
                .eq("state", "current"),
            )
            .collect()
            .pipe(Effect.orDie),
          reader
            .table("memoryFacts")
            .index("by_account_scope_owner_state", (q) =>
              q
                .eq("accountId", params.accountId)
                .eq("scope", target.scope)
                .eq("ownerKey", target.ownerKey)
                .eq("state", "conflict"),
            )
            .collect()
            .pipe(Effect.orDie),
        ]);

        for (const doc of currentDocs) {
          candidatesById.set(doc.factId, doc);
        }
        for (const doc of conflictDocs) {
          candidatesById.set(doc.factId, doc);
        }
      }
    } else {
      const allDocs = yield* reader
        .table("memoryFacts")
        .index("by_account_updated", (q) => q.eq("accountId", params.accountId), "desc")
        .collect()
        .pipe(Effect.orDie);

      const cleanOwnerFilter = (params.ownerKey ?? "").trim();
      for (const doc of allDocs) {
        if (doc.state !== "current" && doc.state !== "conflict") continue;
        if (params.scope !== undefined && doc.scope !== params.scope) continue;
        if (cleanOwnerFilter.length > 0 && doc.ownerKey !== cleanOwnerFilter) {
          continue;
        }
        candidatesById.set(doc.factId, doc);
      }
    }

    const candidates = Array.from(candidatesById.values());
    const activeFacts = candidates.filter((f) => isFactActiveAt(f, nowMs));
    const { conflicts, conflictKeys } = groupMemoryConflicts(candidates);
    const ranked = rankMemoryFacts(activeFacts, params.query, params.limit);

    return {
      facts: ranked.map((r) => ({ fact: r.fact, score: r.score })),
      conflicts: [...conflicts],
      conflictKeys: [...conflictKeys],
      totalActive: activeFacts.length,
    };
  });

const verifyMemoryChainForAccount = (params: {
  readonly accountId: string;
  readonly scope: MemoryScope;
  readonly ownerKey?: string | undefined;
}) =>
  Effect.gen(function* () {
    const ownerRes = resolveMemoryOwnerKey(
      params.accountId,
      params.scope,
      params.ownerKey,
    );
    if (!ownerRes.ok) {
      return yield* InvalidMemoryInputError.make({
        code: "invalid_owner_key",
        reason: ownerRes.reason,
      });
    }
    const { ownerKey } = ownerRes;
    const reader = yield* DatabaseReader;

    const events = yield* reader
      .table("memoryEvents")
      .index("by_account_scope_owner_seq", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey),
      )
      .collect()
      .pipe(Effect.orDie);

    const chainCheck = verifyMemoryEventChain(params.scope, ownerKey, events);
    if (!chainCheck.ok) {
      return chainCheck;
    }

    // Also verify no materialized forgotten fact row retained readable text
    const forgottenFacts = yield* reader
      .table("memoryFacts")
      .index("by_account_scope_owner_state", (q) =>
        q
          .eq("accountId", params.accountId)
          .eq("scope", params.scope)
          .eq("ownerKey", ownerKey)
          .eq("state", "forgotten"),
      )
      .collect()
      .pipe(Effect.orDie);

    for (const fact of forgottenFacts) {
      if (fact.text !== "") {
        return {
          ok: false,
          status: "exposed" as const,
          index: fact.eventSeq,
          checkedCount: events.length,
          redactedCount: chainCheck.redactedCount,
          headDigest: chainCheck.headDigest,
          scope: params.scope,
          ownerKey,
          reason: `Forgotten memory fact "${fact.key}" (v${fact.version}) still contains readable text.`,
        };
      }
    }

    return chainCheck;
  });

// ---- Public Function Implementations ----

const rememberFact = FunctionImpl.make(
  schema,
  memorySpec,
  "rememberFact",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* rememberFactForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const reviseFact = FunctionImpl.make(schema, memorySpec, "reviseFact", (args) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* reviseFactForAccount({
      accountId: account.accountId,
      ...args,
    });
  }),
);

const forgetFact = FunctionImpl.make(schema, memorySpec, "forgetFact", (args) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* forgetFactForAccount({
      accountId: account.accountId,
      ...args,
    });
  }),
);

const searchFacts = FunctionImpl.make(
  schema,
  memorySpec,
  "searchFacts",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* searchFactsForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const verifyMemoryChain = FunctionImpl.make(
  schema,
  memorySpec,
  "verifyMemoryChain",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* verifyMemoryChainForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

// ---- Internal Function Implementations ----

const rememberFactInternal = FunctionImpl.make(
  schema,
  memorySpec,
  "rememberFactInternal",
  (args) => rememberFactForAccount(args),
);

const reviseFactInternal = FunctionImpl.make(
  schema,
  memorySpec,
  "reviseFactInternal",
  (args) => reviseFactForAccount(args),
);

const forgetFactInternal = FunctionImpl.make(
  schema,
  memorySpec,
  "forgetFactInternal",
  (args) => forgetFactForAccount(args),
);

const searchFactsInternal = FunctionImpl.make(
  schema,
  memorySpec,
  "searchFactsInternal",
  (args) => searchFactsForAccount(args),
);

const verifyMemoryChainInternal = FunctionImpl.make(
  schema,
  memorySpec,
  "verifyMemoryChainInternal",
  (args) => verifyMemoryChainForAccount(args),
);

export default GroupImpl.make(schema, memorySpec).pipe(
  Layer.provide(rememberFact),
  Layer.provide(reviseFact),
  Layer.provide(forgetFact),
  Layer.provide(searchFacts),
  Layer.provide(verifyMemoryChain),
  Layer.provide(rememberFactInternal),
  Layer.provide(reviseFactInternal),
  Layer.provide(forgetFactInternal),
  Layer.provide(searchFactsInternal),
  Layer.provide(verifyMemoryChainInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
