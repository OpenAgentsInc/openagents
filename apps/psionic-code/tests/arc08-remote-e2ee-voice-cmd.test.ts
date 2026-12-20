import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities as activeCloudCapabilities } from "#capabilities/cloud"
import { cloudCapabilities } from "../src/capabilities/cloud.live.ts"
import {
  CommandRegistry,
  executeRemoteControlSlashCommand
} from "../src/chat/commandRegistry.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  defaultTuiVoiceRegistry,
  executeVoiceSlashCommand,
  formatTuiVoiceIndicator
} from "../src/modes/voiceCommands.ts"
import {
  OA3E_MAGIC,
  OA3E_VERSION,
  Oa3eSessionCipher,
  RemoteControlBridge,
  RemotePairingHostSession,
  createRemotePeerHandshake,
  isMlKem768Supported,
  parseRemotePairingUri,
  type Oa3eEnvelope,
  type RemoteWebSocketLike
} from "../src/remote/index.ts"
import {
  buildStatusLineSnapshot,
  composeStatusLineWithVoiceIndicator
} from "../src/tui/statusLine.ts"

const mockLocalEndpoint = {
  provider: "psionic",
  protocol: "openai" as const,
  baseUrl: "http://127.0.0.1:8091/v1",
  model: "psionic/qwen4-35b-a3b"
}

afterEach(() => {
  defaultTuiVoiceRegistry.resetAll()
  delete process.env["PSIONIC_REMOTE_CONTROL_URL"]
})

