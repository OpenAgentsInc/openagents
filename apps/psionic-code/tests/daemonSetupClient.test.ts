import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import { ServerProcess } from "@openagentsinc/agent/server/index.ts"
import { BYTES_PER_GIB } from "@openagentsinc/agent/sidecars/memoryEstimator.ts"
import type { PsionicHardwareReport } from "@openagentsinc/agent/sidecars/hardware.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { saveStoredPreferences } from "../src/chat/preferences.ts"
import { runModelsCli } from "../src/modes/setup/onboardingAndModelsCli.ts"
import { needsFirstRunOnboarding } from "../src/modes/setup/typesAndProgress.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import {
  controlDaemonLocalJob,
  fetchDaemonLocalJobs,
  fetchDaemonSetupStatus,
  isHeadlessOrSshEnv,
  pollDaemonCloudAuthAttempt,
  postDaemonRuntimeCheck,
  resolveActiveDaemonEndpoint,
  saveDaemonCloudApiKey,
  startDaemonCloudAuth,
  startDaemonLocalQuickstart,
  streamDaemonLocalJobEvents
} from "../src/tui/daemonSetupClient.ts"

const tempDirs: Array<string> = []
const activeCleanups: Array<() => Promise<void>> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeHwReport(): PsionicHardwareReport {
  return {
    schemaVersion: 2,
    ok: true,
    platform: "darwin",
    arch: "arm64",
    binaryPath: "/usr/local/bin/psionic-qwen4-serve",
    backend: "metal",
    deviceName: "Apple M4 Max",
    unifiedMemory: true,
    systemRamMB: 65_536,
    systemRamGB: 64,
    workingSetMB: 52_000,
    appleFamily: 9,
    gpuVramTotalMB: 65_536,
    gpuVramTotalGB: 64,
    gpuVramFreeMB: 49_152,
    smMajor: 0,
    smMinor: 0,
    hasNvrtc: false,
    hasPtx: false,
    recommendedCtx: 32_768,
    freeDiskBytes: 80 * BYTES_PER_GIB,
    osFreeHeadroomMB: 49_152,
    osFreeHeadroomGiB: 48,
    driverVersion: null,
    cudaDriverFloorOk: true,
    devices: [],
    probeError: null
  }
}

