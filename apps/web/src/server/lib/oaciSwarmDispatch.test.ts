import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { computeAttBindingV2, type AttBindingV2Input, type AttestationEvidence } from "@openagentsinc/shared/att-verifier.ts"
import {
  OA3E_SUITE_ORTHOGONAL_XCP, OACI_ATT_V2_CTX_BYTES, OACI_CELL_TYPE_DECOY,
  OACI_SIG_HASH_SHRINCS, OACI_SIG_HYBRID_P256_MLDSA87, OACI_SIG_P256_LEGACY, OACI_USAGE_CTX_BYTES,
  base64ToBytes, bytesToBase64, computeOaciBlindUsageDigest, createFreshShrincsState,
  oaciOrthoXmhKeygen, openOa3eHwPsk, p256PublicFromSecret, padOaciChunk,
  sealOaciPacedResponseChunk, sealOaciResponseChunk, shrincsKeygen, signOaciDigest,
  type OaciSigAlgId
} from "@openagentsinc/shared/e2ee-v3.ts"
import { mldsaKeygenInternal } from "@openagentsinc/shared/pqc-ml-dsa.ts"
import { Sha256, bytesToHex, concatBytes, hexToBytes, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { createOaciSwarmDispatcher, dispatchOaciSwarmCompletion } from "./oaciSwarmDispatch.ts"

const MODEL_ROOT = "ab".repeat(32)
const LORA_HASH = "cd".repeat(32)
const RELEASE_ID = "ef".repeat(32)
const ENDPOINT_ID_PK = "12".repeat(32)
const MEASUREMENT_HEX = "34".repeat(32)

const activeServers: Array<http.Server> = []
const activeProcs: Array<ChildProcess> = []
const cleanupDirs: Array<string> = []

const closeServer = (srv: http.Server): Promise<void> =>
  new Promise((resolveServer) => {
    srv.close(() => resolveServer())
  })

afterEach(async () => {
  for (const proc of activeProcs.splice(0)) {
    if (proc.exitCode === null) {
      proc.kill("SIGKILL")
      await new Promise<void>((r) => {
        const timer = setTimeout(r, 500)
        proc.once("exit", () => {
          clearTimeout(timer)
          r()
        })
      })
    }
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop()
    if (srv) await closeServer(srv)
  }
  for (const d of cleanupDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true })
  }
})

const deterministicBytes = (len: number, tag: number): Uint8Array => {
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = (tag * 37 + i * 13 + 7) & 0xff
  return out
}

const buildNvidiaCcEvidence = (binding: AttBindingV2Input, cloudProvenanceVerified = false): AttestationEvidence => {
  const digest32 = computeAttBindingV2(binding)
  if (!digest32) throw new Error("Failed to compute binding_v2")
  const measurementBytes = hexToBytes(MEASUREMENT_HEX)
  const transcript = concatBytes(utf8Encode("SPDM-1.2-MEAS"), digest32, measurementBytes, new Uint8Array(16).fill(0xa5))
  const sig = new Uint8Array(64).fill(0x5a)
  const bundleJson = JSON.stringify({
    format: "nvidia-cc-spdm-rim-v1",
    spdmVersion: "1.2",
    nonceHex: bytesToHex(digest32),
    measurementHex: MEASUREMENT_HEX,
    spdmTranscriptBase64: bytesToBase64(transcript),
    signatureBase64: bytesToBase64(sig)
  })
  return {
    kind: "nvidia-cc",
    binding,
    bundle: bundleJson,
    cloudProvenanceVerified
  }
}

interface MockPylonOptions {
  readonly port: number
  readonly bindingSigAlg?: OaciSigAlgId
  readonly receiptSigAlg?: OaciSigAlgId
  readonly tamperReceiptSig?: boolean
  readonly tamperFramesSha?: boolean
  readonly omitAttestation?: boolean
}

