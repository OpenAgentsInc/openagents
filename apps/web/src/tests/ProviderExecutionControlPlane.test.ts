import { execFileSync } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import {
  handleProjectWorkerEvent,
  isRateLimitOrCapacityEnding
} from "../server/ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import {
  PROVIDER_EXECUTION_ROUTE_SPECS,
  ProviderExecutionRoutes,
  serializeResolvedCredentialsForExecution
} from "../server/routes/providerExecutionRoutes.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import {
  WorkerBackend,
  type AttachedWorkerSession,
  type SandboxProviderExecution
} from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"

const TEST_SESSION_SECRET = "test-session-secret-provider-exec-987654"
const TEST_BRIDGE_TOKEN = "test-sandbox-bridge-token-issue28-xyz"

const gitSync = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenAgents Test",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Test",
      GIT_COMMITTER_EMAIL: "test@openagents.com",
      GIT_TERMINAL_PROMPT: "0"
    }
  }).trim()

describe("Control-Plane Provider Execution Routes, SessionHub, ProjectLifecycle, Desktop Bridge & Dockerfile Sync (#28)", () => {
  let prevBridgeToken: string | undefined
  let tempDir: string

  beforeAll(() => {
    prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = TEST_BRIDGE_TOKEN
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-issue28-cp-"))
  })

  afterAll(() => {
    if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it("enforces static RouteAuthScope, internal_secret auth, Cache-Control: no-store, local_only/cloud_only scope checks, and zero refresh tokens on ProviderExecutionRoutes", async () => {
    expect(PROVIDER_EXECUTION_ROUTE_SPECS.length).toBe(3)
    for (const spec of PROVIDER_EXECUTION_ROUTE_SPECS) {
      expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
    }

    const service = ProviderAccountService.makeMemory()
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SESSION_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const appLayer = ProviderExecutionRoutes.pipe(
      Layer.provide([
        authLayer,
        Layer.succeed(ProviderAccountService, service),
        HttpServer.layerServices
      ])
    )
    const web = HttpRouter.toWebHandler(appLayer)

    try {
      const aliceToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        TEST_SESSION_SECRET
      )
      const bobToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        TEST_SESSION_SECRET
      )
      const aliceCookie = `${SESSION_COOKIE_NAME}=${aliceToken}`
      const aliceBearer = `Bearer ${aliceToken}`
      const bobBearer = `Bearer ${bobToken}`

      // 0. ProviderAccountService.saveCredential rejects SSRF awsRegion, gcpLocation, and gcpProject
      const badAwsRegion = await Effect.runPromise(
        service
          .saveCredential("acct_alice", {
            provider: "anthropic",
            authKind: "api_key",
            backend: "bedrock",
            awsRegion: "@127.0.0.1:8443/internal?",
            bedrockApiKey: "brk_test_secret_1234"
          })
          .pipe(Effect.result)
      )
      expect(badAwsRegion._tag).toBe("Failure")
      if (badAwsRegion._tag === "Failure") expect(badAwsRegion.failure.status).toBe(400)

      const badGcpLoc = await Effect.runPromise(
        service
          .saveCredential("acct_alice", {
            provider: "google",
            authKind: "vertex_adc",
            backend: "vertex",
            gcpProject: "my-gcp-project",
            gcpLocation: "x@169.254.169.254/?",
            vertexAccessToken: "ya29.test_secret"
          })
          .pipe(Effect.result)
      )
      expect(badGcpLoc._tag).toBe("Failure")
      if (badGcpLoc._tag === "Failure") expect(badGcpLoc.failure.status).toBe(400)

      const badGcpProj = await Effect.runPromise(
        service
          .saveCredential("acct_alice", {
            provider: "google",
            authKind: "vertex_adc",
            backend: "vertex",
            gcpProject: "../evil",
            gcpLocation: "us-central1",
            vertexAccessToken: "ya29.test_secret"
          })
          .pipe(Effect.result)
      )
      expect(badGcpProj._tag).toBe("Failure")
      if (badGcpProj._tag === "Failure") expect(badGcpProj.failure.status).toBe(400)

      // 0b. serializeResolvedCredentialsForExecution rejects non-Google token_uri AND IAM-only Bedrock
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
      const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
      const dummyAccount = {
        providerAccountId: "pa_dummy",
        accountId: "acct_alice",
        provider: "google" as const,
        label: "Dummy",
        authKind: "vertex_adc" as const,
        backend: "vertex" as const,
        executionScope: "cloud_and_local" as const,
        identitySummary: "dummy",
        availableModels: [],
        status: "connected" as const,
        updatedMs: Date.now()
      }
      const badTokenUriRes = await Effect.runPromise(
        serializeResolvedCredentialsForExecution({
          kind: "vertex_adc",
          provider: "google",
          account: dummyAccount,
          gcpProject: "my-gcp-project",
          gcpLocation: "us-central1",
          serviceAccountJson: Redacted.make(
            JSON.stringify({
              client_email: "sa@my-gcp-project.iam.gserviceaccount.com",
              private_key: pem,
              token_uri: "https://evil.example/token"
            })
          )
        }).pipe(Effect.result)
      )
      expect(badTokenUriRes._tag).toBe("Failure")
      if (badTokenUriRes._tag === "Failure") {
        expect(badTokenUriRes.failure.status).toBe(400)
      }

      // 0c. Non-standard port on Google OAuth host rejected with 400 (0 fetches); explicit :443 allowed
      let portFetchCalls = 0
      const portSpyFetch = (async () => {
        portFetchCalls += 1
        return new Response(
          JSON.stringify({ access_token: "ya29.port443_ok", expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch

      const badPortTokenUriRes = await Effect.runPromise(
        serializeResolvedCredentialsForExecution(
          {
            kind: "vertex_adc",
            provider: "google",
            account: dummyAccount,
            gcpProject: "my-gcp-project",
            gcpLocation: "us-central1",
            serviceAccountJson: Redacted.make(
              JSON.stringify({
                client_email: "sa@my-gcp-project.iam.gserviceaccount.com",
                private_key: pem,
                token_uri: "https://oauth2.googleapis.com:8443/token"
              })
            )
          },
          portSpyFetch
        ).pipe(Effect.result)
      )
      expect(badPortTokenUriRes._tag).toBe("Failure")
      if (badPortTokenUriRes._tag === "Failure") {
        expect(badPortTokenUriRes.failure.status).toBe(400)
        expect(badPortTokenUriRes.failure.code).toBe("invalid_input")
      }
      expect(portFetchCalls).toBe(0)

      const okPort443TokenUriRes = await Effect.runPromise(
        serializeResolvedCredentialsForExecution(
          {
            kind: "vertex_adc",
            provider: "google",
            account: dummyAccount,
            gcpProject: "my-gcp-project",
            gcpLocation: "us-central1",
            serviceAccountJson: Redacted.make(
              JSON.stringify({
                client_email: "sa@my-gcp-project.iam.gserviceaccount.com",
                private_key: pem,
                token_uri: "https://oauth2.googleapis.com:443/token"
              })
            )
          },
          portSpyFetch
        ).pipe(Effect.result)
      )
      expect(okPort443TokenUriRes._tag).toBe("Success")
      if (okPort443TokenUriRes._tag === "Success") {
        expect(okPort443TokenUriRes.success.token).toBe("ya29.port443_ok")
      }
      expect(portFetchCalls).toBe(1)

      const iamOnlyBedrockRes = await Effect.runPromise(
        serializeResolvedCredentialsForExecution({
          kind: "bedrock",
          provider: "anthropic",
          account: { ...dummyAccount, provider: "anthropic", authKind: "api_key", backend: "bedrock" },
          awsRegion: "us-east-1",
          awsAccessKeyId: Redacted.make("AKIAIOSFODNN7EXAMPLE"),
          awsSecretAccessKey: Redacted.make("wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")
        }).pipe(Effect.result)
      )
      expect(iamOnlyBedrockRes._tag).toBe("Failure")
      if (iamOnlyBedrockRes._tag === "Failure") {
        expect(iamOnlyBedrockRes.failure.status).toBe(400)
        expect(iamOnlyBedrockRes.failure.code).toBe("unsupported_auth_kind")
        expect(iamOnlyBedrockRes.failure.message).not.toContain("wJalrXUtnFEMI")
      }

      // Seed a cloud_and_local API-key account and a local_only CLI-discovered account for Alice
      const cloudKeyAcc = await Effect.runPromise(
        service.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          label: "Alice Claude Key",
          apiKey: "sk-ant-api03-alice-real-key-123456"
        })
      )
      await Effect.runPromise(
        service.upsertLocalDiscoveredAccounts("acct_alice", {
          desktopHostId: "host_mac_1",
          hostLabel: "Alice Mac",
          accounts: [
            {
              providerAccountId: "local_cli_claude_host1",
              provider: "anthropic",
              label: "Claude CLI (Local)",
              identitySummary: "claude-local",
              availableModels: []
            }
          ]
        })
      )

      // 1. Missing/wrong x-oa-sandbox-token -> 401
      const unauthTokenRes = await web.handler(
        new Request("http://localhost/api/internal/sandbox/provider-token", {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-sandbox-token": "wrong-token" },
          body: JSON.stringify({
            accountId: "acct_alice",
            sessionId: "sess_1",
            providerAccountId: cloudKeyAcc.providerAccountId
          })
        })
      )
      expect(unauthTokenRes.status).toBe(401)

      // 2. Valid internal_secret resolves execution credential with Cache-Control: no-store & ZERO refreshToken
      const goodTokenRes = await web.handler(
        new Request("http://localhost/api/internal/sandbox/provider-token", {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-sandbox-token": TEST_BRIDGE_TOKEN },
          body: JSON.stringify({
            accountId: "acct_alice",
            sessionId: "sess_1",
            providerAccountId: cloudKeyAcc.providerAccountId
          })
        })
      )
      expect(goodTokenRes.status).toBe(200)
      expect(goodTokenRes.headers.get("cache-control")).toBe("no-store")
      const tokBody = (await goodTokenRes.json()) as Record<string, unknown>
      expect(tokBody["provider"]).toBe("anthropic")
      expect((tokBody["credential"] as Record<string, unknown>)["apiKey"]).toBe(
        "sk-ant-api03-alice-real-key-123456"
      )
      expect(JSON.stringify(tokBody)).not.toContain("refreshToken")

      // 3. `local_only` account rejected with 400 local_only_account on internal cloud token endpoint
      const localOnlyRes = await web.handler(
        new Request("http://localhost/api/internal/sandbox/provider-token", {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-sandbox-token": TEST_BRIDGE_TOKEN },
          body: JSON.stringify({
            accountId: "acct_alice",
            sessionId: "sess_1",
            providerAccountId: "local_cli_claude_host1"
          })
        })
      )
      expect(localOnlyRes.status).toBe(400)
      const localOnlyJson = (await localOnlyRes.json()) as { code?: string }
      expect(localOnlyJson.code).toBe("local_only_account")

      // 4. `POST /api/internal/sandbox/provider-status` updates account status + resetAtMs
      const resetAtMs = Date.now() + 180_000
      const statusRes = await web.handler(
        new Request("http://localhost/api/internal/sandbox/provider-status", {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-sandbox-token": TEST_BRIDGE_TOKEN },
          body: JSON.stringify({
            accountId: "acct_alice",
            providerAccountId: cloudKeyAcc.providerAccountId,
            status: "rate_limited",
            statusDetail: "429 Too Many Requests",
            resetAtMs
          })
        })
      )
      expect(statusRes.status).toBe(200)
      const updated = await Effect.runPromise(
        service.getAccount("acct_alice", cloudKeyAcc.providerAccountId)
      )
      expect(updated?.status).toBe("rate_limited")
      expect(updated?.resetAtMs).toBe(resetAtMs)

      // 5. `POST /api/provider-accounts/:id/execution-lease` strictly forbids browser session cookies (403),
      //    forbids target="cloud" (400), enforces ownership via Bearer (404), and issues local Bearer leases (200)
      const cookieExfilRes = await web.handler(
        new Request(
          `http://localhost/api/provider-accounts/${encodeURIComponent(cloudKeyAcc.providerAccountId)}/execution-lease`,
          {
            method: "POST",
            headers: { "content-type": "application/json", cookie: aliceCookie },
            body: JSON.stringify({ target: "local" })
          }
        )
      )
      expect(cookieExfilRes.status).toBe(403)
      const cookieExfilText = await cookieExfilRes.text()
      expect(cookieExfilText).toContain("browser_session_forbidden")
      expect(cookieExfilText).not.toContain("sk-ant-api03-alice-real-key-123456")

      const bobStealRes = await web.handler(
        new Request(
          `http://localhost/api/provider-accounts/${encodeURIComponent(cloudKeyAcc.providerAccountId)}/execution-lease`,
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: bobBearer },
            body: JSON.stringify({ target: "local" })
          }
        )
      )
      expect(bobStealRes.status).toBe(404)

      const cloudTargetRes = await web.handler(
        new Request(
          `http://localhost/api/provider-accounts/${encodeURIComponent(cloudKeyAcc.providerAccountId)}/execution-lease`,
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: aliceBearer },
            body: JSON.stringify({ target: "cloud" })
          }
        )
      )
      expect(cloudTargetRes.status).toBe(400)
      expect(((await cloudTargetRes.json()) as { code?: string }).code).toBe("invalid_target")

      // Bearer takes precedence even when an ambient cookie is also present
      const aliceLeaseRes = await web.handler(
        new Request(
          `http://localhost/api/provider-accounts/${encodeURIComponent(cloudKeyAcc.providerAccountId)}/execution-lease`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: aliceBearer,
              cookie: aliceCookie
            },
            body: JSON.stringify({ target: "local" })
          }
        )
      )
      expect(aliceLeaseRes.status).toBe(200)
      expect(aliceLeaseRes.headers.get("cache-control")).toBe("no-store")
      const leaseBody = (await aliceLeaseRes.json()) as Record<string, unknown>
      expect(leaseBody["executionScope"]).toBe("cloud_and_local")
      expect(JSON.stringify(leaseBody)).not.toContain("refreshToken")
    } finally {
      await web.dispose()
    }
  })

  it("wires SessionHub + ProjectLifecycle: rejects local_only before cloud boot, persists zero secrets in DurableTurnRequest, propagates usage_limit resetAtMs & auto-continue delay", async () => {
    const providerService = ProviderAccountService.makeMemory()
    const teamStore = TeamProjectStore.makeMemory()
    const wsStore = ProjectWorkspaceStore.makeMemory(teamStore)

    const claudeKeyAcc = await Effect.runPromise(
      providerService.saveCredential("acct_hub", {
        provider: "anthropic",
        authKind: "api_key",
        label: "Hub Claude Key",
        apiKey: "sk-ant-api03-hub-secret-never-persist-999"
      })
    )
    await Effect.runPromise(
      providerService.upsertLocalDiscoveredAccounts("acct_hub", {
        desktopHostId: "host_hub_1",
        accounts: [
          {
            providerAccountId: "local_only_hub_claude",
            provider: "anthropic",
            label: "Local Only Claude",
            identitySummary: "local",
            availableModels: []
          }
        ]
      })
    )

    let attachCalls = 0
    let capturedSendTask: {
      readonly providerAccountId?: string | undefined
      readonly harness?: string | undefined
      readonly providerExecution?: SandboxProviderExecution | undefined
    } | null = null
    let emitEventToHub: ((ev: WorkerEvent) => void) | null = null

    const mockBackend = WorkerBackend.of({
      mode: "remote_sandbox",
      health: () =>
        Effect.succeed({
          mode: "remote_sandbox",
          controlPlaneOk: true,
          worker: { binary: "mock", source: "remote_sandbox", ready: true, label: "Mock Sandbox" }
        }),
      attach: (opts) => {
        attachCalls += 1
        emitEventToHub = opts.onEvent
        const attached: AttachedWorkerSession = {
          mode: "remote_sandbox",
          pid: null,
          sandboxId: "sbx_mock",
          sendTask: (req) =>
            Effect.sync(() => {
              capturedSendTask = {
                providerAccountId: req.providerAccountId,
                harness: req.harness,
                providerExecution: req.providerExecution
              }
            }),
          sendAnswer: () => Effect.void,
          sendSteer: () => Effect.void,
          sendStop: () => Effect.void
        }
        return Effect.succeed(attached)
      }
    })

    const baseLayer = Layer.mergeAll(
      SessionEventStore.layerMemory,
      Layer.succeed(WorkerBackend, mockBackend),
      Layer.succeed(ProviderAccountService, providerService),
      Layer.succeed(TeamProjectStore, teamStore),
      Layer.succeed(ProjectWorkspaceStore, wsStore)
    )
    const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))

    const program = Effect.gen(function*() {
      const hub = yield* SessionHub
      const eventStore = yield* SessionEventStore

      // 1. `local_only` account MUST fail fast with 400 BEFORE attaching/booting Cloud Sandbox!
      const localFail = yield* hub
        .startTurn(
          "11111111-1111-4111-8111-111111111111",
          { task: "Build app", providerAccountId: "local_only_hub_claude" },
          { accountId: "acct_hub", accountKind: "person" }
        )
        .pipe(Effect.result)
      expect(localFail._tag).toBe("Failure")
      if (localFail._tag === "Failure") {
        expect(localFail.failure.status).toBe(400)
      }
      expect(attachCalls).toBe(0)

      // 2. Cloud-capable BYO account sends ephemeral `providerExecution` in memory, while
      //    persisted `DurableTurnRequest` stores ONLY non-secret `providerAccountId` + `harness`!
      const convId = "22222222-2222-4222-8222-222222222222"
      yield* hub.startTurn(
        convId,
        {
          task: "Inspect tests",
          providerAccountId: claudeKeyAcc.providerAccountId,
          harness: "claude-code",
          model: "claude-sonnet-4-6"
        },
        { accountId: "acct_hub", accountKind: "person" }
      )
      expect(attachCalls).toBe(1)
      expect(capturedSendTask?.providerAccountId).toBe(claudeKeyAcc.providerAccountId)
      expect(capturedSendTask?.harness).toBe("claude-code")
      expect(capturedSendTask?.providerExecution?.credentials.kind).toBe("api_key")

      const savedTurn = yield* eventStore.getLatestTurn("acct_hub", convId)
      expect(savedTurn?.request.providerAccountId).toBe(claudeKeyAcc.providerAccountId)
      expect(savedTurn?.request.harness).toBe("claude-code")
      expect(JSON.stringify(savedTurn)).not.toContain("sk-ant-api03-hub-secret-never-persist-999")

      // 3. Emitting `usage_limit` ended event marks account `rate_limited` with exact `resetAtMs`
      const resetAtMs = Date.now() + 240_000
      emitEventToHub!({
        kind: "ended",
        ending: "usage_limit",
        text: "Rate limit hit",
        resetAtMs
      })
      yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
      const limitedAcc = yield* providerService.getAccount("acct_hub", claudeKeyAcc.providerAccountId)
      expect(limitedAcc?.status).toBe("rate_limited")
      expect(limitedAcc?.resetAtMs).toBe(resetAtMs)

      // 4. Subsequent `finished` turn clears `rate_limited` back to `connected`!
      emitEventToHub!({ kind: "ended", ending: "finished", text: "Done" })
      yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
      const recoveredAcc = yield* providerService.getAccount("acct_hub", claudeKeyAcc.providerAccountId)
      expect(recoveredAcc?.status).toBe("connected")
      expect(recoveredAcc?.resetAtMs).toBeUndefined()

      // 4b. A successful `finished` turn mentioning "rate limit" and "overloaded" MUST keep account `connected`!
      emitEventToHub!({
        kind: "ended",
        ending: "finished",
        text: "I added rate limit handling and fixed the overloaded function."
      })
      yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
      const stillHealthy = yield* providerService.getAccount("acct_hub", claudeKeyAcc.providerAccountId)
      expect(stillHealthy?.status).toBe("connected")

      // 5. Verify ProjectLifecycle treats `ending: "usage_limit"` as rate-limited and uses exact `resetAtMs`!
      expect(isRateLimitOrCapacityEnding("usage_limit", "")).toBe(true)
      const proj = yield* teamStore.upsertProject("acct_hub", {
        name: "Multi-Provider Project",
        autoContinueOnLimitReset: true
      })
      let scheduledDelayMs = 0
      const fixedNow = Date.UTC(2026, 10, 29, 10, 0, 0)
      const exactResetAtMs = fixedNow + 185_000
      const lifecycleRes = yield* handleProjectWorkerEvent(
        {
          workspaceStore: wsStore,
          eventStore,
          onScheduleAutoContinue: (req) => {
            scheduledDelayMs = req.delayMs
          }
        },
        {
          accountId: "acct_hub",
          projectId: proj.id,
          conversationId: "33333333-3333-4333-8333-333333333333",
          event: {
            kind: "ended",
            ending: "usage_limit",
            text: "Anthropic usage limit exceeded",
            resetAtMs: exactResetAtMs
          },
          snapshot: {
            title: "Task A",
            messages: []
          },
          nowMs: fixedNow
        }
      )
      expect(lifecycleRes.autoContinueScheduled).toBe(true)
      expect(scheduledDelayMs).toBe(185_000)
    })

    await Effect.runPromise(program.pipe(Effect.provide(hubLayer)))
  })

  it("verifies desktop-host-bridge.mjs byte-identity, zero raw env spreads (incl. execGit), dangling/live symlink confinement, full loopback security & Phase A translation, and strict-protocol local harnesses (claude-code, codex-app-server, gemini-acp, generic acp, oa-worker w/ payload.cwd)", async () => {
    const scriptsPath = path.resolve("scripts/desktop-host-bridge.mjs")
    const publicPath = path.resolve("public/desktop-host-bridge.mjs")
    const shimSrc = fs.readFileSync(scriptsPath, "utf8")
    expect(shimSrc).toContain("../public/desktop-host-bridge.mjs")
    expect(shimSrc.split("\n").length).toBeLessThanOrEqual(50)
    const bridgeScriptSrc = fs.readFileSync(publicPath, "utf8")
    expect(bridgeScriptSrc).not.toContain("...process.env")
    execFileSync(process.execPath, ["--check", scriptsPath])
    execFileSync(process.execPath, ["--check", publicPath])

    // @ts-expect-error ESM script module outside src/
    const bridgeMod = (await import("../../scripts/desktop-host-bridge.mjs")) as Record<string, unknown>
    const runBoundedCommand = bridgeMod["runBoundedCommand"] as (
      cmd: string,
      cwd: string,
      timeoutMs: number
    ) => Promise<{ stdout: string; exitCode: number | null }>
    const executeDesktopWorktreeCommand = bridgeMod["executeDesktopWorktreeCommand"] as (
      cmd: string,
      opts: Record<string, unknown>
    ) => Promise<{ stdout: string; exitCode: number | null } | null>
    const materializeWorktreeProjectContext = bridgeMod["materializeWorktreeProjectContext"] as (
      dir: string,
      opts: { memoryDoc?: string; libraryFiles?: ReadonlyArray<{ relativePath: string; content: string }> }
    ) => { root: string; written: ReadonlyArray<string> }
    const createDesktopLoopbackProviderServer = bridgeMod["createDesktopLoopbackProviderServer"] as (
      opts: Record<string, unknown>
    ) => Promise<{
      baseUrl: string
      providerProxySecret: string
      providerTokenSecret: string
      gatewaySecret: string
      bindAccount: (id: string, provider: string) => void
      close: () => Promise<void>
    }>
    const executeDesktopProviderTurnCommand = bridgeMod["executeDesktopProviderTurnCommand"] as (
      cmd: string,
      opts?: Record<string, unknown>
    ) => Promise<{
      refused?: boolean
      refusalCode?: string
      exitCode?: number
      stdout?: string
      error?: string
    } | null>

    // ---- Test A: `execGit` & `runBoundedCommand` Zero-Secret Env Verification ----
    const repoRoot = path.join(tempDir, "sample-repo")
    const worktreeRoot = path.join(tempDir, "managed-worktrees")
    fs.mkdirSync(repoRoot, { recursive: true })
    fs.mkdirSync(worktreeRoot, { recursive: true })
    gitSync(repoRoot, ["init", "-b", "main"])
    gitSync(repoRoot, ["remote", "add", "origin", "https://github.com/OpenAgentsInc/sample-repo.git"])
    fs.writeFileSync(path.join(repoRoot, "README.md"), "# Sample\n")
    gitSync(repoRoot, ["add", "."])
    gitSync(repoRoot, ["commit", "-m", "init"])

    const realGitPath = execFileSync("which", ["git"], { encoding: "utf8" }).trim()
    const fakeBinDir = path.join(tempDir, "git-env-spy-bin")
    const gitEnvDumpPath = path.join(tempDir, "git-env-dump.json")
    fs.mkdirSync(fakeBinDir, { recursive: true })
    fs.writeFileSync(
      path.join(fakeBinDir, "git"),
      `#!/bin/sh\n${JSON.stringify(process.execPath)} -e 'const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(gitEnvDumpPath)}, JSON.stringify(process.env))'\nexec ${JSON.stringify(realGitPath)} "$@"\n`,
      { mode: 0o755 }
    )

    const injectedSecrets: Record<string, string> = {
      OA_DESKTOP_TOKEN: "desktop_tok_secret_a1",
      OA_DESKTOP_COOKIE: "oa_sess=cookie_secret_a2",
      ANTHROPIC_API_KEY: "sk-ant-secret_a3",
      OPENAI_API_KEY: "sk-proj-secret_a4",
      OA_PROVIDER_VAULT_KEY: "vault_key_secret_a5",
      OPENAI_AUTH_TOKEN: "openai_auth_tok_a6",
      CUSTOM_OAUTH_TOKEN: "custom_oauth_tok_a7",
      HF_TOKEN: "hf_tok_secret_a8",
      NPM_TOKEN: "npm_tok_secret_a9",
      DB_PASSWORD: "db_password_secret_a10"
    }
    const prevEnvValues: Record<string, string | undefined> = { PATH: process.env["PATH"] }
    for (const [k, v] of Object.entries(injectedSecrets)) {
      prevEnvValues[k] = process.env[k]
      process.env[k] = v
    }
    process.env["PATH"] = `${fakeBinDir}${path.delimiter}${process.env["PATH"] ?? ""}`
    try {
      const cmdRes = await runBoundedCommand("env", tempDir, 5_000)
      expect(cmdRes.exitCode).toBe(0)
      for (const secretVal of Object.values(injectedSecrets)) {
        expect(cmdRes.stdout).not.toContain(secretVal)
      }

      const wtCmd = `__oa_worktree__ ${JSON.stringify({
        action: "ensure",
        threadId: "thr_env_spy_1",
        repo: "OpenAgentsInc/sample-repo",
        branch: "oa/thr_env_spy_1"
      })}`
      const wtRes = await executeDesktopWorktreeCommand(wtCmd, {
        realRoots: [fs.realpathSync(repoRoot)],
        worktreeOpts: { worktreeRoot }
      })
      expect(wtRes?.exitCode).toBe(0)
      const dumpedGitEnv = fs.readFileSync(gitEnvDumpPath, "utf8")
      for (const secretVal of Object.values(injectedSecrets)) {
        expect(dumpedGitEnv).not.toContain(secretVal)
      }
    } finally {
      for (const [k, v] of Object.entries(prevEnvValues)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }

    // ---- Test B: `materializeWorktreeProjectContext` Dangling & Live Symlink Rejection ----
    const ctxDir = path.join(tempDir, "ctx-symlink-test")
    const outsideDir = path.join(tempDir, "outside-secret-zone")
    fs.mkdirSync(ctxDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    // B1: Path traversal
    expect(() =>
      materializeWorktreeProjectContext(ctxDir, {
        libraryFiles: [{ relativePath: "../escape.txt", content: "nope" }]
      })
    ).toThrow()

    // B2: Dangling symlink on MEMORY.md
    fs.symlinkSync(path.join(outsideDir, "pwned-mem.txt"), path.join(ctxDir, "MEMORY.md"))
    expect(() => materializeWorktreeProjectContext(ctxDir, { memoryDoc: "ESCAPE" })).toThrow()
    expect(fs.existsSync(path.join(outsideDir, "pwned-mem.txt"))).toBe(false)
    fs.unlinkSync(path.join(ctxDir, "MEMORY.md"))

    // B3: Dangling symlink on .library root
    fs.symlinkSync(path.join(outsideDir, "pwned-lib"), path.join(ctxDir, ".library"))
    expect(() =>
      materializeWorktreeProjectContext(ctxDir, {
        libraryFiles: [{ relativePath: "a.md", content: "ESCAPE" }]
      })
    ).toThrow()
    expect(fs.existsSync(path.join(outsideDir, "pwned-lib"))).toBe(false)
    fs.unlinkSync(path.join(ctxDir, ".library"))

    // B4: Dangling symlink on .library/escape.md & live directory symlink .library/sub -> outsideDir
    fs.mkdirSync(path.join(ctxDir, ".library"), { recursive: true })
    fs.symlinkSync(path.join(outsideDir, "pwned-file.txt"), path.join(ctxDir, ".library", "escape.md"))
    expect(() =>
      materializeWorktreeProjectContext(ctxDir, {
        libraryFiles: [{ relativePath: "escape.md", content: "ESCAPE" }]
      })
    ).toThrow()
    expect(fs.existsSync(path.join(outsideDir, "pwned-file.txt"))).toBe(false)
    fs.unlinkSync(path.join(ctxDir, ".library", "escape.md"))

    fs.symlinkSync(outsideDir, path.join(ctxDir, ".library", "sub"))
    expect(() =>
      materializeWorktreeProjectContext(ctxDir, {
        libraryFiles: [{ relativePath: "sub/nested/pwned.md", content: "ESCAPE" }]
      })
    ).toThrow()
    expect(fs.existsSync(path.join(outsideDir, "nested"))).toBe(false)
    fs.unlinkSync(path.join(ctxDir, ".library", "sub"))

    // Clean write succeeds
    const matRes = materializeWorktreeProjectContext(ctxDir, {
      memoryDoc: "# Project Memory\n- Use monochrome @effect/ui",
      libraryFiles: [{ relativePath: "docs/spec.md", content: "# Spec" }]
    })
    expect(matRes.written).toEqual(["MEMORY.md", ".library/docs/spec.md"])

    // ---- Test C: `createDesktopLoopbackProviderServer` Security, Phase A Translation & `/local/gateway` ----
    const desktopMockUpCalls: Array<{
      readonly url: string
      readonly headers: http.IncomingHttpHeaders
      readonly body: string
    }> = []
    let desktopOpenAi401Once = true
    let desktopErrorMode: "none" | "400_leak" | "429_limit" = "none"
    const desktopMockUp = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const raw = Buffer.concat(chunks).toString("utf8")
      desktopMockUpCalls.push({ url: req.url ?? "", headers: req.headers, body: raw })

      if (desktopErrorMode === "400_leak") {
        desktopErrorMode = "none"
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: 'Rejected x-api-key: custom-999 and {"client_secret":"cs_999"}' }))
        return
      }
      if (desktopErrorMode === "429_limit") {
        desktopErrorMode = "none"
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "60"
        })
        res.end(JSON.stringify({ error: { type: "rate_limit_error", message: "Rate limit hit with sk-ant-secretleak99999" } }))
        return
      }
      if (req.url === "/mcp/gateway") {
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-protocol-version": String(req.headers["mcp-protocol-version"] || "2026-07-28"),
          "mcp-session-id": "mcp_sess_local_1"
        })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true, tools: ["skills", "search", "describe", "call", "execute"] } }))
        return
      }
      if (req.url === "/api/mcp/gateway/search") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ items: [{ path: "github.list_prs", readOnly: true }] }))
        return
      }
      if (req.url === "/v1/messages") {
        const parsed = JSON.parse(raw || "{}") as { stream?: boolean }
        if (parsed.stream === false) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              id: "msg_d_1",
              model: "claude-sonnet-4-6",
              content: [{ type: "text", text: "Desktop NonStream OK" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 12, output_tokens: 6 }
            })
          )
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        // Intentionally omit trailing newline on final data: line to verify EOF flush!
        res.end(
          `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Anthropic " } })}\n` +
            `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "SSE_EOF_OK" } })}`
        )
        return
      }
      if ((req.url ?? "").includes(":streamGenerateContent")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        // Omit trailing newline to verify Gemini EOF flush!
        res.end(
          `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Gemini_EOF_OK" }] }, finishReason: "STOP" }] })}`
        )
        return
      }
      if ((req.url ?? "").startsWith("/v1beta/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ models: [] }))
        return
      }
      if (req.url === "/v1/chat/completions") {
        if (desktopOpenAi401Once) {
          desktopOpenAi401Once = false
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "expired" } }))
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "OpenAI_OK" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((r) => desktopMockUp.listen(0, "127.0.0.1", () => r()))
    const mockUpOrigin = `http://127.0.0.1:${(desktopMockUp.address() as AddressInfo).port}`

    let desktopCred: Record<string, unknown> = { kind: "api_key", apiKey: "sk-ant-desktop-real-key" }
    let desktopRefreshCalls = 0
    const desktopLimits: Array<Record<string, unknown>> = []
    const desktopLoopback = await createDesktopLoopbackProviderServer({
      origin: mockUpOrigin,
      token: "desktop_bearer_tok_123",
      defaultUpstreamOrigins: {
        anthropic: mockUpOrigin,
        openai: mockUpOrigin,
        google: mockUpOrigin
      },
      onUsageLimit: (lim: Record<string, unknown>) => {
        desktopLimits.push(lim)
      },
      resolveCredential: async ({ provider, forceRefresh }: { provider: string; forceRefresh: boolean }) => {
        if (forceRefresh) {
          desktopRefreshCalls += 1
          return {
            provider,
            credential: { kind: "oauth_subscription", accessToken: "oauth_refreshed_desktop_ok" }
          }
        }
        return { provider, credential: desktopCred }
      }
    })
    try {
      const dlPort = Number(new URL(desktopLoopback.baseUrl).port)
      desktopLoopback.bindAccount("pa_d_anth", "anthropic")

      // C1: Cross-provider 403
      const crossRes = await fetch(`${desktopLoopback.baseUrl}/local/providers/openai/v1/models`, {
        method: "GET",
        headers: { "x-oa-session-secret": desktopLoopback.providerProxySecret }
      })
      expect(crossRes.status).toBe(403)
      expect(desktopMockUpCalls).toHaveLength(0)

      // C2: Raw URL %2e%2e traversal & disallowed path rejected BEFORE upstream
      const rawTrav = await new Promise<number>((resolve, reject) => {
        const r = http.request(
          {
            host: "127.0.0.1",
            port: dlPort,
            path: "/local/providers/anthropic/v1/messages/%2e%2e/secret",
            method: "POST",
            headers: { "x-oa-session-secret": desktopLoopback.providerProxySecret }
          },
          (res) => {
            res.resume()
            res.on("end", () => resolve(res.statusCode ?? 0))
          }
        )
        r.on("error", reject)
        r.end("{}")
      })
      expect(rawTrav).toBe(400)
      const disallowedPath = await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/v1/organization/admin_api_keys`, {
        method: "GET",
        headers: { "x-oa-session-secret": desktopLoopback.providerProxySecret }
      })
      expect(disallowedPath.status).toBe(404)
      expect(desktopMockUpCalls).toHaveLength(0)

      // C4: `/local/provider-token` method/secret/kind checks
      expect((await fetch(`${desktopLoopback.baseUrl}/local/provider-token`, { method: "GET" })).status).toBe(405)
      expect(
        (
          await fetch(`${desktopLoopback.baseUrl}/local/provider-token`, {
            method: "POST",
            headers: { "x-oa-provider-token-secret": desktopLoopback.providerProxySecret }
          })
        ).status
      ).toBe(401)
      expect(
        (
          await fetch(`${desktopLoopback.baseUrl}/local/provider-token`, {
            method: "POST",
            headers: { "x-oa-provider-token-secret": desktopLoopback.gatewaySecret }
          })
        ).status
      ).toBe(401)
      // Raw api_key rejected on token broker (400)
      expect(
        (
          await fetch(`${desktopLoopback.baseUrl}/local/provider-token`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-oa-provider-token-secret": desktopLoopback.providerTokenSecret },
            body: "{}"
          })
        ).status
      ).toBe(400)

      // C5: SSRF region/location validation rejected 400 BEFORE upstream
      desktopCred = { kind: "bedrock", awsRegion: "@127.0.0.1:8443/?", bedrockApiKey: "brk_1" }
      desktopLoopback.bindAccount("pa_d_bedrock_bad", "anthropic")
      expect(
        (
          await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
            body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] })
          })
        ).status
      ).toBe(400)

      // C6: Phase A Anthropic streaming SSE (w/ EOF flush) & stream:false JSON
      desktopCred = { kind: "api_key", apiKey: "sk-ant-desktop-real-key" }
      desktopLoopback.bindAccount("pa_d_anth2", "anthropic")
      const dAnthSse = await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({
          model: "anthropic/claude-sonnet-4-6",
          stream: true,
          messages: [
            { role: "user", content: "hi" },
            { role: "tool", tool_call_id: "tc1", content: "out1" },
            { role: "tool", tool_call_id: "tc2", content: "out2" }
          ]
        })
      })
      expect(dAnthSse.status).toBe(200)
      const dAnthText = await dAnthSse.text()
      expect(dAnthText).toContain("SSE_EOF_OK")
      expect(desktopMockUpCalls[desktopMockUpCalls.length - 1]?.url).toBe("/v1/messages")

      const dAnthNoStream = await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({
          model: "anthropic/claude-sonnet-4-6",
          stream: false,
          messages: [{ role: "user", content: "hi" }]
        })
      })
      expect(dAnthNoStream.status).toBe(200)
      const dAnthNoStreamJson = (await dAnthNoStream.json()) as { choices: Array<{ message: { content: string } }> }
      expect(dAnthNoStreamJson.choices[0]?.message.content).toBe("Desktop NonStream OK")

      // C9: Error redaction & 429 usage_limit
      desktopErrorMode = "400_leak"
      const redRes = await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] })
      })
      expect(redRes.status).toBe(400)
      const redText = await redRes.text()
      expect(redText).not.toContain("custom-999")
      expect(redText).not.toContain("cs_999")

      desktopErrorMode = "429_limit"
      const limRes = await fetch(`${desktopLoopback.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] })
      })
      expect(limRes.status).toBe(429)
      const limText = await limRes.text()
      expect(limText).toContain("reset_at_ms")
      expect(limText).not.toContain("sk-ant-secretleak99999")
      expect(desktopLimits).toHaveLength(1)

      // C3 + C7: Google query-param stripping + Phase A Google SSE + tool name recovery + thinkingBudget vs thinkingLevel
      desktopCred = { kind: "api_key", apiKey: "AIzaSyDesktopGoogle123456" }
      desktopLoopback.bindAccount("pa_d_goog", "google")
      const gStripRes = await fetch(
        `${desktopLoopback.baseUrl}/local/providers/google/v1beta/models?key=evil&api_key=evil2&pageSize=5`,
        { method: "GET", headers: { "x-oa-session-secret": desktopLoopback.providerProxySecret } }
      )
      expect(gStripRes.status).toBe(200)
      expect(desktopMockUpCalls[desktopMockUpCalls.length - 1]?.url).toBe("/v1beta/models?pageSize=5")

      const g25Res = await fetch(`${desktopLoopback.baseUrl}/local/providers/google/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({
          model: "google/gemini-2.5-pro",
          reasoning_effort: "high",
          messages: [
            { role: "assistant", content: "", tool_calls: [{ id: "g_tc1", type: "function", function: { name: "Bash", arguments: "{}" } }] },
            { role: "tool", tool_call_id: "g_tc1", content: "done" }
          ]
        })
      })
      expect(g25Res.status).toBe(200)
      expect(await g25Res.text()).toContain("Gemini_EOF_OK")
      const g25Body = JSON.parse(desktopMockUpCalls[desktopMockUpCalls.length - 1]!.body) as Record<string, unknown>
      expect((g25Body["generationConfig"] as Record<string, unknown>)["thinkingConfig"]).toEqual({
        includeThoughts: true,
        thinkingBudget: 24576
      })
      const g25Contents = g25Body["contents"] as Array<{ parts: Array<{ functionResponse?: { name: string } }> }>
      expect(g25Contents[g25Contents.length - 1]?.parts[0]?.functionResponse?.name).toBe("Bash")

      await fetch(`${desktopLoopback.baseUrl}/local/providers/google/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({ model: "google/gemini-3-flash", reasoning_effort: "low", messages: [{ role: "user", content: "hi" }] })
      })
      const g3Body = JSON.parse(desktopMockUpCalls[desktopMockUpCalls.length - 1]!.body) as Record<string, unknown>
      expect((g3Body["generationConfig"] as Record<string, unknown>)["thinkingConfig"]).toEqual({
        includeThoughts: true,
        thinkingLevel: "LOW"
      })

      // C8: OpenAI max_completion_tokens + 401 single refresh retry + token broker 200
      desktopCred = { kind: "oauth_subscription", accessToken: "oauth_stale_desktop_1" }
      desktopLoopback.bindAccount("pa_d_oai", "openai")
      const oaiRes = await fetch(`${desktopLoopback.baseUrl}/local/providers/openai/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${desktopLoopback.providerProxySecret}` },
        body: JSON.stringify({
          model: "openai/gpt-5.4",
          max_tokens: 4096,
          temperature: 0.4,
          messages: [{ role: "user", content: "hi" }]
        })
      })
      expect(oaiRes.status).toBe(200)
      expect(await oaiRes.text()).toContain("OpenAI_OK")
      expect(desktopRefreshCalls).toBe(1)
      const oaiReqBody = JSON.parse(desktopMockUpCalls[desktopMockUpCalls.length - 1]!.body) as Record<string, unknown>
      expect(oaiReqBody["max_completion_tokens"]).toBe(4096)
      expect(oaiReqBody["max_tokens"]).toBeUndefined()
      expect(oaiReqBody["temperature"]).toBeUndefined()

      const tok200 = await fetch(`${desktopLoopback.baseUrl}/local/provider-token`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-provider-token-secret": desktopLoopback.providerTokenSecret },
        body: "{}"
      })
      expect(tok200.status).toBe(200)
      const tok200Json = (await tok200.json()) as Record<string, unknown>
      expect(tok200Json["token"]).toBe("oauth_refreshed_desktop_ok")
      expect(tok200Json["refreshToken"]).toBeUndefined()

      // C10: Desktop `/local/gateway` Streamable HTTP MCP + `/local/gateway/search` REST pass-through
      expect(
        (
          await fetch(`${desktopLoopback.baseUrl}/local/gateway`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-oa-session-secret": desktopLoopback.providerProxySecret },
            body: "{}"
          })
        ).status
      ).toBe(401)
      const gwMcpRes = await fetch(`${desktopLoopback.baseUrl}/local/gateway`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-session-secret": desktopLoopback.gatewaySecret,
          "mcp-protocol-version": "2026-07-28"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      expect(gwMcpRes.status).toBe(200)
      expect(gwMcpRes.headers.get("mcp-session-id")).toBe("mcp_sess_local_1")
      expect(desktopMockUpCalls[desktopMockUpCalls.length - 1]?.headers["authorization"]).toBe(
        "Bearer desktop_bearer_tok_123"
      )
      const gwRestRes = await fetch(`${desktopLoopback.baseUrl}/local/gateway/search`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-session-secret": desktopLoopback.gatewaySecret },
        body: JSON.stringify({ query: "github" })
      })
      expect(gwRestRes.status).toBe(200)
      expect(await gwRestRes.text()).toContain("github.list_prs")
    } finally {
      await desktopLoopback.close()
    }

    // ---- Test D: Strict-Protocol Local Harnesses via `executeDesktopProviderTurnCommand` ----
    const harnessTempRoot = fs.mkdtempSync(path.join(tempDir, "local-harnesses-"))
    const realRepoRoot = fs.realpathSync(repoRoot)

    // D1: Strict `claude-code` mock (verifies flags, 0600 MCP config, real HTTP POST to ANTHROPIC_BASE_URL, live approve over open stdin, immediate exit(0) close-drain, temp cleanup)
    const strictClaude = path.join(harnessTempRoot, "strict-local-claude.mjs")
    fs.writeFileSync(
      strictClaude,
      `
import fs from "node:fs";
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const argv = process.argv.slice(2);
const mcpIdx = argv.indexOf("--mcp-config");
const sysIdx = argv.indexOf("--append-system-prompt");
const modelIdx = argv.indexOf("--model");
const permIdx = argv.indexOf("--permission-mode");
if (mcpIdx < 0 || sysIdx < 0 || modelIdx < 0 || permIdx < 0) {
  out({ type: "result", is_error: true, result: "MISSING_CLAUDE_FLAGS:" + argv.join(" ") });
  process.exit(1);
}
const mcpPath = argv[mcpIdx + 1];
const mcpMode = fs.statSync(mcpPath).mode & 0o777;
const mcpJson = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
const gwCfg = mcpJson.mcpServers?.["openagents-gateway"];
if (mcpMode !== 0o600 || !gwCfg?.url?.endsWith("/local/gateway") || !gwCfg?.headers?.["x-oa-session-secret"]) {
  out({ type: "result", is_error: true, result: "INVALID_MCP_CONFIG" });
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    const upRes = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY },
      body: JSON.stringify({ model: argv[modelIdx + 1], stream: false, messages: [{ role: "user", content: "ping" }] })
    });
    if (upRes.status !== 200) {
      out({ type: "result", is_error: true, result: "PROXY_STATUS_" + upRes.status });
      process.exit(1);
    }
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "lc_t1", name: "Bash", input: { command: "echo hi" } }] } });
    out({ type: "control_request", request_id: "req_local_1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo hi" } } });
  } else if (msg.type === "control_response") {
    if (msg.response?.request_id !== "req_local_1" || msg.response?.response?.behavior !== "allow") {
      out({ type: "result", is_error: true, result: "BAD_CONTROL_RESPONSE:" + JSON.stringify(msg) });
      process.exit(1);
    }
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "lc_t1", content: "hi", is_error: false }] } });
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "CLAUDE_LOCAL_VERIFIED" } } });
    out({ type: "result", subtype: "success", result: "CLAUDE_LOCAL_VERIFIED" });
    process.exit(0);
  }
});
`,
      { mode: 0o755 }
    )
    const claudeCmd = `__oa_provider_turn__ ${JSON.stringify({
      action: "start",
      threadId: "thr_strict_claude",
      repo: "OpenAgentsInc/sample-repo",
      branch: "oa/thr_strict_claude",
      harness: "claude-code",
      provider: "anthropic",
      providerAccountId: "pa_local_anth",
      model: "claude-sonnet-4-6",
      gated: true,
      task: "Run check",
      memoryDoc: "Claude local memory",
      libraryFiles: [{ relativePath: "notes.md", content: "Note" }],
      binary: process.execPath,
      args: [strictClaude]
    })}`
    const claudeTurnRes = await executeDesktopProviderTurnCommand(claudeCmd, {
      realRoots: [realRepoRoot],
      worktreeOpts: { worktreeRoot },
      tempRoot: harnessTempRoot,
      defaultUpstreamOrigins: { anthropic: mockUpOrigin },
      resolveCredential: async () => ({
        provider: "anthropic",
        credential: { kind: "api_key", apiKey: "sk-ant-strict-local-1" }
      }),
      onEvent: (ev: { kind: string; approvalStatus?: string; ticket?: number }) => {
        if (ev.kind === "approval" && ev.approvalStatus === "requested") {
          void executeDesktopProviderTurnCommand(
            `__oa_provider_turn__ ${JSON.stringify({
              action: "approve",
              threadId: "thr_strict_claude",
              ticket: ev.ticket,
              answer: true,
              option: "allow_once"
            })}`
          )
        }
      }
    })
    const claudeParsed = JSON.parse(claudeTurnRes!.stdout!) as {
      ok: boolean
      events: ReadonlyArray<{ kind: string; text?: string }>
    }
    expect(claudeParsed.ok).toBe(true)
    expect(claudeParsed.events.some((e) => e.kind === "completed" && e.text === "CLAUDE_LOCAL_VERIFIED")).toBe(true)
    expect(fs.readdirSync(harnessTempRoot).filter((n) => n.startsWith("oa-claude-mcp-"))).toEqual([])

    // D2: Strict `codex-app-server` mock (oauth_subscription: initialize -> initialized -> thread/start -> turn/start, 0600 auth.json unlinked before turn/start, live approve & steer)
    const strictCodex = path.join(harnessTempRoot, "strict-local-codex.mjs")
    fs.writeFileSync(
      strictCodex,
      `
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const authPath = path.join(process.env.CODEX_HOME || "", "auth.json");
const authStat = fs.statSync(authPath);
const authDoc = JSON.parse(fs.readFileSync(authPath, "utf8"));
if ((authStat.mode & 0o777) !== 0o600 || authDoc.tokens?.refresh_token || authDoc.tokens?.access_token !== "codex_local_oauth_tok") {
  out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "failed", error: { message: "BAD_CODEX_AUTH_JSON" } } } });
  process.exit(1);
}
let step = 0;
let sawApprove = false;
let sawSteer = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    step = 1;
    out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "strict-codex" } } });
  } else if (msg.method === "initialized") {
    if (step !== 1) process.exit(2);
    step = 2;
  } else if (msg.method === "thread/start") {
    const gw = msg.params?.mcp_servers?.["openagents-gateway"];
    if (step !== 2 || !gw?.url?.endsWith("/local/gateway") || !gw?.http_headers?.["x-oa-session-secret"] || gw?.headers !== undefined) {
      out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "failed", error: { message: "BAD_THREAD_START" } } } });
      process.exit(1);
    }
    step = 3;
    out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_local_codex" } });
  } else if (msg.method === "turn/start") {
    const ctx01 = msg.params?.additionalContext?.oa_context_01;
    if (step !== 3 || msg.params?.threadId !== "th_local_codex" || ctx01?.kind !== "application" || typeof ctx01?.value !== "string" || !ctx01.value.includes("Codex local memory") || fs.existsSync(authPath)) {
      out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "failed", error: { message: "BAD_TURN_START_OR_AUTH_NOT_UNLINKED" } } } });
      process.exit(1);
    }
    out({ jsonrpc: "2.0", id: msg.id, result: { turnId: "turn_local_codex" } });
    out({ jsonrpc: "2.0", method: "turn/started", params: { turnId: "turn_local_codex" } });
    out({ jsonrpc: "2.0", id: 99, method: "item/commandExecution/requestApproval", params: { command: ["echo", "codex"], reason: "Run" } });
  } else if (msg.id === 99 && msg.result) {
    if (msg.result.decision === "accept") sawApprove = true;
  } else if (msg.method === "turn/steer") {
    sawSteer = true;
    out({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: sawApprove && sawSteer ? "completed" : "failed", finalMessage: "CODEX_LOCAL_VERIFIED" } } });
  }
});
`,
      { mode: 0o755 }
    )
    const codexCmd = `__oa_provider_turn__ ${JSON.stringify({
      action: "start",
      threadId: "thr_strict_codex",
      repo: "OpenAgentsInc/sample-repo",
      branch: "oa/thr_strict_codex",
      harness: "codex-app-server",
      provider: "openai",
      authKind: "oauth_subscription",
      providerAccountId: "pa_local_oai",
      task: "Run codex check",
      memoryDoc: "Codex local memory",
      binary: process.execPath,
      args: [strictCodex]
    })}`
    const codexTurnRes = await executeDesktopProviderTurnCommand(codexCmd, {
      realRoots: [realRepoRoot],
      worktreeOpts: { worktreeRoot },
      tempRoot: harnessTempRoot,
      resolveCredential: async () => ({
        provider: "openai",
        credential: { kind: "oauth_subscription", accessToken: "codex_local_oauth_tok" }
      }),
      onEvent: (ev: { kind: string; approvalStatus?: string; ticket?: number }) => {
        if (ev.kind === "approval" && ev.approvalStatus === "requested") {
          void (async () => {
            await executeDesktopProviderTurnCommand(
              `__oa_provider_turn__ ${JSON.stringify({
                action: "approve",
                threadId: "thr_strict_codex",
                ticket: ev.ticket,
                answer: true,
                option: "allow_once"
              })}`
            )
            await executeDesktopProviderTurnCommand(
              `__oa_provider_turn__ ${JSON.stringify({
                action: "steer",
                threadId: "thr_strict_codex",
                steer: "Finish now"
              })}`
            )
          })()
        }
      }
    })
    const codexParsed = JSON.parse(codexTurnRes!.stdout!) as {
      ok: boolean
      events: ReadonlyArray<{ kind: string; text?: string }>
    }
    expect(codexParsed.ok).toBe(true)
    expect(codexParsed.events.some((e) => e.kind === "completed" && e.text === "CODEX_LOCAL_VERIFIED")).toBe(true)
    expect(fs.readdirSync(harnessTempRoot).filter((n) => n.startsWith("oa-codex-home-"))).toEqual([])

    // D3: Strict `gemini-acp` & generic `acp` mocks (initialize -> session/new -> session/prompt + live session/request_permission)
    const strictAcp = path.join(harnessTempRoot, "strict-local-acp.mjs")
    fs.writeFileSync(
      strictAcp,
      `
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let inited = false;
let sessId = "";
let promptRpcId = null;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    inited = true;
    out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } } });
  } else if (msg.method === "session/new") {
    if (!inited || !Array.isArray(msg.params?.mcpServers)) process.exit(2);
    if (msg.params._meta) {
      out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_thought_chunk", content: { text: "HAS_VENDOR_META" } } } });
    }
    sessId = "acp_local_sess_1";
    out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sessId } });
  } else if (msg.method === "session/prompt") {
    if (msg.params?.sessionId !== sessId) process.exit(3);
    promptRpcId = msg.id;
    out({
      jsonrpc: "2.0",
      id: 77,
      method: "session/request_permission",
      params: {
        toolCall: { toolCallId: "interaction_q1", title: "Confirm", rawInput: { command: "ls" } },
        options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }]
      }
    });
  } else if (msg.id === 77 && msg.result) {
    const ok = msg.result.outcome?.outcome === "selected" && msg.result.outcome?.optionId === "allow_once";
    out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: ok ? "ACP_LOCAL_VERIFIED" : "BAD_OUTCOME" } } } });
    out({ jsonrpc: "2.0", id: promptRpcId, result: { stopReason: ok ? "end_turn" : "refusal" } });
  }
});
`,
      { mode: 0o755 }
    )
    for (const h of ["gemini-acp", "acp"] as const) {
      const tid = `thr_strict_${h}`
      const acpRes = await executeDesktopProviderTurnCommand(
        `__oa_provider_turn__ ${JSON.stringify({
          action: "start",
          threadId: tid,
          repo: "OpenAgentsInc/sample-repo",
          branch: `oa/${tid}`,
          harness: h,
          provider: h === "acp" ? "openagents" : "google",
          task: "Check ACP",
          pinnedContext: "ACP instructions",
          binary: process.execPath,
          args: [strictAcp]
        })}`,
        {
          realRoots: [realRepoRoot],
          worktreeOpts: { worktreeRoot },
          tempRoot: harnessTempRoot,
          onEvent: (ev: { kind: string; approvalStatus?: string; ticket?: number }) => {
            if (ev.kind === "approval" && ev.approvalStatus === "requested") {
              void executeDesktopProviderTurnCommand(
                `__oa_provider_turn__ ${JSON.stringify({
                  action: "approve",
                  threadId: tid,
                  ticket: ev.ticket,
                  answer: true,
                  option: "allow_once"
                })}`
              )
            }
          }
        }
      )
      const acpParsed = JSON.parse(acpRes!.stdout!) as {
        ok: boolean
        events: ReadonlyArray<{ kind: string; text?: string; question?: boolean }>
      }
      expect(acpParsed.ok).toBe(true)
      expect(acpParsed.events.some((e) => e.text === "HAS_VENDOR_META")).toBe(false)
      expect(acpParsed.events.some((e) => e.kind === "text_delta" && e.text === "ACP_LOCAL_VERIFIED")).toBe(true)
      expect(acpParsed.events.some((e) => e.kind === "completed")).toBe(true)
    }

    // D4: `payload.cwd` fallback (`check.realTarget`) + local Phase A `oa-worker` Anthropic translation + live `MWW_ANSWER` + out-of-root refusal
    const admittedSubdir = path.join(repoRoot, "subdir-cwd")
    fs.mkdirSync(admittedSubdir, { recursive: true })
    const strictOaWorker = path.join(harnessTempRoot, "strict-local-oaworker.mjs")
    fs.writeFileSync(
      strictOaWorker,
      `
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let sawPinned = false;
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (typeof msg.pinned === "string") {
    sawPinned = msg.pinned.includes("Pinned cwd context");
  } else if (typeof msg.task === "string") {
    const res = await fetch(process.env.OA_AGENT_BASE_URL + "/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + process.env.OPENROUTER_API_KEY },
      body: JSON.stringify({ model: msg.model, stream: true, messages: [{ role: "user", content: msg.task }] })
    });
    const txt = await res.text();
    if (res.status !== 200 || !txt.includes("SSE_EOF_OK") || !sawPinned) {
      out({ kind: "ended", ending: "failed", text: "OAW_PROXY_OR_PINNED_FAIL:" + res.status });
      process.exit(1);
    }
    out({ kind: "permit", ticket: 5, title: "Allow cmd", command: "ls" });
  } else if (typeof msg.answer === "boolean" && msg.ticket === 5) {
    out({ kind: "reply", text: "OAW_CWD_VERIFIED" });
    out({ kind: "ended", ending: "finished", text: "Finished rate limit check cleanly." });
    process.exit(0);
  }
});
`,
      { mode: 0o755 }
    )
    const cwdTurnRes = await executeDesktopProviderTurnCommand(
      `__oa_provider_turn__ ${JSON.stringify({
        action: "start",
        threadId: "thr_strict_cwd_oaw",
        cwd: admittedSubdir,
        harness: "oa-worker",
        provider: "anthropic",
        providerAccountId: "pa_local_oaw_anth",
        model: "claude-sonnet-4-6",
        pinnedContext: "Pinned cwd context",
        task: "Test local oa-worker Phase A",
        binary: process.execPath,
        args: [strictOaWorker]
      })}`,
      {
        realRoots: [realRepoRoot],
        defaultUpstreamOrigins: { anthropic: mockUpOrigin },
        resolveCredential: async () => ({
          provider: "anthropic",
          credential: { kind: "api_key", apiKey: "sk-ant-oaw-local-1" }
        }),
        onEvent: (ev: { kind: string; approvalStatus?: string; ticket?: number }) => {
          if (ev.kind === "approval" && ev.approvalStatus === "requested") {
            void executeDesktopProviderTurnCommand(
              `__oa_provider_turn__ ${JSON.stringify({
                action: "approve",
                threadId: "thr_strict_cwd_oaw",
                ticket: ev.ticket,
                answer: true
              })}`
            )
          }
        }
      }
    )
    const cwdParsed = JSON.parse(cwdTurnRes!.stdout!) as {
      ok: boolean
      worktreePath: string
      events: ReadonlyArray<{ kind: string; text?: string }>
    }
    expect(cwdParsed.ok).toBe(true)
    expect(cwdParsed.worktreePath).toBe(fs.realpathSync(admittedSubdir))
    expect(cwdParsed.events.some((e) => e.kind === "text_delta" && e.text === "OAW_CWD_VERIFIED")).toBe(true)
    // Ending "finished" mentioning "rate limit" MUST complete (not fail as usage_limit)!
    expect(cwdParsed.events.some((e) => e.kind === "completed")).toBe(true)

    // Out-of-root cwd is refused cleanly with `outside_workspace`
    const refusedCwd = await executeDesktopProviderTurnCommand(
      `__oa_provider_turn__ ${JSON.stringify({
        action: "start",
        threadId: "thr_outside",
        cwd: outsideDir,
        harness: "oa-worker",
        task: "Nope"
      })}`,
      { realRoots: [realRepoRoot] }
    )
    expect(refusedCwd?.refused).toBe(true)
    expect(refusedCwd?.refusalCode).toBe("outside_workspace")

    await new Promise<void>((r) => desktopMockUp.close(() => r()))
  }, 20_000)

  it("keeps Dockerfile.sandbox strictly synced with bridge-server.ts imports, wires POST /local/gateway, and passes Node --experimental-strip-types smoke import", () => {
    const bridgeSrc = fs.readFileSync(path.resolve("src/sandbox/bridge-server.ts"), "utf8")
    const dockerfileSrc = fs.readFileSync(path.resolve("Dockerfile.sandbox"), "utf8")
    const deployPath = path.resolve("scripts/deploy-sandbox-bridge.sh")
    const deploySrc = fs.existsSync(deployPath) ? fs.readFileSync(deployPath, "utf8") : null

    expect(bridgeSrc).toContain('pathname === "/local/gateway"')
    expect(bridgeSrc).toContain("handleLocalGatewayMcpRequest")

    const importRe = /from\s+"(\.\.?\/[^"]+\.ts|@openagentsinc\/shared\/[^"]+\.ts)"/g
    const importedPaths = new Set<string>()
    let m: RegExpExecArray | null
    while ((m = importRe.exec(bridgeSrc)) !== null) {
      const spec = m[1]!
      const resolved = spec.startsWith("@openagentsinc/shared/")
        ? spec
        : path.posix.normalize(path.posix.join("src/sandbox", spec))
      importedPaths.add(resolved)
    }

    expect(importedPaths.has("src/sandbox/providers.ts")).toBe(true)
    expect(importedPaths.has("src/sandbox/provider-drivers.ts")).toBe(true)
    expect(importedPaths.has("src/sandbox/workspace.ts")).toBe(true)
    expect(importedPaths.has("@openagentsinc/shared/provider-adapter-core.ts")).toBe(true)
    expect(importedPaths.has("@openagentsinc/shared/provider-security.ts")).toBe(true)

    const copiesSharedPkg =
      dockerfileSrc.includes("COPY packages/shared/ ./packages/shared/") &&
      dockerfileSrc.includes("ln -s /opt/openagents-bridge/packages/shared ./node_modules/@openagentsinc/shared")
    for (const relPath of importedPaths) {
      if (relPath.startsWith("@openagentsinc/shared/") && copiesSharedPkg) {
        const pkgFile = relPath.slice("@openagentsinc/shared/".length)
        expect(fs.existsSync(path.resolve("../../packages/shared/src", pkgFile))).toBe(true)
      } else {
        expect(dockerfileSrc).toContain(`COPY ${relPath} ./${relPath}`)
      }
      if (deploySrc !== null && !relPath.startsWith("@openagentsinc/shared/")) {
        expect(deploySrc).toContain(`cp "$WEB_REPO/${relPath}" "$STAGE/${relPath}"`)
      }
    }

    // Real subprocess Node --experimental-strip-types import check matching Dockerfile.sandbox
    const smokeOut = execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "-e",
        'Promise.all([import("./src/sandbox/convex-client.ts"), import("./src/sandbox/workspace.ts"), import("./src/sandbox/providers.ts"), import("./src/sandbox/provider-drivers.ts"), import("@openagentsinc/shared/desktop-host-telemetry.ts"), import("@openagentsinc/shared/project-chats.ts"), import("@openagentsinc/shared/project-library-files.ts"), import("@openagentsinc/shared/provider-adapter-core.ts"), import("@openagentsinc/shared/provider-security.ts"), import("@openagentsinc/shared/sandbox-boot-decision.ts"), import("@openagentsinc/shared/side-effect-outbox.ts"), import("@openagentsinc/shared/turn-recovery.ts"), import("@openagentsinc/shared/workspace-core.ts"), import("@openagentsinc/shared/workspace-manifest.ts")]).then((mods) => console.log("DOCKERFILE_SMOKE_IMPORT_OK", mods.length))'
      ],
      { encoding: "utf8" }
    )
    expect(smokeOut.trim()).toBe("DOCKERFILE_SMOKE_IMPORT_OK 14")
  })

  it("mounts POST /local/gateway (401 on wrong/proxy secret, 200 5-tool MCP on gateway secret) and recycles native drivers on BYO account switch in WorkerBackend.makeLocal", async () => {
    const localDir = fs.mkdtempSync(path.join(tempDir, "make-local-r3-"))
    const dummyOawJs = path.join(localDir, "dummy-oaw.mjs")
    const dummyOawBin = path.join(localDir, "dummy-oaw.sh")
    fs.writeFileSync(
      dummyOawJs,
      'process.stdout.write(JSON.stringify({ kind: "ready" }) + "\\n"); process.stdin.resume();\n',
      { mode: 0o755 }
    )
    fs.writeFileSync(
      dummyOawBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(dummyOawJs)} "$@"\n`,
      { mode: 0o755 }
    )

    const mockCodexJs = path.join(localDir, "mock-codex-local.mjs")
    const mockCodexBin = path.join(localDir, "mock-codex-local.sh")
    fs.writeFileSync(
      mockCodexJs,
      `
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "local-mock-codex" } } });
  } else if (msg.method === "thread/start") {
    out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_mk_" + process.pid } });
  } else if (msg.method === "turn/start") {
    out({ jsonrpc: "2.0", id: msg.id, result: { turnId: "tn_mk_" + process.pid } });
    out({ jsonrpc: "2.0", method: "turn/started", params: { turnId: "tn_mk_" + process.pid } });
    const gwUrl = process.env.OA_SANDBOX_GATEWAY_URL || "";
    const gwSecret = process.env.OA_SANDBOX_GATEWAY_SECRET || "";
    const proxySecret = process.env.OPENAI_API_KEY || "";
    const rWrong = await fetch(gwUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": "wrong_secret" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
    });
    const rProxy = await fetch(gwUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": proxySecret },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    });
    const rOk = await fetch(gwUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": gwSecret },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })
    });
    const okJson = await rOk.json();
    const names = Array.isArray(okJson?.result?.tools) ? okJson.result.tools.map((t) => t.name) : [];
    const rCall = await fetch(gwUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": gwSecret },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "skills", arguments: {} } })
    });
    const callJson = await rCall.json();
    const unavail = callJson?.result?.isError === true && JSON.stringify(callJson).includes("not configured");
    out({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        turn: {
          status: "completed",
          finalMessage: "PID:" + process.pid + ":W:" + rWrong.status + ":P:" + rProxy.status + ":OK:" + rOk.status + ":N:" + names.length + ":" + names.join(",") + ":U:" + String(unavail)
        }
      }
    });
  }
});
`,
      { mode: 0o755 }
    )
    fs.writeFileSync(
      mockCodexBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(mockCodexJs)} "$@"\n`,
      { mode: 0o755 }
    )

    const prevCodexBin = process.env["OA_CODEX_BIN"]
    const prevCpOrigin = process.env["OA_CONTROL_PLANE_ORIGIN"]
    process.env["OA_CODEX_BIN"] = mockCodexBin
    delete process.env["OA_CONTROL_PLANE_ORIGIN"]

    try {
      const waitForEnded = async (
        events: Array<WorkerEvent>,
        startIdx: number,
        timeoutMs = 5000
      ): Promise<Extract<WorkerEvent, { readonly kind: "ended" }>> => {
        const deadline = Date.now() + timeoutMs
        // arch-allow-timer: live local native driver subprocess ended-event poll
        while (Date.now() < deadline) {
          for (let i = startIdx; i < events.length; i += 1) {
            const ev = events[i]!
            if (ev.kind === "ended") return ev
          }
          await new Promise((r) => setTimeout(r, 15))
        }
        throw new Error("Timed out waiting for local native driver ended event")
      }

      const backend = WorkerBackend.makeLocal(dummyOawBin)
      const events: Array<WorkerEvent> = []

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const attached = yield* backend.attach({
              accountId: "acct_local_r3",
              accountKind: "person",
              sessionId: "sess_local_r3",
              cwd: localDir,
              onEvent: (ev) => events.push(ev),
              onExit: () => undefined
            })

            const runLocalTurn = (providerAccountId: string, turnId: string) =>
              attached.sendTask({
                session: "sess_local_r3",
                cwd: localDir,
                task: `turn ${turnId}`,
                turnId,
                harness: "codex-app-server",
                providerAccountId,
                providerExecution: {
                  providerAccountId,
                  provider: "openai",
                  harness: "codex-app-server",
                  authKind: "api_key",
                  credentials: { kind: "api_key", apiKey: `sk-test-${providerAccountId}` }
                }
              })

            const i1 = events.length
            yield* runLocalTurn("pa_local_1", "t1")
            const e1 = yield* Effect.promise(() => waitForEnded(events, i1))
            expect(e1.ending).toBe("finished")
            expect(e1.text).toContain(":W:401:P:401:OK:200:N:5:skills,search,describe,call,execute:U:true")
            const pid1 = /^PID:(\d+):/.exec(e1.text)?.[1]
            expect(pid1).toBeTruthy()

            // Same account -> reuses warm native driver process (same PID)
            const i2 = events.length
            yield* runLocalTurn("pa_local_1", "t2")
            const e2 = yield* Effect.promise(() => waitForEnded(events, i2))
            expect(e2.ending).toBe("finished")
            const pid2 = /^PID:(\d+):/.exec(e2.text)?.[1]
            expect(pid2).toBe(pid1)

            // Different BYO account -> activeNativeRuntimeKey recycles native driver (new PID)
            const i3 = events.length
            yield* runLocalTurn("pa_local_2", "t3")
            const e3 = yield* Effect.promise(() => waitForEnded(events, i3))
            expect(e3.ending).toBe("finished")
            const pid3 = /^PID:(\d+):/.exec(e3.text)?.[1]
            expect(pid3).toBeTruthy()
            expect(pid3).not.toBe(pid1)
          })
        )
      )
    } finally {
      if (prevCodexBin === undefined) delete process.env["OA_CODEX_BIN"]
      else process.env["OA_CODEX_BIN"] = prevCodexBin
      if (prevCpOrigin === undefined) delete process.env["OA_CONTROL_PLANE_ORIGIN"]
      else process.env["OA_CONTROL_PLANE_ORIGIN"] = prevCpOrigin
    }
  }, 20_000)

  it("enforces Desktop loopback proxy raw-URL prefix traversal guard, ERR_HTTP_HEADERS_SENT crash immunity, model-ID & Vertex/Bedrock custom-baseUrl validation, and quoted secret redaction parity", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridgeMod = (await import("../../scripts/desktop-host-bridge.mjs")) as Record<string, unknown>
    const createDesktopLoopbackProviderServer = bridgeMod[
      "createDesktopLoopbackProviderServer"
    ] as (opts: Record<string, unknown>) => Promise<{
      readonly baseUrl: string
      readonly providerProxySecret: string
      readonly providerTokenSecret: string
      readonly gatewaySecret: string
      readonly bindAccount: (id: string, provider: string) => void
      readonly close: () => Promise<void>
    }>
    const redactDesktopSecrets = bridgeMod["redactDesktopSecrets"] as (input: string) => string

    const unhandledRejections: Array<unknown> = []
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)

    let upstreamCalls = 0
    let fetchHandler: (url: string, init?: RequestInit) => Promise<Response> = async () =>
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    let activeCred: Record<string, unknown> = { kind: "api_key", apiKey: "goog-desktop-r3" }
    let activeProvider = "google"

    const srv = await createDesktopLoopbackProviderServer({
      origin: "https://cp-r3.example",
      token: "oa_tok_cp_r3",
      defaultUpstreamOrigins: {
        anthropic: "https://mock-desktop-anth.example",
        openai: "https://mock-desktop-oai.example",
        google: "https://mock-desktop-goog.example"
      },
      fetchImpl: (input: unknown, init?: RequestInit) => {
        upstreamCalls += 1
        return fetchHandler(String(input), init)
      },
      resolveCredential: async () => ({
        provider: activeProvider,
        credential: activeCred
      })
    })

    const sendRawHttp = (
      rawPath: string,
      headers: Record<string, string>
    ): Promise<{ readonly status: number; readonly body: string }> =>
      new Promise((resolve, reject) => {
        const parsedBase = new URL(srv.baseUrl)
        const req = http.request(
          {
            hostname: parsedBase.hostname,
            port: Number(parsedBase.port),
            method: "GET",
            path: rawPath,
            headers
          },
          (res) => {
            const chunks: Array<Buffer> = []
            res.on("data", (c: Buffer) => chunks.push(c))
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8")
              })
            )
          }
        )
        req.on("error", reject)
        req.end()
      })

    try {
      // 1. Raw-URL prefix traversal bypass blocked with 400 and 0 upstream calls
      activeProvider = "google"
      activeCred = { kind: "api_key", apiKey: "goog-desktop-r3" }
      srv.bindAccount("pa_d_goog", "google")
      upstreamCalls = 0

      const bypass1 = await sendRawHttp(
        "/foo/%2e%2e/local/providers/google/v1beta/models/%2e%2e/secret",
        { "x-oa-session-secret": srv.providerProxySecret }
      )
      expect(bypass1.status).toBe(400)

      const bypass2 = await sendRawHttp(
        "/local/x/../providers/google/v1beta/models/%2e%2e/secret",
        { "x-oa-session-secret": srv.providerProxySecret }
      )
      expect(bypass2.status).toBe(400)
      expect(upstreamCalls).toBe(0)

      // 2. Malformed & non-object 200 application/json -> 502 with 0 unhandled rejections
      for (const badBody of ["{BAD_JSON", "[]"]) {
        fetchHandler = async () =>
          new Response(badBody, {
            status: 200,
            headers: { "content-type": "application/json" }
          })

        activeProvider = "anthropic"
        activeCred = { kind: "api_key", apiKey: "sk-ant-desktop-r3" }
        srv.bindAccount("pa_d_anth", "anthropic")

        const aStream = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: "claude-sonnet-4-6", stream: true, messages: [{ role: "user", content: "hi" }] })
        })
        expect(aStream.status).toBe(502)

        const aJson = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: "claude-sonnet-4-6", stream: false, messages: [{ role: "user", content: "hi" }] })
        })
        expect(aJson.status).toBe(502)

        activeProvider = "google"
        activeCred = { kind: "api_key", apiKey: "goog-desktop-r3" }
        srv.bindAccount("pa_d_goog", "google")
        const gJson = await fetch(`${srv.baseUrl}/local/providers/google/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: "gemini-2.5-pro", stream: false, messages: [{ role: "user", content: "hi" }] })
        })
        expect(gJson.status).toBe(502)
      }

      // 3. Mid-stream upstream error on /local/providers/openai AND /local/gateway -> clean close, 0 unhandledRejection, follow-up 200
      const makeErroringStreamResponse = () => {
        const enc = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode('data: {"ok":true}\n\n'))
            setTimeout(() => controller.error(new Error("desktop upstream reset")), 20)
          }
        })
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
      }

      activeProvider = "openai"
      activeCred = { kind: "api_key", apiKey: "sk-oai-desktop-r3" }
      srv.bindAccount("pa_d_oai", "openai")
      fetchHandler = async () => makeErroringStreamResponse()

      const oaiResetRes = await fetch(`${srv.baseUrl}/local/providers/openai/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
        body: JSON.stringify({ model: "gpt-5.4", stream: true, messages: [{ role: "user", content: "hi" }] })
      })
      expect(oaiResetRes.status).toBe(200)
      expect(await oaiResetRes.text()).toContain('{"ok":true}')

      const gwResetRes = await fetch(`${srv.baseUrl}/local/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-session-secret": srv.gatewaySecret },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
      })
      expect(gwResetRes.status).toBe(200)
      expect(await gwResetRes.text()).toContain('{"ok":true}')

      fetchHandler = async () =>
        new Response(JSON.stringify({ id: "desktop_recovered", choices: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      const recoveredRes = await fetch(`${srv.baseUrl}/local/providers/openai/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
        body: JSON.stringify({ model: "gpt-5.4", stream: false, messages: [{ role: "user", content: "ok" }] })
      })
      expect(recoveredRes.status).toBe(200)
      expect(unhandledRejections).toEqual([])

      // 4. Model-ID path traversal across Desktop Bedrock, Vertex Anthropic, and Gemini -> 400, 0 upstream calls
      const badModels = ["..", "anthropic/..", "../../../evil", "claude?foo=bar"]
      upstreamCalls = 0
      fetchHandler = async () =>
        new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })

      activeProvider = "anthropic"
      activeCred = { kind: "bedrock", awsRegion: "us-east-1", bedrockApiKey: "brk_desktop_r3" }
      srv.bindAccount("pa_d_brk", "anthropic")
      for (const badModel of badModels) {
        const r1 = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
        })
        expect(r1.status).toBe(400)
        const r2 = await fetch(`${srv.baseUrl}/local/providers/anthropic/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": srv.providerProxySecret },
          body: JSON.stringify({ model: badModel, max_tokens: 16, messages: [{ role: "user", content: "x" }] })
        })
        expect(r2.status).toBe(400)
      }

      activeCred = {
        kind: "vertex_adc",
        gcpProject: "my-gcp-project",
        gcpLocation: "us-central1",
        accessToken: "ya29.desktop_v"
      }
      srv.bindAccount("pa_d_vanth", "anthropic")
      for (const badModel of badModels) {
        const r1 = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
        })
        expect(r1.status).toBe(400)
        const r2 = await fetch(`${srv.baseUrl}/local/providers/anthropic/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": srv.providerProxySecret },
          body: JSON.stringify({ model: badModel, max_tokens: 16, messages: [{ role: "user", content: "x" }] })
        })
        expect(r2.status).toBe(400)
      }

      activeProvider = "google"
      activeCred = { kind: "api_key", apiKey: "goog-desktop-r3" }
      srv.bindAccount("pa_d_goog_m", "google")
      for (const badModel of badModels) {
        const r = await fetch(`${srv.baseUrl}/local/providers/google/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
          body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
        })
        expect(r.status).toBe(400)
      }
      expect(upstreamCalls).toBe(0)

      // 5. Vertex / Bedrock custom-baseUrl validation -> 400, 0 upstream calls
      activeProvider = "anthropic"
      activeCred = {
        kind: "vertex_adc",
        baseUrl: "https://vertex-proxy.example.com",
        gcpProject: "..",
        gcpLocation: "..",
        accessToken: "ya29.bad"
      }
      srv.bindAccount("pa_d_vbad", "anthropic")
      const vBadRes = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
        body: JSON.stringify({ model: "claude-sonnet-4-6", stream: false, messages: [{ role: "user", content: "x" }] })
      })
      expect(vBadRes.status).toBe(400)

      activeCred = {
        kind: "bedrock",
        baseUrl: "https://bedrock-proxy.example.com",
        awsRegion: "../bad",
        bedrockApiKey: "brk_1"
      }
      srv.bindAccount("pa_d_bbad", "anthropic")
      const bBadRes = await fetch(`${srv.baseUrl}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${srv.providerProxySecret}` },
        body: JSON.stringify({ model: "claude-sonnet-4-6", stream: false, messages: [{ role: "user", content: "x" }] })
      })
      expect(bBadRes.status).toBe(400)
      expect(upstreamCalls).toBe(0)

      // 6. redactDesktopSecrets quoted-secret parity
      expect(redactDesktopSecrets('client_secret="d_q1"')).not.toContain("d_q1")
      expect(redactDesktopSecrets("client_secret='d_q2'")).not.toContain("d_q2")
      expect(redactDesktopSecrets('client_secret=\\"d_q3\\"')).not.toContain("d_q3")
      expect(redactDesktopSecrets("Rejected x-api-key: 'd_q4'")).not.toContain("d_q4")
      expect(redactDesktopSecrets('Rejected x-api-key: "d_q5"')).not.toContain("d_q5")
      expect(redactDesktopSecrets('Rejected authorization: "d_q6"')).not.toContain("d_q6")
      const dblDesktopJson = JSON.stringify({
        message: JSON.stringify({ error: 'client_secret="d_q7" & x-api-key: "d_q8"' })
      })
      const dblDesktopRedacted = redactDesktopSecrets(dblDesktopJson)
      expect(dblDesktopRedacted).not.toContain("d_q7")
      expect(dblDesktopRedacted).not.toContain("d_q8")
      expect(() => {
        const outer = JSON.parse(dblDesktopRedacted) as { message: string }
        JSON.parse(outer.message)
      }).not.toThrow()
      expect(redactDesktopSecrets('client_secret=""')).toBe('client_secret=""')
      expect(unhandledRejections).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
      await srv.close()
    }
  }, 15_000)
})
