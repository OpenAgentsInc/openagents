import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type { BrowserSessionsDoc } from "./_generated/docs";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import browserSessionsSpec, {
  BrowserSessionForbiddenError,
  type BrowserSessionPublic,
  InvalidBrowserSessionError,
} from "./browserSessions.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import type {
  BrowserHostKind,
  BrowserSessionStatus,
  BrowserStorageMode,
} from "./tables/browserSessions";

const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,127}$/;

const toPublicSession = (doc: BrowserSessionsDoc): BrowserSessionPublic => ({
  sessionId: doc.sessionId,
  accountId: doc.accountId,
  origin: doc.origin,
  label: doc.label,
  status: doc.status,
  storageMode: doc.storageMode,
  hostKind: doc.hostKind,
  grantedOrigins: [...doc.grantedOrigins],
  ...(doc.previewSessionId !== undefined
    ? { previewSessionId: doc.previewSessionId }
    : {}),
  cookieCount: doc.cookieCount,
  lastUsedAtMs: doc.lastUsedAtMs,
  createdAtMs: doc.createdAtMs,
  expiresAtMs: doc.expiresAtMs ?? null,
  updatedAtMs: doc.updatedAtMs,
});

const listForAccount = (
  accountId: string,
): Effect.Effect<Array<BrowserSessionPublic>, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const docs = yield* reader
      .table("browserSessions")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);
    return [...docs]
      .sort((a, b) => b.lastUsedAtMs - a.lastUsedAtMs)
      .map(toPublicSession);
  });

const findForAccount = (
  accountId: string,
  sessionId: string,
): Effect.Effect<BrowserSessionsDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const cleanId = sessionId.trim();
    if (cleanId.length === 0) return null;
    const reader = yield* DatabaseReader;
    const found = yield* reader
      .table("browserSessions")
      .index("by_sessionId", (q) => q.eq("sessionId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(found)) return null;
    return found.value.accountId === accountId ? found.value : null;
  });

interface UpsertEncryptedInput {
  readonly accountId: string;
  readonly sessionId: string;
  readonly origin: string;
  readonly label: string;
  readonly status: BrowserSessionStatus;
  readonly storageMode: BrowserStorageMode;
  readonly hostKind: BrowserHostKind;
  readonly grantedOrigins: ReadonlyArray<string>;
  readonly previewSessionId?: string | undefined;
  readonly cookieCount: number;
  readonly ciphertextEnc?: string | undefined;
  readonly keyVersion?: string | undefined;
  readonly lastUsedAtMs?: number | undefined;
  readonly createdAtMs?: number | undefined;
  readonly expiresAtMs?: number | null | undefined;
  readonly nowMs?: number | undefined;
}

