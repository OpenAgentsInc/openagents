/**
 * Live 3-Endpoint Loopback E2E (`OO-07` / `openagents#14661`, ports `19401-19403`):
 *   - Endpoint 1 (`127.0.0.1:19401`): Honest `measured-bare-metal` OACI Pylon (TPM2 `openagents-os-bare`,
 *     `0x0301` orthogonal PQ KEM + SHRINCS binding & `blind_usage`, BEP 52 16 KiB Merkle weight chunks,
 *     `/v1/oaci/chat/completions` + `/v1/oaci/completions`, `/v1/audit/bep52-opening`).
 *   - Endpoint 2 (`127.0.0.1:19402`): Tampered-weight / forged-projection OACI Pylon.
 *   - Endpoint 3 (`127.0.0.1:19403`): Independent Checker verifying BEP 52 16 KiB Merkle weight-row
 *     openings + IR7 commitments and emitting BIP-340 Schnorr-signed `kind: 30211` verdicts.
 */
import http from "node:http"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { createNewSeederIdentity, createSignedSeederLinkEvent } from "@openagentsinc/agent"
import {
  computeAttBindingV2,
  type AttBindingV2Input,
  type AttestationEvidence
} from "@openagentsinc/shared/att-verifier.ts"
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
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  buildPylonVerdictEvent,
  type PylonAtLevel
} from "@openagentsinc/shared/pylon-xp.ts"
import {
  BEP52_BLOCK_BYTES,
  buildBep52BlockProof,
  computeBep52PiecesRootFromBytes,
  generateNostrKeypair,
  SWARM_XP_KINDS,
  verifyBep52BlockProof,
  verifyNostrEvent,
  type Bep52BlockProof
} from "@openagentsinc/shared/swarm-xp.ts"
import {
  Sha256,
  bytesToHex,
  concatBytes,
  sha256Bytes,
  sha256Hex,
  utf8Encode
} from "@openagentsinc/shared/sha256.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  createBlindCanaryCorpus,
  PYLON_STRIKE_COOLDOWN_MS,
  SwarmXpRewardsService
} from "../server/SwarmXpRewardsService.ts"
import {
  performPsionicFleetFetch,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  type FleetPylonSwarmCandidate,
  type SwarmAuditEnvelope
} from "../server/lib/inferenceUpstreamDispatch.ts"
import { OaFleetRouter } from "../server/lib/oaFleetRouter.ts"
import { createOaciSwarmDispatcher } from "../server/lib/oaciSwarmDispatch.ts"

const PORT_HONEST_PYLON = 19401
const PORT_TAMPERED_PYLON = 19402
const PORT_CHECKER = 19403

const RELEASE_ID = "ef".repeat(32)
const activeServers: Array<http.Server> = []

const closeHttpServer = (srv: http.Server): Promise<void> =>
  new Promise((resolve) => {
    srv.close(() => resolve())
  })

const listenHttpServer = (srv: http.Server, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    srv.once("error", reject)
    srv.listen(port, "127.0.0.1", () => resolve())
  })

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (srv) await closeHttpServer(srv)
  }
})

const deterministicBytes = (len: number, tag: number): Uint8Array => {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = (tag * 41 + i * 17 + 11) & 0xff
  return out
}

const u16Be = (v: number): Uint8Array => new Uint8Array([(v >> 8) & 0xff, v & 0xff])
const u32Be = (v: number): Uint8Array =>
  new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])

/** Builds a valid TPM 2.0 `openagents-os-bare` quote verifying as Tier 3 `measured-bare-metal`. */
const buildTpm2BareMetalEvidence = (binding: AttBindingV2Input): AttestationEvidence => {
  const digest32 = computeAttBindingV2(binding)
  if (!digest32) throw new Error("Failed to compute openagents.att.v2 binding digest")
  const requiredPcrs = [0, 2, 4, 7, 9, 14] as const
  const pcrValues: Record<number, string> = {}
  const pcrChunks: Array<Uint8Array> = []
  for (const idx of requiredPcrs) {
    const val = sha256Bytes(utf8Encode(`openagents-os-bare-pcr-${idx}`))
    pcrValues[idx] = bytesToHex(val)
    pcrChunks.push(val)
  }
  const pcrDigest = sha256Bytes(concatBytes(...pcrChunks))
  const qualifiedSigner = deterministicBytes(34, 7)
  const clockAndFw = new Uint8Array(25)
  clockAndFw[16] = 1 // TPMS_CLOCK_INFO.safe = 1
  // PCR mask bytes for {0, 2, 4, 7} -> 0x95, {9, 14} -> 0x42, byte2 -> 0x00
  const pcrSel = new Uint8Array([0x95, 0x42, 0x00])
  const tpmsAttest = concatBytes(
    u32Be(0xff544347), // TPM2_GENERATED_VALUE
    u16Be(0x8018), // TPM2_ST_ATTEST_QUOTE
    u16Be(qualifiedSigner.length),
    qualifiedSigner,
    u16Be(32),
    digest32,
    clockAndFw,
    u32Be(1), // TPML_PCR_SELECTION count = 1
    u16Be(0x000b), // TPM2_ALG_SHA256
    new Uint8Array([3]),
    pcrSel,
    u16Be(32),
    pcrDigest
  )
  return {
    kind: "tpm2-quote",
    profile: "openagents-os-bare",
    binding,
    tpmsAttest: bytesToHex(tpmsAttest),
    pcrValues
  }
}

