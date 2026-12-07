// Firm reason: 1 (End-to-end Vitest verification of oa-pro plugin installer, cross-repo SessionStart hydration, and Interaction auto/confirm resume queue, #14383).
import { execFile } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterEach, describe, expect, it } from "vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService, type RecordedAskEmail } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { PlatformV1ManagedService } from "../server/PlatformV1ManagedService.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { InteractionsRoutes } from "../server/routes/interactionsRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { PlatformV1ManagedRoutes } from "../server/routes/platformV1ManagedRoutes.ts"
import { ProContextRoutes } from "../server/routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "../server/routes/proGovernanceRoutes.ts"
import { ProjectsRoutes } from "../server/routes/projectsRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "../server/routes/proWorkAndSurfaceRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { TeamsRoutes } from "../server/routes/teamsRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { installProPluginBundle, runCli } from "../standalone/oa-pro.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

const makeHarness = (defaultAccountId = "acct_dev_lead") => {
  const recordedEmails: Array<RecordedAskEmail> = []
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(defaultAccountId),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerFromEnv,
    MemoryLedgerStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    replyTokenSecret: "oa-pro-cli-test-secret-0123456789!",
    publicOrigin: "http://localhost",
    onEmailDispatched: (email) => {
      recordedEmails.push(email)
    }
  }).pipe(Layer.provideMerge(coreHub))

  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    interactionLayer,
    ProContextService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    ProGovernanceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    ProWorkAndSurfaceService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    PlatformV1CoreService.layerMemory().pipe(Layer.provideMerge(coreHub)),
    PlatformV1ManagedService.layerMemory().pipe(Layer.provideMerge(interactionLayer)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )

  const routes = Layer.mergeAll(
    ApiRoutes,
    TeamsRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    SessionControlRoutes
  )

  const webApp = HttpRouter.toWebHandler(routes.pipe(Layer.provide(serverLayer)))
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    return webApp.handler(new Request(url, init))
  }

  return {
    recordedEmails,
    fetchImpl,
    dispose: () => webApp.dispose()
  }
}

