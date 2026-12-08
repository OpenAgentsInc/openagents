// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 TestClock unit tests for #14539)
import crypto from "node:crypto"
import { Duration, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { RemoteHostTailnetRpcClient } from "../src/q/remoteExecutionWorld.ts"
import {
  deriveTunnelRekeyKeys,
  HTUN_MSG_CLAIM_OK,
  HTUN_MSG_CLAIM_REQ,
  HTUN_MSG_DATA,
  openTunnelWireFrame,
  sealTunnelWireFrame
} from "../src/q/remoteTunnelHelpers.ts"
import { connectRemoteTunnelInviteEffect } from "../src/q/remoteTunnelTransport.ts"
import { runStreamingCommandEffect } from "../src/q/tbench/tbenchRuntime.ts"
import { qualifyLocalModelEffect } from "../src/sidecars/modelQualification.ts"

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex")

class MockTunnelWebSocket extends EventTarget {
  binaryType = "arraybuffer"
  readyState: number = WebSocket.CONNECTING
  readonly sentFrames: Array<Buffer> = []
  closed = false
  onSend?: (frame: Buffer) => void

  open(): void {
    this.readyState = WebSocket.OPEN
    this.dispatchEvent(new Event("open"))
  }

  emitFrame(buf: Buffer): void {
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    this.dispatchEvent(new MessageEvent("message", { data: ab }))
  }

  send(data: Buffer | Uint8Array | ArrayBuffer): void {
    const buf =
      data instanceof Buffer
        ? Buffer.from(data)
        : data instanceof Uint8Array
          ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
          : Buffer.from(data)
    this.sentFrames.push(buf)
    this.onSend?.(buf)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.readyState = WebSocket.CLOSED
    this.dispatchEvent(new Event("close"))
  }
}

const makeTestInviteAndHost = (opts?: { readonly expMs?: number }) => {
  const hostPair = crypto.generateKeyPairSync("x25519")
  const hostPk = hostPair.publicKey.export({ format: "der", type: "spki" }).subarray(12)
  const sessionId = crypto.randomBytes(16).toString("hex")
  const claimSecret = crypto.randomBytes(32)
  const inviteObj = {
    v: 1,
    r: "http://127.0.0.1:49999",
    s: sessionId,
    h: hostPk.toString("hex"),
    k: claimSecret.toString("hex"),
    exp: opts?.expMs ?? 1_000_000_000
  }
  const oat1Invite = `oat1_${Buffer.from(JSON.stringify(inviteObj), "utf8").toString("base64url")}`

  const completePhase1OnHost = (claimFrame: Buffer) => {
    expect(claimFrame[0]).toBe(HTUN_MSG_CLAIM_REQ)
    const clientDevicePk = claimFrame.subarray(1, 33)
    const clientEphPk = claimFrame.subarray(33, 65)
    const clientEphPub = crypto.createPublicKey({
      key: Buffer.concat([X25519_SPKI_PREFIX, clientEphPk]),
      format: "der",
      type: "spki"
    })
    const sharedSecret = crypto.diffieHellman({
      privateKey: hostPair.privateKey,
      publicKey: clientEphPub
    })
    const sidBytes = Buffer.from(sessionId, "ascii")
    const info = Buffer.concat([
      Buffer.from("oa-infer-tunnel-v1:keys:", "ascii"),
      sidBytes,
      hostPk,
      clientDevicePk,
      clientEphPk
    ])
    const okm = Buffer.from(crypto.hkdfSync("sha256", sharedSecret, claimSecret, info, 64))
    const c2hKey = Buffer.from(okm.subarray(0, 32))
    const h2cKey = Buffer.from(okm.subarray(32, 64))
    const confirm = crypto
      .createHmac("sha256", h2cKey)
      .update(
        Buffer.concat([
          Buffer.from("oa-infer-tunnel-v1:confirm:", "ascii"),
          sidBytes,
          hostPk,
          clientDevicePk
        ])
      )
      .digest()
    const claimOk = Buffer.concat([Buffer.from([HTUN_MSG_CLAIM_OK]), confirm])
    return { c2hKey, h2cKey, claimOk, sessionId }
  }

  return { oat1Invite, completePhase1OnHost, sessionId }
}

describe("Wave 3 P0.2 (#14539): Fiber-native Effect & TestClock determinism", () => {
  it("RemoteTunnelTransport: handshake connect & claim timeouts fire deterministically under TestClock and close socket", async () => {
    const { oat1Invite } = makeTestInviteAndHost({ expMs: 100_000 })

    // Case 1: WebSocket never opens -> times out at handshakeTimeoutMs
    const mockWs1 = new MockTunnelWebSocket()
    const program1 = Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const fiber = yield* Effect.forkChild(
        connectRemoteTunnelInviteEffect(oat1Invite, {
          allowLoopbackRelay: true,
          requirePqc: false,
          handshakeTimeoutMs: 1_500,
          webSocketFactory: () => mockWs1 as unknown as WebSocket
        })
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(1_500))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(mockWs1.closed).toBe(true)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(program1)

    // Case 2: WebSocket opens, sends CLAIM_REQ, host never replies -> times out & closes socket
    const mockWs2 = new MockTunnelWebSocket()
    const program2 = Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const fiber = yield* Effect.forkChild(
        connectRemoteTunnelInviteEffect(oat1Invite, {
          allowLoopbackRelay: true,
          requirePqc: false,
          handshakeTimeoutMs: 2_000,
          webSocketFactory: () => mockWs2 as unknown as WebSocket
        })
      )
      yield* Effect.yieldNow
      mockWs2.open()
      yield* Effect.yieldNow
      expect(mockWs2.sentFrames.length).toBe(1)
      yield* TestClock.adjust(Duration.millis(2_000))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(mockWs2.closed).toBe(true)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(program2)
  })

  it("RemoteTunnelTransport: TestClock drives keepalive PING, time-based REKEY, P2P timeout, fetch interruption CANCEL_STREAM, and Scope cleanup", async () => {
    const { oat1Invite, completePhase1OnHost, sessionId } = makeTestInviteAndHost({
      expMs: 10_000_000
    })
    const mockWs = new MockTunnelWebSocket()
    let hostC2hKey: Buffer | null = null
    let hostH2cKey: Buffer | null = null
    let hostTxSeq = 0n
    const decryptedFrames: Array<{ readonly streamId: number; readonly frameType: number; readonly payload: Buffer }> = []

    mockWs.onSend = (frame) => {
      if (!hostC2hKey && frame[0] === HTUN_MSG_CLAIM_REQ) {
        const res = completePhase1OnHost(frame)
        hostC2hKey = res.c2hKey
        hostH2cKey = res.h2cKey
        mockWs.emitFrame(res.claimOk)
        // Immediately emit initial HOST_TELEMETRY (0x08) frame so handshake doesn't wait 3s
        hostTxSeq += 1n
        const telWire = sealTunnelWireFrame(
          hostH2cKey,
          0,
          hostTxSeq,
          0,
          0x08,
          0,
          Buffer.from(JSON.stringify({ modelId: "qwen4-test" }), "utf8")
        )
        mockWs.emitFrame(telWire)
        return
      }
      if (hostC2hKey && hostH2cKey && frame[0] === HTUN_MSG_DATA) {
        const seq = frame.readBigUInt64BE(1)
        const inner = openTunnelWireFrame(hostC2hKey, 0, seq, frame)
        const streamId = inner.readUInt32BE(0)
        const frameType = inner[4]!
        const payload = Buffer.from(inner.subarray(10))
        decryptedFrames.push({ streamId, frameType, payload })
        // If client sent REKEY (0x0c), reply with REKEY_ACK (0x0d) asynchronously (like real WS)
        if (frameType === 0x0c && payload.byteLength === 4) {
          const reqEpoch = payload.readUInt32BE(0)
          const next = deriveTunnelRekeyKeys(hostC2hKey, hostH2cKey, sessionId, reqEpoch)
          hostTxSeq += 1n
          const ackWire = sealTunnelWireFrame(hostH2cKey, 0, hostTxSeq, 0, 0x0d, 0, payload)
          hostC2hKey = next.c2hKey
          hostH2cKey = next.h2cKey
          queueMicrotask(() => mockWs.emitFrame(ackWire))
        }
      }
    }

    const program = Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const connectFiber = yield* Effect.forkChild(
        connectRemoteTunnelInviteEffect(oat1Invite, {
          allowLoopbackRelay: true,
          requirePqc: false,
          keepaliveMs: 5_000,
          rekeyMaxMs: 10_000,
          webSocketFactory: () => mockWs as unknown as WebSocket
        })
      )
      yield* Effect.yieldNow
      mockWs.open()
      const transport = yield* Fiber.join(connectFiber)
      expect(transport.isOpen()).toBe(true)

      // 1. Keepalive PING fires at 5_000ms under TestClock
      yield* TestClock.adjust(Duration.millis(5_000))
      expect(decryptedFrames.some((f) => f.frameType === 0x06)).toBe(true)

      // 2. Time-based REKEY fires at 10_000ms and completes epoch 0 -> 1
      yield* TestClock.adjust(Duration.millis(5_000))
      yield* Effect.yieldNow
      expect(decryptedFrames.some((f) => f.frameType === 0x0c)).toBe(true)
      expect(transport.getRekeyEpoch()).toBe(1)
      expect(transport.getTransportStats().rekeyCount).toBe(1)

      // 3. Interrupting an in-flight fetchEffect emits CANCEL_STREAM (0x05)
      const reqFiber = yield* Effect.forkChild(
        transport.fetchEffect(`${transport.virtualOrigin}/v1/chat/completions`, {
          method: "POST",
          body: JSON.stringify({ prompt: "hello" })
        })
      )
      yield* Effect.yieldNow
      expect(decryptedFrames.some((f) => f.frameType === 0x01)).toBe(true)
      yield* Fiber.interrupt(reqFiber)
      expect(decryptedFrames.some((f) => f.frameType === 0x05)).toBe(true)

      // 4. P2P direct-UDP answer timeout falls back cleanly to relay under TestClock
      const p2pFiber = yield* Effect.forkChild(
        transport.attemptP2pDirectUdpUpgradeEffect({ timeoutMs: 400 })
      )
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(400))
      const p2pRes = yield* Fiber.join(p2pFiber)
      expect(p2pRes).toEqual({
        upgraded: false,
        status: "relay",
        reason: "p2p_answer_timeout"
      })

      // 5. Closing transport interrupts all background fibers: advancing TestClock emits 0 frames
      yield* transport.closeEffect()
      const countAtClose = decryptedFrames.length
      yield* TestClock.adjust(Duration.millis(60_000))
      expect(decryptedFrames.length).toBe(countAtClose)
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
  })

  it("RemoteHostTailnetRpcClient: execStreamingEffect honors TestClock reconnect backoff, poll interval, and deadline timeout", async () => {
    let pollAttempts = 0
    const killedHandles: Array<string> = []
    const client = new RemoteHostTailnetRpcClient({
      hostIp: "127.0.0.1",
      port: 1, // unreachable direct TCP so hubFallback handles RPCs deterministically
      rootCwd: "/workspace",
      allowLoopbackForTest: true,
      connectTimeoutMs: 50,
      hubFallback: {
        invokeWorkspaceTool: async (payload) => {
          const op = payload["op"]
          if (op === "ExecStart") {
            return { ok: true, handle: "exec_test_1", cwd: "/workspace" }
          }
          if (op === "ExecKill") {
            killedHandles.push(String(payload["handle"] ?? ""))
            return { ok: true, killed: true }
          }
          if (op === "ExecPoll") {
            pollAttempts += 1
            if (pollAttempts <= 2) {
              throw new Error("transient_tailscale_drop")
            }
            if (pollAttempts === 3) {
              return {
                ok: true,
                handle: "exec_test_1",
                status: "running",
                running: true,
                exitCode: null,
                stdout: "chunk-1\n",
                stderr: "",
                cursor: 8,
                stderrCursor: 0,
                hasMore: false,
                errHasMore: false,
                eof: false,
                reset: false
              }
            }
            return {
              ok: true,
              handle: "exec_test_1",
              status: "completed",
              running: false,
              exitCode: 0,
              stdout: "chunk-2\n",
              stderr: "",
              cursor: 16,
              stderrCursor: 0,
              hasMore: false,
              errHasMore: false,
              eof: true,
              reset: false
            }
          }
          return { ok: false, code: "unknown_op", error: "unknown" }
        }
      }
    })

    const program = Effect.gen(function* () {
      yield* TestClock.setTime(10_000)
      const fiber = yield* Effect.forkChild(
        client.execStreamingEffect("echo ok", { pollIntervalMs: 50, timeoutMs: 10_000 })
      )
      // Let ExecStart + 1st failed ExecPoll run, then advance 80ms reconnect backoff
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(80))
      // 2nd failed ExecPoll -> advance 160ms reconnect backoff
      yield* TestClock.adjust(Duration.millis(160))
      // 3rd poll returns chunk-1 (hasMore=false, eof=false) -> advance 50ms poll interval
      yield* TestClock.adjust(Duration.millis(50))
      // 4th poll returns chunk-2 + eof=true
      const res = yield* Fiber.join(fiber)
      expect(res.reconnectCount).toBe(2)
      expect(res.stdout).toBe("chunk-1\nchunk-2\n")
      expect(res.exitCode).toBe(0)
      expect(res.timedOut).toBe(false)
      expect(res.durationMs).toBe(290)
      expect(killedHandles).toEqual([])
    }).pipe(Effect.provide(TestClock.layer()))

    await Effect.runPromise(program)
    client.close()
  })

  it("qualifyLocalModelEffect: TestClock triggers deadline abort AND Fiber.interrupt cancels in-flight probes immediately", async () => {
    // Case 1: TestClock advances past qualification budget -> aborts hanging fetch and marks timeout
    let abortedSignals = 0
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          abortedSignals += 1
          reject(new Error("aborted"))
          return
        }
        sig?.addEventListener(
          "abort",
          () => {
            abortedSignals += 1
            reject(new Error("probe_aborted"))
          },
          { once: true }
        )
      })

    const timeoutProgram = Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const fiber = yield* Effect.forkChild(
        qualifyLocalModelEffect({
          weightsSha256: "a".repeat(64),
          baseUrl: "http://127.0.0.1:19999/v1",
          timeoutMs: 600,
          visionReady: false,
          fetchFn: hangingFetch
        })
      )
      yield* Effect.yieldNow
      // Advance past /props (600ms) and remaining budget
      yield* TestClock.adjust(Duration.millis(600))
      const receipt = yield* Fiber.join(fiber)
      expect(receipt.passed).toBe(false)
      expect(receipt.failureCode).toBe("qualification_timeout_exceeded")
      expect(abortedSignals).toBeGreaterThanOrEqual(1)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(timeoutProgram)

    // Case 2: External Fiber.interrupt immediately cancels in-flight fetch via AbortController
    let interruptedAborts = 0
    const interruptFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            interruptedAborts += 1
            reject(new Error("fiber_interrupted"))
          },
          { once: true }
        )
      })

    const interruptProgram = Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const fiber = yield* Effect.forkChild(
        qualifyLocalModelEffect({
          weightsSha256: "b".repeat(64),
          baseUrl: "http://127.0.0.1:19999/v1",
          timeoutMs: 30_000,
          fetchFn: interruptFetch
        })
      )
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      expect(interruptedAborts).toBeGreaterThanOrEqual(1)
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(interruptProgram)
  })

  it("tbenchRuntime: runStreamingCommandEffect executes cleanly and cancels child cleanly on Fiber.interrupt", async () => {
    const okRes = await Effect.runPromise(
      runStreamingCommandEffect({
        bin: process.execPath,
        args: ["-e", "console.log('tbench-effect-ok')"],
        timeoutMs: 5_000
      })
    )
    expect(okRes.exitCode).toBe(0)
    expect(okRes.timedOut).toBe(false)
    expect(okRes.stdout.trim()).toBe("tbench-effect-ok")

    const interruptProgram = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        runStreamingCommandEffect({
          bin: process.execPath,
          args: ["-e", "setInterval(() => {}, 1000)"],
          timeoutMs: 30_000
        })
      )
      yield* Effect.sleep(Duration.millis(40))
      yield* Fiber.interrupt(fiber)
    })
    await Effect.runPromise(interruptProgram)
  })
})
