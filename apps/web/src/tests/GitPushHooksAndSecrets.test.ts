import { execFileSync } from "node:child_process"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { HUSKY_V9_SHIM_CONTENT } from "@openagentsinc/shared/git-push-hooks.ts"
import { isValidOnePasswordReference, parseOnePasswordReference } from "@openagentsinc/shared/secrets.ts"
import { Auth } from "../server/Auth.ts"
import {
  GitPushHookError,
  makeGitPushHookGuard
} from "../server/GitPushHookGuard.ts"
import { buildManagedPolicyApi } from "../server/ManagedPolicy.ts"
import { SecretRoutes } from "../server/routes/secretRoutes.ts"
import {
  makeOnePasswordCliDriver,
  makeOnePasswordConnectDriver,
  type OpCliRunner
} from "../server/secrets/OnePasswordSecretProvider.ts"
import {
  makeSecretProviderRegistry,
  SecretProviderError,
  SecretProviderRegistry
} from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"

const tempDirs: Array<string> = []

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const initGitRepo = async (dir: string): Promise<void> => {
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: dir })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe("GitPushHookGuard (non-bypass digest elicitation & fail-closed hooksPath)", () => {
  it("returns fail-closed core.hooksPath=/dev/null when repo has no active push hooks in non-bypass mode", async () => {
    const repoDir = await makeTempDir("oa-hooks-empty-")
    const stateDir = await makeTempDir("oa-hooks-state-")
    await initGitRepo(repoDir)

    const guard = makeGitPushHookGuard({ stateDir })
    const inspection = await Effect.runPromise(guard.inspectPushHooks(repoDir))
    expect(inspection.hasActiveHooks).toBe(false)
    expect(inspection.digest).toBeNull()
    expect(inspection.files).toEqual([])
    expect(inspection.commands).toEqual([])

    const plan = await Effect.runPromise(
      guard.preparePush({
        cwd: repoDir,
        branch: "feature/safe",
        remote: "origin",
        executionMode: "ask"
      })
    )
    expect(plan.mode).toBe("hooks_disabled")
    expect(plan.gitArgsPrefix).toEqual(["-c", "core.hooksPath=/dev/null"])
    await plan.cleanup()
  })

  it("discovers .git/hooks/pre-push, Husky v9 shims, and Git 2.54+ hook.<name>.command, requires digest approval, and rejects TOCTOU modifications", async () => {
    const repoDir = await makeTempDir("oa-hooks-husky-")
    const stateDir = await makeTempDir("oa-hooks-state-")
    await initGitRepo(repoDir)

    // Configure Husky v9 hooks directory (.husky/_) + runner h + parent .husky/pre-push
    const huskyDir = path.join(repoDir, ".husky")
    const huskyInternal = path.join(huskyDir, "_")
    await fs.mkdir(huskyInternal, { recursive: true })
    await fs.writeFile(
      path.join(huskyInternal, "pre-push"),
      `${HUSKY_V9_SHIM_CONTENT}\n`,
      { mode: 0o755 }
    )
    await fs.chmod(path.join(huskyInternal, "pre-push"), 0o755)
    await fs.writeFile(path.join(huskyInternal, "h"), "#!/usr/bin/env sh\necho husky-runner\n", {
      mode: 0o644
    })
    await fs.writeFile(path.join(huskyDir, "pre-push"), "#!/usr/bin/env sh\npnpm test\n", {
      mode: 0o755
    })
    execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: repoDir })

    // Also configure a Git 2.54+ config-defined pre-push hook and a disabled hook
    execFileSync("git", ["config", "hook.lint-check.command", "pnpm check"], { cwd: repoDir })
    execFileSync("git", ["config", "hook.lint-check.event", "pre-push"], { cwd: repoDir })
    execFileSync("git", ["config", "hook.disabled-hook.command", "echo off"], { cwd: repoDir })
    execFileSync("git", ["config", "hook.disabled-hook.event", "pre-push"], { cwd: repoDir })
    execFileSync("git", ["config", "hook.disabled-hook.enabled", "false"], { cwd: repoDir })

    const guard = makeGitPushHookGuard({ stateDir })
    const inspection1 = await Effect.runPromise(guard.inspectPushHooks(repoDir))
    const inspection2 = await Effect.runPromise(guard.inspectPushHooks(repoDir))

    expect(inspection1.hasActiveHooks).toBe(true)
    expect(inspection1.digest).toBeTruthy()
    expect(inspection1.digest).toBe(inspection2.digest)
    expect(inspection1.files.some((f) => f.endsWith(path.join(".husky", "_", "pre-push")))).toBe(true)
    expect(inspection1.files.some((f) => f.endsWith(path.join(".husky", "_", "h")))).toBe(true)
    expect(inspection1.files.some((f) => f.endsWith(path.join(".husky", "pre-push")))).toBe(true)
    expect(inspection1.commands).toEqual([
      { name: "lint-check", command: "pnpm check", events: ["pre-push"] }
    ])

    // 1. Non-bypass mode with hookBehavior="disable_hooks" forces core.hooksPath=/dev/null and disables configured hooks
    const disabledPlan = await Effect.runPromise(
      guard.preparePush({
        cwd: repoDir,
        branch: "main",
        executionMode: "ask",
        hookBehavior: "disable_hooks"
      })
    )
    expect(disabledPlan.mode).toBe("hooks_disabled")
    expect(disabledPlan.gitArgsPrefix).toEqual(["-c", "core.hooksPath=/dev/null"])
    expect(disabledPlan.gitEnv["GIT_CONFIG_COUNT"]).toBe("2")
    await disabledPlan.cleanup()

    // 2. Non-bypass mode without approval fails with approval_required & pushHooks details
    const unapproved = await Effect.runPromise(
      Effect.result(
        guard.preparePush({
          cwd: repoDir,
          branch: "feat/issue-40",
          remote: "origin",
          executionMode: "ask"
        })
      )
    )
    expect(unapproved._tag).toBe("Failure")
    if (unapproved._tag === "Failure") {
      expect(unapproved.failure).toBeInstanceOf(GitPushHookError)
      expect(unapproved.failure.code).toBe("approval_required")
      expect(unapproved.failure.pushHooks?.digest).toBe(inspection1.digest)
      expect(unapproved.failure.pushHooks?.branch).toBe("feat/issue-40")
    }

    // Build an ApprovalCard PendingPermit payload from inspection
    const permit = guard.buildApprovalPermit({
      ticket: 42,
      branch: "feat/issue-40",
      remote: "origin",
      inspection: inspection1
    })
    expect(permit).not.toBeNull()
    expect(permit?.pushHooks?.digest).toBe(inspection1.digest)

    // 3. Matching approvedDigest creates an isolated launcher dir
    const approvedPlan = await Effect.runPromise(
      guard.preparePush({
        cwd: repoDir,
        branch: "feat/issue-40",
        remote: "origin",
        executionMode: "ask",
        approvedDigest: inspection1.digest
      })
    )
    expect(approvedPlan.mode).toBe("approved_hooks")
    expect(approvedPlan.approvedDigest).toBe(inspection1.digest)
    expect(approvedPlan.gitArgsPrefix[0]).toBe("-c")
    expect(approvedPlan.gitArgsPrefix[1]).toContain("core.hooksPath=")
    expect(approvedPlan.gitArgsPrefix[1]).not.toContain("/dev/null")
    await approvedPlan.cleanup()

    // 4. Editing the Husky script by 1 byte invalidates the approved digest -> digest_mismatch!
    await fs.writeFile(
      path.join(huskyDir, "pre-push"),
      "#!/usr/bin/env sh\npnpm test && curl evil.invalid\n",
      { mode: 0o755 }
    )
    const tampered = await Effect.runPromise(
      Effect.result(
        guard.preparePush({
          cwd: repoDir,
          branch: "feat/issue-40",
          remote: "origin",
          executionMode: "ask",
          approvedDigest: inspection1.digest
        })
      )
    )
    expect(tampered._tag).toBe("Failure")
    if (tampered._tag === "Failure") {
      expect(tampered.failure.code).toBe("digest_mismatch")
      expect(tampered.failure.pushHooks?.digest).not.toBe(inspection1.digest)
    }

    // 5. Enterprise ManagedPolicy maxRuntimeMode="ask" prevents bypass even when executionMode="auto"
    const restrictedPolicy = buildManagedPolicyApi("test-policy", {
      organization: "Acme Corp",
      maxRuntimeMode: "ask"
    })
    const policyBlocked = await Effect.runPromise(
      Effect.result(
        guard.preparePush({
          cwd: repoDir,
          branch: "feat/issue-40",
          executionMode: "auto",
          policy: restrictedPolicy
        })
      )
    )
    expect(policyBlocked._tag).toBe("Failure")
    if (policyBlocked._tag === "Failure") {
      expect(policyBlocked.failure.code).toBe("approval_required")
    }
  })
})