describe("M1c (#15122) Surface 2 — Real ServerFetch / PsionicDaemonServer Wire Contract", () => {
  it("detects SSH and headless Linux sessions without hanging on browser launches", () => {
    expect(isHeadlessOrSshEnv({ SSH_CONNECTION: "10.0.0.1 54321 10.0.0.2 22" }, "darwin")).toBe(true)
    expect(isHeadlessOrSshEnv({ SSH_TTY: "/dev/pts/1" }, "darwin")).toBe(true)
    expect(isHeadlessOrSshEnv({}, "linux")).toBe(true)
    expect(isHeadlessOrSshEnv({ DISPLAY: ":0" }, "linux")).toBe(false)
    expect(isHeadlessOrSshEnv({}, "darwin")).toBe(false)
  })

  it("honors firstRunSkipped in needsFirstRunOnboarding and registers /local-models alias", () => {
    const tmpHome = makeTempDir("psionic-m1c-prefs-")
    expect(needsFirstRunOnboarding({ homeDir: tmpHome, env: {}, isTty: true })).toBe(true)
    saveStoredPreferences({ firstRunSkipped: true }, tmpHome)
    expect(needsFirstRunOnboarding({ homeDir: tmpHome, env: {}, isTty: true })).toBe(false)

    const modelsCmd = BUILTIN_COMMANDS.find((c) => c.name === "models")
    expect(modelsCmd?.aliases).toContain("local-models")
  })

  it("wires live SetupAuthControlAdapter into PsionicDaemonServer for /api/setup/status and /api/auth/providers", async () => {
    const tmpHome = makeTempDir("psionic-daemon-auth-home-")
    const tmpDaemon = makeTempDir("psionic-daemon-auth-state-")

    if (cloudCapabilities.cloudEnabled) {
      const authDir = path.join(tmpHome, ".openagents", "psionic-code")
      fs.mkdirSync(authDir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(
        path.join(authDir, "auth.json"),
        JSON.stringify({
          origin: "https://openagents.com",
          accountId: "acct_live_1",
          email: "daemon@openagents.com",
          label: "Daemon User",
          accessToken: "oa_at_valid_daemon_token",
          refreshToken: "oa_rt_valid_daemon_token",
          expiresAtMs: Date.now() + 3_600_000,
          obtainedAtMs: Date.now(),
          grantExpiresAtMs: Date.now() + 20 * 86_400_000,
          authKind: "workos"
        }),
        { mode: 0o600 }
      )
    }

    const daemon = new PsionicDaemonServer({
      homeDir: tmpHome,
      daemonDir: tmpDaemon,
      port: 0,
      persistSession: false,
      enableMemoryGuard: false,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url === "https://openagents.com/api/auth/me") {
          return new Response(
            JSON.stringify({
              id: "acct_live_1",
              email: "daemon@openagents.com",
              usdCreditsMicros: 5_000_000
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }
    })
    await daemon.start()
    activeCleanups.push(() => daemon.stop())

    const ep = await resolveActiveDaemonEndpoint({ daemonDir: tmpDaemon, env: {} })
    expect(ep).toBeDefined()

    const status = await fetchDaemonSetupStatus(ep!)
    expect(status).toBeDefined()

    const provRes = await fetch(`${ep!.url}/api/auth/providers`, {
      headers: ep!.headers
    })
    expect(provRes.status).toBe(200)
    const provBody = (await provRes.json()) as {
      readonly providers: ReadonlyArray<{ readonly id: string }>
    }
    const providerIds = provBody.providers.map((p) => p.id)
    expect(providerIds).toContain("local-zeratul")

    if (cloudCapabilities.cloudEnabled) {
      expect(status?.cloud.signedIn).toBe(true)
      expect(status?.cloud.email).toBe("daemon@openagents.com")
      expect(providerIds).toContain("openagents-cloud")
      expect(providerIds).toContain("openai")
      expect(providerIds).toContain("anthropic")
    }
  })

  it("drives real ServerFetch /api/local-models/* quickstart, pause/resume, SSE EventFeed, runtime-check, and RFC 8628 device flow", async () => {
    const tmpHome = makeTempDir("psionic-m1c-real-home-")
    const tmpDaemonDir = makeTempDir("psionic-m1c-real-daemon-")
    const payload = Buffer.alloc(8_192, 0x42)
    const sha = crypto.createHash("sha256").update(payload).digest("hex")
    let gateDownloadResolve: (() => void) | null = null
    const gateDownload = new Promise<void>((resolve) => {
      gateDownloadResolve = resolve
    })
    let devicePollCalls = 0

    const mockUpstreamFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith("/api/v1/auth/device/start") || url.endsWith("/api/auth/device/start")) {
        return new Response(
          JSON.stringify({
            device_code: "oadc_device_secret_123456",
            user_code: "ABCD-EFGH",
            verification_uri: "https://openagents.com/device",
            verification_uri_complete: "https://openagents.com/device?code=ABCD-EFGH",
            expires_in: 300,
            interval: 1
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (
        url.endsWith("/api/v1/auth/device/poll") ||
        url.endsWith("/api/auth/device/poll") ||
        url.endsWith("/api/v1/auth/device/token") ||
        url.endsWith("/api/auth/device/token")
      ) {
        devicePollCalls += 1
        if (devicePollCalls < 2) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), {
            status: 400,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(
          JSON.stringify({
            ok: true,
            account: "wos_dev_1",
            access_token: "oa_at_device_ok_token",
            refresh_token: "oa_rt_device_ok_token",
            expires_in: 3600,
            user: { id: "u_ssh", email: "ssh@openagents.com", label: "SSH User" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/api/auth/me")) {
        const authHdr = new Headers(init?.headers).get("authorization") ?? ""
        if (authHdr.includes("oa_at_device_ok_token")) {
          return new Response(
            JSON.stringify({
              loggedIn: true,
              accountId: "wos_dev_1",
              email: "ssh@openagents.com",
              label: "SSH User",
              usdCreditsMicros: 5_000_000
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ error: "invalid_api_key" }), {
          status: 401,
          headers: { "content-type": "application/json" }
        })
      }
      if (url === "https://models.example/pq4a.bin") {
        await new Promise<void>((resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"))
            return
          }
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"))
          init?.signal?.addEventListener("abort", onAbort, { once: true })
          gateDownload.then(() => {
            init?.signal?.removeEventListener("abort", onAbort)
            resolve()
          }, reject)
        })
        return new Response(payload, {
          status: 200,
          headers: { "content-length": String(payload.byteLength) }
        })
      }
      return new Response("not found", { status: 404 })
    }

    const scope = Effect.runSync(Scope.make())
    activeCleanups.push(() => Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never)).catch(() => {}))

    const adapter = cloudCapabilities.createSetupAuthControlAdapter({
      homeDir: tmpHome,
      fetchImpl: mockUpstreamFetch,
      openBrowser: false,
      keychainMirror: false,
      devicePollIntervalMs: 40
    })

    const proc = await Effect.runPromise(
      ServerProcess.start({
        hostname: "127.0.0.1",
        port: 0,
        serviceFile: path.join(tmpDaemonDir, "service.json"),
        homeDir: tmpHome,
        ...(adapter ? { setupAuthAdapter: adapter } : {}),
        localModelsOptions: {
          homeDir: tmpHome,
          fetchImpl: mockUpstreamFetch,
          probeHardwareFn: async () => makeHwReport(),
          ensureBinariesFn: async () => {},
          bootStackFn: async () => {},
          planArtifactsFn: ({ modelsRootDir }) => [
            {
              artifactId: "pq4a-main",
              packId: "pq4a",
              fileName: "pq4a.bin",
              destPath: path.join(modelsRootDir, "pq4a", "pq4a.bin"),
              downloadUrl: "https://models.example/pq4a.bin",
              expectedBytes: payload.byteLength,
              sha256: sha
            }
          ]
        },
        driver: {
          createSession: () =>
            Effect.succeed({
              getModel: () => "psionic/zeratul",
              getProvider: () => "local-zeratul",
              getBaseUrl: () => "http://127.0.0.1:8093/v1",
              getPermissionMode: () => "bypassPermissions",
              runTurn: () => Effect.succeed({})
            })
        }
      }).pipe(Scope.provide(scope))
    )
    activeCleanups.push(async () => {
      if (adapter) await Effect.runPromise(adapter.disposeAttemptsEffect()).catch(() => {})
      await Effect.runPromise(proc.stop).catch(() => {})
    })

    const ep = await resolveActiveDaemonEndpoint({ daemonDir: tmpDaemonDir, env: {} })
    expect(ep).toBeDefined()

    // 1. Fresh runtime-check returns top-level code === "not_configured" and message
    const rc = await postDaemonRuntimeCheck(ep!)
    expect(rc?.ok).toBe(false)
    expect(rc?.code).toBe("not_configured")
    expect(rc?.message).toBeTruthy()

    // 2. Cloud auth & invalid API key check against real authSetupRoutes
    if (cloudCapabilities.cloudEnabled) {
      const badKey = await saveDaemonCloudApiKey(ep!, "oa_live_bad_key_123456")
      expect(badKey.ok).toBe(false)

      const devStart = await startDaemonCloudAuth(ep!, { method: "device_code" })
      expect(devStart?.attemptId).toBeTruthy()
      expect(devStart?.userCode).toBe("ABCD-EFGH")
      expect(devStart?.status).toBe("polling_device")

      const deadline = Date.now() + 3_000
      let polled = await pollDaemonCloudAuthAttempt(ep!, devStart!.attemptId)
      while (polled && polled.status !== "success" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30))
        polled = await pollDaemonCloudAuthAttempt(ep!, devStart!.attemptId)
      }
      expect(polled?.status).toBe("success")
      expect(polled?.email).toBe("ssh@openagents.com")
    }

    // 3. Start Quickstart -> top-level LocalModelJobSnapshot -> attach via runModelsCli -> SSE completion
    const started = await startDaemonLocalQuickstart(ep!)
    expect(started.ok).toBe(true)
    expect(started.job?.jobId).toBeTruthy()

    const jobsBefore = await fetchDaemonLocalJobs(ep!)
    expect(jobsBefore?.activeJob?.jobId).toBe(started.job!.jobId)

    expect(await controlDaemonLocalJob(ep!, started.job!.jobId, "pause")).toBe(true)
    expect(await controlDaemonLocalJob(ep!, started.job!.jobId, "resume")).toBe(true)

    let outBuf = ""
    const cliAttachPromise = runModelsCli({
      subcommand: "quickstart",
      homeDir: tmpHome,
      daemonDir: tmpDaemonDir,
      env: {},
      writeOut: (c) => {
        outBuf += c
      },
      writeErr: () => {}
    })
    await new Promise((r) => setTimeout(r, 40))
    const releaseGate = gateDownloadResolve as (() => void) | null
    releaseGate?.()

    const exitCode = await cliAttachPromise
    expect(exitCode).toBe(0)
    expect(outBuf).toContain(`Attaching to active local-models job ${started.job!.jobId}`)
    expect(outBuf).toContain("Local runtime & weights ready")

    // Verify streamDaemonLocalJobEvents against real PsionicServerEvent SSE frame
    const fakeSseFetch: typeof fetch = async () =>
      new Response(
        `data: ${JSON.stringify({
          id: "ev_1",
          type: "local_models.job",
          createdAt: Date.now(),
          data: {
            jobId: "lmjob_sse_1",
            kind: "quickstart",
            stage: "completed",
            percent: 100,
            downloadedBytes: 1024,
            totalBytes: 1024,
            reusedBytes: 0,
            bytesPerSec: null,
            etaSec: null,
            packId: "pq4a",
            error: null,
            updatedAtMs: Date.now()
          }
        })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )
    const seenStages: Array<string> = []
    const lastEv = await streamDaemonLocalJobEvents(
      ep!,
      "lmjob_sse_1",
      (j) => seenStages.push(j.stage),
      undefined,
      fakeSseFetch
    )
    expect(seenStages).toEqual(["completed"])
    expect(lastEv?.stage).toBe("completed")
  })
})
