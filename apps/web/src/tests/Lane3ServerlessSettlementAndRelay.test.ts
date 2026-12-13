/**
 * End-to-End Verification Suite for Lane 3:
 *   1. `POST /api/mesh/v1/pylons/announce` -> `listRoutingCandidates` -> `getPylonRouterReputation`
 *      strike eviction + `DELETE /api/mesh/v1/pylons/:id` owner check + `POST /api/mesh/v1/pylons/cache-affinity`
 *      + `POST /api/xp/canary/epochs` + `fetchActivePylonBeacons` (`kind: 30200` -> `EOSE`).
 *   2. `PLANE_3` OACI turn (Tier-1 `"open"` unquoted + mandatory `binding_signature_b64` PQ verification +
 *      60s singleton `/v1/oaci/keys` cache) -> `onSwarmTurnCompleted` -> `meshService.settleSwarmTurn`
 *      (atomic 4-leg USD credit split paying Pylon operator + Surgical LoRA author + validator +
 *      `deductAccountCreditsInTx` `alreadyDeducted` idempotency) + `3193` / `3194` WSS relay publish.
 *   3. `OO-22` `FleetTcoWakeupController` `31991` WSS publish + `recommendedTpuOverflowPct` -> `OaFleetRouter`
 *      + `ensureFreshHealth` SWR (`fleetBackendHealth`).
 *   4. `PLANE_0_OWNED` signed `HA_INFER` headers (`X-OA-Host-Id`, `X-OA-Grant-Id`, `X-OA-Device-Pubkey`,
 *      `X-OA-Grant-Epoch`, `X-OA-Timestamp-Ms`, `X-OA-Request-Id`, `X-OA-Signature`) + `VERCEL === "1"`
 *      `100.64.0.0/10` Tailscale skip unless public HTTPS tunnel is present.
 *   5. Mode S2 split stage-0 dispatch (`x-psionic-topology-gen`, `x-psionic-split-stages`, `x-oa-split-stages`,
 *      `x-oa-topology-gen`, no failover to stage 1) & Mode S3 `mesh-moa` streaming (multi-chunk consensus
 *      deltas, live reducer SSE stream, and `defaultMoaExecVerifier` `<exec_call>`/`<exec_result>` integrity).
 */
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { createNewSeederIdentity, createSignedSeederLinkEvent } from "@openagentsinc/agent"
import { computeAttBindingV2, type AttBindingV2Input } from "@openagentsinc/shared/att-verifier.ts"
import {
  OA3E_SUITE_ORTHOGONAL_XCP,
  OACI_ATT_V2_CTX_BYTES,
  OACI_SIG_HASH_SHRINCS,
  OACI_USAGE_CTX_BYTES,
  base64ToBytes,
  bytesToBase64,
  computeOaciBlindUsageDigest,
  createFreshShrincsState,
  oaciOrthoXmhKeygen,
  openOa3eHwPsk,
  p256PublicFromSecret,
  padOaciChunk,
  sealOaciResponseChunk,
  shrincsKeygen,
  signOaciDigest
} from "@openagentsinc/shared/e2ee-v3.ts"
import {
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { buildPylonVerdictEvent } from "@openagentsinc/shared/pylon-xp.ts"
import {
  Sha256,
  bytesToHex,
  sha256Hex,
  utf8Encode
} from "@openagentsinc/shared/sha256.ts"
import { generateNostrKeypair, SWARM_XP_KINDS } from "@openagentsinc/shared/swarm-xp.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  derivePlane0GrantSecret32,
  projectOwnedHostCandidates,
  PYLON_PROD_MASK_DENSE_SPLIT,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  type DesktopHostPresenceWithInferAuth
} from "../server/lib/inferenceUpstreamDispatch.ts"
import {
  defaultMoaExecVerifier,
  verifyMoaCandidate
} from "../server/lib/meshMoaCoordinator.ts"
import {
  makeNostrRelayPublisher,
  PYLON_BEACON_KIND,
  type NostrWebSocketLike,
  type WebSocketFactory
} from "../server/lib/nostrRelayPublisher.ts"
import { buildFleetBackendsFromEnv, OaFleetRouter } from "../server/lib/oaFleetRouter.ts"
import { makeSwarmDualLedgerSettler } from "../server/lib/swarmDualLedgerSettlement.ts"
import { MeshService } from "../server/MeshService.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { MeshRoutes } from "../server/routes/meshRoutes.ts"
import { SwarmXpRoutes } from "../server/routes/swarmXpRoutes.ts"
import { SwarmXpRewardsService } from "../server/SwarmXpRewardsService.ts"

const TEST_SECRET = "lane3-test-session-secret-0123456789abcdef"
const INTERNAL_SECRET = "lane3-internal-tco-admin-secret"
const MODEL_ROOT = "ab".repeat(32)
const RELEASE_ID = "ef".repeat(32)

const activeServers: Array<http.Server> = []