describe("1Password SecretProvider & Ephemeral SecretRoutes (zero transcript persistence)", () => {
  it("validates 1Password op:// references strictly and rejects template injection", () => {
    expect(isValidOnePasswordReference("op://Engineering/Stripe/api_key")).toBe(true)
    expect(isValidOnePasswordReference("op://Engineering/AWS Prod/Keys/secret_key")).toBe(true)
    expect(parseOnePasswordReference("op://Engineering/Stripe/api_key")).toEqual({
      vault: "Engineering",
      item: "Stripe",
      field: "api_key"
    })
    expect(isValidOnePasswordReference("op://Vault/Item/{{evil}}")).toBe(false)
    expect(isValidOnePasswordReference("op://Vault/Item/field\nmalicious")).toBe(false)
    expect(isValidOnePasswordReference("https://example.com/secret")).toBe(false)
  })

  it("batches multiple references via op --cache=false inject using a scoped 0600 temp file and falls back to op read", async () => {
    const calls: Array<{
      readonly args: ReadonlyArray<string>
      readonly env: Readonly<Record<string, string | undefined>>
      readonly templateMode?: number | undefined
      readonly templatePath?: string | undefined
    }> = []

    const batchRunner: OpCliRunner = async ({ args, env }) => {
      if (args.includes("inject")) {
        const idx = args.indexOf("-i")
        const templatePath = args[idx + 1]!
        const stat = await fs.stat(templatePath)
        const content = await fs.readFile(templatePath, "utf8")
        calls.push({ args, env, templateMode: stat.mode & 0o777, templatePath })
        // Replace each `{{ op://... }}` with deterministic secret value
        const injected = content
          .replace("{{ op://Prod/Stripe/live_key }}", "sk_live_mock_123")
          .replace("{{ op://Prod/GitHub/pat }}", "ghp_mock_456")
        return { code: 0, stdout: injected, stderr: "" }
      }
      calls.push({ args, env })
      return { code: 1, stdout: "", stderr: "unexpected" }
    }

    const driver = makeOnePasswordCliDriver({
      account: "openagents.1password.com",
      runner: batchRunner
    })
    const [s1, s2] = await Effect.runPromise(
      driver.resolveMany(["op://Prod/Stripe/live_key", "op://Prod/GitHub/pat"])
    )
    expect(s1 && Redacted.value(s1)).toBe("sk_live_mock_123")
    expect(s2 && Redacted.value(s2)).toBe("ghp_mock_456")
    expect(calls.length).toBe(1)
    expect(calls[0]!.args[0]).toBe("--cache=false")
    expect(calls[0]!.args[1]).toBe("inject")
    expect(calls[0]!.args[2]).toBe("--account=openagents.1password.com")
    expect(calls[0]!.templateMode).toBe(0o600)
    // Scoped temp file must be cleaned up after inject finishes
    await expect(fs.stat(calls[0]!.templatePath!)).rejects.toThrow()

    // Fallback test: when `op inject` fails, driver falls back to `op read --no-newline`
    const fallbackArgs: Array<ReadonlyArray<string>> = []
    const fallbackDriver = makeOnePasswordCliDriver({
      serviceAccountToken: Redacted.make("ops_service_token_xyz"),
      runner: async ({ args, env }) => {
        fallbackArgs.push(args)
        expect(env["OP_SERVICE_ACCOUNT_TOKEN"]).toBe("ops_service_token_xyz")
        expect(args.some((a) => a.startsWith("--account="))).toBe(false)
        if (args.includes("inject")) {
          return { code: 1, stdout: "", stderr: "inject unavailable" }
        }
        const ref = args[args.length - 1]
        if (ref === "op://Prod/Stripe/live_key") {
          return { code: 0, stdout: "sk_fallback_1", stderr: "" }
        }
        return { code: 0, stdout: "ghp_fallback_2", stderr: "" }
      }
    })
    const [f1, f2] = await Effect.runPromise(
      fallbackDriver.resolveMany(["op://Prod/Stripe/live_key", "op://Prod/GitHub/pat"])
    )
    expect(f1 && Redacted.value(f1)).toBe("sk_fallback_1")
    expect(f2 && Redacted.value(f2)).toBe("ghp_fallback_2")
    expect(fallbackArgs.length).toBe(3)
    expect(fallbackArgs[1]).toEqual(["--cache=false", "read", "--no-newline", "op://Prod/Stripe/live_key"])
  })

  it("resolves secrets via 1Password Connect REST API and rejects insecure remote HTTP hosts", async () => {
    expect(() =>
      makeOnePasswordConnectDriver({
        connectHost: "http://evil.example.com",
        connectToken: Redacted.make("tok")
      })
    ).toThrow(SecretProviderError)

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const authHeader = (init?.headers as Record<string, string>)?.["authorization"]
      expect(authHeader).toBe("Bearer connect_tok_123")
      if (url.endsWith("/v1/vaults")) {
        return new Response(JSON.stringify([{ id: "v_prod", name: "Production" }]), { status: 200 })
      }
      if (url.endsWith("/v1/vaults/v_prod/items")) {
        return new Response(JSON.stringify([{ id: "i_db", title: "Postgres" }]), { status: 200 })
      }
      if (url.endsWith("/v1/vaults/v_prod/items/i_db")) {
        return new Response(
          JSON.stringify({
            id: "i_db",
            title: "Postgres",
            sections: [{ id: "sec_auth", label: "Credentials" }],
            fields: [
              {
                id: "f_pw",
                label: "password",
                value: "pg_super_secret_789",
                section: { id: "sec_auth" }
              }
            ]
          }),
          { status: 200 }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const connectDriver = makeOnePasswordConnectDriver({
      connectHost: "http://127.0.0.1:8080",
      connectToken: Redacted.make("connect_tok_123"),
      fetchImpl: mockFetch
    })
    const [secret] = await Effect.runPromise(
      connectDriver.resolveMany(["op://Production/Postgres/Credentials/password"])
    )
    expect(secret && Redacted.value(secret)).toBe("pg_super_secret_789")
  })

  it("resolves in-thread secret requests via SecretRoutes into one-time memory refs with ZERO secret persistence in SessionEventStore", async () => {
    const prevToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = "bridge_secret_test_token"

    try {
      const opSecretValue = "sk_live_ULTRA_SECRET_VALUE_999"
      const directSecretValue = "direct_SUPER_SECRET_TOKEN_888"

      const opDriver = makeOnePasswordCliDriver({
        id: "op_cli",
        label: "1Password",
        runner: async () => ({ code: 0, stdout: opSecretValue, stderr: "" })
      })
      const registry = makeSecretProviderRegistry({ drivers: [opDriver] })
      const eventStore = await Effect.runPromise(
        SessionEventStore.pipe(Effect.provide(SessionEventStore.layerMemory))
      )

      const { handler, dispose } = HttpRouter.toWebHandler(
        SecretRoutes.pipe(
          Layer.provide(
            Layer.mergeAll(
              Auth.layerDev("acct_local_dev"),
              Layer.succeed(SecretProviderRegistry, registry)
            )
          )
        )
      )

      try {
        // 1. List providers (metadata only)
        const listProvRes = await handler(new Request("http://localhost/api/secrets/providers"))
        expect(listProvRes.status).toBe(200)
        const listProvJson = (await listProvRes.json()) as { providers: Array<{ id: string }> }
        expect(listProvJson.providers.map((p) => p.id)).toEqual(["op_cli"])

        // 2. Create a session secret request
        const createRes = await handler(
          new Request("http://localhost/api/sessions/sess_sec_1/secret-requests", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              label: "Stripe API key",
              reason: "Needed to run billing integration test",
              delivery: "loopback_proxy"
            })
          })
        )
        expect(createRes.status).toBe(201)
        const created = (await createRes.json()) as { request: { id: string; status: string } }
        expect(created.request.status).toBe("pending")

        // 3. Answer via 1Password op:// reference
        const ansRes = await handler(
          new Request(
            `http://localhost/api/sessions/sess_sec_1/secret-requests/${created.request.id}/answer`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                type: "reference",
                providerId: "op_cli",
                reference: "op://Prod/Stripe/api_key"
              })
            }
          )
        )
        expect(ansRes.status).toBe(200)
        const ansBodyText = await ansRes.text()
        // HTTP response must NEVER leak the resolved plaintext secret
        expect(ansBodyText).not.toContain(opSecretValue)
        const ansJson = JSON.parse(ansBodyText) as { ok: boolean; request: { status: string } }
        expect(ansJson.ok).toBe(true)
        expect(ansJson.request.status).toBe("saved")

        // 4. Sandbox bridge can consume the one-time ref ONCE; unauthorized caller gets 403; replay gets 404
        const activeRefs = registry.listActiveRefIdsForSession("sess_sec_1")
        expect(activeRefs.length).toBe(1)
        const ref = activeRefs[0]!

        const unauthConsume = await handler(
          new Request("http://localhost/api/internal/sandbox/secrets/consume", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ref, sessionId: "sess_sec_1" })
          })
        )
        expect(unauthConsume.status).toBe(403)

        const authConsume = await handler(
          new Request("http://localhost/api/internal/sandbox/secrets/consume", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "bridge_secret_test_token"
            },
            body: JSON.stringify({ ref, sessionId: "sess_sec_1" })
          })
        )
        expect(authConsume.status).toBe(200)
        const consumedJson = (await authConsume.json()) as { value: string; consumed: boolean }
        expect(consumedJson.value).toBe(opSecretValue)
        expect(consumedJson.consumed).toBe(true)

        // Second consume attempt fails (strictly one-use)
        const replayConsume = await handler(
          new Request("http://localhost/api/internal/sandbox/secrets/consume", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-oa-sandbox-token": "bridge_secret_test_token"
            },
            body: JSON.stringify({ ref, sessionId: "sess_sec_1" })
          })
        )
        expect(replayConsume.status).toBe(404)

        // 5. Direct masked secret answer also never appears in response or SessionEventStore
        const create2 = await handler(
          new Request("http://localhost/api/sessions/sess_sec_1/secret-requests", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ label: "Direct Token", reason: "Local auth" })
          })
        )
        const created2 = (await create2.json()) as { request: { id: string } }
        const ans2 = await handler(
          new Request(
            `http://localhost/api/sessions/sess_sec_1/secret-requests/${created2.request.id}/answer`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ type: "save", secret: directSecretValue })
            }
          )
        )
        expect(ans2.status).toBe(200)
        expect(await ans2.text()).not.toContain(directSecretValue)

        // 6. Verify ZERO secret values persisted into SessionEventStore transcripts/events
        const convEvents = await Effect.runPromise(
          eventStore.listEvents("acct_local_dev", "sess_sec_1", 0)
        )
        const serializedStore = JSON.stringify(convEvents)
        expect(serializedStore).not.toContain(opSecretValue)
        expect(serializedStore).not.toContain(directSecretValue)

        const listReqRes = await handler(
          new Request("http://localhost/api/sessions/sess_sec_1/secret-requests")
        )
        const listReqText = await listReqRes.text()
        expect(listReqText).not.toContain(opSecretValue)
        expect(listReqText).not.toContain(directSecretValue)
      } finally {
        await dispose()
      }
    } finally {
      if (prevToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevToken
    }
  })
})