/** Builds a 2-block BEP 52 model weight file with known BF16 weights at block 1 offset 64. */
const buildPinnedBep52ModelWeights = () => {
  const weights = new Uint8Array(BEP52_BLOCK_BYTES + 256)
  for (let i = 0; i < weights.length; i++) {
    weights[i] = (i * 19 + 3) & 0xff
  }
  // 4 BF16 weights [1.0, -2.0, 0.5, 0.25] at file offset 16384 + 64 = 16448
  const bf16Row = [0x3f80, 0xc000, 0x3f00, 0x3e80]
  for (let k = 0; k < bf16Row.length; k++) {
    const off = BEP52_BLOCK_BYTES + 64 + 2 * k
    weights[off] = bf16Row[k]! & 0xff
    weights[off + 1] = (bf16Row[k]! >> 8) & 0xff
  }
  const tree = computeBep52PiecesRootFromBytes(weights)
  const block1Bytes = weights.subarray(BEP52_BLOCK_BYTES, BEP52_BLOCK_BYTES + 256)
  const block1Proof = buildBep52BlockProof({
    layers: tree.layers,
    blockIndex: 1,
    blockBytes: block1Bytes
  })
  return {
    modelMerkleRoot: tree.piecesRoot,
    totalBlocks: tree.totalBlocks,
    block1Proof,
    rowOffsetInBlock: 64,
    activation: [2.0, 1.5, 4.0, 8.0] as const, // true dot = 1*2 + (-2)*1.5 + 0.5*4 + 0.25*8 = 3.0
    trueDot: 3.0
  }
}

const decodeBf16 = (lo: number, hi: number): number => {
  const bits = lo | (hi << 8)
  const buf = new ArrayBuffer(4)
  const view = new DataView(buf)
  view.setUint32(0, bits << 16, false)
  return view.getFloat32(0, false)
}

interface LoopbackPylonHandle {
  readonly baseUrl: string
  readonly oaciKeysUrl: string
  readonly pylonPubkey: string
  readonly modelMerkleRoot: string
  readonly getRequestCount: () => number
  readonly getEndpointsSeen: () => ReadonlyArray<string>
}

