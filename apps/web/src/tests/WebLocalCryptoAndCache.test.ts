import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { createOfflineOutbox } from "../client/services/OfflineOutbox.ts"
import {
  createWebLocalCryptoController,
  decryptWebLocalString,
  deriveKeyFromPrfOutput,
  deriveSessionStorageKey,
  encryptWebLocalString,
  isWebLocalEncryptedEnvelope,
  NATIVE_BRIDGE_KEY_GLOBAL
} from "../client/services/WebLocalCrypto.ts"

interface RawIdbRecord {
  readonly key: string
  readonly accountId: string
  readonly kind: string
  readonly value: unknown
  readonly updatedAtMs: number
}

/**
 * Minimal deterministic in-memory IndexedDB stub supporting `objectStore.get/put/delete/clear`,
 * `index("by_account").openCursor(IDBKeyRange.only(...))`, and raw record inspection for verifying
 * zero plaintext leakage at rest.
 */
function installMockIndexedDb() {
  const tables = new Map<string, Map<string, RawIdbRecord>>()
  const origIndexedDB = (globalThis as Record<string, unknown>)["indexedDB"]
  const origIDBKeyRange = (globalThis as Record<string, unknown>)["IDBKeyRange"]

  const getStoreMap = (dbName: string): Map<string, RawIdbRecord> => {
    let m = tables.get(dbName)
    if (!m) {
      m = new Map<string, RawIdbRecord>()
      tables.set(dbName, m)
    }
    return m
  }

  const fakeIDBKeyRange = {
    only: (val: unknown) => ({ __only: val })
  }

  const fakeIndexedDB = {
    open: (dbName: string, _version?: number) => {
      const storeMap = getStoreMap(dbName)
      const req: Record<string, unknown> = {
        result: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      }
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({
          indexNames: { contains: () => true },
          createIndex: () => undefined
        }),
        transaction: (_storeName: string, _mode: string) => {
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              get: (key: string) => {
                const gReq: Record<string, unknown> = {
                  result: storeMap.get(key),
                  onsuccess: null,
                  onerror: null
                }
                queueMicrotask(() => {
                  if (typeof gReq["onsuccess"] === "function") (gReq["onsuccess"] as () => void)()
                })
                return gReq
              },
              put: (record: RawIdbRecord) => {
                storeMap.set(record.key, record)
                queueMicrotask(() => {
                  if (typeof tx["oncomplete"] === "function") (tx["oncomplete"] as () => void)()
                })
                return {}
              },
              delete: (key: string) => {
                storeMap.delete(key)
                queueMicrotask(() => {
                  if (typeof tx["oncomplete"] === "function") (tx["oncomplete"] as () => void)()
                })
                return {}
              },
              clear: () => {
                storeMap.clear()
                queueMicrotask(() => {
                  if (typeof tx["oncomplete"] === "function") (tx["oncomplete"] as () => void)()
                })
                return {}
              },
              index: () => ({
                openCursor: (range?: { __only?: unknown }) => {
                  const target = range?.__only
                  const matching = Array.from(storeMap.values()).filter(
                    (r) => target === undefined || r.accountId === target
                  )
                  let idx = 0
                  const cReq: Record<string, unknown> = {
                    result: null,
                    onsuccess: null,
                    onerror: null
                  }
                  const step = () => {
                    if (idx < matching.length) {
                      const current = matching[idx]!
                      cReq["result"] = {
                        value: current,
                        delete: () => {
                          storeMap.delete(current.key)
                        },
                        continue: () => {
                          idx += 1
                          queueMicrotask(step)
                        }
                      }
                    } else {
                      cReq["result"] = null
                    }
                    if (typeof cReq["onsuccess"] === "function") {
                      (cReq["onsuccess"] as () => void)()
                    }
                    if (idx >= matching.length) {
                      queueMicrotask(() => {
                        if (typeof tx["oncomplete"] === "function") (tx["oncomplete"] as () => void)()
                      })
                    }
                  }
                  queueMicrotask(step)
                  return cReq
                }
              })
            })
          }
          return tx
        }
      }
      req["result"] = db
      queueMicrotask(() => {
        if (typeof req["onsuccess"] === "function") (req["onsuccess"] as () => void)()
      })
      return req
    }
  }

  ;(globalThis as Record<string, unknown>)["indexedDB"] = fakeIndexedDB
  ;(globalThis as Record<string, unknown>)["IDBKeyRange"] = fakeIDBKeyRange

  return {
    getRawRecords: (dbName: string): ReadonlyArray<RawIdbRecord> =>
      Array.from(getStoreMap(dbName).values()),
    seedRawRecord: (dbName: string, rec: RawIdbRecord): void => {
      getStoreMap(dbName).set(rec.key, rec)
    },
    restore: () => {
      if (origIndexedDB === undefined) delete (globalThis as Record<string, unknown>)["indexedDB"]
      else (globalThis as Record<string, unknown>)["indexedDB"] = origIndexedDB
      if (origIDBKeyRange === undefined) delete (globalThis as Record<string, unknown>)["IDBKeyRange"]
      else (globalThis as Record<string, unknown>)["IDBKeyRange"] = origIDBKeyRange
    }
  }
}

