import { execFile } from "node:child_process"
import http from "node:http"
import type { AddressInfo } from "node:net"
import {
  COALESCE_HEADER,
  COALESCE_PAGE_SCRIPT_ID,
  buildCoalesceVisitHeaders,
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import { Effect, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  ApplyAppUpdate,
  CheckAppUpdate,
  formatClientSavedUsdPill,
  HostedOnboardingSheet,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  openBrowserByokSecret,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  sealBrowserByokSecret,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../../client/OpenAgentsApp.ts"
import { Auth, type AuthPrincipal, signNativeAccessToken } from "../Auth.ts"
import { BrowserSessionVault } from "../BrowserSessionVault.ts"
import { CloudMirrorStore } from "../CloudMirrorStore.ts"
import {
  decodeDesktopLocalModelsProxyCommand,
  DesktopHostHub,
  encodeDesktopLocalModelsProxyCommand
} from "../DesktopHostHub.ts"
import { GoalVerifier } from "../GoalVerifier.ts"
import { ApiRouteSharedContextLive } from "../http/apiRouteHelpers.ts"
import { HybridOffloadRouter } from "../HybridOffloadRouter.ts"
import { DesktopHostRoutes } from "../routes/desktopHostRoutes.ts"
import { WorkerBackend } from "../SandboxBridge.ts"
import { SessionEventStore } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { SyncTokenService } from "../SyncTokenService.ts"
import { WorkspaceService } from "../WorkspaceService.ts"

const TEST_SECRET = "hosted-remote-gpu-15127-secret-0123456789abcdef"

const makeHostedTestApp = () => {
  const desktopHub = DesktopHostHub.makeMemory()
  const offloadRouter = HybridOffloadRouter.make({ desktopHub })
  const cloudMirror = CloudMirrorStore.makeMemory()
  const browserVault = BrowserSessionVault.makeMemory({
    keyRing: BrowserSessionVault.makeKeyRingForTests("browser-vault-key-15127-0123456789")
  })
  const apiTokens = new Map<string, AuthPrincipal>([
    [
      "acct_alice",
      {
        accountId: "acct_alice",
        kind: "person",
        authMethod: "bearer",
        label: "acct_alice",
        email: "acct_alice@openagents.com",
        sessionId: "ses_alice_15127"
      }
    ],
    [
      "acct_bob",
      {
        accountId: "acct_bob",
        kind: "person",
        authMethod: "bearer",
        label: "acct_bob",
        email: "acct_bob@openagents.com",
        sessionId: "ses_bob_15127"
      }
    ]
  ])
  const authImpl = Auth.make({
    mode: "required",
    sessionSecret: TEST_SECRET,
    apiTokens,
    defaultDevAccount: "acct_dev"
  })

  const baseLayer = Layer.mergeAll(
    Layer.succeed(Auth, authImpl),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    WorkerBackend.layerFromEnv,
    WorkspaceService.layerFromEnv,
    Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()),
    Layer.succeed(DesktopHostHub, desktopHub),
    Layer.succeed(HybridOffloadRouter, offloadRouter),
    Layer.succeed(CloudMirrorStore, cloudMirror),
    Layer.succeed(BrowserSessionVault, browserVault)
  )
  const sessionLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const fullLayer = ApiRouteSharedContextLive.pipe(Layer.provideMerge(sessionLayer))
  const router = Layer.mergeAll(DesktopHostRoutes, HttpServer.layerServices).pipe(
    Layer.provide(fullLayer)
  )
  const { handler, dispose } = HttpRouter.toWebHandler(router)
  return {
    handler,
    dispose,
    desktopHub,
    offloadRouter,
    cloudMirror,
    browserVault,
    signToken: (accountId: string) =>
      signNativeAccessToken({ accountId, kind: "person", label: accountId }, TEST_SECRET)
  }
}

describe("Issue #15127 Part A — Coalesce HostedOnboardingSheet, DesktopHostHub Remote GPU, Saved $X.XX & CloudMirror/BYOK", () => {
  it("renders HostedOnboardingSheet via CoalescePage SSR + X-Coalesce JSON visits across psionic | darklit | arcade with USD-only copy", async () => {
    const app = makeHostedTestApp()
    try {
      for (const theme of ["psionic", "darklit", "arcade"] as const) {
        const ssrRes = await app.handler(
          new Request(`http://localhost/api/desktop/onboarding?theme=${theme}`)
        )
        expect(ssrRes.status).toBe(200)
        const html = await ssrRes.text()
        expect(html).toContain(`data-color-theme="${theme}"`)
        expect(html).toContain(COALESCE_PAGE_SCRIPT_ID)
        expect(html).toContain('data-oa-coalesce-ui="true"')
        expect(html).toContain("PsionicSans-Variable.woff2")
        expect(html).toContain(" · ")
        expect(html).not.toContain("Starter$5.00")
        expect(html).toContain("$5.00 free credits")
        expect(html).toContain("Log in")
        expect(html).not.toContain("Sign in")
        expect(html).not.toMatch(/\b(sats|Bitcoin|Lightning|Wallet)\b/i)
        expect(html).toContain(".oa-hosted-onboarding-page svg { width: 16px; height: 16px; flex-shrink: 0; }")
        const siMarkTags = html.match(/<svg[^>]*class="si-mark"[^>]*>/g) ?? []
        expect(siMarkTags.length).toBeGreaterThanOrEqual(2)
        for (const tag of siMarkTags) {
          expect(tag).toContain('width="16"')
          expect(tag).toContain('height="16"')
        }

        const embedded = readEmbeddedCoalescePage(html)
        expect(Option.isSome(embedded)).toBe(true)
        if (Option.isSome(embedded)) {
          expect(embedded.value.component).toBe("HostedOnboardingSheet")
        }
      }

      // X-Coalesce JSON visit envelope
      const visitHeaders = buildCoalesceVisitHeaders({ version: "v1" })
      const jsonRes = await app.handler(
        new Request("http://localhost/api/desktop/onboarding?path=machine", {
          headers: visitHeaders
        })
      )
      expect(jsonRes.status).toBe(200)
      expect(jsonRes.headers.get(COALESCE_HEADER.toLowerCase())).toBe("true")
      const envelope = (await jsonRes.json()) as {
        component: string
        props: { selectedPath: string; pairCommand: string }
      }
      expect(envelope.component).toBe("HostedOnboardingSheet")
      expect(envelope.props.selectedPath).toBe("machine")
      expect(envelope.props.pairCommand).toBe("psionic-code pair")

      // Interactive client switching between Cloud ($5.00 free) and Connect your machine
      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(HostedOnboardingSheet, { initialTheme: "psionic" })
          yield* play.expect(Locator.testId("hosted-onboarding-cloud-card")).toHaveText(/\$5\.00 free credits/)
          yield* play.click("Machine")
          yield* play.expect(Locator.testId("hosted-onboarding-machine-card")).toHaveText(/Connect your machine/)
          yield* play.expect(Locator.testId("hosted-onboarding-pair-cmd")).toHaveText(/psionic-code pair/)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await app.dispose()
    }
  })

  it("proxies setup/status, catalog, quickstart, pause/resume, and eject to paired host daemon and surfaces HybridOffloadRouter Saved $X.XX USD telemetry", async () => {
    const app = makeHostedTestApp()
    try {
      const authHeaders = {
        authorization: "Bearer acct_alice",
        "content-type": "application/json"
      }

      // 1. Register online Mac Studio host
      const regRes = await app.handler(
        new Request("http://localhost/api/desktop/hosts/register", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            hostId: "host_mac_studio_1",
            hostname: "Studio-Mac",
            label: "Studio Mac",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/alice/work"],
            capabilities: ["exec"]
          })
        })
      )
      expect(regRes.status).toBe(200)

      // Verify NIP-HOST grant admission enforces 403 prior to issuing grant
      const ungrantedRes = await app.handler(
        new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/setup/status", {
          headers: authHeaders
        })
      )
      expect(ungrantedRes.status).toBe(403)

      // Issue NIP-HOST grant for the paired workstation
      const grantRes = await app.handler(
        new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/grants", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            rights: ["observe", "operate", "terminal"],
            ttlSeconds: 3600
          })
        })
      )
      expect(grantRes.status).toBe(201)

      // Simulated home Mac daemon loop servicing DesktopHostHub pending execs
      let currentStage: "idle" | "models" | "paused" | "completed" = "idle"
      let s2Resident = false
      let daemonLoopActive = true
      const daemonWorker = (async () => {
        while (daemonLoopActive) {
          const pollRes = await app.handler(
            new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/poll?waitMs=40", {
              headers: authHeaders
            })
          )
          if (pollRes.status !== 200) break
          const polled = (await pollRes.json()) as {
            request: { requestId: string; command: string } | null
          }
          if (!polled.request) continue
          const decoded = decodeDesktopLocalModelsProxyCommand(polled.request.command)
          let replyPayload: unknown = { ok: true }
          if (decoded) {
            if (decoded.path === "/api/setup/status") {
              replyPayload = {
                configured: true,
                activeMode: "hybrid",
                local: {
                  hardwareTier: "pq4a-ready",
                  recommendedPackId: "pq4a-1224-zeratul-3tier",
                  recommendedPackName: "PQ4A 1224",
                  zeratulStack: { s2Loaded: s2Resident }
                }
              }
            } else if (decoded.path === "/api/local-models/catalog") {
              replyPayload = {
                hardwareTier: "pq4a-ready",
                packs: [{ id: "pq4a-1224-zeratul-3tier", displayName: "PQ4A 1224", fit: "recommended" }]
              }
            } else if (decoded.path === "/api/local-models/quickstart") {
              currentStage = "models"
              s2Resident = true
              replyPayload = { jobId: "job_home_1", stage: currentStage, percent: 35 }
            } else if (decoded.path === "/api/local-models/jobs/job_home_1/pause") {
              currentStage = "paused"
              replyPayload = { jobId: "job_home_1", stage: currentStage, percent: 35 }
            } else if (decoded.path === "/api/local-models/jobs/job_home_1/resume") {
              currentStage = "completed"
              replyPayload = { jobId: "job_home_1", stage: currentStage, percent: 100 }
            } else if (decoded.path === "/api/local-models/eject") {
              s2Resident = false
              replyPayload = { ok: true, s2Loaded: false }
            }
          }
          await app.handler(
            new Request(
              `http://localhost/api/desktop/hosts/host_mac_studio_1/results/${polled.request.requestId}`,
              {
                method: "POST",
                headers: authHeaders,
                body: JSON.stringify({
                  status: "completed",
                  stdout: JSON.stringify({ status: 200, body: replyPayload }),
                  stderr: "",
                  exitCode: 0,
                  durationMs: 4
                })
              }
            )
          )
        }
      })()

      try {
        // 2. Proxy GET /setup/status & /local-models/catalog
        const statusRes = await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/setup/status", {
            headers: authHeaders
          })
        )
        expect(statusRes.status).toBe(200)
        const statusJson = (await statusRes.json()) as { local: { recommendedPackName: string } }
        expect(statusJson.local.recommendedPackName).toBe("PQ4A 1224")

        const catRes = await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/local-models/catalog", {
            headers: authHeaders
          })
        )
        expect(catRes.status).toBe(200)

        // 3. Start Quickstart -> Pause -> Resume -> Record Offload Savings -> Eject
        const qsRes = await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/local-models/quickstart", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ packId: "pq4a-1224-zeratul-3tier" })
          })
        )
        expect(qsRes.status).toBe(200)
        expect(((await qsRes.json()) as { stage: string }).stage).toBe("models")

        const pauseRes = await app.handler(
          new Request(
            "http://localhost/api/desktop/hosts/host_mac_studio_1/local-models/jobs/job_home_1/pause",
            { method: "POST", headers: authHeaders, body: "{}" }
          )
        )
        expect(pauseRes.status).toBe(200)
        expect(((await pauseRes.json()) as { stage: string }).stage).toBe("paused")

        const resumeRes = await app.handler(
          new Request(
            "http://localhost/api/desktop/hosts/host_mac_studio_1/local-models/jobs/job_home_1/resume",
            { method: "POST", headers: authHeaders, body: "{}" }
          )
        )
        expect(resumeRes.status).toBe(200)
        expect(((await resumeRes.json()) as { stage: string }).stage).toBe("completed")

        // Record local GPU turn offload (100,000 tokens @ $0.015/1k = $1.50 saved)
        const recRes = await app.handler(
          new Request("http://localhost/api/desktop/offload-savings/record", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              desktopHostId: "host_mac_studio_1",
              modelLabel: "PQ4A 1224",
              estimatedTokens: 100_000
            })
          })
        )
        expect(recRes.status).toBe(200)
        const recJson = (await recRes.json()) as {
          savedUsdLabel: string
          summary: { totalEstimatedSavedUsdMicros: number }
        }
        expect(recJson.savedUsdLabel).toBe("Saved $1.50")
        expect(recJson.summary.totalEstimatedSavedUsdMicros).toBe(1_500_000)
        expect(formatClientSavedUsdPill(1_500_000)).toBe("Saved $1.50")

        // Eject VRAM remotely
        const ejectRes = await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_mac_studio_1/local-models/eject", {
            method: "POST",
            headers: authHeaders,
            body: "{}"
          })
        )
        expect(ejectRes.status).toBe(200)
        expect(((await ejectRes.json()) as { s2Loaded: boolean }).s2Loaded).toBe(false)

        // Forbidden daemon path fails closed with 403
        const forbiddenExit = await Effect.runPromiseExit(
          app.desktopHub.proxyLocalModelsDaemon("acct_alice", {
            hostId: "host_mac_studio_1",
            request: { method: "POST", path: "/api/auth/byok" }
          })
        )
        expect(forbiddenExit._tag).toBe("Failure")
      } finally {
        daemonLoopActive = false
        await daemonWorker
      }
    } finally {
      await app.dispose()
    }
  })

  it("syncs pinned defaults & firstRunSkipped via CloudMirrorStore while keeping BYOK keys encrypted in client WebLocalCrypto & BrowserSessionVault", async () => {
    const app = makeHostedTestApp()
    try {
      const authHeaders = {
        authorization: "Bearer acct_bob",
        "content-type": "application/json"
      }

      // 1. Rejects any attempt to upload raw BYOK API keys to CloudMirrorStore (422)
      const leakAttempt = await app.handler(
        new Request("http://localhost/api/desktop/preferences/mirror", {
          method: "PUT",
          headers: authHeaders,
          body: JSON.stringify({
            syncMode: "cloud_sync",
            pinnedProvider: "openai",
            pinnedModel: "gpt-5",
            firstRunSkipped: false,
            byokApiKey: "sk-secret-do-not-sync"
          })
        })
      )
      expect(leakAttempt.status).toBe(422)

      // 2. Syncs pinned defaults & firstRunSkipped cleanly when syncMode === "cloud_sync"
      const putRes = await app.handler(
        new Request("http://localhost/api/desktop/preferences/mirror", {
          method: "PUT",
          headers: authHeaders,
          body: JSON.stringify({
            syncMode: "cloud_sync",
            pinnedProvider: "openagents-cloud",
            pinnedModel: "google/gemini-4-neon",
            firstRunSkipped: true,
            hybridOffload: true
          })
        })
      )
      expect(putRes.status).toBe(200)

      const getRes = await app.handler(
        new Request("http://localhost/api/desktop/preferences/mirror", {
          headers: authHeaders
        })
      )
      expect(getRes.status).toBe(200)
      const mirrored = (await getRes.json()) as {
        synced: boolean
        syncMode: string
        pinnedProvider: string
        pinnedModel: string
        firstRunSkipped: boolean
        hybridOffload: boolean
      }
      expect(mirrored).toMatchObject({
        synced: true,
        syncMode: "cloud_sync",
        pinnedProvider: "openagents-cloud",
        pinnedModel: "google/gemini-4-neon",
        firstRunSkipped: true,
        hybridOffload: true
      })

      // 3. Client-side BYOK encryption round-trip (`oa_web1:` AES-256-GCM)
      const sessionSecret = new Uint8Array(32).fill(0x5a)
      const sealed = await sealBrowserByokSecret({
        accountId: "acct_bob",
        sessionSecretBytes: sessionSecret,
        providerId: "openrouter",
        apiKey: "sk-or-v1-super-secret"
      })
      expect(sealed.startsWith("oa_web1:")).toBe(true)
      expect(sealed).not.toContain("sk-or-v1-super-secret")
      const opened = await openBrowserByokSecret({
        accountId: "acct_bob",
        sessionSecretBytes: sessionSecret,
        providerId: "openrouter",
        envelope: sealed
      })
      expect(opened).toBe("sk-or-v1-super-secret")

      // 4. OpenAgentsApp SSR renders cleanly with zero leaks
      const openAgentsAppCmdLayer = Layer.mergeAll(
        StartAppMagicAuth.layer,
        VerifyAppMagicAuth.layer,
        StartAppOAuth.layer,
        HydrateAppConvex.layer,
        LoadAppConversation.layer,
        SetAppConversation.layer,
        SaveAppUserMessage.layer,
        SaveAppAssistantTurn.layer,
        SubmitAppPrompt.layer,
        InterruptAppTurn.layer,
        PickAppCwd.layer,
        ProcessAppImages.layer,
        SetAppCwd.layer,
        CheckAppUpdate.layer,
        ApplyAppUpdate.layer,
        ScheduleAppStreamFlush.layer,
        ScheduleAppFadeSettle.layer
      )
      const { html } = await Effect.runPromise(
        HtmlServer.renderToHtml(OpenAgentsApp, {}).pipe(Effect.provide(openAgentsAppCmdLayer))
      )
      expect(html).toBeTruthy()

      // 5. Real /bin/sh -c execution of encodeDesktopLocalModelsProxyCommand + direct paired HTTP tunnel dispatch
      const loopbackServer = http.createServer((req, res) => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            local: {
              hardwareTier: "pq4a-ready",
              recommendedPackName: "PQ4A Loopback Live",
              pathEcho: req.url
            }
          })
        )
      })
      await new Promise<void>((resolve) => loopbackServer.listen(0, "127.0.0.1", () => resolve()))
      try {
        const port = (loopbackServer.address() as AddressInfo).port
        const shellCmd = encodeDesktopLocalModelsProxyCommand({
          method: "GET",
          path: "/api/setup/status"
        })
        const shOut = await new Promise<string>((resolve, reject) => {
          execFile(
            "/bin/sh",
            ["-c", shellCmd],
            {
              env: { ...process.env, PSIONIC_DAEMON_PORT: String(port) },
              timeout: 8_000
            },
            (err, stdout) => (err ? reject(err) : resolve(stdout))
          )
        })
        const parsedSh = JSON.parse(shOut.trim()) as {
          status: number
          body: { local: { recommendedPackName: string } }
        }
        expect(parsedSh.status).toBe(200)
        expect(parsedSh.body.local.recommendedPackName).toBe("PQ4A Loopback Live")

        // Direct paired HTTP/tunnel dispatch
        const reg2 = await app.handler(
          new Request("http://localhost/api/desktop/hosts/register", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              hostId: "host_tunnel_bob_1",
              hostname: "Bob-Linux-GPU",
              label: "Bob Linux GPU",
              platform: "linux",
              arch: "x64",
              workspaceRoots: ["/home/bob/work"],
              capabilities: ["exec"]
            })
          })
        )
        expect(reg2.status).toBe(200)
        await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_tunnel_bob_1/grants", {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ rights: ["observe", "operate"], ttlSeconds: 3600 })
          })
        )
        app.desktopHub.registerPairedDaemonTunnel?.("acct_bob", "host_tunnel_bob_1", {
          baseUrl: `http://127.0.0.1:${port}`
        })
        const tunnelRes = await app.handler(
          new Request("http://localhost/api/desktop/hosts/host_tunnel_bob_1/setup/status", {
            headers: authHeaders
          })
        )
        expect(tunnelRes.status).toBe(200)
        const tunnelJson = (await tunnelRes.json()) as { local: { recommendedPackName: string } }
        expect(tunnelJson.local.recommendedPackName).toBe("PQ4A Loopback Live")
      } finally {
        await new Promise<void>((resolve) => loopbackServer.close(() => resolve()))
      }
    } finally {
      await app.dispose()
    }
  })
})
