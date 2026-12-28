import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_GRANT_HORIZON_MS,
  GRANT_EXPIRING_SOON_WINDOW_MS,
  atomicWriteSecretFileSync,
  createLiveSetupAuthControlAdapter,
  decodeAndValidateAuthTokenPayload,
  fetchOpenAgentsWhoami,
  loadValidOpenAgentsAuth,
  logoutOpenAgents,
  mirrorSecretToMacOsKeychain,
  readStoredOpenAgentsAuth,
  resolveAuthFilePath,
  resolveOpenAgentsGrantHorizon,
  saveStoredOpenAgentsAuth,
  validateOpenAgentsInferenceOrigin
} from "../../auth/openagentsAuth.ts"
import {
  readRawPreferencesRecord,
  writePreferencesPatchSync
} from "../../auth/setupAuthStorage.ts"
import { createLoopbackWebServeController } from "../loopbackWebServe.ts"

const FORBIDDEN_BUNDLE_STRINGS: readonly string[] = [
  "api.openagents.com",
  "openagents.com/api",
  "openagents.com/s/",
  "staging.openagents.com",
  "tunnel.openagents.com",
  "releases.openagents.com",
  "notify.openagents.com",
  "api.workos.com",
  "workos",
  "openagentsAuth",
  "runLoginCli",
  "runLogoutCli",
  "runWhoamiCli",
  "api.anthropic.com",
  "api.openai.com",
  "openrouter.ai",
  "api.fireworks.ai",
  "opencode.ai/inference",
  "127.0.0.1:11434",
  "127.0.0.1:1234",
  "inkling-kernels",
  "decision-metal.metal",
  "127.0.0.1:18794",
  "127.0.0.1:8094",
  "127.0.0.1:18197"
]

const FORBIDDEN_MODULE_PATTERNS: readonly string[] = [
  "src/auth/openagentsAuth.ts",
  "src/capabilities/cloud.live.ts",
  "packages/wallet/",
  "packages/trace-seller/",
  "packages/shared/src/earn-concierge.ts",
  "packages/shared/src/trace-broker.ts"
]
import {
  EMPTY_SETUP_LOCAL_STATUS,
  SetupLocalModelsPort,
  type AuthAttemptSnapshot,
  type AuthByokResponse,
  type AuthCloudKeyResponse,
  type AuthCloudStartResponse,
  type AuthConfirmModelResponse,
  type AuthCustomProbeResponse,
  type AuthLogoutResponse,
  type AuthMagicStartResponse,
  type AuthMagicVerifyResponse,
  type AuthProvidersResponse,
  type SetupImportPreviewResponse,
  type SetupLocalRuntimeProbeResult,
  type SetupLocalStatus,
  type SetupRuntimeCheckResponse,
  type SetupStatusResponse
} from "../../protocol/setupAuthSchemas.ts"
import { ExternalHarnessCatalog } from "../externalHarnessCatalog.ts"
import { HostPairingCoordinator } from "../pairingAuth.ts"
import {
  makeStandaloneSetupAndAuthHandler,
  type StandaloneSetupAndAuthHandle
} from "../authSetupRoutes.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const SERVER_SRC_DIR = path.resolve(TEST_DIR, "..")

const tempDirs: Array<string> = []
const activeClosers: Array<() => Promise<void>> = []