const startLoopbackOaciPylon = async (opts: {
  readonly port: number
  readonly pylonPubkey: string
  readonly keySeedTag: number
  readonly weights: ReturnType<typeof buildPinnedBep52ModelWeights>
  readonly tamperWeightProjection: boolean
}): Promise<LoopbackPylonHandle> => {
  const orthoKp = oaciOrthoXmhKeygen(deterministicBytes(128, opts.keySeedTag))
  const hwPskSk = deterministicBytes(32, opts.keySeedTag + 1)
  hwPskSk[0] = 0x11
  const hwPskPk = p256PublicFromSecret(hwPskSk)
  const shrincsKp = shrincsKeygen(deterministicBytes(48, opts.keySeedTag + 2))
  const shrincsState = createFreshShrincsState()

  const binding: AttBindingV2Input = {
    endpointIdentityPk: opts.pylonPubkey,
    oa3eKemPk: bytesToHex(orthoKp.publicKey),
    hwPskPk: bytesToHex(hwPskPk),
    releaseEventId: RELEASE_ID,
    modelMerkleRoot: opts.weights.modelMerkleRoot,
    loraSha256: null
  }
  const attDigest = computeAttBindingV2(binding)!
  const bindingSig = signOaciDigest(attDigest, OACI_ATT_V2_CTX_BYTES, {
    sigAlg: OACI_SIG_HASH_SHRINCS,
    shrincsState,
    shrincsSecretKey80: shrincsKp.secretKey
  })

  let requestCount = 0
  const endpointsSeen: Array<string> = []
  const commitmentsByRequest = new Map<string, { readonly ir7CommitSha256: string; readonly claimedProj: number }>()

  const srv = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/oaci/keys") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          suite_id: OA3E_SUITE_ORTHOGONAL_XCP,
          at_level: "measured-bare-metal",
          endpoint_id_pk: opts.pylonPubkey,
          release_event_id: RELEASE_ID,
          model_merkle_root: opts.weights.modelMerkleRoot,
          lora_sha256: null,
          oa3e_kem_pk_b64: bytesToBase64(orthoKp.publicKey),
          hw_psk_pk_b64: bytesToBase64(hwPskPk),
          attestation_evidence: buildTpm2BareMetalEvidence(binding),
          binding_sig_alg: OACI_SIG_HASH_SHRINCS,
          binding_signature_b64: bytesToBase64(bindingSig),
          receipt_verifier_keys: {
            shrincs_pk_b64: bytesToBase64(shrincsKp.publicKey)
          }
        })
      )
      return
    }

    if (req.method === "GET" && req.url?.startsWith("/v1/audit/bep52-opening")) {
      const parsed = new URL(req.url, `http://127.0.0.1:${opts.port}`)
      const reqId = parsed.searchParams.get("request_id") ?? ""
      const rec = commitmentsByRequest.get(reqId)
      if (!rec) {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "unknown_request_id" }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          request_id: reqId,
          ir7_commit_sha256: rec.ir7CommitSha256,
          total_blocks: opts.weights.totalBlocks,
          proof: opts.weights.block1Proof,
          row_offset_in_block: opts.weights.rowOffsetInBlock,
          activation: opts.weights.activation,
          claimed_proj: rec.claimedProj
        })
      )
      return
    }

    if (
      req.method === "POST" &&
      (req.url === "/v1/oaci/chat/completions" || req.url === "/v1/oaci/completions")
    ) {
      requestCount += 1
      endpointsSeen.push(req.url)
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        try {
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
            recipientSecretKeyRaw: orthoKp.secretKey,
            hwPskPublicKey: hwPskPk,
            hwPskSecretKey: hwPskSk
          })
          const requestId = body.routing_aad.request_id
          const bucket = body.routing_aad.pad_bucket_bytes
          const framesHasher = new Sha256()
          const sseLines: Array<string> = []
          const deltas = opts.tamperWeightProjection ? ["Tampered ", "output."] : ["Verified ", "bare-metal."]

          deltas.forEach((tok, k) => {
            const sealed = sealOaciResponseChunk({
              kResp32: opened.subkeys.kResp,
              nRespPrefix16: opened.subkeys.nRespPrefix,
              requestId,
              chunkIndex: k,
              isFinal: false,
              paddedPlaintext: padOaciChunk(utf8Encode(tok), bucket)
            })
            framesHasher.update(sealed.frame)
            sseLines.push(
              `data: ${JSON.stringify({ type: "chunk", k, is_final: false, frame_b64: bytesToBase64(sealed.frame) })}\n\n`
            )
          })

          const usageObj = {
            finish_reason: "stop",
            prompt_tokens: 32,
            completion_tokens: 8,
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

          const ir7CommitSha256 = sha256Hex(
            utf8Encode(`ir7:${requestId}:${opts.tamperWeightProjection ? "forged" : "honest"}`)
          )
          // Honest Pylon reports true dot product 3.002 (within 0.01 tol); tampered Pylon reports 0.40!
          commitmentsByRequest.set(requestId, {
            ir7CommitSha256,
            claimedProj: opts.tamperWeightProjection ? 0.4 : 3.002
          })

          sseLines.push(
            `data: ${JSON.stringify({ type: "ir7_commit", logit_commit_sha256: ir7CommitSha256 })}\n\n`
          )

          const receipt = {
            request_id: requestId,
            routing_aad_sha256: sha256Hex(utf8Encode(body.routing_aad_jcs)),
            model_merkle_root: opts.weights.modelMerkleRoot,
            lora_sha256: null,
            at_level: "measured-bare-metal",
            prompt_tokens: usageObj.prompt_tokens,
            completion_tokens: usageObj.completion_tokens,
            cached_tokens: usageObj.cached_tokens,
            chunk_count: deltas.length,
            finish_reason: usageObj.finish_reason,
            frames_sha256: framesHasher.digestHex(),
            sealed_usage_sha256: sha256Hex(sealedUsage.frame),
            logit_commit_sha256: ir7CommitSha256,
            issued_at_ms: Date.UTC(2026, 11, 12, 12, 0, 0)
          }
          const receiptSig = signOaciDigest(computeOaciBlindUsageDigest(receipt), OACI_USAGE_CTX_BYTES, {
            sigAlg: OACI_SIG_HASH_SHRINCS,
            shrincsState,
            shrincsSecretKey80: shrincsKp.secretKey
          })
          sseLines.push(
            `data: ${JSON.stringify({
              type: "blind_usage",
              receipt,
              sig_alg: OACI_SIG_HASH_SHRINCS,
              signature_b64: bytesToBase64(receiptSig)
            })}\n\n`
          )

          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.end(sseLines.join(""))
        } catch (err) {
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
      })
      return
    }

    res.writeHead(404)
    res.end()
  })

  await listenHttpServer(srv, opts.port)
  activeServers.push(srv)

  return {
    baseUrl: `http://127.0.0.1:${opts.port}`,
    oaciKeysUrl: `http://127.0.0.1:${opts.port}/v1/oaci/keys`,
    pylonPubkey: opts.pylonPubkey,
    modelMerkleRoot: opts.weights.modelMerkleRoot,
    getRequestCount: () => requestCount,
    getEndpointsSeen: () => [...endpointsSeen]
  }
}

