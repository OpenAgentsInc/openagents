/**
 * Tear Effect 4 Model-Based Concurrency & Failover Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Mode-1 + Mode-2 Hybrid Workspace Sync (`#15046`).
 *
 * Drives concurrent:
 *   1. Mode-1-only paired host turns (`cloudSync = false`) -> strictly `0` requests to
 *      `openagents.com` (`mode1CloudLeakViolations === 0`).
 *   2. Mode-2 `OA3E v3` encrypted `SessionHost` mirroring + mobile Passkey `PRF` key-ring
 *      unwrap (`CloudAccountSource`).
 *   3. `(originHostId, originSessionId)` Inbox deduplication across awake <-> sleeping
 *      transitions (`duplicateInboxRowViolations === 0`).
 *   4. Direct `ServerLink` routing (`0` cloud `/api/v1` latency) when paired laptop is
 *      online, seamlessly falling back to decrypted Cloud Mirror + 1-tap `Continue in Cloud`
 *      (`oa-sandbox:trixie-coax` via `https://openagents.com/api/v1`) when lid-closed.
 *
 * Planted bug (`--plant-bug`): `skip-origin-host-session-dedupe` (harness-only, never in
 * shipped code) simulates an unhardened inbox merger that appends Cloud-mirrored rows
 * without checking `(originHostId, originSessionId)` against online `ServerLink` rows.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  EventFeed,
  makeEventFeed,
  makeSessionHost,
  startSessionHostCloudMirrorEffect,
  type SessionHostCloudMirrorHandle,
  type SessionHostShape
} from "../../../packages/agent/src/server/index.ts"
import {
  CLIENT_VAULT_SECRET_CREDENTIAL_ID,
  deriveKekFromPasskeyPrf,
  derivePrfOutputFromClientVaultSecret,
  encodeMirrorBase64Url,
  makeCanonicalOriginKey,
  mergeHybridWorkspaceInbox,
  wrapMirrorKeyWithKek,
  type CloudMirrorKeyRingWire,
  type CloudMirroredSessionWire,
  type LivePairedSessionInput,
  type UnifiedHybridSessionRow,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import type {
  MobileBridgeRpcMethod,
  MobileBridgeRpcParams,
  MobileBridgeRpcResult,
  MobileCloudVaultRecord,
  PairedHostSummary
} from "../src/bridge.ts"
import { CloudAccountSource } from "../src/cloudSource.ts"

export type HybridSyncTearAction =
  | { readonly op: "mode1LocalTurn"; readonly seq: number }
  | { readonly op: "mode2LaptopTurn"; readonly seq: number }
  | { readonly op: "setLaptopOnline"; readonly online: boolean }
  | { readonly op: "refreshMobileInbox" }
  | { readonly op: "mobilePromptOrContinue"; readonly seq: number }

export interface HybridSyncTearReply {
  readonly op: HybridSyncTearAction["op"]
  readonly ok: boolean
}

export interface HybridSyncTearSnapshot {
  readonly laptopOnline: boolean
  readonly hasMode2Session: boolean
  readonly inboxCount: number
  readonly mode1CloudLeakViolations: number
  readonly duplicateInboxRowViolations: number
  readonly onlineCloudRoutingViolations: number
  readonly offlineUnreadableViolations: number
  readonly continueInCloudFailures: number
}

function deterministicBytes(seedByte: number, length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i += 1) {
    out[i] = (seedByte * 31 + i * 17 + 13) & 0xff
  }
  return out
}

async function computeClientVaultPrfBase64Url(
  clientSecret32: Uint8Array,
  saltB64Url: string
): Promise<string> {
  const rawSalt = new Uint8Array(Buffer.from(saltB64Url, "base64url"))
  const prfBytes = await derivePrfOutputFromClientVaultSecret(clientSecret32, rawSalt)
  return encodeMirrorBase64Url(prfBytes)
}

function makeSyncJsonResponse(payload: unknown, status = 200): Response {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    text: () => Promise.resolve(raw),
    json: () => Promise.resolve(typeof payload === "string" ? JSON.parse(payload) : payload)
  } as unknown as Response
}

class HybridWorkspaceSyncTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantSkipDedupeBug: boolean
  private scope!: Scope.Closeable

  private mode1Host!: SessionHostShape
  private mode1Mirror!: SessionHostCloudMirrorHandle
  private mode1SessionId: string | undefined

  private mode2Host!: SessionHostShape
  private mode2Mirror!: SessionHostCloudMirrorHandle
  private mode2SessionId: string | undefined

  private laptopOnline = true
  private vaultRecord: MobileCloudVaultRecord | null = null
  private cloudSource!: CloudAccountSource
  private lastInbox: ReadonlyArray<UnifiedHybridSessionRow> = []

  private keyRing: CloudMirrorKeyRingWire | null = null
  private readonly cloudMirrorByKey = new Map<string, CloudMirroredSessionWire>()
  private readonly cloudConversations = new Map<
    string,
    { readonly id: string; readonly title: string; readonly workspace: string; readonly updatedAtMs: number; revision: number }
  >()

  private inFlightOfflineContinuations = 0
  private mode1CloudLeakViolations = 0
  private duplicateInboxRowViolations = 0
  private onlineCloudRoutingViolations = 0
  private offlineUnreadableViolations = 0
  private continueInCloudFailures = 0

  constructor(seed: bigint, bug?: string) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_450_000_000
      }
    })
    this.plantSkipDedupeBug = bug === "skip-origin-host-session-dedupe"
  }

  async boot(): Promise<void> {
    const self = this
    const accountId = "wos_tear_hybrid_user"
    const clientSecret32 = deterministicBytes(41, 32)
    const mirrorKey32 = deterministicBytes(7, 32)
    const prfSalt = deterministicBytes(19, 32)
    const prfSaltBase64Url = encodeMirrorBase64Url(prfSalt)
    const prfOutB64 = await computeClientVaultPrfBase64Url(clientSecret32, prfSaltBase64Url)
    const prfBytes = Buffer.from(prfOutB64, "base64url")
    const kek32 = await deriveKekFromPasskeyPrf(new Uint8Array(prfBytes), prfSalt)
    const wrapped = await wrapMirrorKeyWithKek({
      mirrorKey32,
      kek32,
      accountId
    })
    self.keyRing = {
      keyEpoch: 1,
      wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
      ivBase64Url: wrapped.ivBase64Url,
      prfSaltBase64Url,
      credentialId: CLIENT_VAULT_SECRET_CREDENTIAL_ID,
      updatedAtMs: 1_766_450_000_000
    }

    const mode1SpyFetch: typeof fetch = async (input) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (urlStr.includes("openagents.com")) {
        self.mode1CloudLeakViolations += 1
      }
      return makeSyncJsonResponse({ error: "forbidden_in_mode1" }, 403)
    }

    const mockCloudFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      const bodyStr = typeof init?.body === "string" ? init.body : ""

      const parsedUrl = new URL(urlStr)
      const pathname = parsedUrl.pathname

      if (
        self.laptopOnline &&
        self.inFlightOfflineContinuations === 0 &&
        pathname === "/api/v1/chat/completions"
      ) {
        self.onlineCloudRoutingViolations += 1
      }

      if (pathname === "/api/auth/me" && method === "GET") {
        return makeSyncJsonResponse({
          authenticated: true,
          accountId,
          email: "tear@openagents.com",
          label: "Tear User",
          credits: { balanceUsdMicros: 25_000_000 }
        })
      }

      if (pathname === "/api/v1/cloud-mirror/key-ring" && method === "GET") {
        return makeSyncJsonResponse({ ok: true, keyRing: self.keyRing })
      }

      if (pathname === "/api/v1/cloud-mirror/sessions" && method === "POST") {
        const up = JSON.parse(bodyStr) as UpsertCloudMirroredSessionRequest
        const key = makeCanonicalOriginKey(up.originHostId, up.originSessionId)
        const prev = self.cloudMirrorByKey.get(key)
        const stored: CloudMirroredSessionWire = {
          ...up,
          ...(prev?.continuedConversationId
            ? { continuedConversationId: prev.continuedConversationId }
            : {})
        }
        self.cloudMirrorByKey.set(key, stored)
        return makeSyncJsonResponse({ ok: true, session: stored })
      }

      if (pathname === "/api/v1/cloud-mirror/sessions" && method === "GET") {
        const list = [...self.cloudMirrorByKey.values()].map(
          ({ oa3eTranscriptWire: _omit, ...summaryOnly }) => summaryOnly
        )
        return makeSyncJsonResponse({ ok: true, sessions: list })
      }

      if (pathname.startsWith("/api/v1/cloud-mirror/sessions/") && method === "GET") {
        const parts = pathname.slice("/api/v1/cloud-mirror/sessions/".length).split("/")
        const hostId = decodeURIComponent(parts[0] ?? "")
        const sesId = decodeURIComponent(parts[1] ?? "")
        const found = self.cloudMirrorByKey.get(makeCanonicalOriginKey(hostId, sesId))
        if (!found) {
          return makeSyncJsonResponse({ error: "not found" }, 404)
        }
        return makeSyncJsonResponse({ ok: true, session: found })
      }

      if (pathname === "/api/v1/cloud-mirror/continue" && method === "POST") {
        const req = JSON.parse(bodyStr) as {
          readonly originHostId: string
          readonly originSessionId: string
          readonly title: string
          readonly cwd?: string
          readonly decryptedItems: ReadonlyArray<unknown>
        }
        const convId = `conv_sbx_${self.cloudConversations.size + 1}`
        self.cloudConversations.set(convId, {
          id: convId,
          title: req.title,
          workspace: req.cwd ?? "~/repo",
          updatedAtMs: Date.now(),
          revision: req.decryptedItems.length
        })
        const key = makeCanonicalOriginKey(req.originHostId, req.originSessionId)
        const existing = self.cloudMirrorByKey.get(key)
        if (existing) {
          self.cloudMirrorByKey.set(key, { ...existing, continuedConversationId: convId })
        }
        return makeSyncJsonResponse(
          {
            ok: true,
            conversationId: convId,
            originHostId: req.originHostId,
            originSessionId: req.originSessionId,
            sandboxImage: "oa-sandbox:trixie-coax",
            hydratedTurns: 1,
            status: "idle"
          },
          201
        )
      }

      if (pathname === "/api/v1/conversations" && method === "GET") {
        return makeSyncJsonResponse({
          conversations: [...self.cloudConversations.values()].map((c) => ({
            ...c,
            executionTarget: "cloud"
          }))
        })
      }

      if (pathname === "/api/v1/sync" && method === "POST") {
        return makeSyncJsonResponse({ ok: true })
      }

      if (pathname === "/api/v1/chat/completions" && method === "POST") {
        return makeSyncJsonResponse({
          choices: [{ message: { content: "Continued in oa-sandbox:trixie-coax via /api/v1." } }]
        })
      }

      return makeSyncJsonResponse({ error: "not found" }, 404)
    }

    const mockRpc = async (
      method: MobileBridgeRpcMethod,
      params: MobileBridgeRpcParams = {}
    ): Promise<MobileBridgeRpcResult> => {
      if (method === "auth.cloudVault") {
        const action = params.vaultAction ?? "get"
        if (action === "clear") {
          self.vaultRecord = null
          return { ok: true, cloudVault: null }
        }
        if (action === "set") {
          self.vaultRecord = params.cloudVault ?? null
          return { ok: true, cloudVault: self.vaultRecord }
        }
        return { ok: true, cloudVault: self.vaultRecord }
      }
      if (method === "auth.passkeyPrf") {
        const prfOutputBase64Url = await computeClientVaultPrfBase64Url(
          clientSecret32,
          params.prfSaltBase64Url ?? ""
        )
        return {
          ok: true,
          prfOutputBase64Url,
          credentialId: params.credentialId ?? CLIENT_VAULT_SECRET_CREDENTIAL_ID
        }
      }
      return { ok: true }
    }

    self.cloudSource = new CloudAccountSource({
      fetchImpl: mockCloudFetch,
      invokeRpc: mockRpc,
      defaultOrigin: "https://openagents.com"
    })
    await self.cloudSource.loginWithAccessToken({
      accessToken: "oa_at_tear_mode2"
    })

    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()

        const fastDriver = {
          createSession: () =>
            Effect.succeed({
              getModel: () => "local/pq4a",
              getProvider: () => "psionic",
              getBaseUrl: () => "http://127.0.0.1:8093/v1",
              getPermissionMode: () => "ask",
              runTurn: () => Effect.succeed({ text: "Completed local turn." })
            })
        }

        const feed1 = yield* makeEventFeed().pipe(Scope.provide(self.scope))
        self.mode1Host = yield* makeSessionHost({
          serverId: "srv_work_mac_mode1",
          defaultDirectory: "/workspace/work-private",
          driver: fastDriver
        }).pipe(Effect.provideService(EventFeed, feed1), Scope.provide(self.scope))

        self.mode1Mirror = yield* startSessionHostCloudMirrorEffect({
          enabled: false,
          originHostId: "srv_work_mac_mode1",
          syncOriginUrl: "https://openagents.com",
          getBearerToken: () => Effect.succeed("oa_at_tear_mode2"),
          mirrorKey32,
          sessionHost: self.mode1Host,
          eventFeed: feed1,
          fetchImpl: mode1SpyFetch,
          includeGitHandoffCheckpoint: false
        }).pipe(Scope.provide(self.scope))

        const feed2 = yield* makeEventFeed().pipe(Scope.provide(self.scope))
        self.mode2Host = yield* makeSessionHost({
          serverId: "srv_personal_laptop_mode2",
          defaultDirectory: "/workspace/personal-app",
          driver: fastDriver
        }).pipe(Effect.provideService(EventFeed, feed2), Scope.provide(self.scope))

        self.mode2Mirror = yield* startSessionHostCloudMirrorEffect({
          enabled: true,
          originHostId: "srv_personal_laptop_mode2",
          hostName: "Personal MacBook",
          syncOriginUrl: "https://openagents.com",
          getBearerToken: () => Effect.succeed("oa_at_tear_mode2"),
          mirrorKey32,
          sessionHost: self.mode2Host,
          eventFeed: feed2,
          fetchImpl: mockCloudFetch,
          includeGitHandoffCheckpoint: false
        }).pipe(Scope.provide(self.scope))
      })
    )
  }

  private async buildCurrentInbox(): Promise<ReadonlyArray<UnifiedHybridSessionRow>> {
    const pairedHosts: ReadonlyArray<PairedHostSummary> = [
      {
        hostId: "srv_work_mac_mode1",
        displayName: "Work Mac",
        authority: "192.168.1.10:49375",
        platform: "darwin",
        version: "0.6.0",
        deviceId: "dev_1",
        expiresAt: "2028-01-01T00:00:00.000Z",
        candidateUrls: [{ kind: "lan", url: "http://192.168.1.10:49375" }],
        reachability: "connected"
      },
      {
        hostId: "srv_personal_laptop_mode2",
        displayName: "Personal MacBook",
        authority: "192.168.1.11:49375",
        platform: "darwin",
        version: "0.6.0",
        deviceId: "dev_1",
        expiresAt: "2028-01-01T00:00:00.000Z",
        candidateUrls: [{ kind: "lan", url: "http://192.168.1.11:49375" }],
        reachability: this.laptopOnline ? "connected" : "offline"
      }
    ]

    const [m1List, m2List] = await this.sched.run(
      Effect.all([this.mode1Host.listSessions(), this.mode2Host.listSessions()])
    )
    const liveSessions: Array<LivePairedSessionInput> = [
      ...m1List.map((s) => ({
        hostId: "srv_work_mac_mode1",
        hostName: "Work Mac",
        sessionId: s.id,
        title: `Session ${s.id.slice(0, 8)}`,
        status: s.status,
        model: s.model,
        cwd: s.cwd,
        updatedAt: s.updatedAt,
        turns: s.turns,
        latestSeq: s.latestSeq
      })),
      ...(this.laptopOnline
        ? m2List.map((s) => ({
            hostId: "srv_personal_laptop_mode2",
            hostName: "Personal MacBook",
            sessionId: s.id,
            title: `Session ${s.id.slice(0, 8)}`,
            status: s.status,
            model: s.model,
            cwd: s.cwd,
            updatedAt: s.updatedAt,
            turns: s.turns,
            latestSeq: s.latestSeq
          }))
        : [])
    ]

    const { mirroredSessions, cloudSandboxSessions } =
      await this.cloudSource.refreshCloudSessions()

    const merged = mergeHybridWorkspaceInbox({
      pairedHosts,
      liveSessions,
      mirroredSessions,
      cloudSandboxSessions
    })

    if (this.plantSkipDedupeBug && this.laptopOnline && mirroredSessions.length > 0) {
      // Harness-only bug injection: simulate naive append without (originHostId, originSessionId) dedupe
      const extraDupes: Array<UnifiedHybridSessionRow> = mirroredSessions.map((m) => ({
        canonicalKey: `bug_dup::${makeCanonicalOriginKey(m.originHostId, m.originSessionId)}`,
        sourceKind: "cloud_mirror",
        controlMode: "cached_offline",
        routeTarget: "continue_in_cloud_required",
        hostId: m.originHostId,
        hostName: m.hostName,
        sessionId: m.originSessionId,
        originHostId: m.originHostId,
        originSessionId: m.originSessionId,
        title: m.title,
        status: "idle",
        model: m.model,
        cwd: m.cwd,
        updatedAt: m.updatedAt,
        updatedAtMs: m.updatedAtMs,
        turns: m.turns,
        latestSeq: m.latestSeq,
        pendingApprovalCount: 0,
        canContinueInCloud: true
      }))
      return [...merged, ...extraDupes]
    }
    return merged
  }

  act(action: HybridSyncTearAction): Promise<HybridSyncTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `hybridSync:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          switch (action.op) {
            case "mode1LocalTurn": {
              if (!self.mode1SessionId) {
                const created = yield* self.mode1Host.createSession({}, "/workspace/work-private")
                self.mode1SessionId = created.id
              }
              yield* self.mode1Host
                .promptSession(self.mode1SessionId, {
                  prompt: `Local confidential turn ${action.seq}`
                })
                .pipe(Effect.ignore)
              yield* Effect.sleep("5 millis")
              yield* self.mode1Mirror.syncAllNow()
              if (self.cloudMirrorByKey.has(`srv_work_mac_mode1::${self.mode1SessionId ?? ""}`)) {
                self.mode1CloudLeakViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "mode2LaptopTurn": {
              if (!self.mode2SessionId) {
                const created = yield* self.mode2Host.createSession({}, "/workspace/personal-app")
                self.mode2SessionId = created.id
              }
              yield* self.mode2Host
                .promptSession(self.mode2SessionId, {
                  prompt: `Synced laptop turn ${action.seq}`
                })
                .pipe(Effect.ignore)
              yield* Effect.sleep("5 millis")
              yield* self.mode2Mirror.syncAllNow()
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: true }
            }

            case "setLaptopOnline": {
              self.laptopOnline = action.online
              return { op: action.op, ok: true }
            }

            case "refreshMobileInbox": {
              const inbox = yield* Effect.promise(() => self.buildCurrentInbox())
              self.lastInbox = inbox
              const seenOriginPairs = new Set<string>()
              for (const row of inbox) {
                if (row.sourceKind === "cloud_sandbox") continue
                const pairKey = makeCanonicalOriginKey(row.originHostId, row.originSessionId)
                if (seenOriginPairs.has(pairKey)) {
                  self.duplicateInboxRowViolations += 1
                }
                seenOriginPairs.add(pairKey)
              }
              return { op: action.op, ok: true }
            }

            case "mobilePromptOrContinue": {
              if (!self.mode2SessionId) return { op: action.op, ok: false }
              const onlineAtStart = self.laptopOnline
              const inbox = yield* Effect.promise(() => self.buildCurrentInbox())
              self.lastInbox = inbox
              const seenOriginPairs = new Set<string>()
              for (const row of inbox) {
                if (row.sourceKind === "cloud_sandbox") continue
                const pairKey = makeCanonicalOriginKey(row.originHostId, row.originSessionId)
                if (seenOriginPairs.has(pairKey)) {
                  self.duplicateInboxRowViolations += 1
                }
                seenOriginPairs.add(pairKey)
              }

              const targetRow = inbox.find(
                (r) =>
                  r.originHostId === "srv_personal_laptop_mode2" &&
                  r.originSessionId === self.mode2SessionId &&
                  r.sourceKind !== "cloud_sandbox"
              )
              if (!targetRow) {
                if (!onlineAtStart && !self.laptopOnline) {
                  self.offlineUnreadableViolations += 1
                }
                return { op: action.op, ok: false }
              }

              if (targetRow.routeTarget === "server_link_direct") {
                yield* self.mode2Host
                  .promptSession(self.mode2SessionId, {
                    prompt: `Direct ServerLink prompt ${action.seq}`
                  })
                  .pipe(Effect.ignore)
                yield* Effect.sleep("5 millis")
                yield* self.mode2Mirror.syncAllNow()
                yield* Effect.sleep("5 millis")
                return { op: action.op, ok: true }
              }

              // Laptop was lid-closed / offline when inbox resolved -> read decrypted OA3E v3 transcript & Continue in Cloud
              self.inFlightOfflineContinuations += 1
              try {
                const detailRes = yield* Effect.tryPromise({
                  try: () =>
                    self.cloudSource.loadMirroredSessionDetail(
                      "srv_personal_laptop_mode2",
                      self.mode2SessionId!
                    ),
                  catch: () => null
                }).pipe(Effect.orElseSucceed(() => null))

                if (!detailRes) {
                  self.offlineUnreadableViolations += 1
                  return { op: action.op, ok: false }
                }

                const continuedRes = yield* Effect.tryPromise({
                  try: () =>
                    self.cloudSource.continueInCloud({
                      originHostId: "srv_personal_laptop_mode2",
                      originSessionId: self.mode2SessionId!,
                      prompt: `Continue in Cloud turn ${action.seq}`
                    }),
                  catch: () => null
                }).pipe(Effect.orElseSucceed(() => null))

                if (
                  !continuedRes ||
                  continuedRes.sandboxImage !== "oa-sandbox:trixie-coax" ||
                  !continuedRes.assistantReply
                ) {
                  self.continueInCloudFailures += 1
                  return { op: action.op, ok: false }
                }
                return { op: action.op, ok: true }
              } finally {
                self.inFlightOfflineContinuations -= 1
              }
            }
          }
        })
      )
    )
  }

  snapshot(): HybridSyncTearSnapshot {
    return {
      laptopOnline: this.laptopOnline,
      hasMode2Session: this.mode2SessionId !== undefined,
      inboxCount: this.lastInbox.length,
      mode1CloudLeakViolations: this.mode1CloudLeakViolations,
      duplicateInboxRowViolations: this.duplicateInboxRowViolations,
      onlineCloudRoutingViolations: this.onlineCloudRoutingViolations,
      offlineUnreadableViolations: this.offlineUnreadableViolations,
      continueInCloudFailures: this.continueInCloudFailures
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const hybridSyncHost = host<
  HybridWorkspaceSyncTearHarness,
  HybridSyncTearAction,
  HybridSyncTearReply,
  HybridSyncTearSnapshot
>({
  open: async (ctx) => {
    const h = new HybridWorkspaceSyncTearHarness(ctx.seed, ctx.bug)
    await h.boot()
    return h
  },
  act: (h, a) => h.act(a),
  observe: (h) => h.snapshot(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  HybridSyncTearAction,
  { seq: number },
  { host: typeof hybridSyncHost }
>({
  id: "hybrid-workspace-sync-mode1-mode2",
  bug: "skip-origin-host-session-dedupe",
  maxSteps: 14,
  concurrency: 2,
  hosts: { host: hybridSyncHost },
  state: () => ({ seq: 0 }),
  choices(w): Choice<HybridSyncTearAction>[] {
    const obs = w.snapshots.host
    const seq = w.state.seq
    const out: Choice<HybridSyncTearAction>[] = [
      choice({ op: "mode1LocalTurn", seq }, 4),
      choice({ op: "mode2LaptopTurn", seq }, 6),
      choice({ op: "refreshMobileInbox" }, 5)
    ]
    if (obs.hasMode2Session) {
      out.push(
        choice({ op: "setLaptopOnline", online: !obs.laptopOnline }, 5),
        choice({ op: "mobilePromptOrContinue", seq }, 7)
      )
    }
    return out
  },
  act(w, a) {
    w.state.seq += 1
    w.hosts.host.send(a)
  },
  check(w) {
    const obs = w.snapshots.host
    expect(obs.mode1CloudLeakViolations, "mode1-zero-cloud-packets").toEqual(0)
    expect(obs.duplicateInboxRowViolations, "zero-duplicate-origin-host-session-rows").toEqual(0)
    expect(obs.onlineCloudRoutingViolations, "online-paired-host-direct-serverlink").toEqual(0)
    expect(obs.offlineUnreadableViolations, "lid-closed-cloud-mirror-readable").toEqual(0)
    expect(obs.continueInCloudFailures, "continue-in-cloud-sandbox-succeeds").toEqual(0)
    assert(obs.duplicateInboxRowViolations === 0, "unique-origin-host-session-in-inbox")
  }
})
