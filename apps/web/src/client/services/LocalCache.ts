import { Context, Effect, Layer, Option, Schema } from "effect"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import type { ComposerDispatchMode, PromptStashEntry } from "@openagentsinc/shared/composer.ts"
import type { DesktopHostsResponse } from "@openagentsinc/shared/desktop-host.ts"
import type { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import type { ImageAttachment, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { BrowserStorage } from "./BrowserStorage.ts"
import {
  isWebLocalEncryptedEnvelope,
  webLocalCrypto,
  type WebLocalCryptoController
} from "./WebLocalCrypto.ts"

const DEFAULT_DB_NAME = "openagents_sync_cache_v1"
const STORE_NAME = "kv"
const ACCOUNT_INDEX = "by_account"
const LAST_ACCOUNT_STORAGE_KEY = "openagents_last_sync_account_v1"
const WORKSPACE_CONTEXT_STORAGE_KEY = "openagents_workspace_context_v1"
const SESSION_ENV_STORAGE_KEY = "openagents_session_env_v1"
const MAX_SNAPSHOTS_PER_ACCOUNT = 64
const MAX_SESSION_ENV_HINTS = 64

export interface WorkspaceContextHint {
  readonly activeTeamId: string | null
  readonly activeProjectId: string | null
  readonly activeEnvId?: string | null | undefined
  readonly accountId?: string | null | undefined
}

const normalizeOptionalId = (val: unknown): string | null =>
  typeof val === "string" && val.trim().length > 0 ? val.trim() : null

const StoredWorkspaceContextSchema = Schema.Struct({
  activeTeamId: Schema.optional(Schema.Unknown),
  activeProjectId: Schema.optional(Schema.Unknown),
  activeEnvId: Schema.optional(Schema.Unknown),
  accountId: Schema.optional(Schema.Unknown)
})

const StoredSessionEnvSchema = Schema.Struct({
  accountId: Schema.optional(Schema.Unknown),
  entries: Schema.optional(Schema.Unknown),
  order: Schema.optional(Schema.Unknown)
})

const readLastAccountIdSync = (): string | null =>
  normalizeOptionalId(BrowserStorage.getItem(LAST_ACCOUNT_STORAGE_KEY))

export const readWorkspaceContextHint = (
  expectedAccountId?: string | null | undefined
): WorkspaceContextHint => {
  const empty: WorkspaceContextHint = {
    activeTeamId: null,
    activeProjectId: null,
    activeEnvId: null,
    accountId: null
  }
  const parsedOpt = BrowserStorage.getSchemaItem(
    WORKSPACE_CONTEXT_STORAGE_KEY,
    StoredWorkspaceContextSchema
  )
  if (Option.isNone(parsedOpt)) return empty
  const parsed = parsedOpt.value
  const storedAccountId = normalizeOptionalId(parsed.accountId)
  const wantedAccountId = normalizeOptionalId(expectedAccountId)
  // Strict account isolation: if the caller knows the signed-in account and the
  // stored hint belongs to a DIFFERENT account, never leak another user's IDs.
  if (
    wantedAccountId !== null &&
    storedAccountId !== null &&
    storedAccountId !== wantedAccountId
  ) {
    return empty
  }
  const activeTeamId = normalizeOptionalId(parsed.activeTeamId)
  const activeProjectId = normalizeOptionalId(parsed.activeProjectId)
  const activeEnvId = normalizeOptionalId(parsed.activeEnvId)
  return {
    activeTeamId,
    activeProjectId,
    activeEnvId,
    accountId: storedAccountId
  }
}

export const writeWorkspaceContextHint = (ctx: WorkspaceContextHint): void => {
  const existing = readWorkspaceContextHint(ctx.accountId)
  const resolvedAccountId =
    normalizeOptionalId(ctx.accountId) ?? existing.accountId ?? readLastAccountIdSync()
  const resolvedEnvId =
    ctx.activeEnvId === undefined ? (existing.activeEnvId ?? null) : normalizeOptionalId(ctx.activeEnvId)
  BrowserStorage.setSchemaItem(WORKSPACE_CONTEXT_STORAGE_KEY, StoredWorkspaceContextSchema, {
    activeTeamId: ctx.activeTeamId,
    activeProjectId: ctx.activeProjectId,
    activeEnvId: resolvedEnvId,
    ...(resolvedAccountId !== null ? { accountId: resolvedAccountId } : {})
  })
}

export const clearWorkspaceContextHint = (): void => {
  BrowserStorage.removeItem(WORKSPACE_CONTEXT_STORAGE_KEY)
  BrowserStorage.removeItem(SESSION_ENV_STORAGE_KEY)
  BrowserStorage.removeItem(LAST_ACCOUNT_STORAGE_KEY)
  webLocalCrypto.clearKey()
}

interface SessionEnvHintMap {
  readonly accountId?: string | null | undefined
  readonly entries: Record<string, string>
  readonly order: Array<string>
}

const readSessionEnvHintMap = (expectedAccountId?: string | null | undefined): SessionEnvHintMap => {
  const empty: SessionEnvHintMap = { accountId: null, entries: {}, order: [] }
  const parsedOpt = BrowserStorage.getSchemaItem(SESSION_ENV_STORAGE_KEY, StoredSessionEnvSchema)
  if (Option.isNone(parsedOpt)) return empty
  const parsed = parsedOpt.value
  const storedAccountId = normalizeOptionalId(parsed.accountId)
  const wantedAccountId = normalizeOptionalId(expectedAccountId)
  if (
    wantedAccountId !== null &&
    storedAccountId !== null &&
    storedAccountId !== wantedAccountId
  ) {
    return empty
  }
  const entries: Record<string, string> = {}
  if (parsed.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries)) {
    for (const [k, v] of Object.entries(parsed.entries)) {
      const cleanK = k.trim()
      const cleanV = normalizeOptionalId(v)
      if (cleanK.length > 0 && cleanV !== null) {
        entries[cleanK] = cleanV
      }
    }
  }
  const order = Array.isArray(parsed.order)
    ? parsed.order.filter((k): k is string => typeof k === "string" && k in entries)
    : Object.keys(entries)
  return { accountId: storedAccountId, entries, order }
}

export const readSessionEnvHint = (
  sessionId: string,
  expectedAccountId?: string | null | undefined
): string | null => {
  const cleanSessionId = sessionId.trim()
  if (cleanSessionId.length === 0 || cleanSessionId === "demo") return null
  const map = readSessionEnvHintMap(expectedAccountId)
  return map.entries[cleanSessionId] ?? null
}

export const writeSessionEnvHint = (
  sessionId: string,
  envId: string | null,
  accountId?: string | null | undefined
): void => {
  const cleanSessionId = sessionId.trim()
  if (cleanSessionId.length === 0 || cleanSessionId === "demo") return
  const targetAccount = normalizeOptionalId(accountId) ?? readLastAccountIdSync()
  const current = readSessionEnvHintMap(targetAccount)
  const entries: Record<string, string> = { ...current.entries }
  const order = current.order.filter((k) => k !== cleanSessionId)
  const cleanEnvId = normalizeOptionalId(envId)
  if (cleanEnvId !== null) {
    entries[cleanSessionId] = cleanEnvId
    order.push(cleanSessionId)
    while (order.length > MAX_SESSION_ENV_HINTS) {
      const oldest = order.shift()
      if (oldest !== undefined) delete entries[oldest]
    }
  } else {
    delete entries[cleanSessionId]
  }
  BrowserStorage.setSchemaItem(SESSION_ENV_STORAGE_KEY, StoredSessionEnvSchema, {
    ...(targetAccount !== null ? { accountId: targetAccount } : {}),
    entries,
    order
  })
}

interface CacheRecord<T = unknown> {
  readonly key: string
  readonly accountId: string
  readonly kind: string
  readonly value: T
  readonly updatedAtMs: number
}

export interface PersistedDraftRecord {
  readonly sessionId: string
  readonly text: string
  readonly attachments: ReadonlyArray<ImageAttachment>
  readonly updatedAtMs: number
}

export interface PersistedOutboxRecord {
  readonly id: string
  readonly idempotencyKey: string
  readonly accountId: string
  readonly scopeKey: string
  readonly kind: "send_message" | "steer_message" | "approval_reply" | "triage_mutation"
  readonly sequence: number
  readonly status: "pending" | "syncing" | "failed"
  readonly attempts: number
  readonly lastError: string | null
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly nextRetryAtMs: number | null
  readonly payload: Record<string, unknown>
}

export interface LocalCacheApi {
  readonly backend: "indexeddb" | "memory"
  readonly getConversations: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<ConversationSummary> | null>
  readonly setConversations: (
    accountId: string,
    conversations: ReadonlyArray<ConversationSummary>
  ) => Effect.Effect<void>
  readonly getSnapshot: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<SessionSnapshot | null>
  readonly setSnapshot: (
    accountId: string,
    sessionId: string,
    snapshot: SessionSnapshot
  ) => Effect.Effect<void>
  readonly getEnvironments: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<SandboxEnvironment> | null>
  readonly setEnvironments: (
    accountId: string,
    environments: ReadonlyArray<SandboxEnvironment>
  ) => Effect.Effect<void>
  readonly getDesktopHosts: (
    accountId: string
  ) => Effect.Effect<DesktopHostsResponse | null>
  readonly setDesktopHosts: (
    accountId: string,
    data: DesktopHostsResponse
  ) => Effect.Effect<void>
  readonly listOutboxItems: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<PersistedOutboxRecord>>
  readonly putOutboxItem: (
    accountId: string,
    item: PersistedOutboxRecord
  ) => Effect.Effect<void>
  readonly deleteOutboxItem: (
    accountId: string,
    itemId: string
  ) => Effect.Effect<void>
  readonly clearOutbox: (accountId: string) => Effect.Effect<void>
  readonly getDraft: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<PersistedDraftRecord | null>
  readonly setDraft: (
    accountId: string,
    sessionId: string,
    draft: PersistedDraftRecord
  ) => Effect.Effect<void>
  readonly deleteDraft: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<void>
  readonly getPromptStash: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<PromptStashEntry> | null>
  readonly setPromptStash: (
    accountId: string,
    entries: ReadonlyArray<PromptStashEntry>
  ) => Effect.Effect<void>
  readonly getComposerDispatchMode: (
    accountId: string
  ) => Effect.Effect<ComposerDispatchMode | null>
  readonly setComposerDispatchMode: (
    accountId: string,
    mode: ComposerDispatchMode
  ) => Effect.Effect<void>
  readonly getLastAccountId: () => Effect.Effect<string | null>
  readonly setLastAccountId: (accountId: string | null) => Effect.Effect<void>
  readonly clearAccount: (accountId: string) => Effect.Effect<void>
  readonly clearAll: () => Effect.Effect<void>
}

const makeKey = (accountId: string, kind: string, subKey?: string): string =>
  subKey !== undefined ? `${accountId}:${kind}:${subKey}` : `${accountId}:${kind}`

const readStorageHint = (): string | null =>
  normalizeOptionalId(BrowserStorage.getItem(LAST_ACCOUNT_STORAGE_KEY))

const writeStorageHint = (accountId: string | null): void => {
  if (accountId === null || accountId.trim().length === 0) {
    BrowserStorage.removeItem(LAST_ACCOUNT_STORAGE_KEY)
  } else {
    BrowserStorage.setItem(LAST_ACCOUNT_STORAGE_KEY, accountId.trim())
  }
}

const makeMemoryBackend = (): LocalCacheApi => {
  const entries = new Map<string, CacheRecord>()
  let lastAccountId: string | null = null

  const getEntry = <T>(accountId: string, kind: string, subKey?: string): T | null => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return null
    const rec = entries.get(makeKey(cleanAcct, kind, subKey))
    if (!rec || rec.accountId !== cleanAcct) return null
    return rec.value as T
  }

  const putEntry = <T>(accountId: string, kind: string, value: T, subKey?: string): void => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return
    const key = makeKey(cleanAcct, kind, subKey)
    entries.set(key, {
      key,
      accountId: cleanAcct,
      kind,
      value,
      updatedAtMs: Date.now()
    })
    if (kind === "snapshot") {
      const acctSnapshots = Array.from(entries.values())
        .filter((r) => r.accountId === cleanAcct && r.kind === "snapshot")
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      for (const stale of acctSnapshots.slice(MAX_SNAPSHOTS_PER_ACCOUNT)) {
        entries.delete(stale.key)
      }
    }
  }

  return LocalCache.of({
    backend: "memory",
    getConversations: (accountId) =>
      Effect.sync(() => getEntry<ReadonlyArray<ConversationSummary>>(accountId, "conversations")),
    setConversations: (accountId, conversations) =>
      Effect.sync(() => putEntry(accountId, "conversations", [...conversations])),
    getSnapshot: (accountId, sessionId) =>
      Effect.sync(() => getEntry<SessionSnapshot>(accountId, "snapshot", sessionId)),
    setSnapshot: (accountId, sessionId, snapshot) =>
      Effect.sync(() => putEntry(accountId, "snapshot", snapshot, sessionId)),
    getEnvironments: (accountId) =>
      Effect.sync(() => getEntry<ReadonlyArray<SandboxEnvironment>>(accountId, "environments")),
    setEnvironments: (accountId, environments) =>
      Effect.sync(() => putEntry(accountId, "environments", [...environments])),
    getDesktopHosts: (accountId) =>
      Effect.sync(() => getEntry<DesktopHostsResponse>(accountId, "desktopHosts")),
    setDesktopHosts: (accountId, data) =>
      Effect.sync(() => putEntry(accountId, "desktopHosts", data)),
    listOutboxItems: (accountId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        if (cleanAcct.length === 0) return []
        const out: Array<PersistedOutboxRecord> = []
        for (const rec of entries.values()) {
          if (rec.accountId === cleanAcct && rec.kind === "outbox") {
            out.push(rec.value as PersistedOutboxRecord)
          }
        }
        return out.sort((a, b) =>
          a.sequence !== b.sequence
            ? a.sequence - b.sequence
            : a.createdAtMs - b.createdAtMs
        )
      }),
    putOutboxItem: (accountId, item) =>
      Effect.sync(() => putEntry(accountId, "outbox", item, item.id)),
    deleteOutboxItem: (accountId, itemId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        if (cleanAcct.length === 0) return
        entries.delete(makeKey(cleanAcct, "outbox", itemId))
      }),
    clearOutbox: (accountId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        for (const [k, rec] of entries) {
          if (rec.accountId === cleanAcct && rec.kind === "outbox") {
            entries.delete(k)
          }
        }
      }),
    getDraft: (accountId, sessionId) =>
      Effect.sync(() => getEntry<PersistedDraftRecord>(accountId, "draft", sessionId)),
    setDraft: (accountId, sessionId, draft) =>
      Effect.sync(() => putEntry(accountId, "draft", draft, sessionId)),
    deleteDraft: (accountId, sessionId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        if (cleanAcct.length === 0) return
        entries.delete(makeKey(cleanAcct, "draft", sessionId))
      }),
    getPromptStash: (accountId) =>
      Effect.sync(() => getEntry<ReadonlyArray<PromptStashEntry>>(accountId, "promptStash")),
    setPromptStash: (accountId, entries) =>
      Effect.sync(() => putEntry(accountId, "promptStash", [...entries])),
    getComposerDispatchMode: (accountId) =>
      Effect.sync(() => getEntry<ComposerDispatchMode>(accountId, "composerDispatchMode")),
    setComposerDispatchMode: (accountId, mode) =>
      Effect.sync(() => putEntry(accountId, "composerDispatchMode", mode)),
    getLastAccountId: () => Effect.sync(() => lastAccountId),
    setLastAccountId: (accountId) =>
      Effect.sync(() => {
        lastAccountId = accountId && accountId.trim().length > 0 ? accountId.trim() : null
      }),
    clearAccount: (accountId) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        for (const [k, rec] of entries) {
          if (rec.accountId === cleanAcct) entries.delete(k)
        }
        if (lastAccountId === cleanAcct) lastAccountId = null
      }),
    clearAll: () =>
      Effect.sync(() => {
        entries.clear()
        lastAccountId = null
      })
  })
}