/** Starts the Independent Checker HTTP endpoint on port 19403 verifying BEP 52 Merkle weight-row openings. */
const startIndependentCheckerServer = async (opts: {
  readonly port: number
  readonly checkerPrivateKeyHex: string
  readonly nowSec: number
}) => {
  let verdictSeq = 0
  const srv = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/checker/audit") {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", async () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly pylonBaseUrl: string
            readonly envelope: SwarmAuditEnvelope
          }
          const openRes = await fetch(
            `${payload.pylonBaseUrl}/v1/audit/bep52-opening?request_id=${encodeURIComponent(payload.envelope.requestId)}`
          )
          if (!openRes.ok) {
            res.writeHead(502, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "opening_fetch_failed" }))
            return
          }
          const opening = (await openRes.json()) as {
            readonly ir7_commit_sha256: string
            readonly total_blocks: number
            readonly proof: Bep52BlockProof
            readonly row_offset_in_block: number
            readonly activation: ReadonlyArray<number>
            readonly claimed_proj: number
          }

          const blockBytes = base64ToBytes(opening.proof.blockBase64)
          const merkleOk = verifyBep52BlockProof({
            piecesRoot: payload.envelope.modelMerkleRoot,
            totalBlocks: opening.total_blocks,
            blockIndex: opening.proof.blockIndex,
            blockBytes,
            siblings: opening.proof.siblings
          })

          let refDot = 0
          for (let i = 0; i < opening.activation.length; i++) {
            const off = opening.row_offset_in_block + 2 * i
            const w = decodeBf16(blockBytes[off]!, blockBytes[off + 1]!)
            refDot += w * opening.activation[i]!
          }

          const commitMatches =
            payload.envelope.logitCommitSha256 !== null &&
            payload.envelope.logitCommitSha256 === opening.ir7_commit_sha256
          const absErr = Math.abs(refDot - opening.claimed_proj)
          const passed = merkleOk && commitMatches && absErr <= 0.01

          verdictSeq += 1
          const verdictEvent = buildPylonVerdictEvent(
            opts.checkerPrivateKeyHex,
            {
              v: 1,
              type: "pylon-verdict",
              verdict_id: `verd-loop-${verdictSeq}`,
              receipt_id: payload.envelope.requestId,
              provider_pubkey: payload.envelope.pylonPubkey,
              verdict: passed ? "PA_VERDICT_PASS" : "PA_VERDICT_STRIKE",
              at_level: payload.envelope.atLevel as PylonAtLevel,
              ir7_commit_sha256: opening.ir7_commit_sha256,
              base_xp: 25,
              ...(passed ? {} : { reason: `bep52_row_proj_mismatch_err_${absErr.toFixed(3)}` })
            },
            opts.nowSec + verdictSeq
          )

          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              merkleOk,
              commitMatches,
              refDot,
              absErr,
              verdict: passed ? "PA_VERDICT_PASS" : "PA_VERDICT_STRIKE",
              verdictEvent
            })
          )
        } catch (err) {
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await listenHttpServer(srv, opts.port)
  activeServers.push(srv)
  return { auditUrl: `http://127.0.0.1:${opts.port}/v1/checker/audit` }
}

