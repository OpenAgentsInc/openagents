import * as http from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import {
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  base64ToBytes,
  bytesToBase64,
  openOa3eHwPsk,
  p256GenerateKeyPair,
  padOaciChunk,
  sealOaciResponseChunk
} from "@openagentsinc/shared/e2ee-v3.ts"
import { createBrowserOa3eCryptoProvider } from "@openagentsinc/shared/e2ee-v3-browser.ts"
import { ed25519PublicFromSecret, ed25519Sign, ed25519Verify } from "@openagentsinc/shared/pqc-curve25519.ts"
import { Sha256, sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import {
  OaciBlindRefusalError,
  OaciClient,
  OaciPolicyError,
  OaciStreamVerificationError,
  assertOaciClientPolicy,
  buildOaciRefusalSigningTranscript,
  buildOaciRoutingAad,
  buildOaciUsageSigningTranscript,
  canonicalizeOaciJcs,
  isOaciAtLevelSufficient,
  requiresOaciHwPsk,
  sealOaciInferenceRequest,
  streamOaciBlindInference,
  type OaciAtLevel,
  type OaciBlindRefusalReceipt,
  type OaciBlindUsageReceipt,
  type OaciEncryptedUsagePayload,
  type OaciEndpointDescriptor,
  type OaciRoutingAad
} from "../src/providers/oaciClient.ts"

const MODEL_ROOT = "a".repeat(64)
const LORA_SHA = "b".repeat(64)
const SESSION_ID = "c".repeat(64)
const browserProvider = createBrowserOa3eCryptoProvider()

const makeMockEndpoint = (opts?: {
  readonly atLevel?: OaciAtLevel
  readonly suiteId?: typeof OA3E_SUITE_MLKEM768_XCHACHA20 | typeof OA3E_SUITE_MLKEM1024_XCHACHA20
  readonly withHwPsk?: boolean
  readonly loraSha256?: string | null
  readonly url?: string
}) => {
  const suiteId = opts?.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  const kemAlg =
    suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "x25519-ml-kem-1024" : "x25519-ml-kem-768"
  const kemKp = browserProvider.generateKemKeyPair(kemAlg)
  const hwKp = opts?.withHwPsk === false ? null : p256GenerateKeyPair()
  const edSeed = new Uint8Array(32).fill(0x5a)
  const edPub = ed25519PublicFromSecret(edSeed)

  const descriptor: OaciEndpointDescriptor = {
    url: opts?.url ?? "http://127.0.0.1/v1/oaci/infer",
    endpointId: "ep-oaci-test-1",
    verifiedAtLevel: opts?.atLevel ?? "measured-bare-metal",
    oa3eKemPublicKey: kemKp.publicKey,
    ...(hwKp ? { hwPskPublicKey: hwKp.publicKey } : {}),
    suiteId,
    modelMerkleRoot: MODEL_ROOT,
    loraSha256: opts?.loraSha256 === undefined ? LORA_SHA : opts.loraSha256
  }

  return { descriptor, kemKp, hwKp, edSeed, edPub }
}

interface MockServerBehavior {
  readonly chunks?: ReadonlyArray<string>
  readonly mutateChunkOrder?: boolean
  readonly dropChunkIndex?: number
  readonly dirtyPadByte?: boolean
  readonly tamperChunkTag?: boolean
  readonly tamperFramesSha256?: boolean
  readonly tamperSealedUsageSha256?: boolean
  readonly tamperLogitCommitSha256?: boolean
  readonly tamperReceiptUsageTokens?: boolean
  readonly omitTerminalUsage?: boolean
  readonly omitBlindUsage?: boolean
  readonly returnBlindRefusalHttp?: boolean
  readonly returnBlindRefusalInStream?: boolean
  readonly corruptReceiptSignature?: boolean
  readonly httpStatus?: number
  readonly httpErrorCode?: string
  readonly logitTop128Bytes?: Uint8Array
}

const buildMockOaciFetch = (
  endpoint: ReturnType<typeof makeMockEndpoint>,
  behavior: MockServerBehavior = {}
): {
  readonly fetchImpl: typeof globalThis.fetch
  readonly observedRequests: Array<{
    readonly routingAad: OaciRoutingAad
    readonly decryptedBody: Record<string, unknown>
  }>
} => {
  const observedRequests: Array<{
    readonly routingAad: OaciRoutingAad
    readonly decryptedBody: Record<string, unknown>
  }> = []

  const fetchImpl: typeof globalThis.fetch = async (_input, init) => {
    const reqJson = JSON.parse(String(init?.body ?? "{}")) as {
      readonly routing_aad: OaciRoutingAad
      readonly routing_aad_jcs: string
      readonly oa3e_envelope_b64: string
    }

    if (behavior.httpStatus && behavior.httpStatus >= 400) {
      return new Response(
        JSON.stringify({ error: behavior.httpErrorCode ?? "posture_insufficient" }),
        { status: behavior.httpStatus, headers: { "content-type": "application/json" } }
      )
    }

    const canonicalJcs = canonicalizeOaciJcs(reqJson.routing_aad)
    expect(canonicalJcs).toBe(reqJson.routing_aad_jcs)
    const aadBytes = utf8Encode(canonicalJcs)
    const routingAadSha256 = sha256Hex(aadBytes)

    // Unseal request using endpoint's real OA3E + HW-PSK keys
    const opened = openOa3eHwPsk(base64ToBytes(reqJson.oa3e_envelope_b64), {
      aad: aadBytes,
      recipientKeyPair: endpoint.kemKp,
      hwPskPublicKey: endpoint.hwKp?.publicKey,
      hwPskSecretKey: endpoint.hwKp?.secretKey,
      provider: browserProvider
    })
    const decryptedBody = JSON.parse(new TextDecoder().decode(opened.plaintext)) as Record<
      string,
      unknown
    >
    observedRequests.push({ routingAad: reqJson.routing_aad, decryptedBody })

    if (behavior.returnBlindRefusalHttp) {
      const refusal: OaciBlindRefusalReceipt = {
        request_id: reqJson.routing_aad.request_id,
        reason: "content_unsupported",
        routing_aad_sha256: routingAadSha256,
        issued_at_ms: Date.now()
      }
      const sig = ed25519Sign(endpoint.edSeed, buildOaciRefusalSigningTranscript(refusal))
      return new Response(
        JSON.stringify({
          type: "blind_refusal",
          blind_refusal: refusal,
          signature_b64: bytesToBase64(sig)
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
    }

    const sseLines: Array<string> = []
    if (behavior.returnBlindRefusalInStream) {
      const refusal: OaciBlindRefusalReceipt = {
        request_id: reqJson.routing_aad.request_id,
        reason: "content_unsupported",
        routing_aad_sha256: routingAadSha256,
        issued_at_ms: Date.now()
      }
      const sig = ed25519Sign(endpoint.edSeed, buildOaciRefusalSigningTranscript(refusal))
      sseLines.push(
        `data: ${JSON.stringify({
          type: "blind_refusal",
          refusal,
          signature_b64: bytesToBase64(sig)
        })}\n\n`
      )
      return new Response(sseLines.join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    const chunkTexts = behavior.chunks ?? ["Hello ", "confidential ", "OACI v1!"]
    const padBucket = reqJson.routing_aad.pad_bucket_bytes
    const framesHasher = new Sha256()
    const chunkEvents: Array<{ readonly k: number; readonly frameB64: string }> = []

    for (let k = 0; k < chunkTexts.length; k++) {
      const padded = padOaciChunk(utf8Encode(chunkTexts[k]!), padBucket)
      if (behavior.dirtyPadByte && k === 1) {
        padded[padded.length - 1] = 0x42
      }
      const sealedChunk = sealOaciResponseChunk({
        kResp32: opened.subkeys.kResp,
        nRespPrefix16: opened.subkeys.nRespPrefix,
        requestId: reqJson.routing_aad.request_id,
        chunkIndex: k,
        isFinal: false,
        paddedPlaintext: padded
      })
      const wireFrame = new Uint8Array(sealedChunk.frame)
      if (behavior.tamperChunkTag && k === 1) {
        wireFrame[wireFrame.length - 1] = wireFrame[wireFrame.length - 1]! ^ 0x01
      }
      framesHasher.update(wireFrame)
      chunkEvents.push({ k, frameB64: bytesToBase64(wireFrame) })
    }

    const emittedChunks = behavior.mutateChunkOrder
      ? [chunkEvents[1]!, chunkEvents[0]!, ...chunkEvents.slice(2)]
      : chunkEvents.filter((_, idx) => idx !== behavior.dropChunkIndex)

    for (const c of emittedChunks) {
      sseLines.push(
        `data: ${JSON.stringify({ type: "chunk", k: c.k, is_final: false, frame_b64: c.frameB64 })}\n\n`
      )
    }

    const logitBytes =
      behavior.logitTop128Bytes ??
      (reqJson.routing_aad.logit_audit_positions.length > 0
        ? new Uint8Array([0x01, 0x02, 0x3c, 0x00, 0x05, 0x06, 0x3b, 0x80])
        : null)
    const logitCommitSha256 = logitBytes ? sha256Hex(logitBytes) : null

    const encUsagePayload: OaciEncryptedUsagePayload = {
      finish_reason: "stop",
      stop_string: null,
      prompt_tokens: 42,
      completion_tokens: 17,
      reasoning_tokens: 5,
      cached_tokens: 8,
      logit_commit_payload: logitBytes ? bytesToBase64(logitBytes) : null
    }
    const usagePadded = padOaciChunk(utf8Encode(JSON.stringify(encUsagePayload)), padBucket)
    const usageSealed = sealOaciResponseChunk({
      kResp32: opened.subkeys.kResp,
      nRespPrefix16: opened.subkeys.nRespPrefix,
      requestId: reqJson.routing_aad.request_id,
      chunkIndex: chunkTexts.length,
      isFinal: true,
      paddedPlaintext: usagePadded
    })
    const sealedUsageSha256 = sha256Hex(usageSealed.frame)

    if (!behavior.omitTerminalUsage) {
      sseLines.push(
        `data: ${JSON.stringify({
          type: "encrypted_usage",
          k: chunkTexts.length,
          is_final: true,
          frame_b64: bytesToBase64(usageSealed.frame)
        })}\n\n`
      )
    }

    const receipt: OaciBlindUsageReceipt = {
      request_id: reqJson.routing_aad.request_id,
      routing_aad_sha256: routingAadSha256,
      at_level: endpoint.descriptor.verifiedAtLevel,
      model_merkle_root: endpoint.descriptor.modelMerkleRoot,
      lora_sha256: endpoint.descriptor.loraSha256,
      prompt_tokens: behavior.tamperReceiptUsageTokens ? 999 : 42,
      completion_tokens: 17,
      cached_tokens: 8,
      finish_reason: "stop",
      chunk_count: chunkTexts.length,
      frames_sha256: behavior.tamperFramesSha256 ? "0".repeat(64) : framesHasher.digestHex(),
      sealed_usage_sha256: behavior.tamperSealedUsageSha256 ? "f".repeat(64) : sealedUsageSha256,
      logit_commit_sha256: behavior.tamperLogitCommitSha256 ? "e".repeat(64) : logitCommitSha256,
      issued_at_ms: Date.now()
    }
    const sig = ed25519Sign(endpoint.edSeed, buildOaciUsageSigningTranscript(receipt))
    if (behavior.corruptReceiptSignature) sig[0] = sig[0]! ^ 0xff

    if (!behavior.omitBlindUsage) {
      sseLines.push(
        `data: ${JSON.stringify({
          type: "blind_usage",
          receipt,
          signature_b64: bytesToBase64(sig)
        })}\n\n`
      )
    }

    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Stream chunk-by-chunk to exercise incremental SSE framing
        for (const line of sseLines) {
          controller.enqueue(encoder.encode(line))
        }
        controller.close()
      }
    })
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" }
    })
  }

  return { fetchImpl, observedRequests }
}

let activeServer: http.Server | null = null
afterEach(async () => {
  if (activeServer) {
    await new Promise<void>((resolve) => activeServer!.close(() => resolve()))
    activeServer = null
  }
})

describe("OACI v1 Client-Side Blind Inference Transport (RFC-002)", () => {
  it("builds deterministic RFC 8785 JCS RoutingAAD and validates all 16 schema fields", () => {
    const built = buildOaciRoutingAad({
      requestId: "0194f000-0000-7000-8000-000000000042",
      sessionId: SESSION_ID,
      minTier: "measured-bare-metal",
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      maxTokens: 2048,
      promptTokenBound: 32768,
      traits: { tools: true, vision: false, reasoning: true },
      cachePolicy: "memory_only",
      isolation: "single_tenant_batch",
      padBucketBytes: 1024,
      logitAuditPositions: [127, 0, 31],
      zdrRequired: true,
      issuedAtMs: 1796750000000,
      expiresAtMs: 1796750300000
    })

    // Positions normalized ascending; keys sorted lexicographically by JCS
    expect(built.routingAad.logit_audit_positions).toEqual([0, 31, 127])
    expect(built.canonicalJcs).toBe(
      `{"cache_policy":"memory_only","expires_at_ms":1796750300000,"isolation":"single_tenant_batch","issued_at_ms":1796750000000,"logit_audit_positions":[0,31,127],"lora_sha256":"${LORA_SHA}","max_tokens":2048,"min_tier":"measured-bare-metal","model_merkle_root":"${MODEL_ROOT}","pad_bucket_bytes":1024,"prompt_token_bound":32768,"request_id":"0194f000-0000-7000-8000-000000000042","session_id":"${SESSION_ID}","traits":{"reasoning":true,"tools":true,"vision":false},"v":"openagents.oaci.v1","zdr_required":true}`
    )
    expect(built.routingAadSha256).toBe(sha256Hex(built.aadBytes))

    // Reject invalid bucket, duplicate audit position, expired window
    expect(() =>
      buildOaciRoutingAad({
        minTier: "open",
        modelMerkleRoot: MODEL_ROOT,
        maxTokens: 128,
        promptTokenBound: 256,
        padBucketBytes: 512
      })
    ).toThrow(OaciPolicyError)
    expect(() =>
      buildOaciRoutingAad({
        minTier: "open",
        modelMerkleRoot: MODEL_ROOT,
        maxTokens: 128,
        promptTokenBound: 256,
        logitAuditPositions: [5, 5]
      })
    ).toThrow(OaciPolicyError)
    expect(() =>
      buildOaciRoutingAad({
        minTier: "open",
        modelMerkleRoot: MODEL_ROOT,
        maxTokens: 128,
        promptTokenBound: 256,
        issuedAtMs: 1000,
        expiresAtMs: 1000
      })
    ).toThrow(OaciPolicyError)
  })

  it("enforces fail-closed pre-seal policy: tier floor, mandatory Tier >= 2 HW-PSK, CNSA 0x0202, split stages, and replay guard", () => {
    expect(isOaciAtLevelSufficient("tee-gpu", "measured-bare-metal")).toBe(true)
    expect(isOaciAtLevelSufficient("hardened-os", "measured-bare-metal")).toBe(false)
    expect(requiresOaciHwPsk("open")).toBe(false)
    expect(requiresOaciHwPsk("hardened-os")).toBe(true)
    expect(requiresOaciHwPsk("measured-bare-metal")).toBe(true)
    expect(requiresOaciHwPsk("tee-cloud")).toBe(true)

    const { routingAad } = buildOaciRoutingAad({
      minTier: "measured-bare-metal",
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      maxTokens: 256,
      promptTokenBound: 1024
    })

    // 1. Tier downgrade refused
    const lowTier = makeMockEndpoint({ atLevel: "hardened-os" })
    expect(() => assertOaciClientPolicy({ endpoint: lowTier.descriptor, routingAad })).toThrow(
      expect.objectContaining({ code: "REFUSE_TIER_MISMATCH" })
    )

    // 2. Missing hwPskPk on Tier >= 2 refused
    const missingHwPsk = makeMockEndpoint({ atLevel: "hardened-os", withHwPsk: false })
    const t2Aad = buildOaciRoutingAad({
      minTier: "hardened-os",
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      maxTokens: 256,
      promptTokenBound: 1024
    }).routingAad
    expect(() =>
      assertOaciClientPolicy({ endpoint: missingHwPsk.descriptor, routingAad: t2Aad })
    ).toThrow(expect.objectContaining({ code: "REFUSE_MISSING_HW_PSK" }))

    // 3. Invalid off-curve hwPskPk refused
    const validEp = makeMockEndpoint({ atLevel: "measured-bare-metal" })
    const badHwPk = new Uint8Array(validEp.descriptor.hwPskPublicKey!)
    badHwPk[64] = badHwPk[64]! ^ 1
    expect(() =>
      assertOaciClientPolicy({
        endpoint: { ...validEp.descriptor, hwPskPublicKey: badHwPk },
        routingAad
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_INVALID_HW_PSK" }))

    // 4. CNSA mode refuses suite < 0x0202
    expect(() =>
      assertOaciClientPolicy({
        endpoint: validEp.descriptor,
        routingAad,
        requireCnsa: true
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_SUITE_DOWNGRADE" }))

    // 5. Split-stage downgrade refused
    expect(() =>
      assertOaciClientPolicy({
        endpoint: {
          ...validEp.descriptor,
          splitStages: [
            { endpointId: "stage-0", verifiedAtLevel: "tee-gpu" },
            { endpointId: "stage-1", verifiedAtLevel: "hardened-os" }
          ]
        },
        routingAad
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_SPLIT_STAGE_DOWNGRADE" }))

    // 6. Model or LoRA mismatch refused
    expect(() =>
      assertOaciClientPolicy({
        endpoint: { ...validEp.descriptor, modelMerkleRoot: "d".repeat(64) },
        routingAad
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_MODEL_MISMATCH" }))
    expect(() =>
      assertOaciClientPolicy({
        endpoint: { ...validEp.descriptor, loraSha256: null },
        routingAad
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_LORA_MISMATCH" }))

    // 7. Replay of request_id refused
    expect(() =>
      assertOaciClientPolicy({
        endpoint: validEp.descriptor,
        routingAad,
        seenRequestIds: new Set([routingAad.request_id])
      })
    ).toThrow(expect.objectContaining({ code: "REFUSE_REPLAY_DETECTED" }))
  })

  it("streams blind inference end-to-end with HW-PSK (0x0201 & CNSA 0x0202), _oaci_bind, bucket unpadding, logit_commit & signed blind_usage", async () => {
    for (const suiteId of [
      OA3E_SUITE_MLKEM768_XCHACHA20,
      OA3E_SUITE_MLKEM1024_XCHACHA20
    ] as const) {
      const endpoint = makeMockEndpoint({
        atLevel: suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "tee-gpu" : "measured-bare-metal",
        suiteId
      })
      const mock = buildMockOaciFetch(endpoint, {
        chunks: ["The ", "secret ", "answer ", "is 42."],
        logitTop128Bytes: new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80])
      })

      const client = new OaciClient({
        defaultRequireCnsa: suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20,
        fetchImpl: mock.fetchImpl,
        verifyReceiptSignature: ({ transcript, signature }) =>
          signature !== null && ed25519Verify(signature, transcript, endpoint.edPub)
      })

      const streamed: Array<string> = []
      const res = await client.infer({
        endpoint: endpoint.descriptor,
        routingAadInput: {
          minTier: "measured-bare-metal",
          modelMerkleRoot: MODEL_ROOT,
          loraSha256: LORA_SHA,
          maxTokens: 512,
          promptTokenBound: 4096,
          traits: { tools: true, reasoning: true },
          padBucketBytes: 1024,
          logitAuditPositions: [0, 3]
        },
        promptBody: {
          messages: [{ role: "user", content: "Top secret prompt never visible to relays" }]
        },
        onChunk: (chunk) => {
          streamed.push(chunk.text)
        }
      })

      expect(res.usedHwPsk).toBe(true)
      expect(res.text).toBe("The secret answer is 42.")
      expect(streamed).toEqual(["The ", "secret ", "answer ", "is 42."])
      expect(res.blindUsage.chunk_count).toBe(4)
      expect(res.blindUsage.prompt_tokens).toBe(42)
      expect(res.blindUsage.completion_tokens).toBe(17)
      expect(res.logitCommitBytes).toEqual(
        new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80])
      )
      expect(res.receiptSignatureVerified).toBe(true)
      expect(client.hasSeenRequestId(res.requestId)).toBe(true)

      // Provider decrypted _oaci_bind matching RoutingAAD
      expect(mock.observedRequests).toHaveLength(1)
      expect(mock.observedRequests[0]!.decryptedBody["_oaci_bind"]).toEqual({
        request_id: res.requestId,
        model_merkle_root: MODEL_ROOT,
        lora_sha256: LORA_SHA,
        max_tokens: 512,
        cache_policy: "memory_only"
      })

      // Replaying the same request_id through the same client is rejected before sealing
      await expect(
        client.infer({
          endpoint: endpoint.descriptor,
          routingAadInput: {
            requestId: res.requestId,
            minTier: "measured-bare-metal",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 512,
            promptTokenBound: 4096
          },
          promptBody: { messages: [] }
        })
      ).rejects.toThrow(expect.objectContaining({ code: "REFUSE_REPLAY_DETECTED" }))
    }
  })

  it("supports Tier 1 (open) without HW-PSK and works over a real local HTTP SSE server", async () => {
    const endpoint = makeMockEndpoint({ atLevel: "open", withHwPsk: false })
    const mock = buildMockOaciFetch(endpoint, { chunks: ["tier1-", "live-http"] })

    activeServer = http.createServer(async (req, res) => {
      const bodyChunks: Array<Buffer> = []
      for await (const c of req) bodyChunks.push(Buffer.from(c))
      const rawBody = Buffer.concat(bodyChunks).toString("utf8")
      const mockRes = await mock.fetchImpl(req.url ?? "/v1/oaci/infer", {
        method: "POST",
        body: rawBody
      })
      res.writeHead(mockRes.status, {
        "content-type": mockRes.headers.get("content-type") ?? "text/event-stream"
      })
      const text = await mockRes.text()
      res.end(text)
    })
    await new Promise<void>((resolve) => activeServer!.listen(0, "127.0.0.1", resolve))
    const addr = activeServer.address() as { port: number }
    const liveUrl = `http://127.0.0.1:${addr.port}/v1/oaci/infer`

    const res = await streamOaciBlindInference({
      endpoint: { ...endpoint.descriptor, url: liveUrl },
      routingAadInput: {
        minTier: "open",
        modelMerkleRoot: MODEL_ROOT,
        loraSha256: LORA_SHA,
        maxTokens: 128,
        promptTokenBound: 1024
      },
      promptBody: { messages: [{ role: "user", content: "hi" }] }
    })

    expect(res.usedHwPsk).toBe(false)
    expect(res.text).toBe("tier1-live-http")
    expect(res.blindUsage.at_level).toBe("open")
  })

  it("surfaces typed OaciBlindRefusalError on opaque content_unsupported (HTTP 400 and in-stream)", async () => {
    const endpoint = makeMockEndpoint()

    for (const mode of ["http", "stream"] as const) {
      const mock = buildMockOaciFetch(
        endpoint,
        mode === "http" ? { returnBlindRefusalHttp: true } : { returnBlindRefusalInStream: true }
      )
      await expect(
        streamOaciBlindInference({
          endpoint: endpoint.descriptor,
          routingAadInput: {
            minTier: "measured-bare-metal",
            modelMerkleRoot: MODEL_ROOT,
            loraSha256: LORA_SHA,
            maxTokens: 128,
            promptTokenBound: 1024
          },
          promptBody: { messages: [{ role: "user", content: "bad tools" }] },
          fetchImpl: mock.fetchImpl,
          verifyRefusalSignature: ({ transcript, signature }) =>
            signature !== null && ed25519Verify(signature, transcript, endpoint.edPub)
        })
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(OaciBlindRefusalError)
        const refErr = err as OaciBlindRefusalError
        expect(refErr.code).toBe("content_unsupported")
        expect(refErr.status).toBe(400)
        expect(refErr.signatureVerified).toBe(true)
        return true
      })
    }
  })

  it("rejects every stream tamper, reorder, drop, dirty padding, digest mismatch, and bad signature fail-closed", async () => {
    const endpoint = makeMockEndpoint()
    const baseInput = {
      minTier: "measured-bare-metal" as const,
      modelMerkleRoot: MODEL_ROOT,
      loraSha256: LORA_SHA,
      maxTokens: 256,
      promptTokenBound: 1024,
      logitAuditPositions: [0]
    }

    const cases: ReadonlyArray<readonly [string, MockServerBehavior, string]> = [
      ["reordered chunks", { mutateChunkOrder: true }, "CHUNK_SEQUENCE_MISMATCH"],
      ["dropped chunk", { dropChunkIndex: 1 }, "CHUNK_SEQUENCE_MISMATCH"],
      ["tampered AEAD tag", { tamperChunkTag: true }, "CHUNK_DECRYPT_FAILED"],
      ["non-zero padding byte", { dirtyPadByte: true }, "CHUNK_UNPAD_FAILED"],
      ["missing terminal usage", { omitTerminalUsage: true }, "MISSING_TERMINAL_USAGE"],
      ["missing blind_usage receipt", { omitBlindUsage: true }, "MISSING_BLIND_USAGE_RECEIPT"],
      ["tampered frames_sha256", { tamperFramesSha256: true }, "FRAMES_SHA256_MISMATCH"],
      ["tampered sealed_usage_sha256", { tamperSealedUsageSha256: true }, "SEALED_USAGE_SHA256_MISMATCH"],
      ["tampered logit_commit_sha256", { tamperLogitCommitSha256: true }, "LOGIT_COMMIT_MISMATCH"],
      ["receipt usage token mismatch", { tamperReceiptUsageTokens: true }, "USAGE_CONSISTENCY_MISMATCH"],
      ["corrupted receipt signature", { corruptReceiptSignature: true }, "RECEIPT_SIGNATURE_INVALID"],
      ["HTTP 503 posture_insufficient", { httpStatus: 503, httpErrorCode: "posture_insufficient" }, "HTTP_ERROR"]
    ]

    for (const [_label, behavior, expectedCode] of cases) {
      const mock = buildMockOaciFetch(endpoint, behavior)
      await expect(
        streamOaciBlindInference({
          endpoint: endpoint.descriptor,
          routingAadInput: baseInput,
          promptBody: { messages: [{ role: "user", content: "test" }] },
          fetchImpl: mock.fetchImpl,
          verifyReceiptSignature: ({ transcript, signature }) =>
            signature !== null && ed25519Verify(signature, transcript, endpoint.edPub)
        })
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(OaciStreamVerificationError)
        expect((err as OaciStreamVerificationError).code).toBe(expectedCode)
        return true
      })
    }

    // Also verify sealOaciInferenceRequest zeroizes kReq immediately
    const sealed = sealOaciInferenceRequest({
      endpoint: endpoint.descriptor,
      routingAadInput: baseInput,
      promptBody: { messages: [] }
    })
    expect(sealed.subkeys.kReq.every((b) => b === 0)).toBe(true)
    sealed.dispose()
    expect(sealed.subkeys.kResp.every((b) => b === 0)).toBe(true)
  })
})