const listenEphemeral = async (srv: http.Server): Promise<{ readonly port: number; readonly baseUrl: string }> => {
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => resolve())
  })
  activeServers.push(srv)
  const addr = srv.address() as AddressInfo
  return { port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` }
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (srv) {
      srv.closeAllConnections()
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
})

const makeBearer = (accountId: string, orgId?: string): string =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      kind: "person",
      label: accountId,
      workosUserId: `wos_${accountId}`,
      email: `${accountId}@openagents.test`,
      ...(orgId ? { organizationId: orgId } : {})
    },
    TEST_SECRET
  )}`

const deterministicBytes = (len: number, tag: number): Uint8Array => {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = (tag * 37 + i * 13 + 7) & 0xff
  return out
}

interface MockNostrRelay {
  readonly publishedEvents: Array<SignedNostrEvent>
  readonly reqFilters: Array<Record<string, unknown>>
  readonly seedBeacons: Array<SignedNostrEvent>
  readonly factory: WebSocketFactory
}

const createMockNostrRelay = (initialBeacons: ReadonlyArray<SignedNostrEvent> = []): MockNostrRelay => {
  const publishedEvents: Array<SignedNostrEvent> = []
  const reqFilters: Array<Record<string, unknown>> = []
  const seedBeacons = [...initialBeacons]

  const factory: WebSocketFactory = () => {
    const listeners: Record<string, Array<(ev: { readonly data: unknown }) => void>> = {
      open: [],
      message: [],
      error: [],
      close: []
    }
    const ws: NostrWebSocketLike = {
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      addEventListener(type, fn) {
        listeners[type]?.push(fn)
      },
      send(rawData: string) {
        const parsed = JSON.parse(rawData) as ReadonlyArray<unknown>
        const emitMsg = (payload: unknown) => {
          const ev = { data: JSON.stringify(payload) }
          if (ws.onmessage) ws.onmessage(ev)
          for (const fn of listeners["message"] ?? []) fn(ev)
        }
        if (parsed[0] === "EVENT" && typeof parsed[1] === "object" && parsed[1] !== null) {
          const evObj = parsed[1] as SignedNostrEvent
          publishedEvents.push(evObj)
          queueMicrotask(() => emitMsg(["OK", evObj.id, true, ""]))
        } else if (parsed[0] === "REQ" && typeof parsed[1] === "string") {
          const subId = parsed[1]
          if (typeof parsed[2] === "object" && parsed[2] !== null) {
            reqFilters.push(parsed[2] as Record<string, unknown>)
          }
          queueMicrotask(() => {
            for (const b of seedBeacons) {
              emitMsg(["EVENT", subId, b])
            }
            emitMsg(["EOSE", subId])
          })
        }
      },
      close() {
        const ev = { data: "" }
        if (ws.onclose) ws.onclose(ev)
        for (const fn of listeners["close"] ?? []) fn(ev)
      }
    }
    queueMicrotask(() => {
      const ev = { data: "" }
      if (ws.onopen) ws.onopen(ev)
      for (const fn of listeners["open"] ?? []) fn(ev)
    })
    return ws
  }

  return { publishedEvents, reqFilters, seedBeacons, factory }
}

/**
 * Stateful in-memory simulator of our Convex internal functions (`accounts:deductCreditsInternal`
 * with `by_account_turn` idempotency, `mesh:settleSwarmTurnAtomicInternal`, `mesh:getSwarmWithheldCountInternal`,
 * `mesh:getFleetTcoWakeupStateInternal`, `mesh:saveFleetTcoWakeupStateInternal`,
 * `mesh:listFleetBackendHealthInternal`, `mesh:upsertFleetBackendHealthBatchInternal`).
 */
const createMockLane3ConvexAdmin = () => {
  const balances = new Map<string, number>()
  const debitByAccountTurn = new Map<string, number>()
  const grantedIds = new Set<string>()
  const settlementsByReceipt = new Map<string, Record<string, unknown>>()
  const withheldCounts = new Map<string, number>()
  const wakeupStates = new Map<string, Record<string, unknown>>()
  const backendHealth = new Map<string, Record<string, unknown>>()
  let atomicSettlementCalls = 0

  const seedBalance = (accountId: string, micros: number) => {
    balances.set(accountId, (balances.get(accountId) ?? 0) + micros)
  }

  const getBalance = (accountId: string): number => balances.get(accountId) ?? 0

  const deductInTx = (accountId: string, amountMicros: number, turnId?: string) => {
    const cleanTurn = turnId?.trim() ?? ""
    if (cleanTurn.length > 0) {
      const existing = debitByAccountTurn.get(`${accountId}::${cleanTurn}`)
      if (existing !== undefined) {
        return {
          ok: true,
          deductedMicros: existing,
          alreadyDeducted: true,
          balanceAfterMicros: getBalance(accountId)
        }
      }
    }
    const cur = getBalance(accountId)
    if (cur < amountMicros) {
      return { ok: false, deductedMicros: 0, alreadyDeducted: false, balanceAfterMicros: cur }
    }
    const next = cur - amountMicros
    balances.set(accountId, next)
    if (cleanTurn.length > 0) {
      debitByAccountTurn.set(`${accountId}::${cleanTurn}`, amountMicros)
    }
    return { ok: true, deductedMicros: amountMicros, alreadyDeducted: false, balanceAfterMicros: next }
  }

  const grantInTx = (accountId: string, grantId: string, amountMicros: number) => {
    if (grantedIds.has(grantId)) {
      return { ok: true, alreadyGranted: true }
    }
    grantedIds.add(grantId)
    balances.set(accountId, getBalance(accountId) + amountMicros)
    return { ok: true, alreadyGranted: false }
  }

  const playgroundCkpts: Array<Record<string, unknown>> = []
  const swarmPylonDocs = new Map<string, Record<string, unknown>>()

  const client: Pick<ConvexAdminClientApi, "query" | "mutation"> = {
    query: <A = unknown>(name: string, args: Record<string, unknown> = {}) =>
      Effect.sync(() => {
        if (name === "mesh:getSwarmWithheldCountInternal") {
          return {
            accountId: String(args["accountId"]),
            withheldCount: withheldCounts.get(String(args["accountId"])) ?? 0
          } as unknown as A
        }
        if (name === "mesh:getFleetTcoWakeupStateInternal") {
          return (wakeupStates.get(String(args["stateKey"])) ?? null) as unknown as A
        }
        if (name === "mesh:listFleetBackendHealthInternal") {
          const sinceMs = typeof args["sinceMs"] === "number" ? args["sinceMs"] : 0
          const rows = Array.from(backendHealth.values()).filter(
            (r) => Number(r["checkedAtMs"] ?? 0) >= sinceMs
          )
          return rows as unknown as A
        }
        if (name === "mesh:listActiveSwarmPylonsInternal") {
          return Array.from(swarmPylonDocs.values()).map((pylon) => ({
            pylon,
            affinity: null
          })) as unknown as A
        }
        if (name === "mesh:listPlaygroundCheckpointsByOrgInternal") {
          const orgId = String(args["orgId"] ?? "")
          return playgroundCkpts.filter((c) => c["orgId"] === orgId) as unknown as A
        }
        if (name === "mesh:getPlaygroundCheckpointInternal") {
          const orgId = String(args["orgId"] ?? "")
          const checkpointId = String(args["checkpointId"] ?? "")
          return (
            playgroundCkpts.find(
              (c) => c["orgId"] === orgId && c["checkpointId"] === checkpointId
            ) ?? null
          ) as unknown as A
        }
        if (name.includes(":list")) {
          return [] as unknown as A
        }
        return null as unknown as A
      }),
    mutation: <A = unknown>(name: string, args: Record<string, unknown> = {}) =>
      Effect.sync(() => {
        if (name === "accounts:deductCreditsInternal") {
          return deductInTx(
            String(args["accountId"]),
            Number(args["amountMicros"]),
            typeof args["turnId"] === "string" ? args["turnId"] : undefined
          ) as unknown as A
        }
        if (name === "mesh:upsertSwarmPylonInternal") {
          const pylonId = String(args["pylonId"])
          const doc = { ...args }
          swarmPylonDocs.set(pylonId, doc)
          return doc as unknown as A
        }
        if (name === "mesh:removeSwarmPylonInternal") {
          const pylonId = String(args["pylonId"])
          const removed = swarmPylonDocs.delete(pylonId)
          return { ok: true, removed } as unknown as A
        }
        if (name === "mesh:upsertPlaygroundCheckpointInternal") {
          const idx = playgroundCkpts.findIndex(
            (c) =>
              c["orgId"] === args["orgId"] && c["checkpointId"] === args["checkpointId"]
          )
          const doc = { ...args }
          if (idx >= 0) playgroundCkpts[idx] = doc
          else playgroundCkpts.push(doc)
          return doc as unknown as A
        }
        if (name === "mesh:settleSwarmTurnAtomicInternal") {
          atomicSettlementCalls += 1
          const receiptId = String(args["receiptId"])
          const existing = settlementsByReceipt.get(receiptId)
          if (existing) {
            return { ok: true, idempotentReplay: true, settlement: existing } as unknown as A
          }
          const buyerAccountId = String(args["buyerAccountId"])
          const effectiveDebit = Number(args["totalBuyerDebitMicros"] ?? 0)
          const turnId = typeof args["turnId"] === "string" ? args["turnId"] : `swarm_turn:${receiptId}`
          let buyerBalanceAfterMicros = getBalance(buyerAccountId)
          let buyerDebitedMicros = 0
          if (effectiveDebit > 0) {
            const ded = deductInTx(buyerAccountId, effectiveDebit, turnId)
            if (!ded.ok && args["enforceBalance"] === true) {
              return {
                ok: false,
                code: "insufficient_credits",
                idempotentReplay: false,
                settlement: null
              } as unknown as A
            }
            buyerDebitedMicros = ded.deductedMicros
            buyerBalanceAfterMicros = ded.balanceAfterMicros
          }
          const grantLegs = (args["grantLegs"] as ReadonlyArray<{
            readonly legKey: string
            readonly role: string
            readonly stageIdx: number
            readonly recipientAccountId: string | null
            readonly allocatedMicros: number
            readonly isWithheld: boolean
          }>) ?? []
          let totalCreditedMicros = 0
          let totalWithheldMicros = 0
          const materializedLegs = grantLegs.map((leg) => {
            if (leg.isWithheld) {
              totalWithheldMicros += leg.allocatedMicros
              if (leg.recipientAccountId) {
                withheldCounts.set(
                  leg.recipientAccountId,
                  (withheldCounts.get(leg.recipientAccountId) ?? 0) + 1
                )
              }
              return {
                legKey: leg.legKey,
                role: leg.role,
                stageIdx: leg.stageIdx,
                recipientAccountId: leg.recipientAccountId,
                allocatedMicros: leg.allocatedMicros,
                paidMicros: 0,
                withheldMicros: leg.allocatedMicros,
                status: "withheld"
              }
            }
            if (leg.role === "platform" || !leg.recipientAccountId) {
              return {
                legKey: leg.legKey,
                role: "platform",
                stageIdx: 0,
                recipientAccountId: null,
                allocatedMicros: leg.allocatedMicros,
                paidMicros: leg.allocatedMicros,
                withheldMicros: 0,
                status: "retained_platform"
              }
            }
            const gRes = grantInTx(leg.recipientAccountId, leg.legKey, leg.allocatedMicros)
            totalCreditedMicros += leg.allocatedMicros
            return {
              legKey: leg.legKey,
              role: leg.role,
              stageIdx: leg.stageIdx,
              recipientAccountId: leg.recipientAccountId,
              allocatedMicros: leg.allocatedMicros,
              paidMicros: leg.allocatedMicros,
              withheldMicros: 0,
              status: gRes.alreadyGranted ? "already_credited" : "credited"
            }
          })
          const doc = {
            receiptId,
            verdict: args["verdict"],
            buyerAccountId,
            buyerDebitedMicros,
            buyerBalanceAfterMicros,
            plan: args["plan"],
            legs: materializedLegs,
            totalCreditedMicros,
            totalWithheldMicros,
            settledAtMs: args["nowMs"]
          }
          settlementsByReceipt.set(receiptId, doc)
          return { ok: true, idempotentReplay: false, settlement: doc } as unknown as A
        }
        if (name === "mesh:saveFleetTcoWakeupStateInternal") {
          const key = String(args["stateKey"])
          wakeupStates.set(key, { ...args })
          return { ...args } as unknown as A
        }
        if (name === "mesh:upsertFleetBackendHealthBatchInternal") {
          const items = (args["items"] as ReadonlyArray<Record<string, unknown>>) ?? []
          for (const item of items) {
            backendHealth.set(String(item["backendId"]), item)
          }
          return { updatedCount: items.length } as unknown as A
        }
        return { ok: true } as unknown as A
      })
  }

  return {
    client: client as ConvexAdminClientApi,
    seedBalance,
    getBalance,
    getAtomicSettlementCalls: () => atomicSettlementCalls,
    wakeupStates,
    backendHealth
  }
}

const startOpenTierOaciPylon = async (opts: {
  readonly pylonPubkey: string
  readonly loraSha256?: string | null
  readonly tamperBindingSig?: boolean
  readonly logitCommitSha256?: string
}) => {
  const orthoKp = oaciOrthoXmhKeygen(deterministicBytes(128, 5))
  const p256SignSk = deterministicBytes(32, 17)
  p256SignSk[0] = 0x22
  const p256SignPk = p256PublicFromSecret(p256SignSk)
  const shrincsKp = shrincsKeygen(deterministicBytes(48, 23))
  const shrincsState = createFreshShrincsState()

  const loraHex = opts.loraSha256 ?? null
  const binding: AttBindingV2Input = {
    endpointIdentityPk: opts.pylonPubkey,
    oa3eKemPk: bytesToHex(orthoKp.publicKey),
    hwPskPk: null,
    releaseEventId: RELEASE_ID,
    modelMerkleRoot: MODEL_ROOT,
    loraSha256: loraHex
  }
  const attDigest = computeAttBindingV2(binding)!
  const bindingSig = signOaciDigest(attDigest, OACI_ATT_V2_CTX_BYTES, {
    sigAlg: OACI_SIG_HASH_SHRINCS,
    shrincsState,
    shrincsSecretKey80: shrincsKp.secretKey
  })
  if (opts.tamperBindingSig) {
    bindingSig[4] = bindingSig[4]! ^ 0xff
  }

  let keysFetchCount = 0
  let chatCount = 0
  const commitHex = opts.logitCommitSha256 ?? "77".repeat(32)

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/oaci/keys") {
      keysFetchCount += 1
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          suite_id: OA3E_SUITE_ORTHOGONAL_XCP,
          at_level: "open",
          endpoint_id_pk: opts.pylonPubkey,
          release_event_id: RELEASE_ID,
          model_merkle_root: MODEL_ROOT,
          lora_sha256: loraHex,
          oa3e_kem_pk_b64: bytesToBase64(orthoKp.publicKey),
          binding_sig_alg: OACI_SIG_HASH_SHRINCS,
          binding_signature_b64: bytesToBase64(bindingSig),
          receipt_verifier_keys: {
            p256_pk_b64: bytesToBase64(p256SignPk),
            shrincs_pk_b64: bytesToBase64(shrincsKp.publicKey)
          }
        })
      )
      return
    }
    if (req.method === "POST" && req.url === "/v1/oaci/chat/completions") {
      chatCount += 1
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          readonly routing_aad: {
            readonly request_id: string
            readonly pad_bucket_bytes: number
            readonly model_merkle_root: string
            readonly lora_sha256: string | null
          }
          readonly routing_aad_jcs: string
          readonly oa3e_envelope_b64: string
        }
        const opened = openOa3eHwPsk(base64ToBytes(body.oa3e_envelope_b64), {
          aad: utf8Encode(body.routing_aad_jcs),
          recipientSecretKeyRaw: orthoKp.secretKey
        })
        const requestId = body.routing_aad.request_id
        const bucket = body.routing_aad.pad_bucket_bytes
        const framesHasher = new Sha256()
        const sseLines: Array<string> = [
          `data: ${JSON.stringify({ type: "ir7_commit", logit_commit_sha256: commitHex })}\n\n`
        ]

        const deltas = ["Open ", "tier ", "PQ settled."]
        deltas.forEach((tok, k) => {
          const sealedChunk = sealOaciResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId,
            chunkIndex: k,
            isFinal: false,
            paddedPlaintext: padOaciChunk(utf8Encode(tok), bucket)
          })
          framesHasher.update(sealedChunk.frame)
          sseLines.push(
            `data: ${JSON.stringify({
              type: "chunk",
              k,
              is_final: false,
              frame_b64: bytesToBase64(sealedChunk.frame)
            })}\n\n`
          )
        })

        const usageObj = {
          finish_reason: "stop",
          prompt_tokens: 1_000,
          completion_tokens: 500,
          cached_tokens: 0
        }
        const sealedUsage = sealOaciResponseChunk({
          kResp32: opened.subkeys.kResp,
          nRespPrefix16: opened.subkeys.nRespPrefix,
          requestId,
          chunkIndex: deltas.length,
          isFinal: true,
          paddedPlaintext: padOaciChunk(utf8Encode(JSON.stringify(usageObj)), bucket)
        })
        sseLines.push(
          `data: ${JSON.stringify({
            type: "encrypted_usage",
            k: deltas.length,
            is_final: true,
            frame_b64: bytesToBase64(sealedUsage.frame)
          })}\n\n`
        )

        const receipt = {
          request_id: requestId,
          routing_aad_sha256: sha256Hex(utf8Encode(body.routing_aad_jcs)),
          at_level: "open" as const,
          model_merkle_root: body.routing_aad.model_merkle_root,
          lora_sha256: body.routing_aad.lora_sha256,
          prompt_tokens: 1_000,
          completion_tokens: 500,
          cached_tokens: 0,
          finish_reason: "stop",
          chunk_count: deltas.length,
          frames_sha256: framesHasher.digestHex(),
          sealed_usage_sha256: sha256Hex(sealedUsage.frame),
          logit_commit_sha256: commitHex,
          issued_at_ms: 1_765_600_000_000
        }
        const rSig = signOaciDigest(
          computeOaciBlindUsageDigest(receipt),
          OACI_USAGE_CTX_BYTES,
          {
            sigAlg: OACI_SIG_HASH_SHRINCS,
            shrincsState,
            shrincsSecretKey80: shrincsKp.secretKey
          }
        )
        sseLines.push(
          `data: ${JSON.stringify({
            type: "blind_usage",
            receipt,
            sig_alg: OACI_SIG_HASH_SHRINCS,
            signature_b64: bytesToBase64(rSig)
          })}\n\ndata: [DONE]\n\n`
        )
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.end(sseLines.join(""))
      })
      return
    }
    res.writeHead(404).end()
  })

  const { baseUrl } = await listenEphemeral(server)
  return {
    baseUrl,
    oaciKeysUrl: `${baseUrl}/v1/oaci/keys`,
    getKeysFetchCount: () => keysFetchCount,
    getChatCount: () => chatCount
  }
}

