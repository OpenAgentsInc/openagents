import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { applySandboxGitHandoff, captureSandboxGitHandoff } from "../sandbox/handoff.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import { HandoffRoutes } from "../server/routes/handoffRoutes.ts"
import {
  SandboxBridgeError,
  WorkerBackend,
  type AttachedWorkerSession
} from "../server/SandboxBridge.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SessionUploadStore } from "../server/SessionUploadStore.ts"
import { decodeHandoffCloudEvent } from "@openagentsinc/shared/context-handoff.ts"
import {
  DESKTOP_HANDOFF_CAPABILITY,
  DESKTOP_HANDOFF_COMMAND_PREFIX
} from "@openagentsinc/shared/git-handoff.ts"

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenAgents Test",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Test",
      GIT_COMMITTER_EMAIL: "test@openagents.com"
    }
  }).trim()

interface RecordedTaskDispatch {
  readonly sessionId: string
  readonly task: string
  readonly model?: string | undefined
  readonly providerAccountId?: string | undefined
  readonly harness?: string | undefined
  readonly executionRoute?: string | undefined
  readonly targetHostId?: string | null | undefined
  readonly branchName?: string | undefined
  readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
  readonly forceRecall?: boolean | undefined
}

const makeMockWorkerBackend = (opts: {
  readonly recorded: Array<RecordedTaskDispatch>
  readonly cloudRepoDir?: string | undefined
}) =>
  WorkerBackend.of({
    mode: "remote_sandbox",
    health: () =>
      Effect.succeed({
        mode: "remote_sandbox" as const,
        controlPlaneOk: true,
        worker: {
          binary: "mock-sandbox",
          source: "remote_sandbox",
          ready: true,
          label: "Mock sandbox"
        }
      }),
    ...(opts.cloudRepoDir
      ? {
          handoff: {
            captureSnapshot: (sessionId, snapOpts) =>
              Effect.tryPromise({
                try: () =>
                  captureSandboxGitHandoff(opts.cloudRepoDir!, {
                    sessionId,
                    source: "cloud",
                    ...(snapOpts?.branchName !== undefined ? { branchName: snapOpts.branchName } : {}),
                    ...(snapOpts?.pushBranch !== undefined ? { pushBranch: snapOpts.pushBranch } : {})
                  }),
                catch: (err) => new SandboxBridgeError(String(err), 500)
              }),
            applySnapshot: (_sessionId, snapshot, applyOpts) =>
              Effect.tryPromise({
                try: () =>
                  applySandboxGitHandoff(opts.cloudRepoDir!, snapshot, {
                    target: "cloud",
                    ...(applyOpts?.branchName !== undefined ? { branchName: applyOpts.branchName } : {})
                  }),
                catch: (err) => new SandboxBridgeError(String(err), 500)
              })
          }
        }
      : {}),
    direct: {
      sendTask: (sessionId, req) =>
        Effect.sync(() => {
          opts.recorded.push({
            sessionId,
            task: req.task,
            model: req.model,
            providerAccountId: req.providerAccountId,
            harness: req.harness,
            executionRoute: req.executionRoute,
            targetHostId: req.targetHostId,
            branchName: req.branchName,
            recall: req.recall,
            forceRecall: req.forceRecall
          })
        }),
      sendAnswer: () => Effect.void,
      sendSteer: () => Effect.void,
      sendStop: () => Effect.void
    },
    attach: (attachOpts) =>
      Effect.succeed<AttachedWorkerSession>({
        mode: "remote_sandbox",
        pid: null,
        sandboxId: `sbx_${attachOpts.sessionId}`,
        persistEvents: false,
        bridgePersists: false,
        sendTask: (req) =>
          Effect.sync(() => {
            opts.recorded.push({
              sessionId: attachOpts.sessionId,
              task: req.task,
              model: req.model,
              providerAccountId: req.providerAccountId,
              harness: req.harness,
              executionRoute: req.executionRoute,
              targetHostId: req.targetHostId,
              branchName: req.branchName,
              recall: req.recall,
              forceRecall: req.forceRecall
            })
          }),
        sendAnswer: () => Effect.void,
        sendSteer: () => Effect.void,
        sendStop: () => Effect.void
      })
  })