export interface LocalCacheIndexedDbOptions {
  readonly crypto?: WebLocalCryptoController | undefined
}

const makeIndexedDbBackend = (
  dbName = DEFAULT_DB_NAME,
  opts?: LocalCacheIndexedDbOptions | undefined
): LocalCacheApi => {
  const memoryFallback = makeMemoryBackend()
  const cryptoCtrl = opts?.crypto ?? webLocalCrypto
  let dbPromise: Promise<IDBDatabase | null> | null = null

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof globalThis.indexedDB === "undefined") {
      return Promise.resolve(null)
    }
    if (dbPromise !== null) return dbPromise
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = globalThis.indexedDB.open(dbName, 1)
        req.onupgradeneeded = () => {
          const db = req.result
          const store = db.objectStoreNames.contains(STORE_NAME)
            ? req.transaction!.objectStore(STORE_NAME)
            : db.createObjectStore(STORE_NAME, { keyPath: "key" })
          if (!store.indexNames.contains(ACCOUNT_INDEX)) {
            store.createIndex(ACCOUNT_INDEX, "accountId", { unique: false })
          }
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    return dbPromise
  }

  const putRawRecord = async (record: CacheRecord<unknown>): Promise<void> => {
    const db = await openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite")
        tx.objectStore(STORE_NAME).put(record)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  const migrateLegacyPlaintextRecord = async (rec: CacheRecord<unknown>): Promise<void> => {
    if (!cryptoCtrl.hasActiveKey() || isWebLocalEncryptedEnvelope(rec.value)) return
    try {
      const sealed = await cryptoCtrl.encryptJson(dbName, rec.key, rec.value)
      await putRawRecord({
        key: rec.key,
        accountId: rec.accountId,
        kind: rec.kind,
        value: sealed,
        updatedAtMs: rec.updatedAtMs
      })
    } catch {
      // best-effort background migration
    }
  }

  const readRecord = async <T>(
    accountId: string,
    kind: string,
    subKey?: string
  ): Promise<{ readonly idbAvailable: boolean; readonly value: T | null }> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return { idbAvailable: true, value: null }
    await cryptoCtrl.ensureInitializedFromNativeBridge().catch(() => false)
    const db = await openDb()
    if (!db) return { idbAvailable: false, value: null }
    const rawRec = await new Promise<CacheRecord<unknown> | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly")
        const store = tx.objectStore(STORE_NAME)
        const req = store.get(makeKey(cleanAcct, kind, subKey))
        req.onsuccess = () => {
          const rec = req.result as CacheRecord<unknown> | undefined
          resolve(rec && rec.accountId === cleanAcct ? rec : null)
        }
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    if (!rawRec) return { idbAvailable: true, value: null }
    if (isWebLocalEncryptedEnvelope(rawRec.value)) {
      if (!cryptoCtrl.hasActiveKey()) {
        return { idbAvailable: true, value: null }
      }
      try {
        const plain = await cryptoCtrl.decryptJson<T>(dbName, rawRec.key, rawRec.value)
        return { idbAvailable: true, value: plain }
      } catch {
        return { idbAvailable: true, value: null }
      }
    }
    if (cryptoCtrl.hasActiveKey()) {
      await migrateLegacyPlaintextRecord(rawRec)
    }
    return { idbAvailable: true, value: rawRec.value as T }
  }

  const writeRecord = async <T>(
    accountId: string,
    kind: string,
    value: T,
    subKey?: string
  ): Promise<void> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return
    await cryptoCtrl.ensureInitializedFromNativeBridge().catch(() => false)
    const db = await openDb()
    if (!db) return
    const recordKey = makeKey(cleanAcct, kind, subKey)
    const persistedValue: unknown = cryptoCtrl.hasActiveKey()
      ? await cryptoCtrl.encryptJson(dbName, recordKey, value)
      : value
    await putRawRecord({
      key: recordKey,
      accountId: cleanAcct,
      kind,
      value: persistedValue,
      updatedAtMs: Date.now()
    })
  }

  const deleteRecord = async (
    accountId: string,
    kind: string,
    subKey?: string
  ): Promise<void> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return
    const db = await openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite")
        tx.objectStore(STORE_NAME).delete(makeKey(cleanAcct, kind, subKey))
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  const listRecordsByKind = async <T>(
    accountId: string,
    kind: string
  ): Promise<ReadonlyArray<T> | null> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return []
    await cryptoCtrl.ensureInitializedFromNativeBridge().catch(() => false)
    const db = await openDb()
    if (!db) return null
    const rawRecords = await new Promise<Array<CacheRecord<unknown>> | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly")
        const store = tx.objectStore(STORE_NAME)
        const index = store.index(ACCOUNT_INDEX)
        const recs: Array<CacheRecord<unknown>> = []
        const cursorReq = index.openCursor(IDBKeyRange.only(cleanAcct))
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor) {
            const rec = cursor.value as CacheRecord<unknown> | undefined
            if (rec && rec.accountId === cleanAcct && rec.kind === kind) {
              recs.push(rec)
            }
            cursor.continue()
          } else {
            resolve(recs)
          }
        }
        cursorReq.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    if (rawRecords === null) return null
    const items: Array<T> = []
    for (const rec of rawRecords) {
      if (isWebLocalEncryptedEnvelope(rec.value)) {
        if (!cryptoCtrl.hasActiveKey()) continue
        try {
          items.push(await cryptoCtrl.decryptJson<T>(dbName, rec.key, rec.value))
        } catch {
          // fail closed on tampered or wrong-key entry
        }
      } else {
        items.push(rec.value as T)
        if (cryptoCtrl.hasActiveKey()) {
          await migrateLegacyPlaintextRecord(rec)
        }
      }
    }
    return items
  }

  const clearAccountKindRecords = async (
    accountId: string,
    kind: string
  ): Promise<void> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return
    const db = await openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite")
        const store = tx.objectStore(STORE_NAME)
        const index = store.index(ACCOUNT_INDEX)
        const cursorReq = index.openCursor(IDBKeyRange.only(cleanAcct))
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor) {
            const rec = cursor.value as CacheRecord | undefined
            if (rec && rec.kind === kind) {
              cursor.delete()
            }
            cursor.continue()
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  const clearAccountRecords = async (accountId: string): Promise<void> => {
    const cleanAcct = accountId.trim()
    if (cleanAcct.length === 0) return
    const db = await openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite")
        const store = tx.objectStore(STORE_NAME)
        const index = store.index(ACCOUNT_INDEX)
        const cursorReq = index.openCursor(IDBKeyRange.only(cleanAcct))
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (cursor) {
            cursor.delete()
            cursor.continue()
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  const clearAllRecords = async (): Promise<void> => {
    const db = await openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite")
        tx.objectStore(STORE_NAME).clear()
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  return LocalCache.of({
    backend: "indexeddb",
    getConversations: Effect.fn("LocalCache.getConversations")(function*(accountId) {
      const res = yield* Effect.promise(() =>
        readRecord<ReadonlyArray<ConversationSummary>>(accountId, "conversations")
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getConversations(accountId)
    }),
    setConversations: Effect.fn("LocalCache.setConversations")(function*(
      accountId,
      conversations
    ) {
      yield* memoryFallback.setConversations(accountId, conversations)
      yield* Effect.promise(() => writeRecord(accountId, "conversations", [...conversations]))
    }),
    getSnapshot: Effect.fn("LocalCache.getSnapshot")(function*(accountId, sessionId) {
      const res = yield* Effect.promise(() =>
        readRecord<SessionSnapshot>(accountId, "snapshot", sessionId)
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getSnapshot(accountId, sessionId)
    }),
    setSnapshot: Effect.fn("LocalCache.setSnapshot")(function*(accountId, sessionId, snapshot) {
      yield* memoryFallback.setSnapshot(accountId, sessionId, snapshot)
      yield* Effect.promise(() => writeRecord(accountId, "snapshot", snapshot, sessionId))
    }),
    getEnvironments: Effect.fn("LocalCache.getEnvironments")(function*(accountId) {
      const res = yield* Effect.promise(() =>
        readRecord<ReadonlyArray<SandboxEnvironment>>(accountId, "environments")
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getEnvironments(accountId)
    }),
    setEnvironments: Effect.fn("LocalCache.setEnvironments")(function*(accountId, environments) {
      yield* memoryFallback.setEnvironments(accountId, environments)
      yield* Effect.promise(() => writeRecord(accountId, "environments", [...environments]))
    }),
    getDesktopHosts: Effect.fn("LocalCache.getDesktopHosts")(function*(accountId) {
      const res = yield* Effect.promise(() =>
        readRecord<DesktopHostsResponse>(accountId, "desktopHosts")
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getDesktopHosts(accountId)
    }),
    setDesktopHosts: Effect.fn("LocalCache.setDesktopHosts")(function*(accountId, data) {
      yield* memoryFallback.setDesktopHosts(accountId, data)
      yield* Effect.promise(() => writeRecord(accountId, "desktopHosts", data))
    }),
    listOutboxItems: Effect.fn("LocalCache.listOutboxItems")(function*(accountId) {
      const fromIdb = yield* Effect.promise(() =>
        listRecordsByKind<PersistedOutboxRecord>(accountId, "outbox")
      )
      if (fromIdb !== null) {
        return [...fromIdb].sort((a, b) =>
          a.sequence !== b.sequence ? a.sequence - b.sequence : a.createdAtMs - b.createdAtMs
        )
      }
      return yield* memoryFallback.listOutboxItems(accountId)
    }),
    putOutboxItem: Effect.fn("LocalCache.putOutboxItem")(function*(accountId, item) {
      yield* memoryFallback.putOutboxItem(accountId, item)
      yield* Effect.promise(() => writeRecord(accountId, "outbox", item, item.id))
    }),
    deleteOutboxItem: Effect.fn("LocalCache.deleteOutboxItem")(function*(accountId, itemId) {
      yield* memoryFallback.deleteOutboxItem(accountId, itemId)
      yield* Effect.promise(() => deleteRecord(accountId, "outbox", itemId))
    }),
    clearOutbox: Effect.fn("LocalCache.clearOutbox")(function*(accountId) {
      yield* memoryFallback.clearOutbox(accountId)
      yield* Effect.promise(() => clearAccountKindRecords(accountId, "outbox"))
    }),
    getDraft: Effect.fn("LocalCache.getDraft")(function*(accountId, sessionId) {
      const res = yield* Effect.promise(() =>
        readRecord<PersistedDraftRecord>(accountId, "draft", sessionId)
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getDraft(accountId, sessionId)
    }),
    setDraft: Effect.fn("LocalCache.setDraft")(function*(accountId, sessionId, draft) {
      yield* memoryFallback.setDraft(accountId, sessionId, draft)
      yield* Effect.promise(() => writeRecord(accountId, "draft", draft, sessionId))
    }),
    deleteDraft: Effect.fn("LocalCache.deleteDraft")(function*(accountId, sessionId) {
      yield* memoryFallback.deleteDraft(accountId, sessionId)
      yield* Effect.promise(() => deleteRecord(accountId, "draft", sessionId))
    }),
    getPromptStash: Effect.fn("LocalCache.getPromptStash")(function*(accountId) {
      const res = yield* Effect.promise(() =>
        readRecord<ReadonlyArray<PromptStashEntry>>(accountId, "promptStash")
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getPromptStash(accountId)
    }),
    setPromptStash: Effect.fn("LocalCache.setPromptStash")(function*(accountId, entries) {
      yield* memoryFallback.setPromptStash(accountId, entries)
      yield* Effect.promise(() => writeRecord(accountId, "promptStash", [...entries]))
    }),
    getComposerDispatchMode: Effect.fn("LocalCache.getComposerDispatchMode")(function*(
      accountId
    ) {
      const res = yield* Effect.promise(() =>
        readRecord<ComposerDispatchMode>(accountId, "composerDispatchMode")
      )
      if (res.idbAvailable) return res.value
      return yield* memoryFallback.getComposerDispatchMode(accountId)
    }),
    setComposerDispatchMode: Effect.fn("LocalCache.setComposerDispatchMode")(function*(
      accountId,
      mode
    ) {
      yield* memoryFallback.setComposerDispatchMode(accountId, mode)
      yield* Effect.promise(() => writeRecord(accountId, "composerDispatchMode", mode))
    }),
    getLastAccountId: Effect.fn("LocalCache.getLastAccountId")(function*() {
      const hint = readStorageHint()
      if (hint !== null) return hint
      return yield* memoryFallback.getLastAccountId()
    }),
    setLastAccountId: Effect.fn("LocalCache.setLastAccountId")(function*(accountId) {
      writeStorageHint(accountId)
      yield* memoryFallback.setLastAccountId(accountId)
    }),
    clearAccount: Effect.fn("LocalCache.clearAccount")(function*(accountId) {
      if (readStorageHint() === accountId.trim()) {
        writeStorageHint(null)
      }
      yield* memoryFallback.clearAccount(accountId)
      yield* Effect.promise(() => clearAccountRecords(accountId))
    }),
    clearAll: Effect.fn("LocalCache.clearAll")(function*() {
      writeStorageHint(null)
      cryptoCtrl.clearKey()
      yield* memoryFallback.clearAll()
      yield* Effect.promise(() => clearAllRecords())
    })
  })
}

export class LocalCache extends Context.Service<LocalCache, LocalCacheApi>()(
  "openagents/LocalCache"
) {
  static readonly makeMemory = makeMemoryBackend
  static readonly makeIndexedDb = makeIndexedDbBackend

  static readonly layerMemory: Layer.Layer<LocalCache> = Layer.sync(
    LocalCache,
    () => makeMemoryBackend()
  )

  static readonly layerBrowser: Layer.Layer<LocalCache> = Layer.sync(LocalCache, () =>
    typeof globalThis.indexedDB !== "undefined"
      ? makeIndexedDbBackend(DEFAULT_DB_NAME)
      : makeMemoryBackend()
  )
}