const startMockOaciPylon = async (opts: MockPylonOptions) => {
  const orthoKp = oaciOrthoXmhKeygen(deterministicBytes(128, 3))
  const hwPskSk = deterministicBytes(32, 9)
  hwPskSk[0] = 0x11
  const hwPskPk = p256PublicFromSecret(hwPskSk)

  const p256SignSk = deterministicBytes(32, 15)
  p256SignSk[0] = 0x22
  const p256SignPk = p256PublicFromSecret(p256SignSk)
  const shrincsKp = shrincsKeygen(deterministicBytes(48, 21))
  const shrincsState = createFreshShrincsState()
  const mldsa87Kp = mldsaKeygenInternal(87, deterministicBytes(32, 27))

  const binding: AttBindingV2Input = {
    endpointIdentityPk: ENDPOINT_ID_PK,
    oa3eKemPk: bytesToHex(orthoKp.publicKey),
    hwPskPk: bytesToHex(hwPskPk),
    releaseEventId: RELEASE_ID,
    modelMerkleRoot: MODEL_ROOT,
    loraSha256: LORA_HASH
  }
  const attDigest = computeAttBindingV2(binding)!
  const bAlg = opts.bindingSigAlg ?? OACI_SIG_HASH_SHRINCS
  const bindingSig =
    bAlg === OACI_SIG_P256_LEGACY
      ? signOaciDigest(attDigest, OACI_ATT_V2_CTX_BYTES, { sigAlg: OACI_SIG_P256_LEGACY, p256SecretKey32: p256SignSk })
      : bAlg === OACI_SIG_HYBRID_P256_MLDSA87
        ? signOaciDigest(attDigest, OACI_ATT_V2_CTX_BYTES, {
            sigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
            p256SecretKey32: p256SignSk,
            mldsa87SecretKey4896: mldsa87Kp.sk
          })
        : signOaciDigest(attDigest, OACI_ATT_V2_CTX_BYTES, {
            sigAlg: OACI_SIG_HASH_SHRINCS,
            shrincsState,
            shrincsSecretKey80: shrincsKp.secretKey
          })

  let keysFetchCount = 0
  let chatPostCount = 0
  let lastUnsealedPrompt: Record<string, unknown> | null = null

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/oaci/keys") {
      keysFetchCount += 1
      const payload = {
        suite_id: OA3E_SUITE_ORTHOGONAL_XCP,
        at_level: "tee-gpu",
        endpoint_id_pk: ENDPOINT_ID_PK,
        release_event_id: RELEASE_ID,
        model_merkle_root: MODEL_ROOT,
        lora_sha256: LORA_HASH,
        oa3e_kem_pk_b64: bytesToBase64(orthoKp.publicKey),
        hw_psk_pk_b64: bytesToBase64(hwPskPk),
        ...(opts.omitAttestation ? {} : { attestation_evidence: buildNvidiaCcEvidence(binding) }),
        binding_sig_alg: bAlg,
        binding_signature_b64: bytesToBase64(bindingSig),
        receipt_verifier_keys: {
          p256_pk_b64: bytesToBase64(p256SignPk),
          shrincs_pk_b64: bytesToBase64(shrincsKp.publicKey),
          mldsa87_pk_b64: bytesToBase64(mldsa87Kp.pk)
        }
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(payload))
      return
    }

    if (req.method === "POST" && req.url === "/v1/oaci/chat/completions") {
      chatPostCount += 1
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
          lastUnsealedPrompt = JSON.parse(new TextDecoder().decode(opened.plaintext)) as Record<string, unknown>

          const requestId = body.routing_aad.request_id
          const bucket = body.routing_aad.pad_bucket_bytes
          const framesHasher = new Sha256()
          const sseLines: Array<string> = []

          const decoyFrame = sealOaciPacedResponseChunk({
            kResp32: opened.subkeys.kResp,
            nRespPrefix16: opened.subkeys.nRespPrefix,
            requestId,
            chunkIndex: 900,
            isFinal: false,
            cellType: OACI_CELL_TYPE_DECOY,
            bucket,
            plaintext: new Uint8Array(0)
          })
          sseLines.push(`data: ${JSON.stringify({ type: "decoy", cell_type: OACI_CELL_TYPE_DECOY, pace_idx: 900, frame_b64: bytesToBase64(decoyFrame) })}\n\n`)

          const deltas = ["Swarm ", "OACI ", "0x0301 verified."]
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
            sseLines.push(`data: ${JSON.stringify({ type: "chunk", k, is_final: false, frame_b64: bytesToBase64(sealedChunk.frame) })}\n\n`)
          })

          const usageObj = {
            finish_reason: "stop",
            prompt_tokens: 42,
            completion_tokens: 9,
            cached_tokens: 16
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

          const framesHex = opts.tamperFramesSha ? "ff".repeat(32) : framesHasher.digestHex()
          const receipt = {
            request_id: requestId,
            routing_aad_sha256: sha256Hex(utf8Encode(body.routing_aad_jcs)),
            at_level: "tee-gpu" as const,
            model_merkle_root: body.routing_aad.model_merkle_root,
            lora_sha256: body.routing_aad.lora_sha256,
            prompt_tokens: 42,
            completion_tokens: 9,
            cached_tokens: 16,
            finish_reason: "stop",
            chunk_count: deltas.length,
            frames_sha256: framesHex,
            sealed_usage_sha256: sha256Hex(sealedUsage.frame),
            logit_commit_sha256: null,
            issued_at_ms: 1_765_500_000_000
          }
          const rAlg = opts.receiptSigAlg ?? OACI_SIG_HYBRID_P256_MLDSA87
          const rDigest = computeOaciBlindUsageDigest(receipt)
          const rSig =
            rAlg === OACI_SIG_P256_LEGACY
              ? signOaciDigest(rDigest, OACI_USAGE_CTX_BYTES, { sigAlg: OACI_SIG_P256_LEGACY, p256SecretKey32: p256SignSk })
              : rAlg === OACI_SIG_HASH_SHRINCS
                ? signOaciDigest(rDigest, OACI_USAGE_CTX_BYTES, {
                    sigAlg: OACI_SIG_HASH_SHRINCS,
                    shrincsState,
                    shrincsSecretKey80: shrincsKp.secretKey
                  })
                : signOaciDigest(rDigest, OACI_USAGE_CTX_BYTES, {
                    sigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
                    p256SecretKey32: p256SignSk,
                    mldsa87SecretKey4896: mldsa87Kp.sk
                  })
          if (opts.tamperReceiptSig) rSig[10] = rSig[10]! ^ 0x80

          sseLines.push(
            `data: ${JSON.stringify({
              type: "blind_usage",
              receipt,
              sig_alg: rAlg,
              signature_b64: bytesToBase64(rSig)
            })}\n\ndata: [DONE]\n\n`
          )

          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.end(sseLines.join(""))
        } catch (err) {
          res.writeHead(400, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
      })
      return
    }

    res.writeHead(404).end()
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(opts.port, "127.0.0.1", () => resolve())
  })
  activeServers.push(server)

  return {
    baseUrl: `http://127.0.0.1:${opts.port}`,
    getKeysFetchCount: () => keysFetchCount,
    getChatPostCount: () => chatPostCount,
    getLastUnsealedPrompt: () => lastUnsealedPrompt
  }
}