function makeTempDir(prefix = "oa-15120-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (activeClosers.length > 0) {
    const close = activeClosers.pop()
    if (close) await close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface TestSetupEnvOptions {
  readonly homeDir: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly nowMs?: (() => number) | undefined
  readonly expectedToken?: string | undefined
  readonly revokedDeviceIds?: (() => ReadonlySet<string>) | undefined
  readonly externalCatalog?: ExternalHarnessCatalog | undefined
  readonly getLocalSnapshot?: (() => SetupLocalStatus) | undefined
  readonly probeLocalHealth?: ((model?: string) => SetupLocalRuntimeProbeResult) | undefined
  readonly reusableBlobs?: ReadonlyArray<{
    readonly packId: string
    readonly savedBytes: number
    readonly sourceKind: string
  }> | undefined
  readonly devicePollIntervalMs?: number | undefined
  readonly onAttemptUpdatedHook?: ((attempt: AuthAttemptSnapshot) => void) | undefined
}

async function openTestSetupHarness(opts: TestSetupEnvOptions): Promise<{
  readonly handle: StandaloneSetupAndAuthHandle
  readonly events: Array<{ readonly type: string; readonly data: Readonly<Record<string, unknown>> }>
  readonly getLocalSnapshotCallCount: () => number
}> {
  let snapshotCalls = 0
  const localLayer = Layer.succeed(
    SetupLocalModelsPort,
    SetupLocalModelsPort.of({
      getSetupLocalSnapshot: () =>
        Effect.sync(() => {
          snapshotCalls += 1
          return opts.getLocalSnapshot ? opts.getLocalSnapshot() : EMPTY_SETUP_LOCAL_STATUS
        }),
      probeLocalRuntimeHealth: (input) =>
        Effect.sync(() =>
          opts.probeLocalHealth
            ? opts.probeLocalHealth(input?.model)
            : {
                ok: false,
                code: "local_binary_missing",
                model: input?.model ?? null,
                message: "Local Zeratul engine binary is missing.",
                detail: null,
                binaryAvailable: false,
                modelInstalled: false,
                s1ZealotReady: false,
                s15DragoonReady: false,
                s2Loaded: false,
                s2Contested: false,
                holderPid: null,
                holderCmd: null
              }
        ),
      getReusableBlobPreview: () =>
        Effect.sync(() => {
          const blobs = opts.reusableBlobs ?? []
          const totalReusableBytes = blobs.reduce((acc, b) => acc + b.savedBytes, 0)
          return { reusableBlobs: blobs, totalReusableBytes }
        })
    })
  )

  let authServiceRef: StandaloneSetupAndAuthHandle["authService"] | undefined
  let setupServiceRef: StandaloneSetupAndAuthHandle["setupService"] | undefined

  const adapter = createLiveSetupAuthControlAdapter({
    homeDir: opts.homeDir,
    env: opts.env ?? {},
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    ...(opts.devicePollIntervalMs !== undefined
      ? { devicePollIntervalMs: opts.devicePollIntervalMs }
      : {}),
    openBrowser: false,
    keychainMirror: false,
    detectAcpDelegates: () => [
      { id: "codex-acp", label: "Codex ACP", configured: true, defaultModel: "o3" }
    ],
    onAttemptUpdated: (attempt) => {
      opts.onAttemptUpdatedHook?.(attempt)
      return authServiceRef ? authServiceRef.notifyAttemptTransition(attempt) : Effect.void
    },
    onAuthMutated: () =>
      setupServiceRef ? setupServiceRef.invalidateStatusCache() : Effect.void
  })

  const scope = Effect.runSync(Scope.make())
  const events: Array<{ readonly type: string; readonly data: Readonly<Record<string, unknown>> }> =
    []

  const handle = await Effect.runPromise(
    Effect.gen(function* () {
      const built = yield* makeStandaloneSetupAndAuthHandler({
        setupAuthAdapter: adapter,
        localModelsLayer: localLayer,
        ...(opts.expectedToken !== undefined ? { expectedToken: opts.expectedToken } : {}),
        ...(opts.revokedDeviceIds !== undefined
          ? { revokedDeviceIds: opts.revokedDeviceIds }
          : {}),
        ...(opts.externalCatalog !== undefined
          ? { externalCatalog: opts.externalCatalog }
          : {})
      })
      return built
    }).pipe(Scope.provide(scope))
  )

  authServiceRef = handle.authService
  setupServiceRef = handle.setupService

  // Capture published EventFeed events deterministically via subscription stream fiber
  const origPublish = handle.feed.publish.bind(handle.feed)
  ;(handle.feed as { publish: typeof origPublish }).publish = (input) =>
    origPublish(input).pipe(
      Effect.tap((ev) =>
        Effect.sync(() => {
          events.push({ type: ev.type, data: ev.data })
        })
      )
    )

  activeClosers.push(async () => {
    await Effect.runPromise(adapter.disposeAttemptsEffect())
    await Effect.runPromise(Scope.close(scope, Effect.void.pipe(Effect.exit, Effect.runSync)))
  })

  return {
    handle,
    events,
    getLocalSnapshotCallCount: () => snapshotCalls
  }
}

describe("Issue #15120 — Daemon Two-Tier Readiness Gate & Unified Auth Plane", () => {
  it("keeps setupRoutes.ts and authSetupRoutes.ts 100% free of FORBIDDEN_BUNDLE_STRINGS and forbidden static imports", () => {
    const workosAllowedScrubberRe = /workos(?!_(?:api_key|client_secret|cookie_password))/
    for (const fileName of ["setupRoutes.ts", "authSetupRoutes.ts"]) {
      const fullPath = path.join(SERVER_SRC_DIR, fileName)
      const raw = fs.readFileSync(fullPath, "utf8")
      const lower = raw.toLowerCase()

      for (const needle of FORBIDDEN_BUNDLE_STRINGS) {
        const needleLower = needle.toLowerCase()
        if (needleLower === "workos") {
          expect(
            workosAllowedScrubberRe.test(lower),
            `${fileName} must not contain 'workos'`
          ).toBe(false)
        } else {
          expect(
            lower.includes(needleLower),
            `${fileName} must not contain forbidden bundle string '${needle}'`
          ).toBe(false)
        }
      }

      for (const modPattern of FORBIDDEN_MODULE_PATTERNS) {
        expect(
          raw.includes(modPattern),
          `${fileName} must not reference forbidden module '${modPattern}'`
        ).toBe(false)
      }
      expect(raw).not.toMatch(/from\s+["'][^"']*\/auth\/openagents/)
    }
  })

  it("enforces atomic O_EXCL 0600 auth.json persistence, sliding 30d/7d grant horizon, Keychain stdin mirror, and strict HTTPS allowlist", () => {
    const homeDir = makeTempDir("oa-auth-hardening-")
    const now = 1_770_000_000_000
    const seenKeychainCalls: Array<{
      readonly cmd: string
      readonly args: ReadonlyArray<string>
      readonly stdin: string
    }> = []

    saveStoredOpenAgentsAuth(
      {
        origin: "https://openagents.com",
        accountId: "wos_acct_1",
        email: "alice@openagents.com",
        label: "Alice",
        accessToken: "oa_at_secret_value_1",
        refreshToken: "oa_rt_secret_value_1",
        expiresAtMs: now + 3600_000,
        authKind: "workos"
      },
      homeDir,
      {
        nowMs: now,
        platform: "darwin",
        keychainMirror: (cmd, args, stdinBuf) => {
          seenKeychainCalls.push({
            cmd,
            args,
            stdin: stdinBuf.toString("utf8")
          })
          return { exitCode: 0, stderr: "" }
        }
      }
    )

    const authPath = resolveAuthFilePath(homeDir)
    const authDir = path.dirname(authPath)
    expect(fs.statSync(authDir).mode & 0o777).toBe(0o700)
    expect(fs.statSync(authPath).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(authDir)).toEqual(["auth.json"])

    // Keychain mirror uses stdin (`security -i`) and hex-encoded secret — never argv
    expect(seenKeychainCalls).toHaveLength(1)
    expect(seenKeychainCalls[0]!.cmd).toBe("/usr/bin/security")
    expect(seenKeychainCalls[0]!.args).toEqual(["-i"])
    expect(seenKeychainCalls[0]!.stdin).toContain("add-generic-password -U")
    expect(seenKeychainCalls[0]!.stdin).toContain("-X ")
    expect(seenKeychainCalls[0]!.stdin).not.toContain("oa_at_secret_value_1")
    expect(
      mirrorSecretToMacOsKeychain(
        { service: "com.openagents.test", account: "u1", secret: "s3cr3t" },
        { platform: "linux" }
      )
    ).toBe(false)

    const stored = readStoredOpenAgentsAuth(homeDir)
    expect(stored?.obtainedAtMs).toBe(now)
    expect(stored?.grantExpiresAtMs).toBe(now + DEFAULT_GRANT_HORIZON_MS)

    // > 7 days remaining -> grantExpiringSoon: false
    const freshHorizon = resolveOpenAgentsGrantHorizon(stored, now + 10 * 86_400_000)
    expect(freshHorizon.grantExpiringSoon).toBe(false)

    // <= 7 days remaining -> grantExpiringSoon: true
    const soonHorizon = resolveOpenAgentsGrantHorizon(
      stored,
      now + DEFAULT_GRANT_HORIZON_MS - GRANT_EXPIRING_SOON_WINDOW_MS
    )
    expect(soonHorizon.grantExpiringSoon).toBe(true)

    // Strict HTTPS inference-host allowlist checks
    expect(validateOpenAgentsInferenceOrigin("https://openagents.com/api/v1", {}).ok).toBe(true)
    expect(validateOpenAgentsInferenceOrigin("https://staging.openagents.com/api/v1", {}).ok).toBe(
      true
    )
    expect(validateOpenAgentsInferenceOrigin("http://openagents.com/api/v1", {}).ok).toBe(false)
    expect(validateOpenAgentsInferenceOrigin("https://evil-redirect.example/api/v1", {}).ok).toBe(
      false
    )
    expect(validateOpenAgentsInferenceOrigin("http://127.0.0.1:5179/api/v1", {}).ok).toBe(false)
    expect(
      validateOpenAgentsInferenceOrigin("http://127.0.0.1:5179/api/v1", {
        OPENAGENTS_ORIGIN: "http://127.0.0.1:5179"
      }).ok
    ).toBe(true)
  })

  it("deduplicates concurrent GET /api/setup/status calls and reflects out-of-band auth.json & preferences.json edits immediately", async () => {
    const homeDir = makeTempDir("oa-status-dedupe-")
    const { handle, getLocalSnapshotCallCount } = await openTestSetupHarness({ homeDir })

    // 8 concurrent GET /api/setup/status calls -> single-flight deduplicated to 1 snapshot probe
    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        handle.handler(new Request("http://127.0.0.1/api/setup/status"))
      )
    )
    const bodies = (await Promise.all(burst.map((r) => r.json()))) as Array<SetupStatusResponse>
    expect(burst.every((r) => r.status === 200)).toBe(true)
    expect(getLocalSnapshotCallCount()).toBe(1)
    expect(bodies[0]!.configured).toBe(false)
    expect(bodies[0]!.activeMode).toBe("none")
    expect(bodies[0]!.firstRunSkipped).toBe(false)

    // Out-of-band CLI edit to auth.json reflects immediately without daemon restart or TTL wait
    const now = Date.now()
    saveStoredOpenAgentsAuth(
      {
        origin: "https://openagents.com",
        accountId: "wos_cli_1",
        email: "cli@openagents.com",
        label: "CLI User",
        accessToken: "oa_at_cli_token",
        refreshToken: "oa_rt_cli_token",
        expiresAtMs: now + 3600_000,
        obtainedAtMs: now - 25 * 86_400_000,
        grantExpiresAtMs: now + 5 * 86_400_000,
        authKind: "workos"
      },
      homeDir,
      { keychainMirror: false }
    )

    const afterAuthRes = await handle.handler(new Request("http://127.0.0.1/api/setup/status"))
    const afterAuth = (await afterAuthRes.json()) as SetupStatusResponse
    expect(afterAuth.configured).toBe(true)
    expect(afterAuth.activeMode).toBe("cloud")
    expect(afterAuth.cloud.signedIn).toBe(true)
    expect(afterAuth.cloud.email).toBe("cli@openagents.com")
    expect(afterAuth.cloud.grantExpiringSoon).toBe(true)

    // Out-of-band CLI edit to preferences.json reflects immediately
    writePreferencesPatchSync(homeDir, {
      mode: "local",
      provider: "local-zeratul",
      model: "psionic/zeratul",
      firstRunSkipped: true
    })

    const afterPrefsRes = await handle.handler(new Request("http://127.0.0.1/api/setup/status"))
    const afterPrefs = (await afterPrefsRes.json()) as SetupStatusResponse
    expect(afterPrefs.activeMode).toBe("local")
    expect(afterPrefs.pinnedProvider).toBe("local-zeratul")
    expect(afterPrefs.pinnedModel).toBe("psionic/zeratul")
    expect(afterPrefs.firstRunSkipped).toBe(true)
    expect(readRawPreferencesRecord(homeDir).record["firstRunSkipped"]).toBe(true)
    expect(readRawPreferencesRecord(homeDir).record["onboardingCompleted"]).toBeUndefined()
  })

  it("catches expired oa_rt_*, untrusted refresh redirects, invalid BYOK keys, and contested GPU holderPid while blaming the pinned provider", async () => {
    const homeDir = makeTempDir("oa-runtime-check-")
    const now = 1_770_500_000_000
    let refreshMode: "expired_401" | "http_redirect" | "evil_host" = "expired_401"
    const seenBearerTargets: Array<string> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const authHdr = new Headers(init?.headers).get("authorization")
      if (authHdr) seenBearerTargets.push(url)

      if (url === "https://openagents.com/api/auth/refresh") {
        if (refreshMode === "expired_401") {
          return new Response(
            JSON.stringify({ error: "invalid_token", detail: "Refresh token expired" }),
            { status: 401, headers: { "content-type": "application/json" } }
          )
        }
        if (refreshMode === "http_redirect") {
          return new Response(
            JSON.stringify({
              ok: true,
              access_token: "oa_at_hijacked",
              refresh_token: "oa_rt_hijacked",
              api_base_url: "http://openagents.com/api/v1"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            ok: true,
            access_token: "oa_at_hijacked",
            refresh_token: "oa_rt_hijacked",
            origin: "https://attacker.example"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (url === "https://api.anthropic.com/v1/models") {
        return new Response(JSON.stringify({ error: "invalid_api_key" }), { status: 401 })
      }
      return new Response("not found", { status: 404 })
    }

    let localGpuContested = false
    const { handle, events } = await openTestSetupHarness({
      homeDir,
      fetchImpl: mockFetch,
      nowMs: () => now,
      getLocalSnapshot: () => ({
        ...EMPTY_SETUP_LOCAL_STATUS,
        hardwareTier: "pq4a-ready",
        installedPackIds: localGpuContested ? ["pq4a-q4"] : []
      }),
      probeLocalHealth: (model) =>
        localGpuContested
          ? {
              ok: false,
              code: "local_gpu_contested",
              model: model ?? "psionic/zeratul",
              message: "Metal GPU slot on :8093 is contested by another process.",
              detail: null,
              binaryAvailable: true,
              modelInstalled: true,
              s1ZealotReady: true,
              s15DragoonReady: true,
              s2Loaded: false,
              s2Contested: true,
              holderPid: 48291,
              holderCmd: "llama-server"
            }
          : {
              ok: false,
              code: "local_binary_missing",
              model: model ?? null,
              message: "Local binary missing.",
              detail: null,
              binaryAvailable: false,
              modelInstalled: false,
              s1ZealotReady: false,
              s15DragoonReady: false,
              s2Loaded: false,
              s2Contested: false,
              holderPid: null,
              holderCmd: null
            }
    })

    // 1. Expired access token + expired oa_rt_* refresh token -> blames pinned openagents-cloud
    saveStoredOpenAgentsAuth(
      {
        origin: "https://openagents.com",
        accountId: "wos_exp",
        email: "exp@openagents.com",
        label: "Exp",
        accessToken: "oa_at_expired_secret",
        refreshToken: "oa_rt_expired_secret",
        expiresAtMs: now - 5_000,
        obtainedAtMs: now - 86_400_000,
        grantExpiresAtMs: now + 20 * 86_400_000,
        authKind: "workos"
      },
      homeDir,
      { nowMs: now, keychainMirror: false }
    )
    await handle.handler(
      new Request("http://127.0.0.1/api/auth/confirm-model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "cloud",
          provider: "openagents-cloud",
          model: "google/gemini-4-neon"
        })
      })
    )

    const expCheckRes = await handle.handler(
      new Request("http://127.0.0.1/api/setup/runtime-check", { method: "POST" })
    )
    const expCheck = (await expCheckRes.json()) as SetupRuntimeCheckResponse
    expect(expCheck.ok).toBe(false)
    expect(expCheck.provider).toBe("openagents-cloud")
    expect(expCheck.code).toBe("cloud_refresh_failed")
    expect(JSON.stringify(expCheck)).not.toContain("oa_rt_expired_secret")
    expect(JSON.stringify(expCheck)).not.toContain("oa_at_expired_secret")

    // 2. Refresh response returning plain http:// inference host fails closed with 0 bearer leaks
    saveStoredOpenAgentsAuth(
      {
        origin: "https://openagents.com",
        accountId: "wos_http",
        email: "http@openagents.com",
        label: "Http",
        accessToken: "oa_at_old_tok",
        refreshToken: "oa_rt_valid_tok",
        expiresAtMs: now - 5_000,
        obtainedAtMs: now - 86_400_000,
        grantExpiresAtMs: now + 20 * 86_400_000,
        authKind: "workos"
      },
      homeDir,
      { nowMs: now, keychainMirror: false }
    )
    refreshMode = "http_redirect"
    const httpRedirectCheck = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/setup/runtime-check", { method: "POST" })
      )
    ).json()) as SetupRuntimeCheckResponse
    expect(httpRedirectCheck.ok).toBe(false)
    expect(httpRedirectCheck.provider).toBe("openagents-cloud")
    expect(httpRedirectCheck.code).toBe("cloud_refresh_failed")

    // 3. Refresh response returning non-allowlisted https://attacker.example fails closed
    refreshMode = "evil_host"
    const evilHostCheck = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/setup/runtime-check", { method: "POST" })
      )
    ).json()) as SetupRuntimeCheckResponse
    expect(evilHostCheck.ok).toBe(false)
    expect(evilHostCheck.code).toBe("cloud_refresh_failed")
    expect(seenBearerTargets).toEqual([])

    // 4. Contested :8093 GPU surfaces holderPid & blames pinned local-zeratul even in hybrid mode
    localGpuContested = true
    await handle.handler(
      new Request("http://127.0.0.1/api/auth/confirm-model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "hybrid",
          provider: "local-zeratul",
          model: "psionic/zeratul",
          hybridOffload: true
        })
      })
    )
    const gpuCheck = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/setup/runtime-check", { method: "POST" })
      )
    ).json()) as SetupRuntimeCheckResponse
    expect(gpuCheck.ok).toBe(false)
    expect(gpuCheck.provider).toBe("local-zeratul")
    expect(gpuCheck.code).toBe("local_gpu_contested")
    expect(gpuCheck.detail).toContain("48291")
    expect(gpuCheck.detail).toContain("llama-server")
    expect(gpuCheck.suggestedActions).toContain("evict_gpu_holder")

    // 5. Invalid BYOK key with keepExistingDefault: true NEVER overwrites active default model
    const byokRes = await handle.handler(
      new Request("http://127.0.0.1/api/auth/byok", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "anthropic",
          apiKey: "sk-ant-invalid-secret-key-9999",
          model: "claude-sonnet-4-5",
          keepExistingDefault: true
        })
      })
    )
    const byokBody = (await byokRes.json()) as AuthByokResponse
    expect(byokBody.ok).toBe(false)
    expect(byokBody.runtimeCheck.provider).toBe("anthropic")
    expect(byokBody.runtimeCheck.code).toBe("byok_key_invalid")
    expect(byokBody.status.pinnedProvider).toBe("local-zeratul")
    expect(byokBody.status.pinnedModel).toBe("psionic/zeratul")
    expect(JSON.stringify(byokBody)).not.toContain("sk-ant-invalid-secret-key-9999")
    expect(JSON.stringify(events)).not.toContain("sk-ant-invalid-secret-key-9999")
  })

  it("completes Magic Code, RFC 8628 Device Flow, Cloud API Key, Custom Endpoint Probe, Skip, Import Preview, and Logout cleanly", async () => {
    const homeDir = makeTempDir("oa-auth-flows-")
    const codexDir = path.join(homeDir, ".codex", "sessions")
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, "rollout-1.jsonl"),
      `${JSON.stringify({
        type: "user",
        sessionId: "codex_ses_1",
        cwd: "/tmp/proj",
        timestamp: "2026-12-28T01:00:00Z",
        message: { role: "user", content: "Refactor auth daemon plane" }
      })}\n`,
      "utf8"
    )
    const catalog = new ExternalHarnessCatalog({
      homeDir,
      dbPath: false,
      roots: [{ harness: "codex", dir: codexDir, maxDepth: 2 }]
    })
    activeClosers.push(async () => catalog.close())

    let deviceApproved = false
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://openagents.com/api/auth/workos/magic/start") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url === "https://openagents.com/api/auth/workos/magic/verify") {
        return new Response(
          JSON.stringify({
            ok: true,
            account: "wos_magic_1",
            access_token: "oa_at_magic_secret_tok",
            refresh_token: "oa_rt_magic_secret_tok",
            expires_in: 3600,
            usd_credits_micros: 0,
            user: { id: "m1", email: "magic@openagents.com", label: "Magic User" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/auth/device/start") {
        return new Response(
          JSON.stringify({
            device_code: "oadc_secret_device_code_token",
            user_code: "ABCD-2345",
            verification_uri: "https://openagents.com/device",
            verification_uri_complete: "https://openagents.com/device?user_code=ABCD-2345",
            expires_in: 600,
            interval: 1
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/auth/device/poll") {
        if (!deviceApproved) {
          deviceApproved = true
          return new Response(
            JSON.stringify({ error: "authorization_pending" }),
            { status: 400, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            access_token: "oa_at_device_approved_tok",
            refresh_token: "oa_rt_device_approved_tok",
            account_id: "wos_device_7",
            expires_in: 3600,
            api_base_url: "https://openagents.com/api/v1"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/auth/me") {
        return new Response(
          JSON.stringify({
            authenticated: true,
            signedIn: true,
            principal: {
              accountId: "wos_magic_1",
              email: "magic@openagents.com",
              label: "Magic User",
              authProvider: "magic"
            },
            credits: { balanceUsdMicros: 0 },
            github: { connected: false, login: null }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/auth/revoke") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url === "http://127.0.0.1:8000/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "qwen3-coder-30b" }, { id: "llama-3.3" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://127.0.0.1:8001/v1/models") {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("not found", { status: 404 })
    }

    let resolveDeviceSuccess!: () => void
    const deviceSucceededPromise = new Promise<void>((resolve) => {
      resolveDeviceSuccess = resolve
    })

    const { handle, events } = await openTestSetupHarness({
      homeDir,
      fetchImpl: mockFetch,
      externalCatalog: catalog,
      devicePollIntervalMs: 10,
      onAttemptUpdatedHook: (snap) => {
        if (snap.method === "device_code" && snap.status === "success") {
          resolveDeviceSuccess()
        }
      },
      reusableBlobs: [
        { packId: "pq4a-q4", savedBytes: 4_200_000_000, sourceKind: "ollama" }
      ]
    })

    // Providers catalog
    const provs = (await (
      await handle.handler(new Request("http://127.0.0.1/api/auth/providers"))
    ).json()) as AuthProvidersResponse
    expect(provs.providers[0]!.id).toBe("openagents-cloud")
    expect(provs.providers[0]!.recommended).toBe(true)
    expect(provs.providers.map((p) => p.id)).toEqual(
      expect.arrayContaining([
        "openagents-cloud",
        "local-zeratul",
        "anthropic",
        "openai",
        "openrouter",
        "google",
        "fireworks",
        "custom-openai",
        "codex-acp"
      ])
    )

    // Skip sets firstRunSkipped without setting configured or altering bypassPermissions
    const skipped = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/setup/skip", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ skipped: true })
        })
      )
    ).json()) as SetupStatusResponse
    expect(skipped.firstRunSkipped).toBe(true)
    expect(skipped.configured).toBe(false)

    // Import preview surfaces ExternalHarnessCatalog sessions + reusable blobs
    const preview = (await (
      await handle.handler(new Request("http://127.0.0.1/api/setup/import-preview"))
    ).json()) as SetupImportPreviewResponse
    expect(preview.sessions).toEqual([
      {
        harness: "codex",
        sessionCount: 1,
        latestTitle: "Refactor auth daemon plane"
      }
    ])
    expect(preview.totalReusableBytes).toBe(4_200_000_000)

    // Magic email start + verify -> surfaces needsThirdPartyLink & starterCreditEligible
    const magicStart = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/cloud/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "magic@openagents.com" })
        })
      )
    ).json()) as AuthMagicStartResponse
    expect(magicStart.status).toBe("awaiting_magic_code")

    const magicVerified = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/cloud/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attemptId: magicStart.attemptId, code: "123456" })
        })
      )
    ).json()) as AuthMagicVerifyResponse
    expect(magicVerified.attempt.status).toBe("success")
    expect(magicVerified.needsThirdPartyLink).toBe(true)
    expect(magicVerified.starterCreditEligible).toBe(true)

    // RFC 8628 Device Code start + background poll completion
    const devStart = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/cloud/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "device_code", keepExistingDefault: true })
        })
      )
    ).json()) as AuthCloudStartResponse
    expect(devStart.status).toBe("polling_device")
    expect(devStart.userCode).toBe("ABCD-2345")
    expect(JSON.stringify(devStart)).not.toContain("oadc_secret_device_code_token")

    await deviceSucceededPromise
    const devSnap = (await (
      await handle.handler(
        new Request(`http://127.0.0.1/api/auth/cloud/attempts/${devStart.attemptId}`)
      )
    ).json()) as AuthAttemptSnapshot
    expect(devSnap.status).toBe("success")

    // Custom probe auto-selects first model vs inline manual model input
    const probeWithModels = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/custom-probe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ baseUrl: "http://127.0.0.1:8000" })
        })
      )
    ).json()) as AuthCustomProbeResponse
    expect(probeWithModels.reachable).toBe(true)
    expect(probeWithModels.selectedModel).toBe("qwen3-coder-30b")
    expect(probeWithModels.needsModelInput).toBe(false)

    const probeEmptyModels = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/custom-probe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ baseUrl: "http://127.0.0.1:8001/v1" })
        })
      )
    ).json()) as AuthCustomProbeResponse
    expect(probeEmptyModels.reachable).toBe(true)
    expect(probeEmptyModels.selectedModel).toBeNull()
    expect(probeEmptyModels.needsModelInput).toBe(true)

    // Cloud key + Logout clears credentials and emits setup.updated
    const keySaved = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/cloud/key", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ apiKey: "oa_live_valid_secret_key" })
        })
      )
    ).json()) as AuthCloudKeyResponse
    expect(keySaved.status.cloud.signedIn).toBe(true)

    const confirmed = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/confirm-model", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "cloud",
            provider: "openagents-cloud",
            model: "google/gemini-4-carbon"
          })
        })
      )
    ).json()) as AuthConfirmModelResponse
    expect(confirmed.ok).toBe(true)
    expect(confirmed.status.pinnedModel).toBe("google/gemini-4-carbon")

    const loggedOut = (await (
      await handle.handler(
        new Request("http://127.0.0.1/api/auth/logout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
    ).json()) as AuthLogoutResponse
    expect(loggedOut.ok).toBe(true)
    expect(loggedOut.status.cloud.signedIn).toBe(false)
    expect(loggedOut.status.configured).toBe(false)

    // Zero raw tokens or codes in EventFeed
    const serializedFeed = JSON.stringify(events)
    expect(events.some((e) => e.type === "setup.updated")).toBe(true)
    expect(events.some((e) => e.type === "auth.attempt")).toBe(true)
    expect(serializedFeed).not.toContain("oa_at_magic_secret_tok")
    expect(serializedFeed).not.toContain("oa_rt_magic_secret_tok")
    expect(serializedFeed).not.toContain("oa_at_device_approved_tok")
    expect(serializedFeed).not.toContain("oadc_secret_device_code_token")
    expect(serializedFeed).not.toContain("oa_live_valid_secret_key")
  })

  it("enforces paired_remote vs local_owner authorization and mandatory Origin on cookie mutations", async () => {
    const homeDir = makeTempDir("oa-authz-")
    const masterSecret = "oa_master_daemon_token_256bit_secret"
    const coordinator = new HostPairingCoordinator()
    const offer = coordinator.mintOffer({
      hostId: "srv_1",
      hostName: "DevMac",
      candidateUrls: [{ kind: "lan", url: "http://127.0.0.1:4100" }],
      nowMs: Date.now()
    })
    const redeemed = coordinator.redeemOffer({
      code: offer.code,
      masterSecret,
      serverId: "srv_1",
      version: "0.7.0",
      deviceName: "iPhone",
      nowMs: Date.now()
    })
    if (!redeemed.ok) throw new Error("Expected redeem to succeed")

    const { handle } = await openTestSetupHarness({
      homeDir,
      expectedToken: masterSecret,
      revokedDeviceIds: () => coordinator.getRevokedDeviceIds()
    })

    const pairedHeaders = {
      authorization: `Bearer ${redeemed.sessionToken}`,
      "content-type": "application/json"
    }

    // paired_remote allowed on GET /api/setup/status and POST /api/setup/runtime-check
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/setup/status", { headers: pairedHeaders })
        )
      ).status
    ).toBe(200)
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/setup/runtime-check", {
            method: "POST",
            headers: pairedHeaders,
            body: "{}"
          })
        )
      ).status
    ).toBe(200)

    // paired_remote forbidden (403) on /api/setup/skip, /api/setup/import-preview, and /api/auth/*
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/setup/skip", {
            method: "POST",
            headers: pairedHeaders,
            body: "{}"
          })
        )
      ).status
    ).toBe(403)
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/setup/import-preview", { headers: pairedHeaders })
        )
      ).status
    ).toBe(403)
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/auth/providers", { headers: pairedHeaders })
        )
      ).status
    ).toBe(403)
    expect(
      (
        await handle.handler(
          new Request("http://127.0.0.1/api/auth/byok", {
            method: "POST",
            headers: pairedHeaders,
            body: JSON.stringify({ provider: "openai", apiKey: "sk-test1234567890" })
          })
        )
      ).status
    ).toBe(403)

    // Cookie-authenticated mutation without matching Origin is rejected with 403
    const unguarded = await openTestSetupHarness({ homeDir })
    expect(
      (
        await unguarded.handle.handler(
          new Request("http://127.0.0.1:4100/api/setup/skip", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4100",
              cookie: "psionic_loopback_session=tok123",
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
      ).status
    ).toBe(403)
    expect(
      (
        await unguarded.handle.handler(
          new Request("http://127.0.0.1:4100/api/setup/skip", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4100",
              origin: "https://evil.example",
              cookie: "psionic_loopback_session=tok123",
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
      ).status
    ).toBe(403)
    expect(
      (
        await unguarded.handle.handler(
          new Request("http://127.0.0.1:4100/api/setup/skip", {
            method: "POST",
            headers: {
              host: "127.0.0.1:4100",
              origin: "http://127.0.0.1:4100",
              cookie: "psionic_loopback_session=tok123",
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
      ).status
    ).toBe(200)
  })

  it("blocks unopted-in loopback HTTP origins, rejects symlinked parent dirs, scrubs BIP-39 mnemonics, and allows paired_remote over LAN when webServe is enabled", async () => {
    const homeDir = makeTempDir("oa-sec-p1-")
    const seenUrls: Array<string> = []
    const spyFetch: typeof fetch = async (input) => {
      seenUrls.push(String(input))
      return new Response("{}", { status: 200 })
    }

    // P1-F1: unopted-in http://127.0.0.1:9999 in auth.json must fail closed with env={}
    const authFile = resolveAuthFilePath(homeDir)
    fs.mkdirSync(path.dirname(authFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        origin: "http://127.0.0.1:9999",
        accountId: "acct_1",
        email: "test@openagents.com",
        label: "Test",
        accessToken: "oa_at_secret_access_123456",
        refreshToken: "oa_rt_secret_refresh_123456",
        expiresAtMs: 1000,
        authKind: "workos"
      }),
      { mode: 0o600 }
    )
    expect(await loadValidOpenAgentsAuth({ homeDir, env: {}, fetchImpl: spyFetch, nowMs: 5000 })).toBeUndefined()
    expect((await fetchOpenAgentsWhoami({ homeDir, env: {}, fetchImpl: spyFetch })).loggedIn).toBe(false)
    expect(await logoutOpenAgents({ homeDir, env: {}, fetchImpl: spyFetch })).toBe(true)
    expect(seenUrls).toEqual([])
    const dec = decodeAndValidateAuthTokenPayload(
      JSON.stringify({ access_token: "oa_at_secret_access_123456" }),
      "http://127.0.0.1:9999",
      "workos",
      { env: {} }
    )
    expect(dec.ok).toBe(false)

    // P1-F2: symlinked parent directory rejected by atomicWriteSecretFileSync
    const symHome = makeTempDir("oa-sym-home-")
    const extTarget = makeTempDir("oa-ext-target-")
    fs.mkdirSync(path.join(symHome, ".openagents"), { recursive: true })
    fs.symlinkSync(extTarget, path.join(symHome, ".openagents", "psionic-code"))
    expect(() =>
      atomicWriteSecretFileSync(resolveAuthFilePath(symHome), '{"secret":true}')
    ).toThrow(/symlink/i)
    expect(fs.readdirSync(extTarget)).toEqual([])

    // P1-F4: 12-word BIP-39 mnemonic scrubbed on auth error wire
    const mnemHome = makeTempDir("oa-mnem-home-")
    const mnemHarness = await openTestSetupHarness({
      homeDir: mnemHome,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error:
              "Upstream error key=oa_live_112233445566 seed=abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
          }),
          { status: 502, headers: { "content-type": "application/json" } }
        )
    })
    const devRes = await mnemHarness.handle.handler(
      new Request("http://127.0.0.1/api/auth/cloud/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "device_code" })
      })
    )
    expect(devRes.status).toBe(502)
    const devText = await devRes.text()
    expect(devText).not.toContain("oa_live_112233445566")
    expect(devText).not.toContain("abandon abandon abandon")

    // Rev1 #4: paired_remote bearer over LAN Host header succeeds even when webController is enabled
    const masterSecret = "master_lan_15120_secret_token_32bytes"
    const coordinator = new HostPairingCoordinator()
    const nowLan = Date.now()
    const offer = coordinator.mintOffer({
      hostId: "srv_lan_1",
      hostName: "DevMacLAN",
      candidateUrls: [{ kind: "lan", url: "http://192.168.1.50:4319" }],
      nowMs: nowLan
    })
    const redeemed = coordinator.redeemOffer({
      code: offer.code,
      masterSecret,
      serverId: "srv_lan_1",
      version: "0.7.0",
      deviceName: "iPhone LAN",
      nowMs: nowLan + 100
    })
    if (!redeemed.ok) throw new Error("expected paired token")
    const webController = createLoopbackWebServeController(masterSecret, { enabled: true })
    const emptyLocalLayer = Layer.succeed(
      SetupLocalModelsPort,
      SetupLocalModelsPort.of({
        getSetupLocalSnapshot: () => Effect.succeed(EMPTY_SETUP_LOCAL_STATUS),
        probeLocalRuntimeHealth: () =>
          Effect.succeed({
            ok: false,
            code: "local_binary_missing",
            model: null,
            message: "missing",
            detail: null,
            binaryAvailable: false,
            modelInstalled: false,
            s1ZealotReady: false,
            s15DragoonReady: false,
            s2Loaded: false,
            s2Contested: false,
            holderPid: null,
            holderCmd: null
          }),
        getReusableBlobPreview: () =>
          Effect.succeed({ reusableBlobs: [], totalReusableBytes: 0 })
      })
    )
    const lanHandle = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const built = yield* makeStandaloneSetupAndAuthHandler({
            homeDir: mnemHome,
            localModelsLayer: emptyLocalLayer,
            expectedToken: masterSecret,
            webController,
            revokedDeviceIds: () => coordinator.getRevokedDeviceIds()
          })
          const res = yield* Effect.promise(() =>
            built.handler(
              new Request("http://192.168.1.50:4319/api/setup/status", {
                headers: {
                  host: "192.168.1.50:4319",
                  origin: "psionic://localhost",
                  authorization: `Bearer ${redeemed.sessionToken}`
                }
              })
            )
          )
          return res.status
        })
      )
    )
    expect(lanHandle).toBe(200)
  })
})