const upsertEncryptedRecord = (
  input: UpsertEncryptedInput,
): Effect.Effect<
  BrowserSessionPublic,
  BrowserSessionForbiddenError | InvalidBrowserSessionError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = input.sessionId.trim();
    if (!SESSION_ID_RE.test(cleanId)) {
      return yield* InvalidBrowserSessionError.make({
        reason: "Invalid browser sessionId.",
      });
    }
    const cleanOrigin = input.origin.trim().toLowerCase();
    if (!cleanOrigin.startsWith("https://")) {
      return yield* InvalidBrowserSessionError.make({
        reason: "Browser session origin must use https://.",
      });
    }
    const cleanLabel = input.label.replace(/[\r\n\0]+/g, " ").trim().slice(0, 120);
    if (cleanLabel.length === 0) {
      return yield* InvalidBrowserSessionError.make({
        reason: "Browser session label must be non-empty.",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = input.nowMs ?? Date.now();
    const cleanGranted = Array.from(
      new Set(
        [cleanOrigin, ...input.grantedOrigins.map((o) => o.trim().toLowerCase())]
          .filter((o) => o.startsWith("https://")),
      ),
    );
    const cleanPreviewId = input.previewSessionId?.trim() || undefined;
    const cookieCount = Math.max(0, Math.floor(input.cookieCount));

    const existing = yield* reader
      .table("browserSessions")
      .index("by_sessionId", (q) => q.eq("sessionId", cleanId))
      .first()
      .pipe(Effect.orDie);

    const isRevoked = input.status === "revoked";
    const resolvedCiphertext =
      isRevoked ? undefined : (input.ciphertextEnc?.trim() || undefined);
    const resolvedKeyVersion =
      isRevoked ? undefined : (input.keyVersion?.trim() || undefined);

    if (Option.isSome(existing)) {
      if (existing.value.accountId !== input.accountId) {
        return yield* BrowserSessionForbiddenError.make({
          reason: "You do not have permission to modify this browser session.",
        });
      }

      const nextExpiresAtMs =
        input.expiresAtMs === null
          ? undefined
          : input.expiresAtMs !== undefined
            ? input.expiresAtMs
            : existing.value.expiresAtMs;

      const nextDoc = {
        sessionId: cleanId,
        accountId: input.accountId,
        origin: cleanOrigin,
        label: cleanLabel,
        status: input.status,
        storageMode: input.storageMode,
        hostKind: input.hostKind,
        grantedOrigins: cleanGranted,
        ...(cleanPreviewId !== undefined
          ? { previewSessionId: cleanPreviewId }
          : existing.value.previewSessionId !== undefined
            ? { previewSessionId: existing.value.previewSessionId }
            : {}),
        cookieCount: isRevoked ? 0 : cookieCount,
        ...(resolvedCiphertext !== undefined
          ? { ciphertextEnc: resolvedCiphertext }
          : {}),
        ...(resolvedKeyVersion !== undefined
          ? { keyVersion: resolvedKeyVersion }
          : {}),
        lastUsedAtMs: input.lastUsedAtMs ?? now,
        createdAtMs: existing.value.createdAtMs,
        ...(nextExpiresAtMs !== undefined
          ? { expiresAtMs: nextExpiresAtMs }
          : {}),
        updatedAtMs: now,
      };

      // Use replace so revoked sessions permanently drop ciphertextEnc/keyVersion from storage.
      yield* writer
        .table("browserSessions")
        .replace(existing.value._id, nextDoc)
        .pipe(Effect.orDie);

      const reloaded = yield* reader
        .table("browserSessions")
        .get(existing.value._id)
        .pipe(Effect.orDie);
      return toPublicSession(reloaded);
    }

    const insertedId = yield* writer
      .table("browserSessions")
      .insert({
        sessionId: cleanId,
        accountId: input.accountId,
        origin: cleanOrigin,
        label: cleanLabel,
        status: input.status,
        storageMode: input.storageMode,
        hostKind: input.hostKind,
        grantedOrigins: cleanGranted,
        ...(cleanPreviewId !== undefined
          ? { previewSessionId: cleanPreviewId }
          : {}),
        cookieCount: isRevoked ? 0 : cookieCount,
        ...(resolvedCiphertext !== undefined
          ? { ciphertextEnc: resolvedCiphertext }
          : {}),
        ...(resolvedKeyVersion !== undefined
          ? { keyVersion: resolvedKeyVersion }
          : {}),
        lastUsedAtMs: input.lastUsedAtMs ?? now,
        createdAtMs: input.createdAtMs ?? now,
        ...(typeof input.expiresAtMs === "number"
          ? { expiresAtMs: input.expiresAtMs }
          : {}),
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);

    const inserted = yield* reader
      .table("browserSessions")
      .get(insertedId)
      .pipe(Effect.orDie);
    return toPublicSession(inserted);
  });

const touchLastUsedRecord = (
  accountId: string,
  sessionId: string,
  nowMs?: number,
): Effect.Effect<
  BrowserSessionPublic | null,
  BrowserSessionForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = sessionId.trim();
    if (cleanId.length === 0) return null;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("browserSessions")
      .index("by_sessionId", (q) => q.eq("sessionId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.accountId !== accountId) {
      return yield* BrowserSessionForbiddenError.make({
        reason: "You do not have permission to touch this browser session.",
      });
    }
    const now = nowMs ?? Date.now();
    yield* writer
      .table("browserSessions")
      .patch(existing.value._id, {
        lastUsedAtMs: now,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);
    const reloaded = yield* reader
      .table("browserSessions")
      .get(existing.value._id)
      .pipe(Effect.orDie);
    return toPublicSession(reloaded);
  });

const revokeRecord = (
  accountId: string,
  sessionId: string,
  nowMs?: number,
): Effect.Effect<
  { readonly revoked: boolean },
  BrowserSessionForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = sessionId.trim();
    if (cleanId.length === 0) return { revoked: false };
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("browserSessions")
      .index("by_sessionId", (q) => q.eq("sessionId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return { revoked: false };
    if (existing.value.accountId !== accountId) {
      return yield* BrowserSessionForbiddenError.make({
        reason: "You do not have permission to revoke this browser session.",
      });
    }

    const now = nowMs ?? Date.now();
    // Permanently wipe ciphertextEnc and keyVersion via replace!
    yield* writer
      .table("browserSessions")
      .replace(existing.value._id, {
        sessionId: existing.value.sessionId,
        accountId: existing.value.accountId,
        origin: existing.value.origin,
        label: existing.value.label,
        status: "revoked",
        storageMode: existing.value.storageMode,
        hostKind: existing.value.hostKind,
        grantedOrigins: [...existing.value.grantedOrigins],
        ...(existing.value.previewSessionId !== undefined
          ? { previewSessionId: existing.value.previewSessionId }
          : {}),
        cookieCount: 0,
        lastUsedAtMs: existing.value.lastUsedAtMs,
        createdAtMs: existing.value.createdAtMs,
        ...(existing.value.expiresAtMs !== undefined
          ? { expiresAtMs: existing.value.expiresAtMs }
          : {}),
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);

    return { revoked: true };
  });

const wipeAllForAccount = (
  accountId: string,
): Effect.Effect<
  { readonly wipedCount: number },
  never,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const docs = yield* reader
      .table("browserSessions")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);
    for (const doc of docs) {
      yield* writer.table("browserSessions").delete(doc._id);
    }
    return { wipedCount: docs.length };
  });

