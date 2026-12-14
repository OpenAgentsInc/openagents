import { execFile } from "node:child_process"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitArchitectureExport,
  admitSkillBundle,
  ARCH_MIN_GUTTER_PX,
  boxesOverlapWithGutter,
  classifySkillSyncThreeWay,
  isValidSkillSlug,
  type PositionedArchitectureNode
} from "@openagentsinc/shared/workspace-arch-skills.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceArchAndSkillsService } from "../server/WorkspaceArchAndSkillsService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"
import { runCli as runOaProCli } from "../standalone/oa-pro.ts"

const execFileAsync = promisify(execFile)

describe("Architecture Schematics, Blueprint Publishing & Three-Way Skill Sync (#14530)", () => {
  it("mirrors #authority workspace-arch-and-skills-policy.coax three-way sync, bundle secret/path gate, 16px box gutters, and public export sanitizer", () => {
    expect(isValidSkillSlug("release-guard")).toBe(true)
    expect(isValidSkillSlug("a")).toBe(false)
    expect(isValidSkillSlug("-bad")).toBe(false)
    expect(isValidSkillSlug("Bad_Slug")).toBe(false)

    expect(
      classifySkillSyncThreeWay({
        baseSha256: "sha_v1",
        localSha256: "sha_v1",
        remoteSha256: "sha_v1"
      })
    ).toBe("in_sync")
    expect(
      classifySkillSyncThreeWay({
        baseSha256: "sha_v1",
        localSha256: "sha_v2",
        remoteSha256: "sha_v1"
      })
    ).toBe("push_local")
    expect(
      classifySkillSyncThreeWay({
        baseSha256: "sha_v1",
        localSha256: "sha_v1",
        remoteSha256: "sha_v2"
      })
    ).toBe("pull_remote")
    expect(
      classifySkillSyncThreeWay({
        baseSha256: "sha_v1",
        localSha256: "sha_local_v2",
        remoteSha256: "sha_remote_v2"
      })
    ).toBe("conflict_diverged")
    expect(
      classifySkillSyncThreeWay({
        baseSha256: "sha_v1",
        localSha256: "sha_local_v2",
        remoteSha256: "sha_remote_v2",
        forceMode: "force_local"
      })
    ).toBe("push_local")

    expect(
      admitSkillBundle([{ path: "../escape/SKILL.md", content: "# Bad\n" }])
    ).toMatchObject({ ok: false, status: 422, code: "skill_path_escape" })
    expect(
      admitSkillBundle([
        { path: "SKILL.md", content: "Token: sk-proj1234567890abcdefghijklmnop\n" }
      ])
    ).toMatchObject({ ok: false, status: 422, code: "skill_secret_detected" })
    expect(
      admitSkillBundle([
        { path: "SKILL.md", content: "Local path: /Users/alice/secrets/config.json\n" }
      ])
    ).toMatchObject({ ok: false, status: 422, code: "skill_secret_detected" })

    expect(
      boxesOverlapWithGutter(
        { x: 32, y: 72, width: 224, height: 72 },
        { x: 272, y: 72, width: 224, height: 72 },
        ARCH_MIN_GUTTER_PX
      )
    ).toBe(false)
    expect(
      boxesOverlapWithGutter(
        { x: 32, y: 72, width: 224, height: 72 },
        { x: 271, y: 72, width: 224, height: 72 },
        ARCH_MIN_GUTTER_PX
      )
    ).toBe(true)

    expect(
      admitArchitectureExport({
        title: "Protected Test",
        scope_label: "blueprint",
        filter_tag: null,
        total_usd_spend_micros: 0,
        edges: [],
        nodes: [
          {
            id: "skill:holdout",
            resource_type: "skill",
            display_name: "holdout",
            layer: "state",
            visibility: "protected",
            tags: [],
            p95_ms: 0,
            usd_spend_micros: 0
          }
        ]
      })
    ).toMatchObject({ ok: false, status: 422, code: "protected_leak_detected" })
  })

  it("round-trips three-way skill sync with kb.search indexing & conflict halt, renders byte-deterministic non-overlapping Refinery SVGs, and publishes leak-gated starter blueprints", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-arch-skills-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const dirA = path.join(tmpDir, "client-a")
    const dirB = path.join(tmpDir, "client-b")
    const secret = "wave4-arch-skills-secret-0123456789!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
      secret
    )

    const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
    const storeLayer = Layer.mergeAll(
      SessionEventStore.layerMemory,
      TeamProjectStore.layerMemory
    )
    const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
    const auth = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const actionInvoke = ActionInvokeService.makeMemory({ persistence })
    const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
    const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
    WorkspaceDatabaseService.makeMemory({
      actionInvoke,
      storageRoot: path.join(tmpDir, "dbs"),
      persistence
    })
    WorkspaceFunctionService.makeMemory({
      actionInvoke,
      workloadGovernance: governance,
      autonomousSubstrate: substrate
    })
    const machineSvc = WorkspaceMachineService.makeMemory({
      actionInvoke,
      storageRoot: path.join(tmpDir, "machines"),
      persistence
    })
    const websiteSvc = WorkspaceWebsiteService.makeMemory({
      actionInvoke,
      machineService: machineSvc,
      persistence
    })
    WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })
    WorkspaceArchAndSkillsService.makeMemory({ actionInvoke, persistence })

    const baseControl = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          wsStoreLayer,
          Layer.succeed(Auth, auth),
          Layer.succeed(ActionInvokeService, actionInvoke),
          Layer.succeed(AutonomousSubstrateService, substrate),
          Layer.succeed(WorkspaceMachineService, machineSvc),
          Layer.succeed(WorkspaceWebsiteService, websiteSvc),
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          WorkspaceService.layerFromEnv
        )
      )
    )
    const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
    const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
    const interactionSvc = Context.get(builtCtx, InteractionService)
    const teamProjects = Context.get(builtCtx, TeamProjectStore)

    DogfoodSystemsService.makeMemory({
      actionInvoke,
      autonomousSubstrate: substrate,
      interactionService: interactionSvc,
      persistence
    })

    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
    const serverLayer = Layer.mergeAll(
      ActionInvokeRoutes,
      AutonomousSubstrateRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(Layer.mergeAll(interactionLayer, bridgeLayer)),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const addr = server.address() as { port: number }
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
          ? { body: new Uint8Array(body) }
          : {})
      }
      const webRes = await handler(new Request(`http://127.0.0.1:${addr.port}${req.url ?? "/"}`, init))
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const invokeHttp = async (
      token: string,
      action: string,
      input: Record<string, unknown>,
      scope: "account" | "project" = "account",
      scopeId = "self"
    ) => {
      const res = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          action,
          scope,
          scope_id: scopeId,
          input,
          options: { version: 1 }
        })
      })
      const json = (await res.json()) as Record<string, any>
      return { status: res.status, body: json }
    }

    try {
      // Create a project so Alice and Bob can exercise project-scoped architecture & holdouts
      const createdProj = await Effect.runPromise(
        teamProjects.upsertProject("acct_alice", {
          name: "Refinery Project",
          githubRepo: "OpenAgentsInc/openagents"
        })
      )
      const proj = { projectId: createdProj.id }

      // 1. Author local skill in Client A and push via `oa-pro sync skills`
      const skillDirA = path.join(dirA, ".agents", "skills", "release-guard")
      fs.mkdirSync(skillDirA, { recursive: true })
      fs.writeFileSync(
        path.join(skillDirA, "SKILL.md"),
        "---\nname: release-guard\ndescription: Canary P95 latency & USD spend guardrails.\n---\n# Release Guard\nAlways verify canary_quorum_sentinel before promoting.\n",
        "utf8"
      )
      fs.writeFileSync(
        path.join(skillDirA, "checklist.md"),
        "- Check 24-bin P95 <= 200ms\n- Check USD spend floor\n",
        "utf8"
      )

      let outBuf = ""
      let errBuf = ""
      const pushCode = await runOaProCli(
        [
          "sync",
          "skills",
          "--origin",
          origin,
          "--token",
          aliceToken,
          "--scope",
          "project",
          "--scope-id",
          proj.projectId
        ],
        {
          cwd: dirA,
          stdout: (s) => {
            outBuf += s
          },
          stderr: (s) => {
            errBuf += s
          }
        }
      )
      expect(pushCode).toBe(0)
      expect(errBuf).toBe("")
      expect(JSON.parse(outBuf)).toMatchObject({
        ok: true,
        pushed: ["release-guard"],
        pulled: [],
        conflicts: []
      })

      // 2. Verify automatic indexing in `openagents.kb.search`
      const kbRes = await invokeHttp(
        aliceToken,
        "openagents.kb.search",
        { query: "canary_quorum_sentinel" },
        "project",
        proj.projectId
      )
      expect(kbRes.status).toBe(200)
      const kbHits = kbRes.body.result.results as Array<Record<string, unknown>>
      expect(
        kbHits.some((h) => h["path_or_type"] === "/workspace/skills/release-guard/SKILL.md")
      ).toBe(true)

      // 3. Pull into clean Client B via `oa-pro sync skills`
      fs.mkdirSync(dirB, { recursive: true })
      outBuf = ""
      const pullCode = await runOaProCli(
        [
          "sync",
          "skills",
          "--origin",
          origin,
          "--token",
          aliceToken,
          "--scope",
          "project",
          "--scope-id",
          proj.projectId
        ],
        {
          cwd: dirB,
          stdout: (s) => {
            outBuf += s
          }
        }
      )
      expect(pullCode).toBe(0)
      expect(JSON.parse(outBuf)).toMatchObject({
        ok: true,
        pushed: [],
        pulled: ["release-guard"]
      })
      expect(
        fs.readFileSync(
          path.join(dirB, ".agents", "skills", "release-guard", "checklist.md"),
          "utf8"
        )
      ).toContain("Check 24-bin P95 <= 200ms")

      // 4. Divergent three-way edit: Client A pushes v2, Client B edits v1 locally -> halts with exit 5!
      fs.writeFileSync(
        path.join(skillDirA, "checklist.md"),
        "- Check 24-bin P95 <= 150ms (Remote v2)\n",
        "utf8"
      )
      expect(
        await runOaProCli(
          [
            "sync",
            "skills",
            "--origin",
            origin,
            "--token",
            aliceToken,
            "--scope",
            "project",
            "--scope-id",
            proj.projectId
          ],
          { cwd: dirA, stdout: () => {} }
        )
      ).toBe(0)

      fs.writeFileSync(
        path.join(dirB, ".agents", "skills", "release-guard", "checklist.md"),
        "- Check 24-bin P95 <= 180ms (Local Divergent Edit)\n",
        "utf8"
      )
      outBuf = ""
      errBuf = ""
      const conflictCode = await runOaProCli(
        [
          "sync",
          "skills",
          "--origin",
          origin,
          "--token",
          aliceToken,
          "--scope",
          "project",
          "--scope-id",
          proj.projectId
        ],
        {
          cwd: dirB,
          stdout: (s) => {
            outBuf += s
          },
          stderr: (s) => {
            errBuf += s
          }
        }
      )
      expect(conflictCode).toBe(5)
      expect(JSON.parse(outBuf)).toMatchObject({
        ok: false,
        conflicts: ["release-guard"]
      })
      expect(errBuf).toContain("divergent edits")

      // Resolve cleanly with `--force-local`
      expect(
        await runOaProCli(
          [
            "sync",
            "skills",
            "--force-local",
            "--origin",
            origin,
            "--token",
            aliceToken,
            "--scope",
            "project",
            "--scope-id",
            proj.projectId
          ],
          { cwd: dirB, stdout: () => {} }
        )
      ).toBe(0)

      // 5. Reject secret/path leaks over HTTP (422) and CLI (exit 2)
      const secretPut = await invokeHttp(
        aliceToken,
        "openagents.skill.put_bundle",
        {
          slug: "leaked-skill",
          files: [{ path: "SKILL.md", content: "OPENAI_KEY=sk-live1234567890abcdefghijkl\n" }]
        },
        "project",
        proj.projectId
      )
      expect(secretPut.status).toBe(422)
      expect(secretPut.body.error.code).toBe("skill_secret_detected")

      // Bob uploads a `protected` holdout skill in the same project AND tags it `sys:release-refinery`
      const bobHoldout = await invokeHttp(
        bobToken,
        "openagents.skill.put_bundle",
        {
          slug: "secret-holdout-eval",
          visibility: "protected",
          files: [{ path: "SKILL.md", content: "# Protected Holdout Rubric\n" }]
        },
        "project",
        proj.projectId
      )
      expect(bobHoldout.status).toBe(200)
      const tagBobRes = await invokeHttp(
        bobToken,
        "openagents.tag.assign",
        {
          tag: "sys:release-refinery",
          targets: [{ resource_type: "skill", resource_id: "secret-holdout-eval" }]
        },
        "project",
        proj.projectId
      )
      expect(tagBobRes.status).toBe(200)

      // 6. Bootstrap live Dogfood Release Refinery in the project & introspect with `arch.describe` + `arch.render_svg`
      const bootRefinery = await invokeHttp(
        aliceToken,
        "openagents.dogfood.bootstrap_systems",
        { website_slug: "oa-refinery-dogfood" },
        "project",
        proj.projectId
      )
      expect(bootRefinery.status).toBe(200)

      const svgRes1 = await invokeHttp(
        aliceToken,
        "openagents.arch.render_svg",
        { tag: "sys:release-refinery" },
        "project",
        proj.projectId
      )
      const svgRes2 = await invokeHttp(
        aliceToken,
        "openagents.arch.render_svg",
        { tag: "sys:release-refinery" },
        "project",
        proj.projectId
      )
      expect(svgRes1.status).toBe(200)
      expect(svgRes2.status).toBe(200)
      // Byte-identical deterministic SVG when rendering the same ArchitectureGraph topology
      const replaySvgRes = await invokeHttp(
        aliceToken,
        "openagents.arch.render_svg",
        { graph: svgRes1.body.result.graph },
        "project",
        proj.projectId
      )
      expect(replaySvgRes.status).toBe(200)
      expect(replaySvgRes.body.result.svg).toBe(svgRes1.body.result.svg)
      expect(svgRes2.body.result.svg).toContain("<svg xmlns=\"http://www.w3.org/2000/svg\"")

      const layoutNodes = svgRes1.body.result.layout.nodes as Array<PositionedArchitectureNode>
      expect(layoutNodes.length).toBe(3)
      // Bob's protected holdout MUST be completely invisible to Alice
      expect(layoutNodes.some((n) => n.id.includes("secret-holdout-eval"))).toBe(false)
      // Pairwise non-overlapping bounding boxes with >= 16px gutter
      for (let i = 0; i < layoutNodes.length; i += 1) {
        for (let j = i + 1; j < layoutNodes.length; j += 1) {
          expect(
            boxesOverlapWithGutter(layoutNodes[i]!, layoutNodes[j]!, ARCH_MIN_GUTTER_PX)
          ).toBe(false)
        }
      }

      // Unfiltered project graph spans all 4 layers (schedule/event -> machine -> database/skill/file -> website)
      const fullGraphRes = await invokeHttp(
        aliceToken,
        "openagents.arch.render_svg",
        {},
        "project",
        proj.projectId
      )
      expect(fullGraphRes.status).toBe(200)
      const fullNodes = fullGraphRes.body.result.layout.nodes as Array<PositionedArchitectureNode>
      expect(fullNodes.length).toBeGreaterThanOrEqual(6)
      expect(fullNodes.some((n) => n.id.includes("secret-holdout-eval"))).toBe(false)
      for (let i = 0; i < fullNodes.length; i += 1) {
        for (let j = i + 1; j < fullNodes.length; j += 1) {
          expect(
            boxesOverlapWithGutter(fullNodes[i]!, fullNodes[j]!, ARCH_MIN_GUTTER_PX)
          ).toBe(false)
        }
      }

      // Exercise `oa-pro arch describe --svg` and compiled `openagents` CLI
      const svgOutFile = path.join(tmpDir, "refinery-atlas.svg")
      let archCliStdout = ""
      expect(
        await runOaProCli(
          [
            "arch",
            "describe",
            "--tag",
            "sys:release-refinery",
            "--svg",
            svgOutFile,
            "--origin",
            origin,
            "--token",
            aliceToken,
            "--scope",
            "project",
            "--scope-id",
            proj.projectId
          ],
          {
            cwd: tmpDir,
            stdout: (s) => {
              archCliStdout += s
            }
          }
        )
      ).toBe(0)
      const archCliJson = JSON.parse(archCliStdout) as { svg: string }
      expect(fs.readFileSync(svgOutFile, "utf8")).toBe(archCliJson.svg)
      expect(archCliJson.svg).toContain("refinery-verify-vm")

      const cliBin = path.resolve(process.cwd(), "../cli/build/openagents")
      if (!fs.existsSync(cliBin)) {
        const repoRoot = path.resolve(process.cwd(), "../..")
        await execFileAsync(
          "/bin/bash",
          [path.join(repoRoot, "apps/cli/build.sh"), "--cli"],
          { cwd: repoRoot, timeout: 90_000 }
        )
      }
      expect(fs.existsSync(cliBin)).toBe(true)
      const { stdout: cliArchOut } = await execFileAsync(
        cliBin,
        [
          "arch",
          "describe",
          "--tag",
          "sys:release-refinery",
          "--origin",
          origin,
          "--token",
          aliceToken,
          "--scope",
          "project",
          "--scope-id",
          proj.projectId
        ],
        { timeout: 15_000 }
      )
      expect(cliArchOut).toContain("sys:release-refinery")

      // 7. Publish leak-gated architecture blueprint and verify live public HTTP route + 422 leak gate
      const pubRes = await invokeHttp(
        aliceToken,
        "openagents.arch.publish_blueprint",
        {
          tag: "sys:release-refinery",
          atlas_slug: "atlas-refinery",
          system_slug: "release-refinery"
        },
        "project",
        proj.projectId
      )
      expect(pubRes.status).toBe(200)
      expect(pubRes.body.result.public_path).toBe("/sites/atlas-refinery/ext/release-refinery")

      const publicGet = await fetch(`${origin}/sites/atlas-refinery/ext/release-refinery`)
      expect(publicGet.status).toBe(200)
      expect(publicGet.headers.get("x-robots-tag")).toBe("noindex, nofollow")
      const publicHtml = await publicGet.text()
      expect(publicHtml).toContain("<svg xmlns=\"http://www.w3.org/2000/svg\"")
      expect(publicHtml).toContain("Copy prompt for OpenAgents")
      expect(publicHtml).not.toContain("acct_alice")
      expect(publicHtml).not.toContain("secret-holdout-eval")

      // Attempting to publish an inline graph with a secret or protected node fails closed (422)
      const leakPub = await invokeHttp(
        aliceToken,
        "openagents.arch.publish_blueprint",
        {
          atlas_slug: "atlas-refinery",
          system_slug: "bad-export",
          graph: {
            title: "Leaked Graph",
            scope_label: "blueprint",
            filter_tag: null,
            total_usd_spend_micros: 0,
            edges: [],
            nodes: [
              {
                id: "function:fn_1",
                resource_type: "function",
                display_name: "Key sk-live1234567890abcdefghijklmnop",
                layer: "compute",
                visibility: "workspace",
                tags: [],
                p95_ms: 10,
                usd_spend_micros: 0
              }
            ]
          }
        },
        "project",
        proj.projectId
      )
      expect(leakPub.status).toBe(422)
      expect(leakPub.body.error.code).toBe("public_leak_detected")
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
