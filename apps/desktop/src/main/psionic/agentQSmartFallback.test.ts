// Firm reason: 6 (Desktop Vitest suite for sidecar stderr capture, Qwen4 startup diagnosis formatting, and Agent Q smart fallback routing).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { HttpSidecarSupervisor } from "@openagentsinc/agent"
import { resolveDesktopAgentQFallback, summarizeLocalAgentQFailure } from "./agentQSmartFallback.ts"
import { formatQwen4StartupFailure } from "./qwen4-local.ts"

describe("HttpSidecarSupervisor fast-exit piped stderr capture", () => {
  it("preserves stderr error lines even when a sidecar exits immediately with onLogLine attached", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sidecar-stderr-"))
    try {
      const logFilePath = path.join(tmp, "psionic-qwen4-serve.log")
      const supervisor = new HttpSidecarSupervisor<{ readonly ok: true }>({
        name: "psionic-qwen4-serve",
        bootTimeoutMs: 5_000,
        healthPollMs: 25,
        parseHealth: () => null
      })
      const seenLines: Array<string> = []
      await expect(
        supervisor.spawnAndWaitForHealth({
          command: process.execPath,
          args: [
            "-e",
            [
              'process.stdout.write("[psionic-qwen4-status] {\\"phase\\":\\"Loading Qwen4 weights…\\"}\\n");',
              'process.stderr.write("psionic-qwen4-serve: failed to open session: insufficient GPU VRAM: need >= 3000 MB for non-expert trunk + KV, free 1992 MB\\n");',
              "process.exit(1);"
            ].join("")
          ],
          port: 19_899,
          logFilePath,
          logTailLines: 5,
          onLogLine: (line) => seenLines.push(line)
        })
      ).rejects.toThrow(/insufficient GPU VRAM: need >= 3000 MB.*free 1992 MB/)
      expect(seenLines.some((l) => l.includes("insufficient GPU VRAM"))).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("formatQwen4StartupFailure", () => {
  it("translates insufficient GPU VRAM stderr into a clear user-facing diagnosis", () => {
    const raw = [
      "psionic-qwen4-serve failed during startup (exited with code=1, signal=none).",
      "Last log lines:",
      '[psionic-qwen4-status] {"phase":"Opening CUDA GPU…"}',
      "[psionic-qwen4-cuda] loaded qwen4-kernels-cuda.ptxb (precompiled .ptxb, zero-NVRTC, 37.4 ms)",
      "psionic-qwen4-serve: failed to open session: insufficient GPU VRAM: need >= 3000 MB for non-expert trunk + KV, free 1992 MB"
    ].join("\n")

    const msg = formatQwen4StartupFailure(raw)
    expect(msg).toContain("Not enough free GPU VRAM")
    expect(msg).toContain("1,992 MB free")
    expect(msg).toContain("3,000 MB")
    expect(msg).not.toContain("exited with code=1")
  })

  it("translates missing/bad GGUF weights and CUDA driver failures clearly", () => {
    const weightsMsg = formatQwen4StartupFailure(
      "psionic-qwen4-serve failed during startup (exited with code=1, signal=none).\nLast log lines:\npsionic-qwen4-serve: failed to open session: output_hc_{norm,down,up}.weight missing or bad shape"
    )
    expect(weightsMsg).toContain("Agent Q local weights could not be loaded")
    expect(weightsMsg).toContain("missing or bad shape")

    const cudaMsg = formatQwen4StartupFailure(
      "psionic-qwen4-serve failed during startup (exited with code=1, signal=none).\nLast log lines:\npsionic-qwen4-serve: cuInit failed: no CUDA-capable device is detected"
    )
    expect(cudaMsg).toContain("GPU driver failed to initialize")
    expect(cudaMsg).toContain("no CUDA-capable device")
  })

  it("surfaces arbitrary stderr lines instead of hiding them behind bare exit code", () => {
    const msg = formatQwen4StartupFailure(
      "psionic-qwen4-serve failed during startup (exited with code=1, signal=none).\nLast log lines:\npsionic-qwen4-serve: failed to map prefix cache directory"
    )
    expect(msg).toBe("Agent Q local runtime failed to start: failed to map prefix cache directory")
  })
})

describe("resolveDesktopAgentQFallback smart routing", () => {
  const vramError =
    "Not enough free GPU VRAM to load Agent Q weights (1,992 MB free, need at least 3,000 MB). Close other GPU workloads and retry, or use Cloud / a remote GPU."

  it("prefers an online Tailscale peer first ($0.00 private tailnet)", async () => {
    const res = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => false,
        resolveFallbackRemoteRoute: async () => ({
          hostId: "macbook-pro-m5",
          hostLabel: "macbook-pro-m5"
        }),
        getFreshCloudAuthHeader: async () => "Bearer token-123",
        isFireworksAvailable: () => true,
        isSubqAvailable: () => false,
        isErgoAvailable: () => false
      },
      { sessionId: "s1", localError: vramError }
    )
    expect(res).toEqual({
      reroutedRemote: true,
      routeLabel: "macbook-pro-m5 (Tailscale)",
      reason: summarizeLocalAgentQFailure(vramError)
    })
  })

  it("routes to OpenAgents Cloud when signed in and no Tailscale peer is online", async () => {
    const onRefreshed = vi.fn()
    const res = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => false,
        resolveFallbackRemoteRoute: async () => null,
        getFreshCloudAuthHeader: async () => "Bearer live-cloud-jwt",
        onCloudAuthRefreshed: onRefreshed,
        isFireworksAvailable: () => true,
        isSubqAvailable: () => false,
        isErgoAvailable: () => false
      },
      { sessionId: "s2", localError: vramError }
    )
    expect(onRefreshed).toHaveBeenCalledWith("Bearer live-cloud-jwt")
    expect(res?.fallbackModelId).toBe("openagents/google/gemini-4-neon")
    expect(res?.routeLabel).toBe("OpenAgents Cloud")
    expect(res?.reason).toContain("Not enough free GPU VRAM")
  })

  it("falls back to configured BYOK providers (Fireworks -> SubQ -> Ergo) when local_only or signed out", async () => {
    const fw = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => true,
        resolveFallbackRemoteRoute: async () => null,
        getFreshCloudAuthHeader: async () => "Bearer ignored-in-local-only",
        isFireworksAvailable: () => true,
        isSubqAvailable: () => true,
        isErgoAvailable: () => true
      },
      { sessionId: "s3", localError: vramError }
    )
    expect(fw?.fallbackModelId).toMatch(/^fireworks\//)
    expect(fw?.routeLabel).toBe("Fireworks")

    const sq = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => true,
        resolveFallbackRemoteRoute: async () => null,
        getFreshCloudAuthHeader: async () => null,
        isFireworksAvailable: () => false,
        isSubqAvailable: () => true,
        isErgoAvailable: () => true
      },
      { sessionId: "s4", localError: vramError }
    )
    expect(sq?.fallbackModelId).toMatch(/^subq\//)
    expect(sq?.routeLabel).toBe("SubQ")

    const ergo = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => true,
        resolveFallbackRemoteRoute: async () => null,
        getFreshCloudAuthHeader: async () => null,
        isFireworksAvailable: () => false,
        isSubqAvailable: () => false,
        isErgoAvailable: () => true
      },
      { sessionId: "s5", localError: vramError }
    )
    expect(ergo?.fallbackModelId).toMatch(/^psionic\/ergo/)
    expect(ergo?.routeLabel).toBe("Ergo")
  })

  it("respects fail_closed policy and notifies when no fallback is available", async () => {
    const onNoFallback = vi.fn()
    const failClosed = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => false,
        isFailClosed: () => true,
        resolveFallbackRemoteRoute: async () => ({ hostId: "h1", hostLabel: "h1" }),
        getFreshCloudAuthHeader: async () => "Bearer token",
        isFireworksAvailable: () => true,
        isSubqAvailable: () => false,
        isErgoAvailable: () => false,
        onLocalFailureNoFallback: onNoFallback
      },
      { sessionId: "s6", localError: vramError }
    )
    expect(failClosed).toBeNull()
    expect(onNoFallback).toHaveBeenCalledTimes(1)

    const none = await resolveDesktopAgentQFallback(
      {
        isLocalOnlyMode: () => true,
        resolveFallbackRemoteRoute: async () => null,
        getFreshCloudAuthHeader: async () => null,
        isFireworksAvailable: () => false,
        isSubqAvailable: () => false,
        isErgoAvailable: () => false,
        onLocalFailureNoFallback: onNoFallback
      },
      { sessionId: "s7", localError: vramError }
    )
    expect(none).toBeNull()
    expect(onNoFallback).toHaveBeenCalledTimes(2)
  })
})