const makeMemoryEventStore = (): Promise<SessionEventStoreApi> =>
  Effect.runPromise(
    Effect.gen(function*() {
      return yield* SessionEventStore
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )

describe("Mid-Thread Provider & Bidirectional Cloud <-> Local Git Handoffs (#30)", () => {
  it("switches active thread across two different mock providers preserving continuity, budgeted recall, and canonical provider_handoff event", async () => {
    const secret = "issue-30-provider-switch-test-secret"
    const recorded: Array<RecordedTaskDispatch> = []
    const eventStore = await makeMemoryEventStore()
    const providerService = ProviderAccountService.makeMemory({
      verifyLiveCredentialsOnSave: false
    })
    const desktopHub = DesktopHostHub.makeMemory()
    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-issue30-uploads-"))
    const uploadStore = SessionUploadStore.make({ storageRoot: uploadDir })

    const accountId = "acct_handoff_alice"
    const authToken = signSessionToken(
      { accountId, kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const authHeaders = {
      authorization: `Bearer ${authToken}`,
      "content-type": "application/json"
    }

    // Connect Anthropic BYO API key, OpenAI BYO API key, and a local-only Claude CLI account
    const claudeAcct = await Effect.runPromise(
      providerService.saveCredential(accountId, {
        provider: "anthropic",
        authKind: "api_key",
        label: "Anthropic Work",
        apiKey: "sk-ant-test-key-0001"
      })
    )
    const openaiAcct = await Effect.runPromise(
      providerService.saveCredential(accountId, {
        provider: "openai",
        authKind: "api_key",
        label: "OpenAI Work",
        apiKey: "sk-openai-test-key-0002"
      })
    )
    await Effect.runPromise(
      providerService.upsertLocalDiscoveredAccounts(accountId, {
        desktopHostId: "host_local_only_mac",
        hostLabel: "MacBook Pro",
        accounts: [
          {
            providerAccountId: "pa_local_claude_cli",
            provider: "anthropic",
            label: "Claude CLI (Local)",
            identitySummary: "alice@openagents.com · Max"
          }
        ]
      })
    )

    const baseServices = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: secret,
          apiTokens: new Map(),
          defaultDevAccount: accountId
        })
      ),
      Layer.succeed(SessionEventStore, eventStore),
      Layer.succeed(ProviderAccountService, providerService),
      Layer.succeed(DesktopHostHub, desktopHub),
      Layer.succeed(SessionUploadStore, uploadStore),
      Layer.succeed(WorkerBackend, makeMockWorkerBackend({ recorded }))
    )

    const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseServices))
    const appLayer = Layer.mergeAll(HandoffRoutes, HttpServer.layerServices).pipe(
      Layer.provide(hubLayer),
      Layer.provide(HttpServer.layerServices)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

    try {
      const sessionId = "sess-mid-switch-1"
      await Effect.runPromise(
        eventStore.createConversation(accountId, {
          id: sessionId,
          title: "Mid-thread provider switch",
          sourceDevice: "web"
        })
      )
      // Simulate Turn 1 completed on Claude
      await Effect.runPromise(
        eventStore.appendEvent(accountId, {
          conversation: sessionId,
          turn: "turn-1",
          event: { kind: "user_message", text: "Design the rate limiter for /api/sessions" },
          model: "claude-opus-5-5"
        })
      )
      await Effect.runPromise(
        eventStore.appendEvent(accountId, {
          conversation: sessionId,
          turn: "turn-1",
          event: {
            kind: "tool_result",
            toolName: "shell",
            toolArgs: JSON.stringify({ cmd: "pnpm test src/tests/RateLimit.test.ts" }),
            text: "5 passing",
            diff: "diff --git a/src/server/RateLimiter.ts b/src/server/RateLimiter.ts\n+++ b/src/server/RateLimiter.ts\n+export const limit = 60\n"
          },
          model: "claude-opus-5-5"
        })
      )
      await Effect.runPromise(
        eventStore.appendEvent(accountId, {
          conversation: sessionId,
          turn: "turn-1",
          event: {
            kind: "completed",
            text: "Implemented token-bucket limiter in src/server/RateLimiter.ts with 5 passing tests.",
            stopReason: "finished"
          },
          model: "claude-opus-5-5"
        })
      )

      // 1. Attempting to switch a cloud session to a local-only CLI account MUST be refused
      const refusedRes = await handler(
        new Request(`https://openagents.com/api/sessions/${sessionId}/switch-provider`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            providerAccountId: "pa_local_claude_cli",
            model: "claude-sonnet-5-5"
          })
        })
      )
      expect([400, 403]).toContain(refusedRes.status)
      const refusedBody = (await refusedRes.json()) as { error?: string }
      expect((refusedBody.error ?? "").toLowerCase()).toContain("local")

      // 2. Switch mid-thread from Claude -> OpenAI/Codex and immediately continue!
      const switchRes = await handler(
        new Request(`https://openagents.com/api/sessions/${sessionId}/switch-provider`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            providerAccountId: openaiAcct.providerAccountId,
            model: "gpt-6.1-sol",
            effort: "high",
            tokenBudget: 16_000,
            continuePrompt: "Add sliding-window burst support and verify."
          })
        })
      )
      expect(switchRes.status).toBe(200)
      const switchBody = (await switchRes.json()) as {
        ok: boolean
        handoff: {
          estimatedTokens: number
          tokenBudget: number
          includedTurnIds: Array<string>
          changedFiles: Array<string>
          markdown: string
        }
        record: {
          kind: string
          toModel: string
          toProviderAccountId: string
        }
        snapshot: {
          model: string
          providerAccountId: string
          lastHandoff?: { kind: string; toModel?: string }
        }
      }

      expect(switchBody.ok).toBe(true)
      expect(switchBody.record.kind).toBe("provider_handoff")
      expect(switchBody.record.toModel).toBe("gpt-6.1-sol")
      expect(switchBody.record.toProviderAccountId).toBe(openaiAcct.providerAccountId)
      expect(switchBody.handoff.tokenBudget).toBe(16_000)
      expect(switchBody.handoff.estimatedTokens).toBeLessThanOrEqual(16_000)
      expect(switchBody.handoff.includedTurnIds).toContain("turn-1")
      expect(switchBody.handoff.changedFiles).toContain("src/server/RateLimiter.ts")
      expect(switchBody.snapshot.model).toBe("gpt-6.1-sol")
      expect(switchBody.snapshot.providerAccountId).toBe(openaiAcct.providerAccountId)
      expect(switchBody.snapshot.lastHandoff?.kind).toBe("provider_handoff")

      // Canonical handoff event is durably recorded in turnEvents
      const persistedEvents = await Effect.runPromise(
        eventStore.listEvents(accountId, sessionId, 0, 100)
      )
      const handoffEvents = persistedEvents
        .map((ev) => decodeHandoffCloudEvent(ev))
        .filter((x) => x !== null)
      expect(handoffEvents.length).toBe(1)
      expect(handoffEvents[0]!.kind).toBe("provider_handoff")
      expect(handoffEvents[0]!.toModel).toBe("gpt-6.1-sol")

      // Continuation turn was dispatched to OpenAI with forceRecall=true & full prior context!
      expect(recorded.length).toBe(1)
      expect(recorded[0]!.providerAccountId).toBe(openaiAcct.providerAccountId)
      expect(recorded[0]!.model).toBe("gpt-6.1-sol")
      expect(recorded[0]!.forceRecall).toBe(true)
      expect(recorded[0]!.recall?.length).toBeGreaterThan(0)
      const combinedRecallText = (recorded[0]!.recall ?? [])
        .map((r) => `${r.task}\n${r.reply}`)
        .join("\n")
      expect(combinedRecallText).toContain("Design the rate limiter for /api/sessions")
      expect(combinedRecallText).toContain("src/server/RateLimiter.ts")

      // 3. Switch back to Claude without continuePrompt to verify state update without auto-turn
      const backRes = await handler(
        new Request(`https://openagents.com/api/sessions/${sessionId}/switch-provider`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            providerAccountId: claudeAcct.providerAccountId,
            model: "claude-opus-5-5"
          })
        })
      )
      expect(backRes.status).toBe(200)
      expect(recorded.length).toBe(1)
    } finally {
      await dispose()
      fs.rmSync(uploadDir, { recursive: true, force: true })
    }
  })

  it("hands off git branch + dirty working tree diff + untracked files bidirectionally between Cloud Sandbox and Desktop bridge", async () => {
    // Load the real desktop bridge handoff executor directly from scripts/desktop-host-bridge.mjs
    const bridgeUrl = pathToFileURL(path.resolve("scripts/desktop-host-bridge.mjs")).href
    const bridgeMod = (await import(bridgeUrl)) as {
      executeDesktopHandoffCommand: (
        command: string,
        opts: { readonly realRoots: ReadonlyArray<string> }
      ) => Promise<{
        readonly status: "completed" | "failed" | "refused"
        readonly exitCode: number
        readonly stdout: string
        readonly stderr: string
      }>
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-issue30-git-handoff-"))
    const originBare = path.join(tmpRoot, "origin.git")
    const cloudRepo = path.join(tmpRoot, "cloud-repo")
    const desktopRepo = path.join(tmpRoot, "desktop-repo")
    const uploadDir = path.join(tmpRoot, "uploads")

    try {
      // Set up bare origin remote + initial commit + two independent clones (cloud & desktop)
      fs.mkdirSync(originBare, { recursive: true })
      git(originBare, ["init", "--bare", "--initial-branch=main"])
      git(tmpRoot, ["clone", originBare, cloudRepo])
      fs.writeFileSync(path.join(cloudRepo, "app.ts"), "export const version = 1\n", "utf8")
      git(cloudRepo, ["add", "app.ts"])
      git(cloudRepo, ["commit", "-m", "initial commit"])
      git(cloudRepo, ["push", "-u", "origin", "main"])
      git(tmpRoot, ["clone", originBare, desktopRepo])

      // Make a feature branch + commit + dirty tracked modification + untracked file in CLOUD
      const branch = "oa/handoff-sync-test"
      git(cloudRepo, ["checkout", "-b", branch])
      fs.writeFileSync(path.join(cloudRepo, "feature.ts"), "export const cloudCommit = true\n", "utf8")
      git(cloudRepo, ["add", "feature.ts"])
      git(cloudRepo, ["commit", "-m", "cloud feature commit"])
      const cloudHeadSha = git(cloudRepo, ["rev-parse", "HEAD"])
      fs.writeFileSync(
        path.join(cloudRepo, "app.ts"),
        "export const version = 2\nexport const dirtyFromCloud = true\n",
        "utf8"
      )
      fs.mkdirSync(path.join(cloudRepo, "notes"), { recursive: true })
      fs.writeFileSync(path.join(cloudRepo, "notes/plan.txt"), "cloud-untracked-note\n", "utf8")

      const secret = "issue-30-target-handoff-secret"
      const recorded: Array<RecordedTaskDispatch> = []
      const eventStore = await makeMemoryEventStore()
      const desktopHub = DesktopHostHub.makeMemory()
      const uploadStore = SessionUploadStore.make({ storageRoot: uploadDir })
      const accountId = "acct_handoff_bob"
      const hostId = "b".repeat(64)

      // Register online Desktop host advertising DESKTOP_HANDOFF_CAPABILITY
      await Effect.runPromise(
        desktopHub.registerHost(accountId, {
          hostId,
          label: "Bob Mac Studio",
          hostname: "bob-mac.local",
          platform: "darwin",
          arch: "arm64",
          generation: 1,
          capabilities: [DESKTOP_HANDOFF_CAPABILITY, "workspace_read"],
          workspaceRoots: [desktopRepo]
        })
      )
      await Effect.runPromise(
        desktopHub.issueGrant(accountId, hostId, { rights: ["observe", "operate", "terminal"] })
      )

      // Live in-process desktop bridge loop executing real `executeDesktopHandoffCommand`
      const realDesktopRepo = fs.realpathSync(desktopRepo)
      let stopBridge = false
      const bridgeLoop = (async () => {
        while (!stopBridge) {
          const poll = await Effect.runPromise(
            desktopHub.pollPendingExec(accountId, hostId, { waitMs: 50 })
          )
          if (poll.request) {
            const cmd = poll.request.command
            if (cmd.startsWith(DESKTOP_HANDOFF_COMMAND_PREFIX)) {
              const out = await bridgeMod.executeDesktopHandoffCommand(cmd, {
                realRoots: [realDesktopRepo]
              })
              await Effect.runPromise(
                desktopHub.submitExecResult(accountId, hostId, poll.request.requestId, {
                  status: out.status,
                  exitCode: out.exitCode,
                  stdout: out.stdout,
                  stderr: out.stderr,
                  durationMs: 10
                })
              )
            }
          }
        }
      })()

      const baseServices = Layer.mergeAll(
        Layer.succeed(
          Auth,
          Auth.make({
            mode: "required",
            sessionSecret: secret,
            apiTokens: new Map(),
            defaultDevAccount: accountId
          })
        ),
        Layer.succeed(SessionEventStore, eventStore),
        Layer.succeed(DesktopHostHub, desktopHub),
        Layer.succeed(SessionUploadStore, uploadStore),
        Layer.succeed(WorkerBackend, makeMockWorkerBackend({ recorded, cloudRepoDir: cloudRepo }))
      )
      const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseServices))
      const appLayer = Layer.mergeAll(HandoffRoutes, HttpServer.layerServices).pipe(
        Layer.provide(hubLayer),
        Layer.provide(HttpServer.layerServices)
      )
      const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

      try {
        const authToken = signSessionToken(
          { accountId, kind: "person", label: "Bob", email: "bob@openagents.com" },
          secret
        )
        const headers = {
          authorization: `Bearer ${authToken}`,
          "content-type": "application/json"
        }
        const sessionId = "sess-cloud-local-roundtrip"
        await Effect.runPromise(
          eventStore.createConversation(accountId, {
            id: sessionId,
            title: "Cloud <-> Local Handoff",
            workspace: desktopRepo,
            sourceDevice: "web"
          })
        )
        await Effect.runPromise(
          eventStore.appendEvent(accountId, {
            conversation: sessionId,
            turn: "turn-1",
            event: { kind: "user_message", text: "Update app.ts on feature branch" },
            model: "google/gemini-4-neon"
          })
        )
        await Effect.runPromise(
          eventStore.appendEvent(accountId, {
            conversation: sessionId,
            turn: "turn-1",
            event: { kind: "completed", text: "Started editing app.ts in cloud.", stopReason: "finished" },
            model: "google/gemini-4-neon"
          })
        )

        // === DIRECTION 1: CLOUD -> LOCAL DESKTOP ===
        const toDesktopRes = await handler(
          new Request(`https://openagents.com/api/sessions/${sessionId}/handoff-target`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              target: "desktop",
              desktopHostId: hostId,
              branchName: branch
            })
          })
        )
        expect(toDesktopRes.status).toBe(200)
        const toDesktop = (await toDesktopRes.json()) as {
          ok: boolean
          fromTarget: string
          target: string
          desktopHostId: string
          branchName: string
          headSha: string
          patchStorageId: string | null
          gitApply: { ok: boolean; appliedRepos: Array<{ patchApplied: boolean; untrackedWritten: number }> }
          handoff: { markdown: string }
        }
        expect(toDesktop.ok).toBe(true)
        expect(toDesktop.fromTarget).toBe("cloud")
        expect(toDesktop.target).toBe("desktop")
        expect(toDesktop.desktopHostId).toBe(hostId)
        expect(toDesktop.branchName).toBe(branch)
        expect(toDesktop.headSha).toBe(cloudHeadSha)
        expect(toDesktop.patchStorageId).not.toBeNull()
        expect(toDesktop.gitApply.ok).toBe(true)
        expect(toDesktop.gitApply.appliedRepos[0]!.patchApplied).toBe(true)
        expect(toDesktop.gitApply.appliedRepos[0]!.untrackedWritten).toBe(1)
        expect(toDesktop.handoff.markdown).toContain(branch)

        // Verify real git state on Desktop repo!
        expect(git(desktopRepo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branch)
        expect(git(desktopRepo, ["rev-parse", "HEAD"])).toBe(cloudHeadSha)
        expect(fs.readFileSync(path.join(desktopRepo, "app.ts"), "utf8")).toContain(
          "export const dirtyFromCloud = true"
        )
        expect(fs.readFileSync(path.join(desktopRepo, "notes/plan.txt"), "utf8")).toBe(
          "cloud-untracked-note\n"
        )

        // === DIRECTION 2: LOCAL DESKTOP -> CLOUD ===
        // Commit a desktop change, modify app.ts further, and add a new untracked desktop file!
        fs.writeFileSync(path.join(desktopRepo, "desktop-commit.ts"), "export const fromDesktop = 42\n", "utf8")
        git(desktopRepo, ["add", "desktop-commit.ts"])
        git(desktopRepo, ["commit", "-m", "desktop commit"])
        const desktopHeadSha = git(desktopRepo, ["rev-parse", "HEAD"])
        fs.writeFileSync(
          path.join(desktopRepo, "app.ts"),
          "export const version = 3\nexport const dirtyFromDesktop = true\n",
          "utf8"
        )
        fs.writeFileSync(path.join(desktopRepo, "desktop-notes.md"), "local-only-untracked\n", "utf8")

        // Reset cloud dirty state cleanly before applying reverse handoff (simulating diverged/fresh cloud repo)
        git(cloudRepo, ["reset", "--hard", "HEAD"])
        git(cloudRepo, ["clean", "-fd"])

        const toCloudRes = await handler(
          new Request(`https://openagents.com/api/sessions/${sessionId}/handoff-target`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              target: "cloud",
              branchName: branch
            })
          })
        )
        expect(toCloudRes.status).toBe(200)
        const toCloud = (await toCloudRes.json()) as {
          ok: boolean
          fromTarget: string
          target: string
          branchName: string
          headSha: string
          gitApply: { ok: boolean; appliedRepos: Array<{ patchApplied: boolean; untrackedWritten: number }> }
        }
        expect(toCloud.ok).toBe(true)
        expect(toCloud.fromTarget).toBe("desktop")
        expect(toCloud.target).toBe("cloud")
        expect(toCloud.branchName).toBe(branch)
        expect(toCloud.headSha).toBe(desktopHeadSha)
        expect(toCloud.gitApply.ok).toBe(true)

        // Verify real git state on Cloud repo matches Desktop branch + commit + dirty diff + untracked file!
        expect(git(cloudRepo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branch)
        expect(git(cloudRepo, ["rev-parse", "HEAD"])).toBe(desktopHeadSha)
        expect(fs.readFileSync(path.join(cloudRepo, "desktop-commit.ts"), "utf8")).toContain(
          "fromDesktop = 42"
        )
        expect(fs.readFileSync(path.join(cloudRepo, "app.ts"), "utf8")).toContain(
          "export const dirtyFromDesktop = true"
        )
        expect(fs.readFileSync(path.join(cloudRepo, "desktop-notes.md"), "utf8")).toBe(
          "local-only-untracked\n"
        )

        // Verify both canonical target_handoff events are persisted in SessionEventStore
        const allEvs = await Effect.runPromise(eventStore.listEvents(accountId, sessionId, 0, 100))
        const targetHandoffs = allEvs
          .map((e) => decodeHandoffCloudEvent(e))
          .filter((r) => r?.kind === "target_handoff")
        expect(targetHandoffs.length).toBe(2)
        expect(targetHandoffs[0]!.fromTarget).toBe("cloud")
        expect(targetHandoffs[0]!.toTarget).toBe("desktop")
        expect(targetHandoffs[1]!.fromTarget).toBe("desktop")
        expect(targetHandoffs[1]!.toTarget).toBe("cloud")

        // Verify conversation summary reflects updated cloud target & branch
        const conv = await Effect.runPromise(eventStore.getConversation(accountId, sessionId))
        expect(conv?.executionTarget).toBe("cloud")
        expect(conv?.branchName).toBe(branch)
      } finally {
        stopBridge = true
        await bridgeLoop
        await dispose()
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("spawns N parallel threads with isolated git branches via POST /api/sessions/multi-model-launch", async () => {
    const secret = "issue-30-multi-model-launch-secret"
    const recorded: Array<RecordedTaskDispatch> = []
    const eventStore = await makeMemoryEventStore()
    const providerService = ProviderAccountService.makeMemory({
      verifyLiveCredentialsOnSave: false
    })
    const accountId = "acct_multi_launch"

    const claudeAcct = await Effect.runPromise(
      providerService.saveCredential(accountId, {
        provider: "anthropic",
        authKind: "api_key",
        label: "Claude API",
        apiKey: "sk-ant-multi-01"
      })
    )
    const openaiAcct = await Effect.runPromise(
      providerService.saveCredential(accountId, {
        provider: "openai",
        authKind: "api_key",
        label: "OpenAI API",
        apiKey: "sk-openai-multi-02"
      })
    )
    const googleAcct = await Effect.runPromise(
      providerService.saveCredential(accountId, {
        provider: "google",
        authKind: "api_key",
        label: "Gemini API",
        apiKey: "AIza-multi-03"
      })
    )

    const baseServices = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: secret,
          apiTokens: new Map(),
          defaultDevAccount: accountId
        })
      ),
      Layer.succeed(SessionEventStore, eventStore),
      Layer.succeed(ProviderAccountService, providerService),
      Layer.succeed(WorkerBackend, makeMockWorkerBackend({ recorded }))
    )
    const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseServices))
    const appLayer = Layer.mergeAll(HandoffRoutes, HttpServer.layerServices).pipe(
      Layer.provide(hubLayer),
      Layer.provide(HttpServer.layerServices)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

    try {
      const token = signSessionToken(
        { accountId, kind: "person", label: "Tester", email: "tester@openagents.com" },
        secret
      )
      const res = await handler(
        new Request("https://openagents.com/api/sessions/multi-model-launch", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            prompt: "Optimize the SQL query planner for large session timelines",
            baseBranch: "oa/sql-opt",
            effort: "high",
            targets: [
              {
                model: "claude-opus-5-5",
                providerAccountId: claudeAcct.providerAccountId,
                label: "Claude Opus 5.5"
              },
              {
                model: "gpt-6.1-sol",
                providerAccountId: openaiAcct.providerAccountId,
                label: "GPT-6.1 Sol"
              },
              {
                model: "gemini-4-neon",
                providerAccountId: googleAcct.providerAccountId,
                label: "Gemini 4 Neon"
              }
            ]
          })
        })
      )
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        ok: boolean
        launched: Array<{
          sessionId: string
          branchName: string
          model: string
          providerAccountId: string
        }>
        failed: Array<unknown>
      }

      expect(body.ok).toBe(true)
      expect(body.failed).toHaveLength(0)
      expect(body.launched).toHaveLength(3)

      const sessionIds = new Set(body.launched.map((s) => s.sessionId))
      const branches = new Set(body.launched.map((s) => s.branchName))
      expect(sessionIds.size).toBe(3)
      expect(branches.size).toBe(3)
      expect(Array.from(branches).every((b) => b.startsWith("oa/sql-opt-"))).toBe(true)

      expect(recorded).toHaveLength(3)
      const modelsDispatched = new Set(recorded.map((r) => r.model))
      expect(modelsDispatched.has("claude-opus-5-5")).toBe(true)
      expect(modelsDispatched.has("gpt-6.1-sol")).toBe(true)
      expect(modelsDispatched.has("gemini-4-neon")).toBe(true)
    } finally {
      await dispose()
    }
  })
})