describe("OO-07 (#14661) Live 3-Endpoint Loopback E2E: OACI Dispatch -> BEP 52 Row Opening & IR7 -> NIP-XP (3193/3194) -> Router Eviction", () => {
  it.effect(
    "routes PLANE_3 turns via default OACI dispatcher, mints 2.25x measured-bare-metal Pylon XP & Checker XP on honest peer, and slashes + evicts tampered peer with 0 subsequent turns routed",
    () =>
      Effect.gen(function*() {
        const nowMs = Date.UTC(2026, 11, 12, 12, 0, 0)
        const nowSec = Math.floor(nowMs / 1000)

        const weights = buildPinnedBep52ModelWeights()
        const honestPylonId = createNewSeederIdentity()
        const tamperedPylonId = createNewSeederIdentity()
        const checkerId = createNewSeederIdentity()
        const checker2Id = generateNostrKeypair()

        const honestServer = yield* Effect.promise(() =>
          startLoopbackOaciPylon({
            port: PORT_HONEST_PYLON,
            pylonPubkey: honestPylonId.pubkeyHex,
            keySeedTag: 3,
            weights,
            tamperWeightProjection: false
          })
        )
        const tamperedServer = yield* Effect.promise(() =>
          startLoopbackOaciPylon({
            port: PORT_TAMPERED_PYLON,
            pylonPubkey: tamperedPylonId.pubkeyHex,
            keySeedTag: 11,
            weights,
            tamperWeightProjection: true
          })
        )
        const checkerServer = yield* Effect.promise(() =>
          startIndependentCheckerServer({
            port: PORT_CHECKER,
            checkerPrivateKeyHex: checkerId.privateKeyHex,
            nowSec
          })
        )

        const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
        const swarmXp = SwarmXpRewardsService.make(creditLedger, {
          checkerPrivateKeyHex: checkerId.privateKeyHex,
          now: () => nowMs
        })

        // Link honest Pylon, tampered Pylon, and independent Checker via kind: 13195
        const honestAcct = "acct_e2e_honest_pylon"
        const tamperedAcct = "acct_e2e_tampered_pylon"
        const checkerAcct = "acct_e2e_checker"

        yield* swarmXp.linkSeederKey({
          accountId: honestAcct,
          linkEvent: createSignedSeederLinkEvent({
            seederPrivateKeyHex: honestPylonId.privateKeyHex,
            accountId: honestAcct,
            nowSec
          }),
          nowMs
        })
        yield* swarmXp.linkSeederKey({
          accountId: tamperedAcct,
          linkEvent: createSignedSeederLinkEvent({
            seederPrivateKeyHex: tamperedPylonId.privateKeyHex,
            accountId: tamperedAcct,
            nowSec
          }),
          nowMs
        })
        yield* swarmXp.linkSeederKey({
          accountId: checkerAcct,
          linkEvent: createSignedSeederLinkEvent({
            seederPrivateKeyHex: checkerId.privateKeyHex,
            accountId: checkerAcct,
            nowSec
          }),
          nowMs
        })

        // Configure oa-fleet-router with zero cloud planes so PLANE_3_PYLON_SWARM handles overflow cleanly
        const fleetRouter = new OaFleetRouter({ backends: [], nowMs: () => nowMs })
        const oaciDispatcher = createOaciSwarmDispatcher({ nowMs: () => nowMs })

        const makeSwarmCandidate = (
          handle: LoopbackPylonHandle,
          id: string,
          xpLevel: number,
          strikes: number
        ): FleetPylonSwarmCandidate => ({
          pylonId: id,
          pylonPubkey: handle.pylonPubkey,
          endpointUrl: `${handle.baseUrl}/v1/chat/completions`,
          oaciKeysUrl: handle.oaciKeysUrl,
          oaciEnabled: true,
          region: "us-central",
          healthy: true,
          atLevel: 3, // measured-bare-metal
          zdrCapable: false,
          pylonXpLevel: xpLevel,
          strikes,
          maxCtxTokens: 131_072,
          productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
          estimatedTtftMs: 120,
          modelMerkleRoot: handle.modelMerkleRoot,
          supportsCompletions: true
        })

        // 1. Honest Pylon turn via performPsionicFleetFetch (default OACI dispatcher, NO custom override!)
        const honestPlan = fleetRouter.selectRoutePlan({
          requireTee: false,
          requireZdr: false,
          effectiveMinTier: "bare-metal",
          minAtLevel: 3,
          estimatedPromptTokens: 64,
          affinityKey: "aff-honest-01",
          swarmPylons: [makeSwarmCandidate(honestServer, "pylon-honest", 2, 0)]
        })
        expect(honestPlan.ok).toBe(true)
        expect(honestPlan.candidates[0]!.plane).toBe(3)
        expect(honestPlan.candidates[0]!.backend.oaciKeysUrl).toBeUndefined()
        expect(honestPlan.candidates[0]!.backend.pylonMeta?.oaciKeysUrl).toBe(honestServer.oaciKeysUrl)

        const capturedEnvelopes: Array<SwarmAuditEnvelope> = []
        const secretPromptPhrase = "ZDR_NEVER_LOG_SECRET_PROMPT_777"
        const chatFetch = yield* Effect.promise(() =>
          performPsionicFleetFetch({
            fleetRouter,
            candidates: honestPlan.candidates,
            estimatedPromptTokens: 64,
            bodyText: JSON.stringify({
              model: "qwen4",
              stream: true,
              messages: [{ role: "user", content: secretPromptPhrase }]
            }),
            fetchImpl: globalThis.fetch,
            signal: new AbortController().signal,
            cacheSalt: "salt-honest-1",
            endpointPath: "/v1/chat/completions",
            oaciDispatcher,
            oaciNowMs: () => nowMs,
            onSwarmTurnCompleted: (env) => {
              capturedEnvelopes.push(env)
            }
          })
        )
        expect(chatFetch.ok).toBe(true)
        if (!chatFetch.ok) return
        const sseText = yield* Effect.promise(() => chatFetch.response.text())
        expect(sseText).toContain("Verified ")
        expect(sseText).toContain("bare-metal.")
        expect(sseText).toContain("[DONE]")
        chatFetch.lease.release({ ok: true, status: 200 })

        expect(capturedEnvelopes).toHaveLength(1)
        const honestEnvelope = capturedEnvelopes[0]!
        // Strictly ZDR-safe: zero prompt or completion text anywhere in SwarmAuditEnvelope!
        const serializedEnv = JSON.stringify(honestEnvelope)
        expect(serializedEnv).not.toContain(secretPromptPhrase)
        expect(serializedEnv).not.toContain("Verified ")
        expect(honestEnvelope.pylonPubkey).toBe(honestPylonId.pubkeyHex)
        expect(honestEnvelope.atLevel).toBe("measured-bare-metal")
        expect(honestEnvelope.modelMerkleRoot).toBe(weights.modelMerkleRoot)
        expect(honestEnvelope.logitCommitSha256).toMatch(/^[0-9a-f]{64}$/)

        // Also verify /v1/completions endpointPath flows cleanly through default OACI dispatcher!
        const cmplFetch = yield* Effect.promise(() =>
          performPsionicFleetFetch({
            fleetRouter,
            candidates: honestPlan.candidates,
            estimatedPromptTokens: 32,
            bodyText: JSON.stringify({ model: "qwen4", stream: false, prompt: "2+2=" }),
            fetchImpl: globalThis.fetch,
            signal: new AbortController().signal,
            cacheSalt: "salt-honest-2",
            endpointPath: "/v1/completions",
            oaciDispatcher,
            oaciNowMs: () => nowMs,
            onSwarmTurnCompleted: (env) => {
              capturedEnvelopes.push(env)
            }
          })
        )
        expect(cmplFetch.ok).toBe(true)
        if (!cmplFetch.ok) return
        const cmplJson = (yield* Effect.promise(() => cmplFetch.response.json())) as {
          readonly object: string
          readonly choices: ReadonlyArray<{ readonly text: string }>
        }
        expect(cmplJson.object).toBe("text_completion")
        expect(cmplJson.choices[0]!.text).toBe("Verified bare-metal.")
        expect(honestServer.getEndpointsSeen()).toEqual(["/v1/oaci/chat/completions", "/v1/oaci/completions"])
        cmplFetch.lease.release({ ok: true, status: 200 })
        expect(capturedEnvelopes).toHaveLength(2)
        const honestCmplEnvelope = capturedEnvelopes[1]!

        // 2. Independent Checker audits both honest Pylon turns' BEP 52 Merkle weight-row openings + IR7 commits
        const checkerPassRes = yield* Effect.promise(() =>
          fetch(checkerServer.auditUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pylonBaseUrl: honestServer.baseUrl, envelope: honestEnvelope })
          })
        )
        expect(checkerPassRes.status).toBe(200)
        const checkerPassBody = (yield* Effect.promise(() => checkerPassRes.json())) as {
          readonly merkleOk: boolean
          readonly commitMatches: boolean
          readonly verdict: string
          readonly verdictEvent: SignedNostrEvent
        }
        expect(checkerPassBody.merkleOk).toBe(true)
        expect(checkerPassBody.commitMatches).toBe(true)
        expect(checkerPassBody.verdict).toBe("PA_VERDICT_PASS")
        expect(verifyNostrEvent(checkerPassBody.verdictEvent).ok).toBe(true)

        const checkerPassRes2 = yield* Effect.promise(() =>
          fetch(checkerServer.auditUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pylonBaseUrl: honestServer.baseUrl, envelope: honestCmplEnvelope })
          })
        )
        expect(checkerPassRes2.status).toBe(200)
        const checkerPassBody2 = (yield* Effect.promise(() => checkerPassRes2.json())) as {
          readonly merkleOk: boolean
          readonly commitMatches: boolean
          readonly verdict: string
          readonly verdictEvent: SignedNostrEvent
        }
        expect(checkerPassBody2.verdict).toBe("PA_VERDICT_PASS")

        // 3. Mint verified NIP-XP kind: 3193 Pylon XP (2.25x at measured-bare-metal: 40*2.25=90 + 100*2.25=225 => 315 XP => Level 2!) + Checker XP (25 XP)
        const serveAward = yield* swarmXp.recordPylonAward({
          accountId: honestAcct,
          rule: "pylon-serve",
          oaciBlindUsage: {
            requestId: honestEnvelope.requestId,
            pylonPubkey: honestEnvelope.pylonPubkey,
            atLevel: honestEnvelope.atLevel,
            modelMerkleRoot: honestEnvelope.modelMerkleRoot,
            loraSha256: honestEnvelope.loraSha256,
            promptTokens: honestEnvelope.blindUsageReceipt.prompt_tokens,
            completionTokens: honestEnvelope.blindUsageReceipt.completion_tokens,
            finishReason: honestEnvelope.blindUsageReceipt.finish_reason,
            framesSha256: honestEnvelope.blindUsageReceipt.frames_sha256,
            baseXp: 40
          },
          verdictEvent: checkerPassBody.verdictEvent,
          nowMs
        })
        expect(serveAward.ok).toBe(true)
        expect(serveAward.xpAwarded).toBe(90)
        expect(serveAward.awardEvent!.kind).toBe(SWARM_XP_KINDS.award)
        expect(verifyNostrEvent(serveAward.awardEvent!).ok).toBe(true)

        const serveAward2 = yield* swarmXp.recordPylonAward({
          accountId: honestAcct,
          rule: "pylon-serve",
          oaciBlindUsage: {
            requestId: honestCmplEnvelope.requestId,
            pylonPubkey: honestCmplEnvelope.pylonPubkey,
            atLevel: honestCmplEnvelope.atLevel,
            modelMerkleRoot: honestCmplEnvelope.modelMerkleRoot,
            loraSha256: honestCmplEnvelope.loraSha256,
            promptTokens: honestCmplEnvelope.blindUsageReceipt.prompt_tokens,
            completionTokens: honestCmplEnvelope.blindUsageReceipt.completion_tokens,
            finishReason: honestCmplEnvelope.blindUsageReceipt.finish_reason,
            framesSha256: honestCmplEnvelope.blindUsageReceipt.frames_sha256,
            baseXp: 100
          },
          verdictEvent: checkerPassBody2.verdictEvent,
          nowMs
        })
        expect(serveAward2.ok).toBe(true)
        expect(serveAward2.xpAwarded).toBe(225)

        const checkAward = yield* swarmXp.recordPylonAward({
          accountId: checkerAcct,
          rule: "pylon-check",
          verdictEvent: checkerPassBody.verdictEvent,
          nowMs
        })
        expect(checkAward.ok).toBe(true)
        expect(checkAward.xpAwarded).toBe(25)
        expect(checkAward.awardEvent!.kind).toBe(SWARM_XP_KINDS.award)

        const honestRep = yield* swarmXp.getPylonRouterReputation(honestPylonId.pubkeyHex, nowMs)
        expect(honestRep.pylonXp).toBe(315)
        expect(honestRep.pylonXpLevel).toBeGreaterThanOrEqual(2)
        expect(honestRep.strikes).toBe(0)

        // 4. Seed one prior award on tampered Pylon so we also verify kind: 3194 XP revocation on strike!
        const seedTamperedVerdict = buildPylonVerdictEvent(
          checkerId.privateKeyHex,
          {
            v: 1,
            type: "pylon-verdict",
            verdict_id: "verd-tamp-prior-01",
            receipt_id: "rcpt-tamp-prior-01",
            provider_pubkey: tamperedPylonId.pubkeyHex,
            verdict: "PA_VERDICT_PASS",
            at_level: "measured-bare-metal",
            ir7_commit_sha256: "ab".repeat(32)
          },
          nowSec - 60
        )
        const priorTampAward = yield* swarmXp.recordPylonAward({
          accountId: tamperedAcct,
          rule: "pylon-serve",
          oaciBlindUsage: {
            requestId: "rcpt-tamp-prior-01",
            pylonPubkey: tamperedPylonId.pubkeyHex,
            atLevel: "measured-bare-metal",
            modelMerkleRoot: weights.modelMerkleRoot,
            promptTokens: 16,
            completionTokens: 4,
            finishReason: "stop",
            framesSha256: "cd".repeat(32),
            baseXp: 40
          },
          verdictEvent: seedTamperedVerdict,
          nowMs: nowMs - 60_000
        })
        expect(priorTampAward.xpAwarded).toBe(90)

        // 5. Route a live turn to the tampered-weight OACI Pylon -> Checker catches BEP 52 projection mismatch -> STRIKE!
        const tamperedPlan = fleetRouter.selectRoutePlan({
          requireTee: false,
          requireZdr: false,
          effectiveMinTier: "bare-metal",
          minAtLevel: 3,
          estimatedPromptTokens: 64,
          affinityKey: "aff-tampered-01",
          swarmPylons: [makeSwarmCandidate(tamperedServer, "pylon-tampered", 2, 0)]
        })
        expect(tamperedPlan.ok).toBe(true)

        const tamperedEnvelopes: Array<SwarmAuditEnvelope> = []
        const tampFetch = yield* Effect.promise(() =>
          performPsionicFleetFetch({
            fleetRouter,
            candidates: tamperedPlan.candidates,
            estimatedPromptTokens: 64,
            bodyText: JSON.stringify({
              model: "qwen4",
              stream: false,
              messages: [{ role: "user", content: "audit probe" }]
            }),
            fetchImpl: globalThis.fetch,
            signal: new AbortController().signal,
            cacheSalt: "salt-tamp-1",
            oaciDispatcher,
            oaciNowMs: () => nowMs,
            onSwarmTurnCompleted: (env) => {
              tamperedEnvelopes.push(env)
            }
          })
        )
        expect(tampFetch.ok).toBe(true)
        if (!tampFetch.ok) return
        yield* Effect.promise(() => tampFetch.response.text())
        tampFetch.lease.release({ ok: true, status: 200 })
        expect(tamperedEnvelopes).toHaveLength(1)
        const tampBeforeEvictCount = tamperedServer.getRequestCount()
        expect(tampBeforeEvictCount).toBe(1)

        const checkerStrikeRes = yield* Effect.promise(() =>
          fetch(checkerServer.auditUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ pylonBaseUrl: tamperedServer.baseUrl, envelope: tamperedEnvelopes[0]! })
          })
        )
        expect(checkerStrikeRes.status).toBe(200)
        const checkerStrikeBody = (yield* Effect.promise(() => checkerStrikeRes.json())) as {
          readonly merkleOk: boolean
          readonly verdict: string
          readonly absErr: number
          readonly verdictEvent: SignedNostrEvent
        }
        expect(checkerStrikeBody.merkleOk).toBe(true)
        expect(checkerStrikeBody.absErr).toBeGreaterThan(2.0)
        expect(checkerStrikeBody.verdict).toBe("PA_VERDICT_STRIKE")

        const strikeRevoke = yield* swarmXp.revokePylonStrike({
          strikeVerdictEvent: checkerStrikeBody.verdictEvent,
          awardEventId: priorTampAward.awardEvent!.id,
          nowMs
        })
        expect(strikeRevoke.ok).toBe(true)
        expect(strikeRevoke.revocationEvents[0]!.kind).toBe(SWARM_XP_KINDS.revocation)
        expect(verifyNostrEvent(strikeRevoke.revocationEvents[0]!).ok).toBe(true)
        expect(strikeRevoke.activeStrikes).toBe(1)
        expect(strikeRevoke.cooldownUntilMs).toBe(nowMs + PYLON_STRIKE_COOLDOWN_MS)

        // 6. Router immediately evicts dishonest peer (peer_strikes != 0 -> 0 subsequent turns routed!)
        const tamperedRep = yield* swarmXp.getPylonRouterReputation(tamperedPylonId.pubkeyHex, nowMs)
        expect(tamperedRep.strikes).toBe(1)
        expect(tamperedRep.pylonXp).toBe(0)

        const postEvictionPlan = fleetRouter.selectRoutePlan({
          requireTee: false,
          requireZdr: false,
          effectiveMinTier: "bare-metal",
          minAtLevel: 3,
          estimatedPromptTokens: 64,
          affinityKey: "aff-tampered-01",
          swarmPylons: [
            makeSwarmCandidate(tamperedServer, "pylon-tampered", 5, tamperedRep.strikes),
            makeSwarmCandidate(honestServer, "pylon-honest", honestRep.pylonXpLevel, honestRep.strikes)
          ]
        })
        expect(postEvictionPlan.ok).toBe(true)
        expect(postEvictionPlan.candidates.map((c) => c.backend.id)).toEqual(["pylon-honest"])
        const honestBeforePostEvict = honestServer.getRequestCount()
        const postEvictFetch = yield* Effect.promise(() =>
          performPsionicFleetFetch({
            fleetRouter,
            candidates: postEvictionPlan.candidates,
            estimatedPromptTokens: 32,
            bodyText: JSON.stringify({
              model: "qwen4",
              stream: false,
              messages: [{ role: "user", content: "post-eviction turn" }]
            }),
            fetchImpl: globalThis.fetch,
            signal: new AbortController().signal,
            cacheSalt: "salt-post-evict-1",
            oaciDispatcher,
            oaciNowMs: () => nowMs
          })
        )
        expect(postEvictFetch.ok).toBe(true)
        if (!postEvictFetch.ok) return
        yield* Effect.promise(() => postEvictFetch.response.text())
        postEvictFetch.lease.release({ ok: true, status: 200 })
        expect(honestServer.getRequestCount()).toBe(honestBeforePostEvict + 1)
        expect(tamperedServer.getRequestCount()).toBe(tampBeforeEvictCount) // 0 subsequent turns routed!

        // 7. HMAC-keyed blind canary adjudication: active epoch stores ONLY digests; >= 2 distinct checkers required; retirement reveals (secret, prompts)!
        const canarySecret = "epoch-secret-2026-w50-0123456789abcdef"
        const canaryPrompts = [
          "Compute exact determinant of [[3,1],[2,4]].",
          "Summarize RFC-002 AtLevel tiers deterministically."
        ]
        const corpus = createBlindCanaryCorpus({
          epochId: "canary-2026-w50",
          epochSecret: canarySecret,
          prompts: canaryPrompts
        })
        const activeEpoch = yield* swarmXp.registerBlindCanaryEpoch({
          epochId: corpus.epochId,
          promptDigests: corpus.promptDigests,
          nowMs
        })
        expect(activeEpoch.status).toBe("active")
        expect("epochSecret" in activeEpoch).toBe(false)
        expect("prompts" in activeEpoch).toBe(false)

        // Single checker strike stays pending_corroboration (no premature strike on honest Pylon!)
        const c1Strike = buildPylonVerdictEvent(
          checkerId.privateKeyHex,
          {
            v: 1,
            type: "pylon-verdict",
            verdict_id: "verd-canary-c1",
            receipt_id: "rcpt-canary-probe-01",
            provider_pubkey: honestPylonId.pubkeyHex,
            verdict: "PA_VERDICT_STRIKE",
            at_level: "measured-bare-metal",
            ir7_commit_sha256: "77".repeat(32)
          },
          nowSec + 100
        )
        const pendingCanary = yield* swarmXp.adjudicateBlindCanary({
          epochId: corpus.epochId,
          promptDigest: corpus.promptDigests[0]!,
          providerPubkey: honestPylonId.pubkeyHex,
          receiptId: "rcpt-canary-probe-01",
          atLevel: "measured-bare-metal",
          checkerVerdictEvents: [c1Strike, c1Strike], // duplicate same operator still counts as 1!
          nowMs: nowMs + 100_000
        })
        expect(pendingCanary.outcome).toBe("pending_corroboration")
        expect(pendingCanary.strikeRecorded).toBe(false)
        expect(pendingCanary.activeStrikes).toBe(0)

        // Second distinct independent checker corroborates -> contradicted + PA_VERDICT_STRIKE + 7-day cooldown!
        const c2Strike = buildPylonVerdictEvent(
          checker2Id.privateKeyHex,
          {
            v: 1,
            type: "pylon-verdict",
            verdict_id: "verd-canary-c2",
            receipt_id: "rcpt-canary-probe-01",
            provider_pubkey: honestPylonId.pubkeyHex,
            verdict: "PA_VERDICT_STRIKE",
            at_level: "measured-bare-metal",
            ir7_commit_sha256: "77".repeat(32)
          },
          nowSec + 105
        )
        const contradicted = yield* swarmXp.adjudicateBlindCanary({
          epochId: corpus.epochId,
          promptDigest: corpus.promptDigests[0]!,
          providerPubkey: honestPylonId.pubkeyHex,
          receiptId: "rcpt-canary-probe-01",
          atLevel: "measured-bare-metal",
          checkerVerdictEvents: [c1Strike, c2Strike],
          nowMs: nowMs + 105_000
        })
        expect(contradicted.outcome).toBe("contradicted")
        expect(contradicted.verdict).toBe("PA_VERDICT_STRIKE")
        expect(contradicted.strikeRecorded).toBe(true)
        expect(contradicted.distinctStrikeCheckers).toHaveLength(2)
        expect(contradicted.cooldownUntilMs).toBe(nowMs + 105_000 + PYLON_STRIKE_COOLDOWN_MS)

        // After 7-day cooldown expires, active strike count resets to 0
        const afterCooldownStrikes = yield* swarmXp.getPeerStrikeCount(
          honestPylonId.pubkeyHex,
          nowMs + 105_000 + PYLON_STRIKE_COOLDOWN_MS + 1
        )
        expect(afterCooldownStrikes).toBe(0)

        // Retire blind canary epoch: tampered reveal fails closed, authentic reveal publishes (epochSecret, prompts)
        const badRevealExit = yield* Effect.exit(
          swarmXp.retireBlindCanaryEpoch({
            epochId: corpus.epochId,
            epochSecret: canarySecret,
            prompts: ["tampered prompt", canaryPrompts[1]!],
            nowMs: nowMs + 200_000
          })
        )
        expect(badRevealExit._tag).toBe("Failure")

        const retired = yield* swarmXp.retireBlindCanaryEpoch({
          epochId: corpus.epochId,
          epochSecret: canarySecret,
          prompts: canaryPrompts,
          nowMs: nowMs + 200_000
        })
        expect(retired.status).toBe("retired")
        if (retired.status === "retired") {
          expect(retired.epochSecret).toBe(canarySecret)
          expect(retired.prompts).toEqual(canaryPrompts)
        }
      })
  )
})
