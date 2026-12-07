// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { App } from "../client/App.ts"
import {
  MobilePushDeviceRemoveAck,
  MobilePushMutationAck,
  UnregisterPushDeviceCommand,
  UpdateNotificationPreferencesCommand
} from "../client/commands/MobilePushCommands.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProjectTriage } from "@openagentsinc/ui/workbench"
import { MobilePushSettingsQuery } from "../client/queries/MobilePushQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { AuthStatusQuery, WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import {
  installMobilePushBridge,
  setMobileBridgeTestAdapter,
  type MobileBridgeEvent
} from "../client/services/MobileBridge.ts"
import {
  applyOutboxTriageOverlay,
  createOfflineOutbox,
  setDefaultOfflineOutboxForTest
} from "../client/services/OfflineOutbox.ts"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type MobilePushSettingsResult
} from "@openagentsinc/shared/mobile-notifications.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { OfflineOutboxIndicator } from "@openagentsinc/ui/ai"

/**
 * Lightweight in-memory IndexedDB fake implementing the exact subset used by
 * `LocalCache.makeIndexedDb` so tests prove real IndexedDB persistence across
 * simulated app reloads (fresh `LocalCache` + fresh `OfflineOutbox` instances).
 */
class FakeIndexedDbFactory {
  private readonly dbs = new Map<
    string,
    Map<string, { readonly data: Map<string, unknown>; readonly indexes: Map<string, string> }>
  >()

  open(name: string, _version?: number): IDBOpenDBRequest {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      transaction: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null
    }
    let stores = this.dbs.get(name)
    const isNew = !stores
    if (!stores) {
      stores = new Map()
      this.dbs.set(name, stores)
    }
    const dbStores = stores

    const ensureStore = (storeName: string) => {
      let entry = dbStores.get(storeName)
      if (!entry) {
        entry = { data: new Map(), indexes: new Map() }
        dbStores.set(storeName, entry)
      }
      return entry
    }

    const wrapStore = (storeName: string) => {
      const entry = ensureStore(storeName)
      const map = entry.data
      return {
        indexNames: {
          contains: (idxName: string) => entry.indexes.has(idxName)
        },
        createIndex: (idxName: string, keyPath: string) => {
          entry.indexes.set(idxName, keyPath)
          return {}
        },
        index: (idxName: string) => {
          const keyPath = entry.indexes.get(idxName) ?? "accountId"
          return {
            openCursor: (range?: unknown) => {
              const target =
                range && typeof range === "object" && "lower" in range
                  ? (range as { lower: unknown }).lower
                  : range
              const matched = Array.from(map.entries()).filter(([, val]) => {
                if (target === undefined) return true
                if (typeof val !== "object" || val === null) return false
                return (val as Record<string, unknown>)[keyPath] === target
              })
              let idx = 0
              const cursorReq: Record<string, unknown> = {
                result: null,
                onsuccess: null,
                onerror: null
              }
              const step = () => {
                queueMicrotask(() => {
                  if (idx < matched.length) {
                    const [k, v] = matched[idx]!
                    idx += 1
                    cursorReq["result"] = {
                      key: k,
                      primaryKey: k,
                      value: structuredClone(v),
                      delete: () => {
                        map.delete(k)
                      },
                      continue: () => step()
                    }
                  } else {
                    cursorReq["result"] = null
                  }
                  if (typeof cursorReq["onsuccess"] === "function") {
                    ;(cursorReq["onsuccess"] as () => void)()
                  }
                })
              }
              step()
              return cursorReq
            }
          }
        },
        get: (key: string) => {
          const r: Record<string, unknown> = {
            result: map.has(key) ? structuredClone(map.get(key)) : undefined,
            onsuccess: null,
            onerror: null
          }
          queueMicrotask(() => {
            if (typeof r["onsuccess"] === "function") (r["onsuccess"] as () => void)()
          })
          return r
        },
        getAll: () => {
          const r: Record<string, unknown> = {
            result: Array.from(map.values()).map((v) => structuredClone(v)),
            onsuccess: null,
            onerror: null
          }
          queueMicrotask(() => {
            if (typeof r["onsuccess"] === "function") (r["onsuccess"] as () => void)()
          })
          return r
        },
        put: (value: unknown, key?: string) => {
          const resolvedKey =
            typeof key === "string"
              ? key
              : typeof value === "object" && value !== null && "key" in value
                ? String((value as { key: unknown }).key)
                : typeof value === "object" && value !== null && "id" in value
                  ? String((value as { id: unknown }).id)
                  : String(Math.random())
          map.set(resolvedKey, structuredClone(value))
          const r: Record<string, unknown> = { result: resolvedKey, onsuccess: null, onerror: null }
          queueMicrotask(() => {
            if (typeof r["onsuccess"] === "function") (r["onsuccess"] as () => void)()
          })
          return r
        },
        delete: (key: string) => {
          map.delete(key)
          const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null }
          queueMicrotask(() => {
            if (typeof r["onsuccess"] === "function") (r["onsuccess"] as () => void)()
          })
          return r
        },
        clear: () => {
          map.clear()
          const r: Record<string, unknown> = { result: undefined, onsuccess: null, onerror: null }
          queueMicrotask(() => {
            if (typeof r["onsuccess"] === "function") (r["onsuccess"] as () => void)()
          })
          return r
        }
      }
    }

    const db: Record<string, unknown> = {
      objectStoreNames: {
        contains: (storeName: string) => dbStores.has(storeName)
      },
      createObjectStore: (storeName: string) => wrapStore(storeName),
      transaction: (storeName: string, _mode?: IDBTransactionMode) => {
        const tx: Record<string, unknown> = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          objectStore: () => wrapStore(storeName)
        }
        queueMicrotask(() => {
          queueMicrotask(() => {
            if (typeof tx["oncomplete"] === "function") (tx["oncomplete"] as () => void)()
          })
        })
        return tx
      },
      close: () => undefined
    }

    queueMicrotask(() => {
      req["result"] = db
      req["transaction"] = {
        objectStore: (storeName: string) => wrapStore(storeName)
      }
      if (isNew && typeof req["onupgradeneeded"] === "function") {
        ;(req["onupgradeneeded"] as () => void)()
      }
      if (typeof req["onsuccess"] === "function") {
        ;(req["onsuccess"] as () => void)()
      }
    })

    return req as unknown as IDBOpenDBRequest
  }
}