describe("Lane 3 Serverless State, Atomic Settlement, WSS Relay & Inference Seams", () => {
  it("1. mounts PLANE_3 HTTP discovery + canary epoch routes, ingests WSS kind:30200 beacons, and evicts struck Pylons via live getPylonRouterReputation", async () => {
    const beaconSigner = generateNostrKeypair()
    const signedBeacon = signNostrEvent(
      {
        kind: PYLON_BEACON_KIND,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ["d", `pylon:${beaconSigner.pubkeyHex.slice(0, 16)}`],
          ["t", "oa:pylon-beacon:v2"],
          ["endpoint", "https://beacon-pylon.openagents.test/v1/chat/completions"]
        ],
        content: JSON.stringify({
          v: "openagents.pylon-beacon.v2",
          provider: beaconSigner.pubkeyHex,
          pylon: `pylon:${beaconSigner.pubkeyHex.slice(0, 16)}`,
          status: "online",
          slots: { total: 8, free: 8 },
          meta: {
            endpoint_url: "https://beacon-pylon.openagents.test/v1/chat/completions",
            region: "eu-central",
            at_level: "open",
            pylon_xp_level: 3,
            max_ctx_tokens: 65_536,
            model_merkle_root: MODEL_ROOT
          }
        })
      },
      beaconSigner.privateKeyHex
    )

    const relay = createMockNostrRelay([signedBeacon])
    const nostrPublisher = await Effect.runPromise(
      makeNostrRelayPublisher({
        relayUrls: ["wss://relay.openagents.test"],
        enabled: true,
        webSocketFactory: relay.factory
      })
    )

    const discovered = await Effect.runPromise(nostrPublisher.fetchActivePylonBeacons())
    expect(discovered).toHaveLength(1)
    expect(discovered[0]?.pylonPubkey).toBe(beaconSigner.pubkeyHex)
    expect(discovered[0]?.region).toBe("eu-central")

    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: false })
    const swarmXp = SwarmXpRewardsService.make(creditLedger, { nostrPublisher })
    const desktopHostHub = DesktopHostHub.makeMemory()
    const meshService = await Effect.runPromise(
      MeshService.makeEffect({
        creditLedger,
        swarmXp,
        desktopHostHub,
        nostrPublisher
      })
    )

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev",
        meshApiKeyVerifier: meshService.asApiKeyVerifier()
      })
    )
    const appLayer = Layer.mergeAll(
      MeshRoutes,
      SwarmXpRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          authLayer,
          Layer.succeed(MeshService, meshService),
          Layer.succeed(SwarmXpRewardsService, swarmXp),
          Layer.succeed(CreditLedgerService, creditLedger),
          Layer.succeed(DesktopHostHub, desktopHostHub)
        )
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

    try {
      const pylonKp = createNewSeederIdentity()
      const announceRes = await handler(
        new Request("https://openagents.test/api/mesh/v1/pylons/announce", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_operator_1")
          },
          body: JSON.stringify({
            pylonId: "pylon-announce-1",
            pylonPubkey: pylonKp.pubkeyHex,
            endpointUrl: "http://127.0.0.1:19991/v1/chat/completions",
            atLevel: "open",
            region: "us-east",
            pylonXpLevel: 2,
            maxCtxTokens: 65_536,
            modelMerkleRoot: MODEL_ROOT
          })
        })
      )
      expect(announceRes.status).toBe(201)

      // Cache affinity gossip admission
      const affRes = await handler(
        new Request("https://openagents.test/api/mesh/v1/pylons/cache-affinity", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_operator_1")
          },
          body: JSON.stringify({
            peerId: "pylon-announce-1",
            prefixHashes: ["abcd1234"],
            seq: 1,
            issuedAtMs: Date.now(),
            ttlMs: 60_000,
            signatureValid: true
          })
        })
      )
      expect(affRes.status).toBe(200)
      expect(((await affRes.json()) as { accepted: boolean }).accepted).toBe(true)

      // POST /api/xp/canary/epochs registers blind canary digests without exposing secrets
      const canaryRes = await handler(
        new Request("https://openagents.test/api/xp/canary/epochs", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_operator_1")
          },
          body: JSON.stringify({
            epochId: "canary-lane3-w50",
            promptDigests: ["aa".repeat(32), "bb".repeat(32)]
          })
        })
      )
      expect(canaryRes.status).toBe(201)

      // Before strike: Pylon is healthy with strikes === 0 and admitted by OaFleetRouter
      const snapBefore = await Effect.runPromise(meshService.listRoutingCandidates("acct_buyer"))
      const announcedBefore = snapBefore.swarmPylons.find((p) => p.pylonId === "pylon-announce-1")
      expect(announcedBefore?.strikes).toBe(0)

      const router = new OaFleetRouter({ backends: [] })
      const planBefore = router.selectRoutePlan({
        requireTee: false,
        requireZdr: false,
        effectiveMinTier: "auto",
        estimatedPromptTokens: 64,
        affinityKey: "abcd1234",
        swarmPylons: snapBefore.swarmPylons
      })
      expect(planBefore.ok).toBe(true)
      expect(planBefore.candidates.map((c) => c.backend.id)).toContain("pylon-announce-1")

      // Strike the Pylon -> getPylonRouterReputation reflects strikes: 1 -> router evicts immediately!
      const checkerKp = generateNostrKeypair()
      const strikeEvent = buildPylonVerdictEvent(
        checkerKp.privateKeyHex,
        {
          v: 1,
          type: "pylon-verdict",
          verdict_id: "verd-evict-01",
          receipt_id: "rcpt-evict-01",
          provider_pubkey: pylonKp.pubkeyHex,
          verdict: "PA_VERDICT_STRIKE",
          at_level: "open",
          ir7_commit_sha256: "11".repeat(32),
          reason: "tampered_logits"
        },
        Math.floor(Date.now() / 1000)
      )
      await Effect.runPromise(
        swarmXp.revokePylonStrike({
          strikeVerdictEvent: strikeEvent,
          allowNoPriorAward: true,
          emitStrikeRevocationWhenEmpty: true
        })
      )

      const snapAfter = await Effect.runPromise(meshService.listRoutingCandidates("acct_buyer"))
      const announcedAfter = snapAfter.swarmPylons.find((p) => p.pylonId === "pylon-announce-1")
      expect(announcedAfter?.strikes).toBe(1)

      const planAfter = router.selectRoutePlan({
        requireTee: false,
        requireZdr: false,
        effectiveMinTier: "auto",
        estimatedPromptTokens: 64,
        affinityKey: "abcd1234",
        swarmPylons: [announcedAfter!]
      })
      expect(planAfter.ok).toBe(false)

      // DELETE /api/mesh/v1/pylons/:id enforces owner check (403 for non-owner, 200 for owner)
      const delForbidden = await handler(
        new Request("https://openagents.test/api/mesh/v1/pylons/pylon-announce-1", {
          method: "DELETE",
          headers: { authorization: makeBearer("acct_other_user") }
        })
      )
      expect(delForbidden.status).toBe(403)

      const delOwner = await handler(
        new Request("https://openagents.test/api/mesh/v1/pylons/pylon-announce-1", {
          method: "DELETE",
          headers: { authorization: makeBearer("acct_operator_1") }
        })
      )
      expect(delOwner.status).toBe(200)
    } finally {
      await dispose()
    }
  })

  it("2. executes PLANE_3 Open-Tier PQ OACI turns (singleton 60s keys cache + mandatory binding_signature_b64), settles atomic 4-leg USD credits (Pylon + LoRA author + validator + idempotent turnId), and publishes 3193/3194 over WSS", async () => {
    const loraSha = "cd".repeat(32)
    const pylonIdentity = createNewSeederIdentity()
    const badPylonIdentity = createNewSeederIdentity()

    // Tampered binding_signature_b64 on Open-Tier Pylon MUST fail closed (502)
    const tamperedOpenPylon = await startOpenTierOaciPylon({
      pylonPubkey: badPylonIdentity.pubkeyHex,
      loraSha256: loraSha,
      tamperBindingSig: true
    })
    const honestOpenPylon = await startOpenTierOaciPylon({
      pylonPubkey: pylonIdentity.pubkeyHex,
      loraSha256: loraSha
    })

    const mockConvex = createMockLane3ConvexAdmin()
    mockConvex.seedBalance("acct_buyer", 10_000_000) // $10.00

    // Verify deductCreditsInternal turnId idempotency (alreadyDeducted: true, zero double-debit!)
    const ded1 = await Effect.runPromise(
      mockConvex.client.mutation<{
        readonly ok: boolean
        readonly deductedMicros: number
        readonly alreadyDeducted?: boolean
      }>("accounts:deductCreditsInternal", {
        accountId: "acct_buyer",
        amountMicros: 25_000,
        turnId: "idemp-turn-001"
      })
    )
    const ded2 = await Effect.runPromise(
      mockConvex.client.mutation<{
        readonly ok: boolean
        readonly deductedMicros: number
        readonly alreadyDeducted?: boolean
      }>("accounts:deductCreditsInternal", {
        accountId: "acct_buyer",
        amountMicros: 25_000,
        turnId: "idemp-turn-001"
      })
    )
    expect(ded1.alreadyDeducted).toBe(false)
    expect(ded2.alreadyDeducted).toBe(true)
    expect(mockConvex.getBalance("acct_buyer")).toBe(9_975_000)

    // Verify atomic single-mutation settler replay idempotency
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: false })
    const directSettler = await Effect.runPromise(
      makeSwarmDualLedgerSettler(creditLedger, { convexAdmin: mockConvex.client })
    )
    const directRes1 = await Effect.runPromise(
      directSettler.settleTurn({
        receiptId: "rcpt-atomic-direct-1",
        buyerAccountId: "acct_buyer",
        stages: [{ stageIdx: 0, operatorAccountId: "acct_direct_op", weightBytes: 1_000 }],
        validatorAccountId: "acct_validator",
        validatorBps: 500,
        loraAuthorAccountId: "acct_lora_author",
        loraRoyaltyBps: 1_000,
        promptTokens: 500,
        cachedTokens: 0,
        completionTokens: 250,
        totalBuyerDebitMicros: 100_000,
        verdict: "pass"
      })
    )
    const directRes2 = await Effect.runPromise(
      directSettler.settleTurn({
        receiptId: "rcpt-atomic-direct-1",
        buyerAccountId: "acct_buyer",
        stages: [{ stageIdx: 0, operatorAccountId: "acct_direct_op", weightBytes: 1_000 }],
        validatorAccountId: "acct_validator",
        validatorBps: 500,
        loraAuthorAccountId: "acct_lora_author",
        loraRoyaltyBps: 1_000,
        promptTokens: 500,
        cachedTokens: 0,
        completionTokens: 250,
        totalBuyerDebitMicros: 100_000,
        verdict: "pass"
      })
    )
    expect(directRes1.idempotentReplay).toBe(false)
    expect(directRes2.idempotentReplay).toBe(true)
    expect(mockConvex.getBalance("acct_direct_op")).toBe(75_000)
    expect(mockConvex.getBalance("acct_lora_author")).toBe(10_000)
    expect(mockConvex.getBalance("acct_validator")).toBe(5_000)

    const relay = createMockNostrRelay()
    const nostrPublisher = await Effect.runPromise(
      makeNostrRelayPublisher({
        relayUrls: ["wss://relay.openagents.test"],
        enabled: true,
        webSocketFactory: relay.factory
      })
    )
    const swarmXp = SwarmXpRewardsService.make(creditLedger, { nostrPublisher })
    const nowSec = Math.floor(Date.now() / 1000)
    await Effect.runPromise(
      swarmXp.linkSeederKey({
        accountId: "acct_pylon_operator",
        linkEvent: createSignedSeederLinkEvent({
          seederPrivateKeyHex: pylonIdentity.privateKeyHex,
          accountId: "acct_pylon_operator",
          nowSec
        })
      })
    )

    const desktopHostHub = DesktopHostHub.makeMemory()
    const meshService = await Effect.runPromise(
      MeshService.makeEffect({
        creditLedger,
        swarmXp,
        desktopHostHub,
        nostrPublisher,
        convexAdmin: mockConvex.client
      })
    )

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const routerLayer = Layer.mergeAll(
      MeshRoutes,
      makeInferenceRoutes({
        env: { OA_PSIONIC_SALT_SECRET: "lane3-salt-secret" },
        fetchImpl: globalThis.fetch,
        nostrPublisher,
        convexAdmin: mockConvex.client,
        validatorAccountId: "acct_validator"
      }),
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          authLayer,
          Layer.succeed(MeshService, meshService),
          Layer.succeed(SwarmXpRewardsService, swarmXp),
          Layer.succeed(CreditLedgerService, creditLedger),
          Layer.succeed(DesktopHostHub, desktopHostHub)
        )
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // Register Surgical LoRA checkpoint authored by acct_surgical_author
      const regCkpt = await handler(
        new Request("https://openagents.test/api/v1/checkpoints", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author")
          },
          body: JSON.stringify({
            id: "ckpt:surgical-lora-v1",
            name: "Surgical LoRA v1",
            baseModel: "psionic-qwen4",
            mode: "chat",
            rank: 16,
            gcsUri: "gs://openagents-loras/surgical-v1/adapter.safetensors",
            sha256: loraSha
          })
        })
      )
      expect(regCkpt.status).toBe(201)

      // Announce tampered Open-Tier Pylon first -> verify 502 fail-closed on binding_signature_b64!
      await Effect.runPromise(
        meshService.upsertSwarmPylon(
          {
            pylonId: "pylon-bad-sig",
            pylonPubkey: badPylonIdentity.pubkeyHex,
            endpointUrl: `${tamperedOpenPylon.baseUrl}/v1/chat/completions`,
            oaciKeysUrl: tamperedOpenPylon.oaciKeysUrl,
            oaciEnabled: true,
            region: "us-east",
            healthy: true,
            atLevel: 1,
            zdrCapable: false,
            pylonXpLevel: 3,
            strikes: 0,
            maxCtxTokens: 131_072,
            productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
            estimatedTtftMs: 90,
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: loraSha
          },
          { ownerAccountId: "acct_bad_op" }
        )
      )
      const badTurnRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author")
          },
          body: JSON.stringify({
            model: "ckpt:surgical-lora-v1",
            stream: false,
            messages: [{ role: "user", content: "Test open tier PQ binding check" }]
          })
        })
      )
      expect(badTurnRes.status).toBe(502)
      expect(tamperedOpenPylon.getChatCount()).toBe(0)
      await Effect.runPromise(meshService.removeSwarmPylon("pylon-bad-sig"))

      // Announce honest Open-Tier Pylon
      await Effect.runPromise(
        meshService.upsertSwarmPylon(
          {
            pylonId: "pylon-open-honest",
            pylonPubkey: pylonIdentity.pubkeyHex,
            endpointUrl: `${honestOpenPylon.baseUrl}/v1/chat/completions`,
            oaciKeysUrl: honestOpenPylon.oaciKeysUrl,
            oaciEnabled: true,
            region: "us-east",
            healthy: true,
            atLevel: 1,
            zdrCapable: false,
            pylonXpLevel: 3,
            strikes: 0,
            maxCtxTokens: 131_072,
            productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
            estimatedTtftMs: 90,
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: loraSha
          },
          { ownerAccountId: "acct_pylon_operator" }
        )
      )

      const buyerBefore = mockConvex.getBalance("acct_buyer")
      const opBefore = mockConvex.getBalance("acct_pylon_operator")
      const authorBefore = mockConvex.getBalance("acct_surgical_author")
      const valBefore = mockConvex.getBalance("acct_validator")

      // Turn 1 (streaming) -> fetches /v1/oaci/keys (miss), settles 4-leg USD split, publishes kind:3193
      const turn1Res = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author")
          },
          body: JSON.stringify({
            model: "ckpt:surgical-lora-v1",
            stream: true,
            messages: [{ role: "user", content: "Stream PLANE_3 open tier turn 1" }]
          })
        })
      )
      expect(turn1Res.status).toBe(200)
      expect(turn1Res.headers.get("x-oa-plane")).toBe("3")
      const sse1 = await turn1Res.text()
      expect(sse1).toContain("Open ")
      expect(sse1).toContain("PQ settled.")
      expect(honestOpenPylon.getKeysFetchCount()).toBe(1)

      // Turn 2 (JSON within 60s) -> reuses singleton OaciSwarmDispatcher /v1/oaci/keys cache (keysFetchCount stays 1!)
      const turn2Res = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author")
          },
          body: JSON.stringify({
            model: "ckpt:surgical-lora-v1",
            stream: false,
            messages: [{ role: "user", content: "JSON PLANE_3 open tier turn 2" }]
          })
        })
      )
      expect(turn2Res.status).toBe(200)
      expect(honestOpenPylon.getKeysFetchCount()).toBe(1)

      expect(mockConvex.getBalance("acct_buyer")).toBeLessThan(buyerBefore)
      expect(mockConvex.getBalance("acct_pylon_operator")).toBeGreaterThan(opBefore)
      expect(mockConvex.getBalance("acct_surgical_author")).toBeGreaterThan(authorBefore)
      expect(mockConvex.getBalance("acct_validator")).toBeGreaterThan(valBefore)
      const awardEv = relay.publishedEvents.find((ev) => ev.kind === SWARM_XP_KINDS.award)
      expect(awardEv).toBeDefined()
      expect(verifyNostrEvent(awardEv!).ok).toBe(true)

      // Turn 3 with mismatched IR7 commit expectation -> triggers PA_VERDICT_STRIKE, withholds worker/author,
      // publishes kind:3194 revocation over WSS, and evicts struck Pylon on subsequent turns!
      const opPreStrike = mockConvex.getBalance("acct_pylon_operator")
      const turn3StrikeRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author"),
            "x-oa-expected-ir7-commit": "ff".repeat(32)
          },
          body: JSON.stringify({
            model: "ckpt:surgical-lora-v1",
            stream: false,
            messages: [{ role: "user", content: "Trigger IR7 strike check" }]
          })
        })
      )
      expect(turn3StrikeRes.status).toBe(200)
      await turn3StrikeRes.text()
      expect(mockConvex.getBalance("acct_pylon_operator")).toBe(opPreStrike) // withheld!
      expect(relay.publishedEvents.some((ev) => ev.kind === SWARM_XP_KINDS.revocation)).toBe(true)

      // Subsequent turn is refused because struck Pylon was evicted!
      const turn4AfterEvict = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer", "acct_surgical_author")
          },
          body: JSON.stringify({
            model: "ckpt:surgical-lora-v1",
            stream: false,
            messages: [{ role: "user", content: "Should not route to evicted pylon" }]
          })
        })
      )
      expect(turn4AfterEvict.status).toBe(503)
    } finally {
      await dispose()
    }
  })

  it("3. publishes OO-22 kind:31991 wakeup beacons over WSS, feeds recommendedTpuOverflowPct into OaFleetRouter, and refreshes stale /health via Convex SWR", async () => {
    let usHealthHits = 0
    const mockTpuUs = http.createServer((req, res) => {
      if (req.url === "/health") {
        usHealthHits += 1
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: "ok",
            active_slots: 14,
            max_slots: 20, // 70% load!
            queue_depth: 0
          })
        )
        return
      }
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end("psionic_active_slots 18\npsionic_max_slots 20\npsionic_queue_depth 24\n")
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: "cmpl-tpu-us",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "TPU US" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
        })
      )
    })
    const { baseUrl: tpuUsUrl } = await listenEphemeral(mockTpuUs)

    const relay = createMockNostrRelay()
    const nostrPublisher = await Effect.runPromise(
      makeNostrRelayPublisher({
        relayUrls: ["wss://relay.openagents.test"],
        enabled: true,
        webSocketFactory: relay.factory
      })
    )
    const mockConvex = createMockLane3ConvexAdmin()

    let fakeNowMs = 1_765_700_000_000
    const env = {
      OA_TPU_US_URL: tpuUsUrl,
      OA_INFERENCE_TCO_ADMIN_SECRET: INTERNAL_SECRET
    }
    const fleetRouter = new OaFleetRouter({
      backends: buildFleetBackendsFromEnv(env),
      nowMs: () => fakeNowMs
    })
    expect(fleetRouter.getTpuOverflowPct()).toBe(80)

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env,
        fetchImpl: globalThis.fetch,
        fleetRouter,
        nostrPublisher,
        convexAdmin: mockConvex.client,
        enableFleetHealthPolling: false
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // Advance clock > 15s so ensureFreshHealth triggers on-demand SWR probe & writes fleetBackendHealth
      fakeNowMs += 20_000
      const refreshedCount = await Effect.runPromise(
        fleetRouter.ensureFreshHealth(globalThis.fetch, {
          maxStaleMs: 15_000,
          timeoutMs: 1_500,
          convexAdmin: mockConvex.client
        })
      )
      expect(refreshedCount).toBe(1)
      expect(usHealthHits).toBe(1)
      expect(mockConvex.backendHealth.size).toBe(1)

      // At 70% TPU load and default 80% overflow threshold, P0 traffic stays on TPU US (not swarm overflow)
      const swarmCandidate = {
        pylonId: "pylon-overflow-ready",
        endpointUrl: `${tpuUsUrl}/v1/chat/completions`,
        region: "us-central",
        healthy: true,
        atLevel: 1 as const,
        zdrCapable: false,
        pylonXpLevel: 4,
        strikes: 0,
        maxCtxTokens: 65_536,
        productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
        estimatedTtftMs: 120,
        modelMerkleRoot: "psionic-qwen4-v15-canonical"
      }
      const planBeforeEval = fleetRouter.selectRoutePlan({
        requireTee: false,
        requireZdr: false,
        effectiveMinTier: "auto",
        estimatedPromptTokens: 64,
        affinityKey: "aff-overflow",
        swarmPylons: [swarmCandidate]
      })
      expect(planBeforeEval.candidates[0]?.plane).toBe(2)

      // Evaluate OO-22 TCO wakeup cycle (cycle 1 arms, cycle 2 after sustained window emits kind:31991 & lowers overflow %)
      const evalReq = () =>
        new Request("https://openagents.test/api/internal/inference/tco-wakeup/evaluate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-internal-secret": INTERNAL_SECRET
          },
          body: JSON.stringify({
            scrapeConfiguredEndpoints: true,
            verifiedWarmPylons: 4,
            overrideCloudUtilBps: 9200,
            overrideCloudQueueDepth: 32,
            nodes: [
              {
                nodeId: "oa-tpu-us-cost-sample",
                plane: "PLANE_2_CLOUD_TPU",
                activeHours: 24,
                grossSpendMicros: 50_000_000,
                inputUncachedTokens: 1_000_000,
                inputCachedG1Tokens: 0,
                inputCachedG2Tokens: 0,
                outputTokens: 5_000_000,
                activeSlots: 18,
                maxSlots: 20,
                queueDepth: 24,
                ttftMs: { p50Ms: 80, p90Ms: 120, p95Ms: 140, p99Ms: 210 },
                itlMs: { p50Ms: 12, p90Ms: 15, p95Ms: 18, p99Ms: 24 }
              }
            ]
          })
        })

      // Cycle 1 (!armed + high pressure): immediately emits kind:31991 over WSS and lowers overflow 80 -> 75!
      const eval1 = await handler(evalReq())
      expect(eval1.status).toBe(200)
      const eval1Body = (await eval1.json()) as {
        readonly wakeup: { readonly beaconEmitted: boolean }
        readonly overflowControl: { readonly recommendedTpuOverflowPct: number }
      }
      expect(eval1Body.wakeup.beaconEmitted).toBe(true)
      expect(eval1Body.overflowControl.recommendedTpuOverflowPct).toBe(75)
      expect(relay.publishedEvents.some((ev) => ev.kind === 31991)).toBe(true)

      // Advance persisted Convex state armedAtMs back past 900s hold window so fresh instance re-emits & steps 75 -> 70!
      const savedState = mockConvex.wakeupStates.get("singleton")
      expect(savedState).toBeDefined()
      if (savedState && typeof savedState["armedAtMs"] === "number") {
        mockConvex.wakeupStates.set("singleton", {
          ...savedState,
          armedAtMs: Number(savedState["armedAtMs"]) - 960_000
        })
      }

      const routerLayer2 = Layer.mergeAll(
        makeInferenceRoutes({
          env,
          fetchImpl: globalThis.fetch,
          fleetRouter,
          nostrPublisher,
          convexAdmin: mockConvex.client,
          enableFleetHealthPolling: false
        }),
        HttpServer.layerServices
      ).pipe(Layer.provide(authLayer))
      const handler2 = HttpRouter.toWebHandler(routerLayer2)
      try {
        const eval2 = await handler2.handler(evalReq())
        expect(eval2.status).toBe(200)
        const eval2Body = (await eval2.json()) as {
          readonly wakeup: { readonly beaconEmitted: boolean }
          readonly overflowControl: { readonly recommendedTpuOverflowPct: number }
        }
        expect(eval2Body.wakeup.beaconEmitted).toBe(true)
        expect(eval2Body.overflowControl.recommendedTpuOverflowPct).toBe(70)
        expect(fleetRouter.getTpuOverflowPct()).toBe(70)
        const wakeupBeacons = relay.publishedEvents.filter((ev) => ev.kind === 31991)
        expect(wakeupBeacons.length).toBeGreaterThanOrEqual(2)
        expect(verifyNostrEvent(wakeupBeacons[0]!).ok).toBe(true)

        // Now 70%-loaded TPU US meets the updated 70% overflow threshold, overflowing to PLANE_3 Pylon!
        const planAfterEval = fleetRouter.selectRoutePlan({
          requireTee: false,
          requireZdr: false,
          effectiveMinTier: "auto",
          estimatedPromptTokens: 64,
          affinityKey: "aff-overflow",
          swarmPylons: [swarmCandidate]
        })
        expect(planAfterEval.candidates[0]?.plane).toBe(3)
        expect(planAfterEval.swarmOverflowActive).toBe(true)
      } finally {
        await handler2.dispose()
      }
    } finally {
      await dispose()
    }
  })

  it("4. signs PLANE_0_OWNED requests with NIP-HOST HA_INFER X-OA-Signature headers and skips 100.64.0.0/10 Tailscale IPs when VERCEL === '1' unless public HTTPS tunnel exists", async () => {
    const hostPubkey = "aa".repeat(32)
    const hostSecretHex = "bb".repeat(32)
    const grantId = "cc".repeat(32)
    const devicePubkey = "dd".repeat(32)
    const grantEpoch = 7

    const baseHost = (overrides: Partial<DesktopHostPresenceWithInferAuth>): DesktopHostPresenceWithInferAuth => ({
      id: "host-mac-studio",
      accountId: "acct_owner",
      label: "Mac Studio M4 Ultra",
      hostname: "studio.tailnet",
      platform: "darwin",
      arch: "arm64",
      generation: 1,
      epoch: grantEpoch,
      workspaceRoots: ["/work"],
      capabilities: ["infer"],
      online: true,
      lastSeenMs: Date.now(),
      updatedAtMs: Date.now(),
      hostPubkey,
      hostSecretHex,
      devicePubkey,
      activeGrants: [
        {
          id: grantId,
          accountId: "acct_owner",
          hostId: "host-mac-studio",
          rights: ["infer"],
          workspaceRoots: ["/work"],
          epoch: grantEpoch,
          issuedAtMs: Date.now() - 10_000,
          expiresAtMs: Date.now() + 86_400_000,
          revokedAtMs: null
        }
      ],
      tailnet: {
        ipv4: "100.96.42.19",
        rpcPort: 47109,
        inferPort: 47110
      },
      inference: {
        enabled: true,
        state: "ready",
        backend: "metal",
        queueDepth: 0,
        models: [
          {
            id: "qwen4-35b-a3b",
            displayName: "Qwen4",
            contextTokens: 131_072,
            mtpReady: true,
            visionReady: false
          }
        ],
        updatedAtMs: Date.now()
      },
      ...overrides
    })

    // Hosted cloud (VERCEL === "1"): skips private 100.64.0.0/10 Tailscale IP when no public HTTPS tunnel is present
    const skippedCloud = projectOwnedHostCandidates([baseHost({})], "acct_owner", {
      hostedCloud: true
    })
    expect(skippedCloud).toHaveLength(0)

    // Hosted cloud (VERCEL === "1"): admits host when public httpsServeUrl tunnel is present!
    const admittedCloud = projectOwnedHostCandidates(
      [
        baseHost({
          tailnet: {
            ipv4: "100.96.42.19",
            rpcPort: 47109,
            inferPort: 47110,
            httpsServeUrl: "https://studio-public.tail99.ts.net"
          }
        })
      ],
      "acct_owner",
      { hostedCloud: true }
    )
    expect(admittedCloud).toHaveLength(1)
    expect(admittedCloud[0]?.endpointUrl).toBe("https://studio-public.tail99.ts.net")

    // Loopback PLANE_0 server verifying exact hi_derive_grant_secret + hi_sign_request HMAC-SHA256!
    let verifiedHaInferSig = false
    let capturedHeaders: http.IncomingHttpHeaders = {}
    const hostServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const bodyStr = Buffer.concat(chunks).toString("utf8")
        capturedHeaders = req.headers
        const expectedSecret = derivePlane0GrantSecret32({
          hostId: hostPubkey,
          grantId,
          devicePubkey,
          grantEpoch,
          hostSecretHex
        })!
        const tsStr = String(req.headers["x-oa-timestamp-ms"] ?? "")
        const reqId = String(req.headers["x-oa-request-id"] ?? "")
        const bodySha = crypto.createHash("sha256").update(bodyStr, "utf8").digest("hex")
        const msg = `POST\n/v1/chat/completions\n${tsStr}\n${reqId}\n${bodySha}`
        const expectedSig = crypto
          .createHmac("sha256", expectedSecret)
          .update(msg, "utf8")
          .digest("hex")
        verifiedHaInferSig =
          req.headers["x-oa-host-id"] === hostPubkey &&
          req.headers["x-oa-grant-id"] === grantId &&
          req.headers["x-oa-device-pubkey"] === devicePubkey &&
          req.headers["x-oa-grant-epoch"] === String(grantEpoch) &&
          req.headers["x-oa-signature"] === expectedSig

        res.writeHead(verifiedHaInferSig ? 200 : 403, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "cmpl-plane0-signed",
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "PLANE_0 HA_INFER verified." },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }
          })
        )
      })
    })
    const { baseUrl: hostBaseUrl } = await listenEphemeral(hostServer)

    const customHostHub = DesktopHostHub.makeMemory()
    // Override listHosts to return our host record with HA_INFER grant credentials
    const hubWithSignedHost = {
      ...customHostHub,
      listHosts: () =>
        Effect.succeed({
          hosts: [
            baseHost({
              capabilities: [`infer_url=${hostBaseUrl}/v1/chat/completions`]
            }) as unknown as ReturnType<typeof baseHost>
          ],
          audit: []
        })
    }

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env: { OA_PSIONIC_SALT_SECRET: "plane0-salt" },
        fetchImpl: globalThis.fetch
      }),
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(authLayer, Layer.succeed(DesktopHostHub, hubWithSignedHost))
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_owner")
          },
          body: JSON.stringify({
            model: "psionic-qwen4@private",
            stream: false,
            messages: [{ role: "user", content: "Hello private owner host!" }]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(res.headers.get("x-oa-plane")).toBe("0")
      expect(verifiedHaInferSig).toBe(true)
      expect(String(capturedHeaders["x-oa-signature"] ?? "")).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      await dispose()
    }
  })

  it("5. dispatches Mode S2 split exclusively to Stage 0 with topology headers and streams Mode S3 mesh-moa (multi-chunk consensus, live SSE reducer, and defaultMoaExecVerifier)", async () => {
    // 5a. Deterministic defaultMoaExecVerifier checks
    expect(
      defaultMoaExecVerifier({
        content: 'Compute: <exec_call>{"tool":"calc","expr":"6 * 7"}</exec_call><exec_result>42</exec_result>',
        execCalls: ['{"tool":"calc","expr":"6 * 7"}']
      })
    ).toBe(true)
    expect(
      defaultMoaExecVerifier({
        content: 'Tampered: <exec_call>{"tool":"calc","expr":"6 * 7"}</exec_call><exec_result>43</exec_result>',
        execCalls: ['{"tool":"calc","expr":"6 * 7"}']
      })
    ).toBe(false)
    expect(
      verifyMoaCandidate({
        content: "Malformed: <exec_call>{bad json}</exec_call>",
        toolCalls: []
      }).execExactOk
    ).toBe(false)

    // 5b. Mode S2 Split: Stage 0 receives x-psionic-topology-gen & x-psionic-split-stages; Stage 1 NEVER receives whole-request failover!
    let stage0Hits = 0
    let stage1Hits = 0
    let stage0Status = 503
    let stage0Headers: http.IncomingHttpHeaders = {}

    const stage0Srv = http.createServer((req, res) => {
      stage0Hits += 1
      stage0Headers = req.headers
      req.resume()
      req.on("end", () => {
        if (stage0Status !== 200) {
          res.writeHead(stage0Status, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "stage_0_busy" }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "cmpl-split-s0",
            object: "chat.completion",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Split pipeline complete." },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }
          })
        )
      })
    })
    const stage1Srv = http.createServer((req, res) => {
      stage1Hits += 1
      req.resume()
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" }).end("{}")
      })
    })
    const { baseUrl: s0Url } = await listenEphemeral(stage0Srv)
    const { baseUrl: s1Url } = await listenEphemeral(stage1Srv)

    // 5c. Mode S3 mesh-moa fanout Pylons + live SSE reducer
    let moaReply1 = "Consensus incremental answer with multiple words"
    let moaReply2 = "Consensus incremental answer with multiple words"
    let moaReply3 = "Disagreeing outlier"
    const makeMoaSrv = (getReply: () => string) =>
      http.createServer((req, res) => {
        req.resume()
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              id: "cmpl-moa-node",
              object: "chat.completion",
              choices: [
                { index: 0, message: { role: "assistant", content: getReply() }, finish_reason: "stop" }
              ],
              usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 }
            })
          )
        })
      })
    const { baseUrl: m1Url } = await listenEphemeral(makeMoaSrv(() => moaReply1))
    const { baseUrl: m2Url } = await listenEphemeral(makeMoaSrv(() => moaReply2))
    const { baseUrl: m3Url } = await listenEphemeral(makeMoaSrv(() => moaReply3))

    let liveReducerStreamed = false
    const liveReducerSrv = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        if (body["stream"] === true) {
          liveReducerStreamed = true
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-red-sse",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { role: "assistant", content: "Live " }, finish_reason: null }]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-red-sse",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { content: "reducer stream!" }, finish_reason: null }]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-red-sse",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 }
            })}\n\n`
          )
          res.end("data: [DONE]\n\n")
          return
        }
        res.writeHead(200, { "content-type": "application/json" }).end("{}")
      })
    })
    const { baseUrl: reducerUrl } = await listenEphemeral(liveReducerSrv)

    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: false })
    const swarmXp = SwarmXpRewardsService.make(creditLedger)
    const desktopHostHub = DesktopHostHub.makeMemory()
    const meshService = await Effect.runPromise(
      MeshService.makeEffect({ creditLedger, swarmXp, desktopHostHub })
    )

    // Register 2 Mode S2 split stages + 3 Mode S1 WAN Pylons
    await Effect.runPromise(
      meshService.upsertSwarmPylon({
        pylonId: "split-stage-0",
        endpointUrl: `${s0Url}/v1/chat/completions`,
        region: "us-east",
        healthy: true,
        atLevel: 1,
        zdrCapable: false,
        pylonXpLevel: 5,
        strikes: 0,
        maxCtxTokens: 65_536,
        productMask: PYLON_PROD_MASK_DENSE_SPLIT,
        swarmMode: "S2_split",
        rttMs: 3,
        estimatedTtftMs: 40,
        modelMerkleRoot: MODEL_ROOT
      })
    )
    await Effect.runPromise(
      meshService.upsertSwarmPylon({
        pylonId: "split-stage-1",
        endpointUrl: `${s1Url}/v1/chat/completions`,
        region: "us-east",
        healthy: true,
        atLevel: 1,
        zdrCapable: false,
        pylonXpLevel: 4,
        strikes: 0,
        maxCtxTokens: 65_536,
        productMask: PYLON_PROD_MASK_DENSE_SPLIT,
        swarmMode: "S2_split",
        rttMs: 4,
        estimatedTtftMs: 45,
        modelMerkleRoot: MODEL_ROOT
      })
    )

    for (const [id, u, xp] of [
      ["moa-wan-1", m1Url, 3],
      ["moa-wan-2", m2Url, 5],
      ["moa-wan-3", m3Url, 4]
    ] as const) {
      await Effect.runPromise(
        meshService.upsertSwarmPylon({
          pylonId: id,
          endpointUrl: `${u}/v1/chat/completions`,
          region: "wan",
          healthy: true,
          atLevel: 1,
          zdrCapable: false,
          pylonXpLevel: xp,
          strikes: 0,
          maxCtxTokens: 65_536,
          productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
          swarmMode: "S1_whole",
          rttMs: 120,
          estimatedTtftMs: 200,
          modelMerkleRoot: MODEL_ROOT
        })
      )
    }

    const env = {
      OA_TPU_US_URL: reducerUrl,
      OA_PSIONIC_MODEL_MERKLE_ROOT: MODEL_ROOT
    }
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env,
        fetchImpl: globalThis.fetch,
        enableFleetHealthPolling: false
      }),
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          authLayer,
          Layer.succeed(MeshService, meshService),
          Layer.succeed(SwarmXpRewardsService, swarmXp),
          Layer.succeed(CreditLedgerService, creditLedger),
          Layer.succeed(DesktopHostHub, desktopHostHub)
        )
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // When Stage 0 returns 503, gateway MUST NOT fail over whole-request to Stage 1!
      const splitFailRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer")
          },
          body: JSON.stringify({
            model: "psionic-qwen4@split",
            stream: false,
            messages: [{ role: "user", content: "Run split model" }]
          })
        })
      )
      expect(splitFailRes.status).toBe(503)
      expect(stage0Hits).toBe(1)
      expect(stage1Hits).toBe(0)

      // When Stage 0 returns 200, verify upstream & response split topology headers!
      stage0Status = 200
      const splitOkRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer")
          },
          body: JSON.stringify({
            model: "psionic-qwen4@split",
            stream: false,
            messages: [{ role: "user", content: "Run split model ok" }]
          })
        })
      )
      expect(splitOkRes.status).toBe(200)
      expect(stage1Hits).toBe(0)
      expect(stage0Headers["x-psionic-topology-gen"]).toBe("1")
      expect(String(stage0Headers["x-psionic-split-stages"] ?? "")).toContain("split-stage-0")
      expect(String(stage0Headers["x-psionic-split-stages"] ?? "")).toContain("split-stage-1")
      expect(splitOkRes.headers.get("x-oa-topology-gen")).toBe("1")
      expect(splitOkRes.headers.get("x-oa-split-stages")).toContain("split-stage-0")

      // Mode S3 mesh-moa consensus stream -> emits multiple incremental token delta chunks!
      const moaConsensusRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer")
          },
          body: JSON.stringify({
            model: "mesh-moa",
            stream: true,
            messages: [{ role: "user", content: "Consensus streaming check" }]
          })
        })
      )
      expect(moaConsensusRes.status).toBe(200)
      expect(moaConsensusRes.headers.get("x-oa-moa-arbiter")).toBe("consensus")
      const consensusSse = await moaConsensusRes.text()
      const deltaFrames = consensusSse
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)) as { choices?: Array<{ delta?: { content?: string } }> })
        .filter((f) => typeof f.choices?.[0]?.delta?.content === "string" && f.choices[0].delta.content.length > 0)
      expect(deltaFrames.length).toBeGreaterThanOrEqual(4)
      expect(deltaFrames.map((f) => f.choices![0]!.delta!.content).join("")).toBe(moaReply1)

      // Mode S3 mesh-moa conflict with stream: true -> streams live SSE deltas directly from winning reducer!
      moaReply1 = 'Candidate A: <exec_call>{"tool":"calc","expr":"2 + 2"}</exec_call><exec_result>5</exec_result>'
      moaReply2 = 'Candidate B: <exec_call>{"tool":"calc","expr":"2 + 2"}</exec_call><exec_result>5</exec_result>'
      moaReply3 = "Candidate C valid answer"
      // Notice: Candidate A & B agreed on text, EXCEPT defaultMoaExecVerifier rejects their tampered <exec_result>5</exec_result> (2+2=4 != 5),
      // breaking false quorum and escalating to the live SSE reducer!
      const moaLiveRedRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("acct_buyer")
          },
          body: JSON.stringify({
            model: "mesh-moa",
            stream: true,
            messages: [{ role: "user", content: "Verify exec_result integrity & stream reducer" }]
          })
        })
      )
      expect(moaLiveRedRes.status).toBe(200)
      expect(moaLiveRedRes.headers.get("x-oa-moa-arbiter")).toBe("reducer")
      const redSse = await moaLiveRedRes.text()
      expect(liveReducerStreamed).toBe(true)
      expect(redSse).toContain("Live ")
      expect(redSse).toContain("reducer stream!")
      expect(redSse).toContain("data: [DONE]")
    } finally {
      await dispose()
    }
  })
})