describe("oaciSwarmDispatch (OO-02 PLANE_3_PYLON_SWARM OACI PQ2 streaming)", () => {
  it("verifies openagents.att.v2 + SHRINCS binding, caches /v1/oaci/keys <=60s, and streams 0x0301 into OpenAI SSE with Hybrid ML-DSA-87 receipts", async () => {
    const pylon = await startMockOaciPylon({
      port: 19201,
      bindingSigAlg: OACI_SIG_HASH_SHRINCS,
      receiptSigAlg: OACI_SIG_HYBRID_P256_MLDSA87
    })

    let fakeNow = 1_765_500_000_000
    const dispatcher = createOaciSwarmDispatcher({
      keysCacheTtlMs: 60_000,
      admittedReleaseIds: [RELEASE_ID],
      allowedMeasurements: [MEASUREMENT_HEX],
      defaultCryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true },
      nowMs: () => fakeNow
    })

    const candidate = {
      backend: {
        id: "pylon-rtx6000-1",
        chatCompletionsUrl: `${pylon.baseUrl}/v1/chat/completions`,
        token: "pylon-secret-token"
      },
      expectedModelMerkleRoot: MODEL_ROOT,
      expectedLoraSha256: LORA_HASH
    }

    const res1 = await dispatcher.dispatch({
      candidate,
      zdrRequired: true,
      requestedMinTier: "tee-gpu",
      bodyText: JSON.stringify({
        model: "psionic-qwen4",
        stream: true,
        max_tokens: 256,
        messages: [{ role: "user", content: "TOP_SECRET_ZDR_PROMPT_1" }]
      })
    })

    expect(res1.status).toBe(200)
    expect(res1.headers.get("x-oaci-suite")).toBe("0x0301")
    expect(res1.headers.get("x-oa-timing")).toContain("plane=3,backend=pylon-rtx6000-1,suite=0x0301,tier=tee-gpu,keys_cache=miss")
    const sseText1 = await res1.text()
    expect(sseText1).toContain("data: [DONE]")

    const dataFrames = sseText1
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>)

    const assembled = dataFrames
      .map((f) => {
        const choices = f["choices"] as Array<{ readonly delta?: { readonly content?: string } }>
        return choices?.[0]?.delta?.content ?? ""
      })
      .join("")
    expect(assembled).toBe("Swarm OACI 0x0301 verified.")
    const finalFrame = dataFrames[dataFrames.length - 1]!
    expect((finalFrame["usage"] as Record<string, unknown>)["prompt_tokens"]).toBe(42)
    expect((finalFrame["usage"] as Record<string, unknown>)["completion_tokens"]).toBe(9)
    expect(pylon.getKeysFetchCount()).toBe(1)
    expect(pylon.getLastUnsealedPrompt()?.["_oaci_bind"]).toBeDefined()

    // Second request within 60s reuses cached verified /v1/oaci/keys (non-streaming JSON check)
    fakeNow += 30_000
    const res2 = await dispatcher.dispatch({
      candidate,
      zdrRequired: true,
      requestedMinTier: "tee-gpu",
      bodyText: JSON.stringify({
        model: "psionic-qwen4",
        stream: false,
        messages: [{ role: "user", content: "TOP_SECRET_ZDR_PROMPT_2" }]
      })
    })
    expect(res2.status).toBe(200)
    expect(res2.headers.get("x-oa-timing")).toContain("keys_cache=hit")
    expect(pylon.getKeysFetchCount()).toBe(1)
    const json2 = (await res2.json()) as { readonly choices: Array<{ readonly message: { readonly content: string } }> }
    expect(json2.choices[0]?.message.content).toBe("Swarm OACI 0x0301 verified.")

    // Advance past 60s TTL -> re-fetches /v1/oaci/keys
    fakeNow += 31_000
    const res3 = await dispatcher.dispatch({
      candidate,
      zdrRequired: true,
      requestedMinTier: "tee-gpu",
      bodyText: { model: "psionic-qwen4", stream: false, messages: [{ role: "user", content: "Turn 3" }] }
    })
    expect(res3.status).toBe(200)
    expect(res3.headers.get("x-oa-timing")).toContain("keys_cache=miss")
    expect(pylon.getKeysFetchCount()).toBe(2)
  })

  it("fails closed before sealing on missing attestation, model/LoRA mismatch, tier mismatch, or classical binding downgrade", async () => {
    const unquotedPylon = await startMockOaciPylon({ port: 19202, omitAttestation: true })
    const resUnquoted = await dispatchOaciSwarmCompletion({
      candidate: { id: "unquoted", url: unquotedPylon.baseUrl },
      zdrRequired: true,
      bodyText: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "DO_NOT_LEAK_PROMPT" }] })
    })
    expect(resUnquoted.status).toBe(502)
    expect(unquotedPylon.getChatPostCount()).toBe(0)
    const errText = await resUnquoted.text()
    expect(errText).not.toContain("DO_NOT_LEAK_PROMPT")

    const downgradedPylon = await startMockOaciPylon({ port: 19203, bindingSigAlg: OACI_SIG_P256_LEGACY })
    const resDowngrade = await dispatchOaciSwarmCompletion({
      candidate: { id: "downgraded", url: downgradedPylon.baseUrl },
      cryptoPolicy: { requirePqReceipt: true },
      bodyText: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "secret" }] })
    })
    expect(resDowngrade.status).toBe(502)
    expect(downgradedPylon.getChatPostCount()).toBe(0)

    const validPylon = await startMockOaciPylon({ port: 19204 })
    const resWrongModel = await dispatchOaciSwarmCompletion({
      candidate: { id: "wrong-model", url: validPylon.baseUrl, expectedModelMerkleRoot: "99".repeat(32) },
      bodyText: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "secret" }] })
    })
    expect(resWrongModel.status).toBe(502)
    expect(validPylon.getChatPostCount()).toBe(0)

    const resWrongLora = await dispatchOaciSwarmCompletion({
      candidate: { id: "wrong-lora", url: validPylon.baseUrl, expectedLoraSha256: "88".repeat(32) },
      bodyText: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "secret" }] })
    })
    expect(resWrongLora.status).toBe(502)
    expect(validPylon.getChatPostCount()).toBe(0)

    const resHigherTier = await dispatchOaciSwarmCompletion({
      candidate: { id: "tier-cloud", url: validPylon.baseUrl },
      requestedMinTier: "tee-cloud",
      bodyText: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "secret" }] })
    })
    expect(resHigherTier.status).toBe(502)
    expect(validPylon.getChatPostCount()).toBe(0)
  })

  it("aborts SSE stream fail-closed before [DONE] if terminal PQ blind_usage signature or frames_sha256 is tampered", async () => {
    const tamperedSigPylon = await startMockOaciPylon({ port: 19205, tamperReceiptSig: true })
    const resSig = await dispatchOaciSwarmCompletion({
      candidate: { id: "tampered-sig", url: tamperedSigPylon.baseUrl },
      cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true },
      bodyText: JSON.stringify({ model: "psionic-qwen4", stream: true, messages: [{ role: "user", content: "hello" }] })
    })
    expect(resSig.status).toBe(200)
    await expect(resSig.text()).rejects.toThrow()

    const tamperedFramesPylon = await startMockOaciPylon({ port: 19206, tamperFramesSha: true })
    const resFrames = await dispatchOaciSwarmCompletion({
      candidate: { id: "tampered-frames", url: tamperedFramesPylon.baseUrl },
      cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true },
      bodyText: JSON.stringify({ model: "psionic-qwen4", stream: false, messages: [{ role: "user", content: "hello" }] })
    })
    expect(resFrames.status).toBe(502)
  })

  it(
    "streams OpenAI SSE chunks via dispatchOaciSwarmCompletion across 4 live openagents-host PQ-Sphinx processes (ports 19205-19210)",
    async () => {
      const repoRoot = resolve(import.meta.dirname, "../../../../..")
      const scratchDir = "/tmp/oa-s1a-lane2"
      mkdirSync(scratchDir, { recursive: true })
      const hostBin = `${scratchDir}/openagents-host`
      const coaxBin = resolve(repoRoot, "vendor/coax/coax/bin/coax")
      const coaxSha = createHash("sha256").update(readFileSync(coaxBin)).digest("hex")
      const builtTool = resolve(repoRoot, `vendor/coax/coax/web/build/tools/host-${coaxSha}`)
      if (!existsSync(builtTool)) {
        const b = spawnSync(
          resolve(repoRoot, "vendor/coax/coax/web/tool.sh"),
          [resolve(repoRoot, "apps/daemon/host.coax")],
          {
            cwd: repoRoot,
            env: { ...process.env, COAX_JOBS_LOAD: "4", COAX_TOOL_BUILD_ONLY: "1" },
            timeout: 180_000,
            encoding: "utf8"
          }
        )
        if (b.status !== 0) throw new Error(`Failed building host: ${b.stderr}`)
      }
      copyFileSync(builtTool, hostBin)

      const derivePk = (seedHex: string): string => {
        const out = spawnSync(
          hostBin,
          ["p2p", "infer-blind", "--role", "derive-key", "--key-seed-hex", seedHex],
          { timeout: 10_000, encoding: "utf8" }
        )
        return (JSON.parse(out.stdout.trim()) as { readonly ppPkHex: string }).ppPkHex
      }

      const pylon = await startMockOaciPylon({
        port: 19207,
        bindingSigAlg: OACI_SIG_HYBRID_P256_MLDSA87,
        receiptSigAlg: OACI_SIG_HYBRID_P256_MLDSA87
      })

      const runDir = `${scratchDir}/web-swarm-${Date.now()}`
      mkdirSync(runDir, { recursive: true })
      cleanupDirs.push(runDir)

      const cliSeed = "a1".repeat(32)
      const r1Seed = "b2".repeat(32)
      const r2Seed = "c3".repeat(32)
      const exSeed = "d4".repeat(32)
      const cliPk = derivePk(cliSeed)
      const r1Pk = derivePk(r1Seed)
      const r2Pk = derivePk(r2Seed)
      const exPk = derivePk(exSeed)

      const r1Hop = "1001000000000001"
      const r2Hop = "2002000000000002"
      const exHop = "3003000000000003"
      const r1Sec = "e1".repeat(32)
      const r2Sec = "e2".repeat(32)
      const exSec = "e3".repeat(32)

      const routeFile = `${runDir}/route.json`
      const r1Audit = `${runDir}/r1-audit.json`
      const exAudit = `${runDir}/exit-audit.json`
      writeFileSync(
        routeFile,
        JSON.stringify({
          kind: "infer_blind_route",
          entryAddr: "127.0.0.1:19210",
          entryPeerPkHex: r1Pk,
          sessionSecretHex: "f4".repeat(32),
          forwardHops: [
            { hopIdHex: r1Hop, hopSecretHex: r1Sec, epoch: 301 },
            { hopIdHex: r2Hop, hopSecretHex: r2Sec, epoch: 302 },
            { hopIdHex: exHop, hopSecretHex: exSec, epoch: 303 }
          ],
          returnHops: [
            { hopIdHex: r2Hop, hopSecretHex: r2Sec, epoch: 401 },
            { hopIdHex: r1Hop, hopSecretHex: r1Sec, epoch: 402 }
          ]
        })
      )

      const spawnRole = (args: ReadonlyArray<string>) => {
        const p = spawn(hostBin, ["p2p", "infer-blind", ...args], { stdio: "ignore" })
        activeProcs.push(p)
      }

      spawnRole([
        "--role", "exit", "--listen-port", "19208", "--key-seed-hex", exSeed,
        "--hop-secret-hex", exSec, "--hop-id-hex", exHop, "--prev-peer-pk-hex", r2Pk,
        "--prev-hop-id-hex", r2Hop, "--upstream-port", "19207", "--audit-file", exAudit, "--timeout-s", "25"
      ])
      spawnRole([
        "--role", "relay", "--listen-port", "19209", "--key-seed-hex", r2Seed,
        "--hop-secret-hex", r2Sec, "--hop-id-hex", r2Hop, "--prev-peer-pk-hex", r1Pk,
        "--prev-hop-id-hex", r1Hop, "--next-peer-pk-hex", exPk, "--next-hop-id-hex", exHop,
        "--next-addr", "127.0.0.1:19208", "--timeout-s", "25"
      ])
      spawnRole([
        "--role", "relay", "--listen-port", "19210", "--key-seed-hex", r1Seed,
        "--hop-secret-hex", r1Sec, "--hop-id-hex", r1Hop, "--prev-peer-pk-hex", cliPk,
        "--next-peer-pk-hex", r2Pk, "--next-hop-id-hex", r2Hop,
        "--next-addr", "127.0.0.1:19209", "--audit-file", r1Audit, "--timeout-s", "25"
      ])
      spawnRole([
        "--role", "client", "--listen-port", "19205", "--http-port", "19206",
        "--key-seed-hex", cliSeed, "--route-file", routeFile, "--timeout-s", "25"
      ])

      const deadline = Date.now() + 6_000
      let ready = false
      while (Date.now() < deadline) {
        try {
          const hr = await fetch("http://127.0.0.1:19206/health")
          if (hr.ok && ((await hr.json()) as { readonly utpConnected?: boolean }).utpConnected) {
            ready = true
            break
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(ready).toBe(true)

      const res = await dispatchOaciSwarmCompletion({
        candidate: {
          id: "pylon-blind-swarm-1",
          url: pylon.baseUrl,
          blindRoute: {
            bridgeUrl: "http://127.0.0.1:19206/v1/oaci/blind-infer",
            paceIntervalMs: 40
          }
        },
        zdrRequired: true,
        requestedMinTier: "tee-gpu",
        cryptoPolicy: { requireOrthogonalPq: true, requirePqReceipt: true },
        bodyText: JSON.stringify({
          model: "psionic-qwen4",
          stream: true,
          messages: [{ role: "user", content: "Blind swarm dispatch check" }]
        })
      })

      expect(res.status).toBe(200)
      expect(res.headers.get("x-oa-timing")).toContain(
        "plane=3,backend=pylon-blind-swarm-1,suite=0x0301,tier=tee-gpu,keys_cache=miss,blind=1"
      )
      const sseText = await res.text()
      expect(sseText).toContain("data: [DONE]")
      const content = sseText
        .split("\n")
        .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
        .map((l) => {
          const obj = JSON.parse(l.slice(6)) as {
            readonly choices?: Array<{ readonly delta?: { readonly content?: string } }>
          }
          return obj.choices?.[0]?.delta?.content ?? ""
        })
        .join("")
      expect(content).toBe("Swarm OACI 0x0301 verified.")

      const exitReceipt = JSON.parse(readFileSync(exAudit, "utf8")) as {
        readonly surbDecoyCellsSent: number
        readonly surbReceiptCellsSent: number
        readonly requestsCompleted: number
        readonly observedUdpPeerPorts: ReadonlyArray<number>
      }
      expect(exitReceipt.requestsCompleted).toBe(1)
      expect(exitReceipt.surbDecoyCellsSent).toBeGreaterThanOrEqual(1)
      expect(exitReceipt.surbReceiptCellsSent).toBeGreaterThanOrEqual(4)
      expect(exitReceipt.observedUdpPeerPorts).toEqual([19209])
    },
    120_000
  )
})