// ---- Public handlers ----

const listByAccount = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "listByAccount",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listForAccount(account.accountId);
    }),
);

const getById = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "getById",
  ({ sessionId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const doc = yield* findForAccount(account.accountId, sessionId);
      return doc ? toPublicSession(doc) : null;
    }),
);

const touchLastUsed = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "touchLastUsed",
  ({ nowMs, sessionId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* touchLastUsedRecord(account.accountId, sessionId, nowMs);
    }),
);

const revoke = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "revoke",
  ({ nowMs, sessionId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* revokeRecord(account.accountId, sessionId, nowMs);
    }),
);

const wipeAll = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "wipeAll",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* wipeAllForAccount(account.accountId);
    }),
);

// ---- Internal handlers ----

const listByAccountInternal = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "listByAccountInternal",
  ({ accountId }) => listForAccount(accountId),
);

const getByIdInternal = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "getByIdInternal",
  ({ accountId, sessionId }) => findForAccount(accountId, sessionId),
);

const upsertEncrypted = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "upsertEncrypted",
  (args) => upsertEncryptedRecord(args),
);

const touchLastUsedInternal = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "touchLastUsedInternal",
  ({ accountId, nowMs, sessionId }) =>
    touchLastUsedRecord(accountId, sessionId, nowMs),
);

const revokeInternal = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "revokeInternal",
  ({ accountId, nowMs, sessionId }) =>
    revokeRecord(accountId, sessionId, nowMs),
);

const wipeAllInternal = FunctionImpl.make(
  schema,
  browserSessionsSpec,
  "wipeAllInternal",
  ({ accountId }) => wipeAllForAccount(accountId),
);

export default GroupImpl.make(schema, browserSessionsSpec).pipe(
  Layer.provide(listByAccount),
  Layer.provide(getById),
  Layer.provide(touchLastUsed),
  Layer.provide(revoke),
  Layer.provide(wipeAll),
  Layer.provide(listByAccountInternal),
  Layer.provide(getByIdInternal),
  Layer.provide(upsertEncrypted),
  Layer.provide(touchLastUsedInternal),
  Layer.provide(revokeInternal),
  Layer.provide(wipeAllInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