describe("ARC-08 — OA3E (X25519+ML-KEM-768 / AES-256-GCM) + zstd Framing + /voice", () => {
  it("generates 6-char pairing code + QR URI and derives identical X25519+ML-KEM-768 HKDF session keys", () => {
    const host = new RemotePairingHostSession({
      sessionId: "sess_arc08_pq",
      relayUrl: "wss://relay.openagents.com/v1/remote"
    })
    expect(host.descriptor.pairingCode).toHaveLength(6)
    expect(host.descriptor.qrUri).toContain("openagents://remote-control?")

    const parsedUri = parseRemotePairingUri(host.descriptor.qrUri)
    expect(parsedUri?.sessionId).toBe("sess_arc08_pq")
    expect(parsedUri?.pairingCode).toBe(host.descriptor.pairingCode)
    expect(parsedUri?.relayUrl).toBe("wss://relay.openagents.com/v1/remote")
    if (isMlKem768Supported()) {
      expect(host.descriptor.keySuite).toBe("X25519+ML-KEM-768")
    }

    const peer = createRemotePeerHandshake(host.descriptor)
    const hostDerivedKey = host.acceptPeerHandshake(peer.handshake)
    expect(hostDerivedKey.byteLength).toBe(32)
    expect(hostDerivedKey.equals(peer.sessionKey)).toBe(true)
  })

  it("frames payloads >= 512B with zstd inside OA3E v3 AES-256-GCM envelopes and enforces anti-replay", () => {
    const host = new RemotePairingHostSession({ sessionId: "sess_oa3e_1" })
    const peer = createRemotePeerHandshake(host.descriptor)
    const sharedKey = host.acceptPeerHandshake(peer.handshake)

    const sender = new Oa3eSessionCipher({ sessionId: "sess_oa3e_1", sessionKey: sharedKey })
    const receiver = new Oa3eSessionCipher({ sessionId: "sess_oa3e_1", sessionKey: peer.sessionKey })

    // Small payload (< 512B) stays uncompressed
    const smallEnv = sender.sealJson({ kind: "ping", seq: 1 })
    expect(smallEnv.magic).toBe(OA3E_MAGIC)
    expect(smallEnv.version).toBe(OA3E_VERSION)
    expect(smallEnv.compression).toBe("none")
    expect(Buffer.from(smallEnv.nonceBase64, "base64").byteLength).toBe(12)
    expect(Buffer.from(smallEnv.authTagBase64, "base64").byteLength).toBe(16)
    expect(receiver.openJson(smallEnv)).toEqual({ kind: "ping", seq: 1 })

    // Duplicate replay of seq=1 is rejected cleanly
    expect(() => receiver.openJson(smallEnv)).toThrow(/replay rejected/i)

    // Large payload (>= 512B) uses node:zlib zstdCompressSync
    const repeated = { events: Array.from({ length: 40 }, (_, i) => ({ idx: i, text: "openagents-event-batch-payload" })) }
    const largeEnv = sender.sealJson(repeated)
    expect(largeEnv.uncompressedBytes).toBeGreaterThanOrEqual(512)
    expect(largeEnv.compression).toBe("zstd")
    expect(largeEnv.payloadBytes).toBeLessThan(largeEnv.uncompressedBytes)
    expect(receiver.openJson(largeEnv)).toEqual(repeated)

    // Tampered wire envelope fails 128-bit GCM auth tag without advancing anti-replay window
    const tamperedBytes = Buffer.from(largeEnv.wireBase64Url, "base64url")
    tamperedBytes[tamperedBytes.length - 1] ^= 0xff
    expect(() => receiver.openBytes(tamperedBytes)).toThrow()
  })

  it("wires /remote-control start|pair|stop in cloud.live.ts with WS/HTTP OA3E relay and desktop focus heartbeats", async () => {
    const sentWsPayloads: Array<string> = []
    let mockSocket: RemoteWebSocketLike | undefined
    process.env["PSIONIC_REMOTE_CONTROL_URL"] = "wss://relay.openagents.test/ws"

    const session = new ChatSession(
      mockLocalEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [],
      process.cwd(),
      undefined,
      { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )

    const bridge = cloudCapabilities.createRemoteSessionBridge({
      session,
      transportOptions: {
        batchSize: 2,
        webSocketFactory: () => {
          mockSocket = {
            readyState: 1,
            send: (data) => sentWsPayloads.push(String(data)),
            close: () => {}
          }
          return mockSocket
        }
      }
    }) as RemoteControlBridge

    const status = bridge.start()
    expect(status.active).toBe(true)
    expect(status.oa3eEncrypted).toBe(true)
    expect(status.suppressIfComputerFocused).toBe(true)
    expect(status.relayUrl).toBe("wss://relay.openagents.test/ws")

    bridge.recordDesktopFocusActivity(true, 10_000)
    expect(bridge.transport.shouldSuppressRemoteAlert(25_000)).toBe(true)
    expect(bridge.transport.shouldSuppressRemoteAlert(45_000)).toBe(false)
    bridge.emitPresenceHeartbeat(25_000)
    await bridge.transport.flush()

    expect(sentWsPayloads.length).toBeGreaterThan(0)
    const wireEnv = JSON.parse(sentWsPayloads[0]!) as Oa3eEnvelope
    expect(wireEnv.magic).toBe("OA3E")
    expect(wireEnv.version).toBe(3)
    bridge.stop()

    // Verify /remote-control pair|start|status|stop slash handler across both local & cloud profiles
    const adapter = {
      formatRemoteControlStatus: () => bridge.formatStatus(),
      startRemoteControl: () => {
        bridge.start()
        return bridge.formatStatus()
      },
      stopRemoteControl: () => {
        bridge.stop()
        return bridge.formatStatus()
      }
    }
    const pairOut = executeRemoteControlSlashCommand("pair", adapter)
    expect(pairOut.kind).toBe("output")
    if (pairOut.kind === "output") {
      expect(pairOut.text).toContain("Pairing Code:")
      expect(pairOut.text).toContain("openagents://remote-control?")
      expect(pairOut.text).toContain("OA3E v3")
    }
    executeRemoteControlSlashCommand("stop", adapter)

    if (activeCloudCapabilities.remoteEnabled) {
      const cloudPair = session.handleInput("/remote-control pair")
      expect(cloudPair.kind).toBe("output")
      if (cloudPair.kind === "output") {
        expect(cloudPair.text).toContain("Pairing Code:")
        expect(cloudPair.text).toContain("openagents://remote-control?")
      }
      session.handleInput("/remote-control stop")
    }
  })

  it("registers /voice (status|start|mute|unmute|stop) and renders compact live voice indicator in statusLine", () => {
    const registry = new CommandRegistry()
    expect(registry.resolve("voice")?.descriptor.name).toBe("voice")
    expect(registry.formatHelp()).toContain("/voice")

    const sessionId = "sess_voice_tui"
    expect(executeVoiceSlashCommand("status", { sessionId }).text).toContain("OFF")

    const started = executeVoiceSlashCommand("start", { sessionId, nowMs: 1_000 })
    expect(started.text).toContain("● REC")
    expect(composeStatusLineWithVoiceIndicator("psionic/qwen4")).toBe("● REC · psionic/qwen4")

    const snap = buildStatusLineSnapshot({
      sessionId,
      modelId: "psionic/qwen4-35b-a3b",
      cwd: "/workspace",
      usedTokens: 512,
      totalTokens: 32_768
    })
    expect(snap.voice).toEqual({ active: true, mode: "recording", indicator: "● REC" })

    const muted = executeVoiceSlashCommand("mute", { sessionId, nowMs: 2_000 })
    expect(muted.text).toContain("◌ MUTE")
    expect(composeStatusLineWithVoiceIndicator("")).toBe("◌ MUTE")

    defaultTuiVoiceRegistry.setSpeaking(sessionId, true, 2_500)
    expect(formatTuiVoiceIndicator(defaultTuiVoiceRegistry.getState(sessionId))).toBe("◉ TTS")

    const unmuted = executeVoiceSlashCommand("unmute", { sessionId, nowMs: 3_000 })
    expect(unmuted.state.muted).toBe(false)

    const stopped = executeVoiceSlashCommand("stop", { sessionId, nowMs: 4_000 })
    expect(stopped.state.active).toBe(false)
    expect(composeStatusLineWithVoiceIndicator("psionic/qwen4")).toBe("psionic/qwen4")
  })
})