describe("oa-pro CLI, Plugin Installer & SessionStart / Auto-Resume Loop (#14383)", () => {
  it("generates Claude Code, Codex, and OpenAgents Desktop plugin manifests, slash commands, and SessionStart hooks", async () => {
    const tmp = makeTempDir("oa-pro-install-")
    const outChunks: Array<string> = []

    const code = await runCli(
      ["install", "--target", "all", "--dir", tmp, "--project", "proj_alpha", "--origin", "http://localhost:3100", "--json"],
      {
        stdout: (s) => outChunks.push(s),
        stderr: (s) => outChunks.push(s)
      }
    )
    expect(code).toBe(0)
    const parsed = JSON.parse(outChunks.join("")) as ReturnType<typeof installProPluginBundle>
    expect(parsed.writtenFiles).toContain(".claude-plugin/plugin.json")
    expect(parsed.writtenFiles).toContain(".claude-plugin/hooks.json")
    expect(parsed.writtenFiles).toContain(".claude/commands/email.md")
    expect(parsed.writtenFiles).toContain(".claude/commands/slack.md")
    expect(parsed.writtenFiles).toContain(".claude/commands/remember.md")
    expect(parsed.writtenFiles).toContain(".claude/commands/consult.md")
    expect(parsed.writtenFiles).toContain(".claude/commands/surface.md")
    expect(parsed.writtenFiles).toContain(".mcp.json")
    expect(parsed.writtenFiles).toContain(".agents/skills/openagents-pro/SKILL.md")
    expect(parsed.writtenFiles).toContain(".openagents/pro-plugin.json")

    const hooksJson = JSON.parse(
      fs.readFileSync(path.join(tmp, ".claude-plugin/hooks.json"), "utf8")
    ) as { hooks: { SessionStart: Array<{ hooks: Array<{ command: string }> }> } }
    expect(hooksJson.hooks.SessionStart[0]?.hooks[0]?.command).toContain(
      "session-start --harness claude --format claude-hook --project proj_alpha"
    )
  })

  it("hydrates cross-repo user/team/project memories at SessionStart and closes the [ASK] email -> inbound reply -> oa-pro resume loop", async () => {
    const h = makeHarness("acct_dev_lead")
    try {
      // 1. Create a team and project matching repo `acme/member-portal`
      const teamRes = await h.fetchImpl("http://localhost/api/teams", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer dev-token" },
        body: JSON.stringify({ name: "Core Product Team", slug: "core-product" })
      })
      expect(teamRes.status).toBe(201)
      const teamBody = (await teamRes.json()) as { team: { id: string } }
      const teamId = teamBody.team.id

      const projRes = await h.fetchImpl("http://localhost/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer dev-token" },
        body: JSON.stringify({
          name: "Member Portal",
          slug: "member-portal",
          teamId,
          githubRepo: "acme/member-portal",
          description: "Portal service",
          instructions: "Keep monochrome semantic tokens."
        })
      })
      expect(projRes.ok).toBe(true)
      const projBody = (await projRes.json()) as { project: { id: string } }
      const projectId = projBody.project.id

      const runOaPro = async (args: ReadonlyArray<string>, cwd = "/work/member-portal") => {
        const out: Array<string> = []
        const err: Array<string> = []
        const exitCode = await runCli(args, {
          cwd,
          env: {
            OA_CONTROL_PLANE_ORIGIN: "http://localhost",
            OA_DESKTOP_TOKEN: "dev-token"
          },
          fetchImpl: h.fetchImpl,
          stdout: (s) => out.push(s),
          stderr: (s) => err.push(s)
        })
        return { exitCode, stdout: out.join(""), stderr: err.join("") }
      }

      // 2. Save user-scoped, team-scoped, and project-scoped standing memories via `oa-pro remember`
      const remUser = await runOaPro([
        "remember",
        "--scope",
        "user",
        "--key",
        "commit-trailers",
        "Always include Co-Authored-By and Agent trailers on commits."
      ])
      expect(remUser.exitCode).toBe(0)

      const remTeam = await runOaPro([
        "remember",
        "--scope",
        "team",
        "--team",
        teamId,
        "--key",
        "db-access",
        "Sales tools must read sanitized member views via governed capabilities only."
      ])
      expect(remTeam.exitCode).toBe(0)

      const remProj = await runOaPro([
        "remember",
        "--scope",
        "project",
        "--project",
        projectId,
        "--key",
        "sms-rollout",
        "Phase 1 SMS onboarding routes to staff inbox before enabling autonomous replies."
      ])
      expect(remProj.exitCode).toBe(0)

      // 3. Verify `oa-pro session-start` in a completely unrelated repo STILL hydrates `scope: user`
      const unrelatedStart = await runOaPro(
        ["session-start", "--harness", "claude", "--format", "claude-hook"],
        "/work/unrelated-experiment"
      )
      expect(unrelatedStart.exitCode).toBe(0)
      const unrelatedHook = JSON.parse(unrelatedStart.stdout) as {
        hookSpecificOutput: { additionalContext: string }
      }
      expect(unrelatedHook.hookSpecificOutput.additionalContext).toContain("commit-trailers")
      expect(unrelatedHook.hookSpecificOutput.additionalContext).not.toContain("sms-rollout")

      // 4. Verify `oa-pro session-start` inside `/work/member-portal` auto-matches the project and hydrates ALL 3 scopes
      const matchedStart = await runOaPro(
        ["session-start", "--harness", "claude", "--session", "claude-ses-42", "--json"],
        "/work/member-portal"
      )
      expect(matchedStart.exitCode).toBe(0)
      const matchedJson = JSON.parse(matchedStart.stdout) as {
        matchedProject: { id: string } | null
        userFacts: Array<{ key: string }>
        teamFacts: Array<{ key: string }>
        projectFacts: Array<{ key: string }>
        renderedContextMarkdown: string
      }
      expect(matchedJson.matchedProject?.id).toBe(projectId)
      expect(matchedJson.userFacts.some((f) => f.key === "commit-trailers")).toBe(true)
      expect(matchedJson.teamFacts.some((f) => f.key === "db-access")).toBe(true)
      expect(matchedJson.projectFacts.some((f) => f.key === "sms-rollout")).toBe(true)

      // 5. Dispatch an `[ASK]` email digest bound to local session `claude-ses-42` (`resumeMode: confirm`)
      const askOut = await runOaPro(
        [
          "email",
          "--project",
          projectId,
          "--to",
          "lead@example.com",
          "--session",
          "claude-ses-42",
          "--harness",
          "claude",
          "--resume",
          "confirm",
          "--choice",
          "defer_summer:Defer automated POS sync to summer",
          "--choice",
          "ship_mvp:Ship manual reservation webhook for launch",
          "--json",
          "Which reservation scope should we lock for launch?"
        ],
        "/work/member-portal"
      )
      expect(askOut.exitCode).toBe(0)
      const createdAsk = JSON.parse(askOut.stdout) as {
        interaction: {
          interactionId: string
          localSessionBinding?: { harness: string; localSessionId: string }
        }
      }
      expect(createdAsk.interaction.localSessionBinding?.localSessionId).toBe("claude-ses-42")
      expect(h.recordedEmails.length).toBe(1)
      const replyToken = h.recordedEmails[0]!.replyToken
      expect(replyToken.length).toBeGreaterThan(20)

      // 6. Simulate inbound email reply ("2 - Ship manual reservation webhook for launch")
      const webhookRes = await h.fetchImpl("http://localhost/api/webhooks/interactions/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          replyToken,
          channel: "email",
          sender: "lead@example.com",
          text: "2"
        })
      })
      expect(webhookRes.status).toBe(200)
      const webhookBody = (await webhookRes.json()) as { status: string }
      expect(webhookBody.status).toBe("queued_for_confirmation")

      // 7. `oa-pro resume` lists the confirm_ready item for `claude-ses-42`, and `--apply` confirms + injects + acks it
      const queueBefore = await runOaPro([
        "resume",
        "--harness",
        "claude",
        "--session",
        "claude-ses-42",
        "--json"
      ])
      expect(queueBefore.exitCode).toBe(0)
      const queueBeforeJson = JSON.parse(queueBefore.stdout) as {
        confirmReadyCount: number
        items: Array<{ deliveryMode: string; interaction: { interactionId: string } }>
      }
      expect(queueBeforeJson.confirmReadyCount).toBe(1)
      expect(queueBeforeJson.items[0]?.interaction.interactionId).toBe(
        createdAsk.interaction.interactionId
      )

      const applied = await runOaPro([
        "resume",
        "--harness",
        "claude",
        "--session",
        "claude-ses-42",
        "--apply"
      ])
      expect(applied.exitCode).toBe(0)
      expect(applied.stdout).toContain("Ship manual reservation webhook for launch")

      // 8. Subsequent `oa-pro resume` is empty because `resumeAckedAtMs` was recorded
      const queueAfter = await runOaPro([
        "resume",
        "--harness",
        "claude",
        "--session",
        "claude-ses-42",
        "--json"
      ])
      const queueAfterJson = JSON.parse(queueAfter.stdout) as { items: Array<unknown> }
      expect(queueAfterJson.items).toHaveLength(0)
    } finally {
      await h.dispose()
    }
  })

  it("executes the packaged scripts/oa-pro.mjs standalone binary over real loopback TCP sockets", async () => {
    const execFileAsync = promisify(execFile)
    const scriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../scripts/oa-pro.mjs"
    )
    const h = makeHarness("acct_tcp_cli")
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const bodyBuf = Buffer.concat(chunks)
      const method = req.method ?? "GET"
      const webRes = await h.fetchImpl(`http://localhost${req.url ?? "/"}`, {
        method,
        headers: req.headers as Record<string, string>,
        ...(method !== "GET" && method !== "HEAD" && bodyBuf.length > 0 ? { body: bodyBuf } : {})
      })
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      const env = {
        ...process.env,
        OA_CONTROL_PLANE_ORIGIN: origin,
        OA_DESKTOP_TOKEN: "dev-tcp-token"
      }

      await execFileAsync(
        process.execPath,
        [scriptPath, "remember", "--scope", "user", "--key", "tcp-rule", "Verify real TCP sockets end-to-end."],
        { env, timeout: 15_000 }
      )

      const hydrated = await execFileAsync(
        process.execPath,
        [scriptPath, "session-start", "--harness", "claude", "--format", "claude-hook"],
        { env, timeout: 15_000 }
      )
      const hookPayload = JSON.parse(hydrated.stdout) as {
        hookSpecificOutput: { additionalContext: string }
      }
      expect(hookPayload.hookSpecificOutput.additionalContext).toContain(
        "Verify real TCP sockets end-to-end."
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await h.dispose()
    }
  })
})