const originalFetch = globalThis.fetch
const originalIndexedDb = globalThis.indexedDB
const originalIdbKeyRange = globalThis.IDBKeyRange

afterEach(() => {
  globalThis.fetch = originalFetch
  Object.defineProperty(globalThis, "indexedDB", {
    value: originalIndexedDb,
    configurable: true,
    writable: true
  })
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: originalIdbKeyRange,
    configurable: true,
    writable: true
  })
  setDefaultOfflineOutboxForTest(null)
  setMobileBridgeTestAdapter(null)
  if (typeof window !== "undefined") {
    window.history.replaceState(null, "", "/")
  }
})

describe("WP-4.4 Durable Offline Draft & Triage Outbox, MobileBridge & Settings UI", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it("persists unsent messages, draft attachments, approval replies, and triage mutations in IndexedDB across reload and flushes FIFO with idempotency keys", async () => {
    const fakeIdb = new FakeIndexedDbFactory()
    Object.defineProperty(globalThis, "indexedDB", {
      value: fakeIdb,
      configurable: true,
      writable: true
    })
    Object.defineProperty(globalThis, "IDBKeyRange", {
      value: { only: (v: unknown) => ({ lower: v, upper: v }) },
      configurable: true,
      writable: true
    })

    let isOnline = false
    const serverRequests: Array<{
      readonly url: string
      readonly method: string
      readonly idempotencyKey: string
      readonly body: Record<string, unknown>
    }> = []
    const seenIdempotencyKeys = new Set<string>()
    let failNextWith503 = false

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      const headers = new Headers(init?.headers)
      const idempotencyKey = headers.get("idempotency-key") ?? ""
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {}
      if (failNextWith503) {
        failNextWith503 = false
        return new Response("upstream unavailable", { status: 503 })
      }
      serverRequests.push({
        url,
        method: (init?.method ?? "POST").toUpperCase(),
        idempotencyKey,
        body
      })
      if (seenIdempotencyKeys.has(idempotencyKey)) {
        return new Response(JSON.stringify({ ok: true, idempotentReplay: true }), { status: 200 })
      }
      seenIdempotencyKeys.add(idempotencyKey)
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof globalThis.fetch

    // --- Session 1 (offline) ---
    const cache1 = LocalCache.makeIndexedDb()
    const outbox1 = createOfflineOutbox({
      cache: cache1,
      defaultAccountId: "acct_mobile_1",
      fetchImpl: mockFetch,
      isOnline: () => isOnline
    })
    await outbox1.load("acct_mobile_1")

    // Save unsent draft with an image attachment
    await outbox1.saveDraft("sess_offline_1", {
      text: "Draft follow-up after offline review",
      attachments: [
        {
          id: "att_img_1",
          name: "mockup.png",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          sizeBytes: 68
        }
      ]
    })

    // Queue message with attachment, approval reply, and triage mutations while offline
    await outbox1.enqueueMessage({
      sessionId: "sess_offline_1",
      task: "Run migration and verify tests",
      attachments: [
        {
          id: "att_queued_1",
          name: "trace.png",
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          sizeBytes: 68
        }
      ],
      model: "google/gemini-4-neon",
      effort: "low",
      gated: false
    })

    await outbox1.enqueueApprovalReply({
      sessionId: "sess_offline_1",
      ticket: 42,
      answer: true,
      option: "allow_once"
    })

    // Triage coalescing rules:
    // Thread A: settle then snooze -> settle MUST NOT be overwritten by snooze!
    await outbox1.enqueueTriageMutation({
      projectId: "proj_1",
      threadId: "thr_a",
      action: "settle",
      triageState: "resolved",
      unread: false,
      settledAtMs: 1_700_000_000_000
    })
    await outbox1.enqueueTriageMutation({
      projectId: "proj_1",
      threadId: "thr_a",
      action: "snooze",
      snoozedUntilMs: 1_700_003_600_000
    })

    // Thread B: snooze then unsnooze while offline -> cancels locally with zero queued entry!
    await outbox1.enqueueTriageMutation({
      projectId: "proj_1",
      threadId: "thr_b",
      action: "snooze",
      snoozedUntilMs: 1_700_003_600_000
    })
    await outbox1.enqueueTriageMutation({
      projectId: "proj_1",
      threadId: "thr_b",
      action: "unsnooze"
    })

    // Thread C: quick_answer queued offline
    await outbox1.enqueueTriageMutation({
      projectId: "proj_1",
      threadId: "thr_c",
      action: "quick_answer",
      answer: "Use Stripe"
    })

    // Verify optimistic overlay immediately reflects settle & quick_answer
    const baseThreads: ReadonlyArray<ProjectThreadSummary> = [
      {
        conversationId: "thr_a",
        projectId: "proj_1",
        teamId: null,
        title: "Thread A",
        branchName: "feat/a",
        triageState: "ready_for_review",
        triageSummary: "Ready",
        blockedQuestion: null,
        unread: true,
        progressDone: 2,
        progressTotal: 2,
        model: "google/gemini-4-neon",
        effort: "low",
        executionTarget: "cloud",
        desktopHostId: null,
        prs: [],
        artifactCount: 0,
        createdAtMs: 900,
        updatedAtMs: 1000
      },
      {
        conversationId: "thr_c",
        projectId: "proj_1",
        teamId: null,
        title: "Thread C",
        branchName: "feat/c",
        triageState: "waiting_on_user",
        triageSummary: "Blocked",
        blockedQuestion: "Stripe or Paddle?",
        unread: true,
        progressDone: 1,
        progressTotal: 3,
        model: "google/gemini-4-neon",
        effort: "low",
        executionTarget: "cloud",
        desktopHostId: null,
        prs: [],
        artifactCount: 0,
        createdAtMs: 900,
        updatedAtMs: 1000
      }
    ]
    const overlaid = applyOutboxTriageOverlay(baseThreads, outbox1.getSnapshot().entries)
    expect(overlaid[0]!.triageState).toBe("resolved")
    expect(overlaid[0]!.unread).toBe(false)
    expect(overlaid[1]!.triageState).toBe("working")
    expect(overlaid[1]!.blockedQuestion).toBeNull()

    // While offline, flush is a no-op
    const offlineFlush = await outbox1.flush()
    expect(offlineFlush.skippedOffline).toBe(true)
    expect(serverRequests).toHaveLength(0)

    // --- Simulate FULL APP RELOAD (brand-new LocalCache + brand-new OfflineOutbox backed by same IndexedDB) ---
    const cache2 = LocalCache.makeIndexedDb()
    const outbox2 = createOfflineOutbox({
      cache: cache2,
      defaultAccountId: "acct_mobile_1",
      fetchImpl: mockFetch,
      isOnline: () => isOnline
    })
    const reloadedSnap = await outbox2.load("acct_mobile_1")
    expect(reloadedSnap.pendingCount).toBe(4) // send_message, approval_reply, settle(thr_a), quick_answer(thr_c)

    const reloadedDraft = await outbox2.loadDraft("sess_offline_1")
    expect(reloadedDraft?.text).toBe("Draft follow-up after offline review")
    expect(reloadedDraft?.attachments).toHaveLength(1)
    expect(reloadedDraft?.attachments[0]!.name).toBe("mockup.png")

    // Reconnect with first item transiently returning 503 -> FIFO order preserved, retry succeeds cleanly!
    isOnline = true
    failNextWith503 = true
    await outbox2.setOnline(true)
    // First attempt failed transiently on sess_offline_1 scope (preserving order for approval_reply behind it!),
    // while independent project scopes (thr_a, thr_c) drained immediately.
    expect(outbox2.getSnapshot().pendingCount).toBe(2)
    expect(serverRequests.map((r) => r.url)).toEqual([
      "/api/projects/proj_1/threads/thr_a",
      "/api/projects/proj_1/threads/thr_c/answer"
    ])

    // Concurrent flush calls are single-flight (zero duplicate requests!)
    const [r1, r2] = await Promise.all([
      outbox2.flush({ forceRetry: true }),
      outbox2.flush({ forceRetry: true })
    ])
    expect(r1.remaining).toBe(0)
    expect(r2.remaining).toBe(0)
    expect(outbox2.getSnapshot().pendingCount).toBe(0)

    // Verify strict FIFO order within sess_offline_1 scope (turn before approval) and unique non-empty idempotency keys
    expect(serverRequests).toHaveLength(4)
    expect(serverRequests[2]!.url).toBe("/api/sessions/sess_offline_1/turn")
    expect(serverRequests[2]!.body["task"]).toBe("Run migration and verify tests")
    expect(Array.isArray(serverRequests[2]!.body["attachments"])).toBe(true)
    expect(serverRequests[3]!.url).toBe("/api/sessions/sess_offline_1/approve")
    expect(serverRequests[3]!.body["ticket"]).toBe(42)
    for (const req of serverRequests) {
      expect(req.idempotencyKey.length).toBeGreaterThan(6)
    }
    expect(new Set(serverRequests.map((r) => r.idempotencyKey)).size).toBe(4)
  })

  it("wires MobileBridge native push registration, token rotation, and deep-link routing", async () => {
    const listeners = new Set<(ev: MobileBridgeEvent) => void>()
    const postedCalls: Array<{ url: string; method: string; body: Record<string, unknown> }> = []
    const routedDeepLinks: Array<unknown> = []

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {}
      postedCalls.push({
        url,
        method: (init?.method ?? "GET").toUpperCase(),
        body
      })
      return new Response(
        JSON.stringify({
          ok: true,
          device: {
            deviceId: "ios_native_9",
            platform: "ios",
            deviceName: "iPhone 16",
            appVersion: "1.5.0",
            bundleId: "com.openagents.mobile",
            apsEnvironment: "production",
            hasPushToken: true,
            pushTokenSuffix: "…tok12345",
            hasLiveActivityPushToStartToken: true,
            hasLiveActivityUpdateToken: false,
            liveActivityId: null,
            preferences: DEFAULT_NOTIFICATION_PREFERENCES,
            lastSeenMs: Date.now(),
            updatedMs: Date.now()
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }) as typeof globalThis.fetch

    setMobileBridgeTestAdapter({
      initMeta: { os: "ios", appVersion: "1.5.0" },
      invoke: async (method) => {
        if (method === "mobile.push.getTokens" || method === "mobile.push.register") {
          return {
            deviceId: "ios_native_9",
            platform: "ios",
            deviceName: "iPhone 16",
            pushToken: "apns_initial_tok12345",
            liveActivityPushToStartToken: "la_start_initial"
          }
        }
        return null
      },
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    })

    const cleanup = installMobilePushBridge({
      onDeepLink: (parsed) => routedDeepLinks.push(parsed)
    })

    // Allow initial registration microtasks to resolve
    await new Promise((r) => setTimeout(r, 20))
    expect(postedCalls).toHaveLength(1)
    expect(postedCalls[0]!.url).toBe("/api/mobile/push/devices")
    expect(postedCalls[0]!.method).toBe("POST")
    expect(postedCalls[0]!.body["pushToken"]).toBe("apns_initial_tok12345")

    // Emit native Live Activity update token rotation event
    for (const fn of listeners) {
      fn({
        seq: 1,
        topic: "mobile.liveActivityUpdateToken",
        payload: {
          deviceId: "ios_native_9",
          liveActivityUpdateToken: "la_update_rotated_99",
          liveActivityId: "la_active_99"
        }
      })
      fn({
        seq: 2,
        topic: "mobile.openDeepLink",
        payload: { url: "openagents://projects/proj_alpha/threads/thr_42" }
      })
    }

    await new Promise((r) => setTimeout(r, 20))
    expect(postedCalls).toHaveLength(2)
    expect(postedCalls[1]!.url).toBe("/api/mobile/push/devices/ios_native_9/tokens")
    expect(postedCalls[1]!.method).toBe("PATCH")
    expect(postedCalls[1]!.body["liveActivityUpdateToken"]).toBe("la_update_rotated_99")
    expect(routedDeepLinks).toEqual([
      {
        kind: "project_thread",
        projectId: "proj_alpha",
        conversationId: "thr_42"
      }
    ])

    cleanup()
  })

  it.effect(
    "renders quiet monochrome OfflineOutboxIndicator (null when online+empty) and ProjectTriage pending-sync + Settle/Snooze controls",
    () =>
      Effect.gen(function*() {
        const events: Array<string> = []

        const HarnessModel = Schema.Struct({
          online: Schema.Boolean,
          pendingCount: Schema.Number
        })
        const HarnessMsg = UiSchema.TaggedEnum({
          ClickedSync: {},
          Settled: { id: Schema.String },
          Snoozed: { id: Schema.String },
          GoOnlineEmpty: {}
        })

        const thread: ProjectThreadSummary = {
          conversationId: "thr_ui_1",
          projectId: "proj_ui",
          teamId: null,
          title: "Fix mobile push delivery",
          branchName: "feat/push",
          triageState: "ready_for_review",
          triageSummary: "All checks green",
          blockedQuestion: null,
          unread: true,
          progressDone: 3,
          progressTotal: 3,
          model: "google/gemini-4-neon",
          effort: "low",
          executionTarget: "cloud",
          desktopHostId: null,
          prs: [],
          artifactCount: 0,
          createdAtMs: 900,
          updatedAtMs: 1000
        }

        const Harness = Html.component({
          name: "OutboxUiHarness",
          props: Schema.Struct({}),
          model: HarnessModel,
          message: HarnessMsg
        }).make({
          init: () => ({ online: false, pendingCount: 1 }),
          update: {
            ClickedSync: ($) => {
              events.push("sync")
              return $.evolve({ online: true, pendingCount: 0 })
            },
            Settled: ($, { id }) => {
              events.push(`settle:${id}`)
              return $.model
            },
            Snoozed: ($, { id }) => {
              events.push(`snooze:${id}`)
              return $.model
            },
            GoOnlineEmpty: ($) => $.evolve({ online: true, pendingCount: 0 })
          },
          view: (h, model) =>
            h.div.children(
              OfflineOutboxIndicator(h, {
                online: model.online,
                syncing: false,
                items:
                  model.pendingCount > 0
                    ? [
                        {
                          id: "ob_1",
                          kind: "triage_mutation",
                          label: "Settle thread",
                          status: "pending",
                          attempts: 0,
                          lastError: null
                        }
                      ]
                    : [],
                onSyncNow: HarnessMsg.ClickedSync()
              }),
              h.div.attrs({ "data-testid": "harness-online-trigger" }).on("click", () => HarnessMsg.GoOnlineEmpty()),
              ProjectTriage(h, {
                key: "card-1",
                props: {
                  projectName: "Outbox",
                  threads: [thread],
                  pendingSyncThreadIds: model.pendingCount > 0 ? [thread.conversationId] : []
                },
                onEmit: {
                  SelectedThread: () => undefined,
                  SubmittedQuickAnswer: () => undefined,
                  ClickedMergePr: () => undefined,
                  RequestedSettleThread: ({ conversationId }) =>
                    HarnessMsg.Settled({ id: conversationId }),
                  RequestedSnoozeThread: ({ conversationId }) =>
                    HarnessMsg.Snoozed({ id: conversationId }),
                  RequestedUnsnoozeThread: () => undefined
                }
              })
            )
        })

        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("offline-outbox-indicator")).toExist()
        yield* play.expect(Locator.testId("triage-pending-sync-thr_ui_1")).toExist()

        // Snooze and Settle are behind the row's menu.
        yield* play.click(Locator.testId("triage-more-thr_ui_1"))
        yield* play.click(Locator.testId("triage-snooze-btn-thr_ui_1"))
        yield* play.click(Locator.testId("triage-more-thr_ui_1"))
        yield* play.click(Locator.testId("triage-settle-btn-thr_ui_1"))
        expect(events).toEqual(["snooze:thr_ui_1", "settle:thr_ui_1"])

        // When back online with zero queued items, OfflineOutboxIndicator and Pending sync badge disappear completely (zero unsolicited chrome)
        yield* play.click(Locator.testId("harness-online-trigger"))
        yield* play.expect(Locator.testId("offline-outbox-indicator")).toBeAbsent()
        yield* play.expect(Locator.testId("triage-pending-sync-thr_ui_1")).toBeAbsent()
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "renders Settings -> Notifications monochrome @effect/ui panel, toggles preferences/quiet hours, and unregisters devices",
    () =>
      Effect.gen(function*() {
        let settingsState: MobilePushSettingsResult = {
          preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
          devices: [
            {
              deviceId: "ios_play_1",
              platform: "ios",
              deviceName: "Chris iPhone",
              appVersion: "1.4.2",
              bundleId: "com.openagents.mobile",
              apsEnvironment: "production",
              hasPushToken: true,
              pushTokenSuffix: "…9a8b7c6d",
              hasLiveActivityPushToStartToken: true,
              hasLiveActivityUpdateToken: true,
              liveActivityId: "la_play_1",
              preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES },
              lastSeenMs: Date.now() - 60_000,
              updatedMs: Date.now() - 60_000
            }
          ],
          updatedAtMs: Date.now()
        }
        const prefUpdates: Array<Record<string, unknown>> = []
        const removedDevices: Array<string> = []

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/notifications" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Chris Dev",
              email: "chris@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "chrisdev",
              githubScopes: ["repo"]
            })
          ),
          MobilePushSettingsQuery.toLayer(() => Stream.succeed(settingsState)),
          UpdateNotificationPreferencesCommand.toLayer(({ preferences }) => {
            prefUpdates.push(preferences as Record<string, unknown>)
            settingsState = {
              ...settingsState,
              preferences: {
                ...settingsState.preferences,
                ...(preferences.notificationsEnabled !== undefined
                  ? { notificationsEnabled: preferences.notificationsEnabled }
                  : {}),
                ...(preferences.liveActivitiesEnabled !== undefined
                  ? { liveActivitiesEnabled: preferences.liveActivitiesEnabled }
                  : {}),
                ...(preferences.quietHoursEnabled !== undefined
                  ? { quietHoursEnabled: preferences.quietHoursEnabled }
                  : {})
              },
              updatedAtMs: Date.now()
            }
            return Effect.succeed(MobilePushMutationAck.Saved({ settings: settingsState }))
          }),
          UnregisterPushDeviceCommand.toLayer(({ deviceId }) => {
            removedDevices.push(deviceId)
            settingsState = {
              ...settingsState,
              devices: settingsState.devices.filter((d) => d.deviceId !== deviceId),
              updatedAtMs: Date.now()
            }
            return Effect.succeed(MobilePushDeviceRemoveAck.Removed({ deviceId }))
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("settings-nav-notifications")).toExist()
          yield* play.expect(Locator.testId("account-notifications-panel")).toExist()
          yield* play.expect(Locator.testId("notif-device-ios_play_1")).toExist()
          yield* play.expect(Locator.text("Chris iPhone")).toExist()
          // Push and Live Activity state are the device row's hint, not badges.
          yield* play
            .expect(
              Locator.inside(Locator.testId("notif-device-ios_play_1"), Locator.text("Live Activity active"))
            )
            .toExist()
          yield* play.expect(Locator.text("APNs")).toBeAbsent()

          // Enable quiet hours -> reveals start/end Select controls
          yield* play.expect(Locator.testId("notif-quiet-hours-controls")).toBeAbsent()
          yield* play.click(Locator.testId("notif-quiet-hours-switch"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("notif-quiet-hours-controls")).toExist()
          expect(prefUpdates.some((p) => p["quietHoursEnabled"] === true)).toBe(true)

          // Remove registered mobile device
          yield* play.click(Locator.testId("notif-remove-device-ios_play_1"))
          yield* TestClock.adjust("50 millis")
          expect(removedDevices).toEqual(["ios_play_1"])
          yield* play.expect(Locator.testId("notif-device-ios_play_1")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      })
  )
})