let restoreMockIdb: (() => void) | null = null

afterEach(() => {
  if (restoreMockIdb) {
    restoreMockIdb()
    restoreMockIdb = null
  }
})

describe("Wave E2: WebLocalCrypto & Encrypted IndexedDB LocalCache / OfflineOutbox", () => {
  it("encrypts/decrypts via SubtleCrypto AES-256-GCM with non-extractable CryptoKey, rejects AAD & ciphertext tampering, and enforces account isolation for PRF/session keys", async () => {
    const prfBytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(prfBytes)

    const keyAcctA = await deriveKeyFromPrfOutput(prfBytes, "acct_alpha")
    const keyAcctA2 = await deriveKeyFromPrfOutput(prfBytes, "acct_alpha")
    const keyAcctB = await deriveKeyFromPrfOutput(prfBytes, "acct_beta")

    expect(keyAcctA.extractable).toBe(false)
    expect(keyAcctB.extractable).toBe(false)

    const env1 = await encryptWebLocalString(keyAcctA, "openagents_sync_cache_v1", "k1", "secret-hello")
    const env2 = await encryptWebLocalString(keyAcctA, "openagents_sync_cache_v1", "k1", "secret-hello")
    expect(isWebLocalEncryptedEnvelope(env1)).toBe(true)
    expect(env1.split(":")).toHaveLength(3)
    // Fresh 12B random IV per call
    expect(env1).not.toBe(env2)

    // Deterministic PRF re-derivation decrypts identically
    expect(await decryptWebLocalString(keyAcctA2, "openagents_sync_cache_v1", "k1", env1)).toBe(
      "secret-hello"
    )
    // Cross-account key fails
    await expect(
      decryptWebLocalString(keyAcctB, "openagents_sync_cache_v1", "k1", env1)
    ).rejects.toThrow()
    // Wrong AAD namespace or key fails
    await expect(
      decryptWebLocalString(keyAcctA, "wrong_ns", "k1", env1)
    ).rejects.toThrow()
    await expect(
      decryptWebLocalString(keyAcctA, "openagents_sync_cache_v1", "k2", env1)
    ).rejects.toThrow()
    // Tampered ciphertext/tag fails (flip leading Base64url char so we never hit unused trailing padding bits)
    const parts = env1.split(":")
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]![0] === "A" ? "B" : "A"}${parts[2]!.slice(1)}`
    await expect(
      decryptWebLocalString(keyAcctA, "openagents_sync_cache_v1", "k1", tampered)
    ).rejects.toThrow()

    // Session key derivation is non-extractable
    const sessionSecret = new Uint8Array(32)
    globalThis.crypto.getRandomValues(sessionSecret)
    const sessionKey = await deriveSessionStorageKey(sessionSecret, "acct_alpha")
    expect(sessionKey.extractable).toBe(false)
    const sessionEnv = await encryptWebLocalString(sessionKey, "ns", "item", "ephemeral-secret")
    expect(await decryptWebLocalString(sessionKey, "ns", "item", sessionEnv)).toBe("ephemeral-secret")
  })

  it("consumes native mobile bridge key once into a non-extractable CryptoKey, immediately deletes window.__OA_LOCAL_STORAGE_KEY_B64__, and clears key on logout", async () => {
    const rawKey = new Uint8Array(32)
    globalThis.crypto.getRandomValues(rawKey)
    let bin = ""
    for (const b of rawKey) bin += String.fromCharCode(b)
    const b64 = btoa(bin)

    const fakeWindow: Record<string, unknown> = {
      [NATIVE_BRIDGE_KEY_GLOBAL]: b64
    }
    const ctrl = createWebLocalCryptoController()
    expect(ctrl.hasActiveKey()).toBe(false)

    const consumed = await ctrl.consumeNativeBridgeKey(fakeWindow)
    expect(consumed).toBe(true)
    expect(ctrl.hasActiveKey()).toBe(true)
    expect(ctrl.getActiveKey()?.extractable).toBe(false)
    // Global bridge key MUST be immediately scrubbed from window
    expect(NATIVE_BRIDGE_KEY_GLOBAL in fakeWindow).toBe(false)
    expect(fakeWindow[NATIVE_BRIDGE_KEY_GLOBAL]).toBeUndefined()

    // Logout wipes key reference in RAM
    ctrl.clearKey()
    expect(ctrl.hasActiveKey()).toBe(false)
    expect(ctrl.getActiveKey()).toBeNull()
  })

  it("encrypts LocalCache & OfflineOutbox IndexedDB records with ZERO plaintext sentinels in raw storage, fails closed without key, and transparently migrates legacy plaintext records", async () => {
    const idb = installMockIndexedDb()
    restoreMockIdb = idb.restore

    const dbName = "oa_test_encrypted_cache_v1"
    const accountId = "acct_e2_web"
    const S_CONV = "SENTINEL_IDB_CONV_8812"
    const S_SNAP = "SENTINEL_IDB_SNAPSHOT_9921"
    const S_DRAFT = "SENTINEL_IDB_DRAFT_6634"
    const S_OUTBOX = "SENTINEL_IDB_OUTBOX_5543"

    const prfBytes = new Uint8Array(32)
    globalThis.crypto.getRandomValues(prfBytes)

    const cryptoCtrl = createWebLocalCryptoController()
    await cryptoCtrl.initFromPrfOutput(prfBytes, accountId)

    const cache = LocalCache.makeIndexedDb(dbName, { crypto: cryptoCtrl })
    const outbox = createOfflineOutbox({
      cache,
      defaultAccountId: accountId,
      isOnline: () => false
    })

    const convs: ReadonlyArray<ConversationSummary> = [
      {
        id: "conv_1",
        title: `Private thread ${S_CONV}`,
        model: "agent-q/agent-q",
        updatedAt: Date.now(),
        createdAt: Date.now()
      } as unknown as ConversationSummary
    ]
    await Effect.runPromise(cache.setConversations(accountId, convs))

    const snap = {
      sessionId: "conv_1",
      seq: 3,
      status: "ready",
      activeTurn: 1,
      cwd: "/repo",
      model: "agent-q/agent-q",
      messages: [
        {
          id: "m1",
          role: "user",
          turn: 1,
          thinking: "",
          text: `Confidential snapshot message ${S_SNAP}`,
          activity: [],
          streaming: false
        }
      ]
    } as unknown as SessionSnapshot
    await Effect.runPromise(cache.setSnapshot(accountId, "conv_1", snap))

    await outbox.saveDraft("conv_1", { text: `Draft content ${S_DRAFT}` })
    await outbox.enqueueMessage({
      sessionId: "conv_1",
      task: `Offline queued prompt ${S_OUTBOX}`,
      model: "agent-q/agent-q",
      effort: "medium",
      gated: false
    })

    // ---- RAW INDEXEDDB INSPECTION: ZERO PLAINTEXT SENTINELS ----
    const rawRecords = idb.getRawRecords(dbName)
    expect(rawRecords.length).toBeGreaterThanOrEqual(4)
    const rawDump = JSON.stringify(rawRecords)
    for (const sentinel of [S_CONV, S_SNAP, S_DRAFT, S_OUTBOX]) {
      expect(rawDump.includes(sentinel), `Raw IndexedDB leaked ${sentinel}`).toBe(false)
    }
    for (const rec of rawRecords) {
      expect(isWebLocalEncryptedEnvelope(rec.value)).toBe(true)
    }

    // ---- LOSSLESS DECRYPTION WITH SAME KEY ----
    const readConvs = await Effect.runPromise(cache.getConversations(accountId))
    expect(readConvs?.[0]?.title).toContain(S_CONV)
    const readSnap = await Effect.runPromise(cache.getSnapshot(accountId, "conv_1"))
    expect(readSnap?.messages?.[0]?.text).toContain(S_SNAP)
    const readDraft = await outbox.loadDraft("conv_1")
    expect(readDraft?.text).toContain(S_DRAFT)
    const loadedOutbox = await outbox.load(accountId)
    expect(loadedOutbox.entries).toHaveLength(1)
    expect(loadedOutbox.entries[0]?.kind === "send_message" && loadedOutbox.entries[0].payload.task).toContain(
      S_OUTBOX
    )

    // ---- FAIL CLOSED WHEN LOGGED OUT / KEY CLEARED OR WRONG KEY ----
    cryptoCtrl.clearKey()
    expect(await Effect.runPromise(cache.getConversations(accountId))).toBeNull()
    expect(await Effect.runPromise(cache.getSnapshot(accountId, "conv_1"))).toBeNull()
    expect(await Effect.runPromise(cache.listOutboxItems(accountId))).toEqual([])

    const wrongPrf = new Uint8Array(32)
    globalThis.crypto.getRandomValues(wrongPrf)
    await cryptoCtrl.initFromPrfOutput(wrongPrf, accountId)
    expect(await Effect.runPromise(cache.getConversations(accountId))).toBeNull()

    // ---- LEGACY PLAINTEXT RECORD TRANSPARENT HYDRATION & MIGRATION ----
    await cryptoCtrl.initFromPrfOutput(prfBytes, accountId)
    const legacyKey = `${accountId}:draft:legacy_sess`
    idb.seedRawRecord(dbName, {
      key: legacyKey,
      accountId,
      kind: "draft",
      value: {
        sessionId: "legacy_sess",
        text: "LEGACY_PLAINTEXT_WEB_DRAFT_707",
        attachments: [],
        updatedAtMs: Date.now()
      },
      updatedAtMs: Date.now()
    })

    const hydrated = await Effect.runPromise(cache.getDraft(accountId, "legacy_sess"))
    expect(hydrated?.text).toBe("LEGACY_PLAINTEXT_WEB_DRAFT_707")

    // Wait a microtask tick for background encryption migration
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    const migratedRec = idb.getRawRecords(dbName).find((r) => r.key === legacyKey)
    expect(migratedRec).toBeDefined()
    expect(isWebLocalEncryptedEnvelope(migratedRec?.value)).toBe(true)
    expect(JSON.stringify(migratedRec)).not.toContain("LEGACY_PLAINTEXT_WEB_DRAFT_707")

    // Verify clearAll wipes active key too
    await Effect.runPromise(cache.clearAll())
    expect(cryptoCtrl.hasActiveKey()).toBe(false)
  })
})
