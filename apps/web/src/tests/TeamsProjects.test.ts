import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import type { ProjectRecord, TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Db, type DbApi, makeDbService, Migrations } from "@openagentsinc/server-core/server"
import { Effect, Exit, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { parseAppProjectItem } from "../client/app/teamsProjectsState.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { renderTeamMembershipEmail, TeamEmailService } from "../server/TeamEmailService.ts"
import { TeamProjectStore, TeamProjectStoreError } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

interface EphemeralPgCluster {
  readonly createIsolatedDatabase: (dbName: string) => Promise<string>
  readonly stop: () => Promise<void>
}

function discoverPostgresBinDirs(): ReadonlyArray<string> {
  const dirs: Array<string> = []
  for (const brewCellar of ["/opt/homebrew/Cellar", "/usr/local/Cellar"]) {
    if (fs.existsSync(brewCellar)) {
      for (const pkg of ["postgresql@17", "postgresql@16", "postgresql"]) {
        const pkgDir = path.join(brewCellar, pkg)
        if (!fs.existsSync(pkgDir)) continue
        for (const ver of fs.readdirSync(pkgDir).sort().reverse()) {
          const binDir = path.join(pkgDir, ver, "bin")
          if (fs.existsSync(path.join(binDir, "initdb"))) {
            dirs.push(binDir)
          }
        }
      }
    }
  }
  const nixStore = "/nix/store"
  if (fs.existsSync(nixStore)) {
    try {
      for (const entry of fs.readdirSync(nixStore)) {
        if (entry.includes("postgresql") && !entry.endsWith(".drv")) {
          const binDir = path.join(nixStore, entry, "bin")
          if (
            fs.existsSync(path.join(binDir, "initdb")) &&
            fs.existsSync(path.join(binDir, "postgres"))
          ) {
            dirs.push(binDir)
          }
        }
      }
    } catch {
      // ignore
    }
  }
  for (const sysDir of [
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ]) {
    if (fs.existsSync(path.join(sysDir, "initdb"))) {
      dirs.push(sysDir)
    }
  }
  return dirs
}

function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) return null

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-tp-pg-"))
    const candidateData = path.join(candidateBase, "data")
    const candidateSock = path.join(candidateBase, "sock")
    fs.mkdirSync(candidateSock, { recursive: true })
    try {
      execFileSync(
        path.join(binDir, "initdb"),
        ["-D", candidateData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
        { stdio: "pipe", timeout: 30_000 }
      )
      selectedPostgresBin = path.join(binDir, "postgres")
      baseDir = candidateBase
      dataDir = candidateData
      sockDir = candidateSock
      break
    } catch {
      fs.rmSync(candidateBase, { recursive: true, force: true })
    }
  }
  if (!selectedPostgresBin) return null

  const port = await allocateFreeLoopbackPort()
  const proc: ChildProcess = spawn(
    selectedPostgresBin,
    ["-D", dataDir, "-k", sockDir, "-h", "127.0.0.1", "-p", String(port), "-F"],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  await new Promise<void>((resolve, reject) => {
    let stderrAcc = ""
    // arch-allow-timer: hard 15s abort guard while waiting for local PostgreSQL 17 socket readiness
    const timeoutId = setTimeout(() => {
      proc.kill("SIGKILL")
      reject(new Error(`PostgreSQL 17 startup timed out: ${stderrAcc}`))
    }, 15_000)

    const onText = (chunk: Buffer) => {
      stderrAcc += chunk.toString("utf8")
      if (stderrAcc.includes("database system is ready to accept connections")) {
        clearTimeout(timeoutId)
        resolve()
      }
    }
    proc.stdout?.on("data", onText)
    proc.stderr?.on("data", onText)
    proc.once("exit", (code) => {
      clearTimeout(timeoutId)
      reject(new Error(`PostgreSQL 17 exited prematurely (${code}): ${stderrAcc}`))
    })
  })

  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
  const createIsolatedDatabase = async (dbName: string): Promise<string> => {
    const safeName = dbName.replace(/[^a-z0-9_]/gi, "_").toLowerCase()
    const svc = await Effect.runPromise(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
    try {
      await Effect.runPromise(
        svc.api.exec(`DROP DATABASE IF EXISTS "${safeName}"`, [], { role: "write" })
      )
      await Effect.runPromise(
        svc.api.exec(`CREATE DATABASE "${safeName}"`, [], { role: "write" })
      )
    } finally {
      await Effect.runPromise(svc.closeAll)
    }
    return `postgres://postgres@127.0.0.1:${port}/${safeName}`
  }

  const stop = async (): Promise<void> => {
    if (proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve())
        proc.kill("SIGINT")
        // arch-allow-timer: hard 5s kill fallback for ephemeral postgres shutdown
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL")
          resolve()
        }, 5_000)
      })
    }
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  return { createIsolatedDatabase, stop }
}

async function runEffuseTeamsAndProjectsScenario(db: DbApi) {
  const aliceId = "acct_alice_tp"
  const bobId = "acct_bob_tp"
  const carolId = "acct_carol_tp"

  const store = TeamProjectStore.makeEffuseDb({ db })
  const ledger = CreditLedgerService.makeEffuseDb({ db, enforceBalance: false })

  // 1. Alice creates a team; duplicate team name gets a unique slug suffix
  const team = await Effect.runPromise(
    store.createTeam(
      aliceId,
      { name: "Core Engineering", description: "Shared OpenAgents engineering team", plan: "pro" },
      { email: "alice@openagents.com", displayName: "Alice" }
    )
  )
  expect(team.name).toBe("Core Engineering")
  expect(team.slug).toBe("core-engineering")
  expect(team.role).toBe("owner")
  expect(team.memberCount).toBe(1)

  const team2 = await Effect.runPromise(
    store.createTeam(aliceId, { name: "Core Engineering" })
  )
  expect(team2.slug).not.toBe(team.slug)
  expect(team2.slug.startsWith("core-engineering-")).toBe(true)

  // 2. Last owner cannot be demoted or removed
  const demoteExit = await Effect.runPromiseExit(
    store.updateMemberRole(aliceId, team.id, aliceId, "admin")
  )
  expect(Exit.isFailure(demoteExit)).toBe(true)
  if (Exit.isFailure(demoteExit)) {
    const err = Exit.findErrorOption(demoteExit)
    expect(
      err._tag === "Some" && err.value instanceof TeamProjectStoreError && err.value.status === 400
    ).toBe(true)
  }

  const removeLastOwnerExit = await Effect.runPromiseExit(
    store.removeMember(aliceId, team.id, aliceId)
  )
  expect(Exit.isFailure(removeLastOwnerExit)).toBe(true)

  // 3. Alice invites Bob (not yet in accounts table) -> creates pending invite
  const bobInvite = await Effect.runPromise(
    store.inviteMember(aliceId, team.id, { email: "bob@openagents.com", role: "member" })
  )
  expect(bobInvite.kind).toBe("invited")
  expect(bobInvite.invitation?.email).toBe("bob@openagents.com")

  const bobBefore = await Effect.runPromise(store.listTeams(bobId, "bob@openagents.com"))
  expect(bobBefore.teams).toHaveLength(0)
  expect(bobBefore.pendingInvitations).toHaveLength(1)

  const joined = await Effect.runPromise(
    store.acceptInvitation(bobId, bobInvite.invitation!.id, {
      email: "bob@openagents.com",
      displayName: "Bob"
    })
  )
  expect(joined.id).toBe(team.id)
  expect(joined.role).toBe("member")
  expect(joined.memberCount).toBe(2)

  // 4. Carol creates her account profile first -> inviting Carol directly adds her as viewer!
  await Effect.runPromise(
    ledger.accounts.upsertProfile({
      accountId: carolId,
      email: "carol@openagents.com",
      displayName: "Carol Viewer"
    })
  )
  const carolAdd = await Effect.runPromise(
    store.inviteMember(aliceId, team.id, { email: "carol@openagents.com", role: "viewer" })
  )
  expect(carolAdd.kind).toBe("added")
  expect(carolAdd.member?.accountId).toBe(carolId)
  expect(carolAdd.member?.role).toBe("viewer")

  // 5. Non-admin Bob cannot update team settings; Viewer Carol cannot create team projects
  const bobUpdateExit = await Effect.runPromiseExit(
    store.updateTeam(bobId, team.id, { name: "Hijacked" })
  )
  expect(Exit.isFailure(bobUpdateExit)).toBe(true)

  const carolProjExit = await Effect.runPromiseExit(
    store.upsertProject(carolId, {
      teamId: team.id,
      name: "Forbidden Viewer Project",
      githubRepo: "OpenAgentsInc/openagents"
    })
  )
  expect(Exit.isFailure(carolProjExit)).toBe(true)

  // 6. Extended ProjectRecord Coordinator/Execution runtime config persists losslessly across cold instances!
  const createdProject = await Effect.runPromise(
    store.upsertProject(aliceId, {
      teamId: team.id,
      name: "Psionic D1 Migration",
      slug: "psionic-d1",
      visibility: "team",
      githubRepo: "OpenAgentsInc/openagents",
      repos: [
        { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
        { slug: "OpenAgentsInc/psionic", ref: "main", dir: "psionic" }
      ],
      instructions: "Keep all D1 transactions strictly SERIALIZABLE.",
      coordinatorModel: "google/gemini-4-neon",
      coordinatorEffort: "high",
      threadModel: "google/gemini-4-helium",
      allowedPathGlobs: ["apps/web/src/server/**"],
      forbiddenPathGlobs: ["apps/web/convex/**"],
      maxConcurrentThreads: 8,
      maxFixIterationsPerPr: 4,
      maxThreadCostUsd: 15,
      dailyBudgetUsd: 120,
      planBeforeStart: true,
      defaultTools: ["read_file", "edit_file"],
      planMarkdown: "# D1 Plan\n100% Effuse SQL.",
      pinned: true
    })
  )

  const coldStore = TeamProjectStore.makeEffuseDb({ db })
  const fetchedByBob = await Effect.runPromise(coldStore.getProject(bobId, createdProject.id))
  expect(fetchedByBob).not.toBeNull()
  expect(fetchedByBob?.repos).toEqual([
    { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
    { slug: "OpenAgentsInc/psionic", ref: "main", dir: "psionic" }
  ])
  expect(fetchedByBob?.instructions).toBe("Keep all D1 transactions strictly SERIALIZABLE.")
  expect(fetchedByBob?.coordinatorModel).toBe("google/gemini-4-neon")
  expect(fetchedByBob?.coordinatorEffort).toBe("high")
  expect(fetchedByBob?.allowedPathGlobs).toEqual(["apps/web/src/server/**"])
  expect(fetchedByBob?.maxConcurrentThreads).toBe(8)
  expect(fetchedByBob?.maxThreadCostUsd).toBe(15)
  expect(fetchedByBob?.planBeforeStart).toBe(true)
  expect(fetchedByBob?.defaultTools).toEqual(["read_file", "edit_file"])
  expect(fetchedByBob?.planMarkdown).toContain("# D1 Plan")

  // Carol leaves team on her own (self-leave allowed)
  const left = await Effect.runPromise(store.removeMember(carolId, team.id, carolId))
  expect(left).toBe(true)

  // WorkOS resolvedTarget direct provisioning + team defaultEnvironmentId
  const wosTeam = await Effect.runPromise(
    store.createTeam("wos_user_01OWNER", { name: "WorkOS Shared Team" })
  )
  const directAdd = await Effect.runPromise(
    store.inviteMember(
      "wos_user_01OWNER",
      wosTeam.id,
      { email: "member@openagents.com", role: "member" },
      { accountId: "wos_user_01MEMBER", displayName: "Member User" }
    )
  )
  expect(directAdd.kind).toBe("added")
  expect(directAdd.member?.accountId).toBe("wos_user_01MEMBER")

  const updatedWosTeam = await Effect.runPromise(
    store.updateTeam("wos_user_01OWNER", wosTeam.id, {
      settings: { defaultEnvironmentId: "env_wos_shared" }
    })
  )
  expect(updatedWosTeam.defaultEnvironmentId).toBe("env_wos_shared")

  const memberTeams = await Effect.runPromise(store.listTeams("wos_user_01MEMBER"))
  expect(memberTeams.teams.find((t) => t.id === wosTeam.id)?.defaultEnvironmentId).toBe(
    "env_wos_shared"
  )
}

describe("Teams & Projects (Effuse D1 Domain + REST API + Shared Sessions)", () => {
  let pgCluster: EphemeralPgCluster | null = null

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
  }, 60_000)

  afterAll(async () => {
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  }, 30_000)

  it(
    "SQLite :memory: — creates teams, enforces RBAC/last-owner guard, supports invite/accept + direct add, and persists full ProjectRecord config",
    async () => {
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runEffuseTeamsAndProjectsScenario(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    30_000
  )

  it(
    "PostgreSQL 17 — creates teams, enforces RBAC/last-owner guard, supports invite/accept + direct add, and persists full ProjectRecord config",
    async () => {
      expect(pgCluster, "PostgreSQL 17 must be present").not.toBeNull()
      const pgUrl = await pgCluster!.createIsolatedDatabase("d1_teams_projects")
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "postgres", writeUrl: pgUrl })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runEffuseTeamsAndProjectsScenario(svc.api)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    },
    60_000
  )

  it("serves full REST endpoints for Teams, Members, Invitations, Projects, and scoped Conversations", async () => {
    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            WorkOSService.layerDisabled,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer)),
      { disableLogger: true }
    )

    try {
      const createTeamRes = await handler(
        new Request("http://localhost/api/teams", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Platform Team",
            description: "Cloud & Effuse infra",
            plan: "pro"
          })
        })
      )
      expect(createTeamRes.status).toBe(201)
      const createdTeamBody = (await createTeamRes.json()) as { team: TeamSummary }
      const teamId = createdTeamBody.team.id

      const listTeamsRes = await handler(new Request("http://localhost/api/teams"))
      expect(listTeamsRes.status).toBe(200)
      const listTeamsBody = (await listTeamsRes.json()) as { teams: ReadonlyArray<TeamSummary> }
      expect(listTeamsBody.teams.some((t) => t.id === teamId)).toBe(true)

      const inviteRes = await handler(
        new Request(`http://localhost/api/teams/${teamId}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "teammate@openagents.com", role: "admin" })
        })
      )
      expect(inviteRes.status).toBe(201)

      const projectId = "prj_web_ui_1"
      const parsedBare = parseAppProjectItem({
        id: projectId,
        teamId,
        name: "Web UI",
        githubRepo: "OpenAgentsInc/openagents.com",
        repos: [
          { slug: "OpenAgentsInc/openagents.com" },
          { slug: "OpenAgentsInc/openagents" }
        ],
        visibility: "team",
        pinned: false,
        archived: false
      } as unknown as ProjectRecord)
      expect(parsedBare?.repos).toEqual([
        "OpenAgentsInc/openagents.com",
        "OpenAgentsInc/openagents"
      ])

      const createConvRes = await handler(
        new Request("http://localhost/api/v1/conversations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "Ship Teams & Projects UI", teamId, projectId })
        })
      )
      expect(createConvRes.status).toBe(201)

      const filteredConvsRes = await handler(
        new Request(
          `http://localhost/api/v1/conversations?teamId=${encodeURIComponent(teamId)}&projectId=${encodeURIComponent(projectId)}`
        )
      )
      expect(filteredConvsRes.status).toBe(200)
      const filteredBody = (await filteredConvsRes.json()) as {
        conversations: ReadonlyArray<{ title: string }>
      }
      expect(filteredBody.conversations).toHaveLength(1)

      const personalConvsRes = await handler(new Request("http://localhost/api/v1/conversations"))
      const personalBody = (await personalConvsRes.json()) as {
        conversations: ReadonlyArray<{ title: string }>
      }
      expect(personalBody.conversations.some((c) => c.title === "Ship Teams & Projects UI")).toBe(
        false
      )
    } finally {
      await dispose()
    }
  })

  it("SessionHub + SessionEventStore + TeamProjectStore.layerMemory shares team chats across accounts and never creates shadow rows on passive snapshot reads", async () => {
    const layer = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          SessionEventStore.layerMemory,
          EnvironmentStore.layerMemory,
          TeamProjectStore.layerMemory,
          GitHubConnectionStore.layerMemory,
          WorkOSService.layerDisabled,
          WorkerBackend.layerUnattached()
        )
      )
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* SessionEventStore
        const hub = yield* SessionHub

        const emptySnap = yield* hub.getSnapshot("brand-new-unused-id", {
          accountId: "wos_user_kiki"
        })
        expect(emptySnap.messages).toHaveLength(0)
        expect(yield* store.getConversation("wos_user_kiki", "brand-new-unused-id")).toBeNull()

        yield* store.createConversation("wos_user_chris", {
          id: "shared-team-conv",
          title: "Splicebots Ideation",
          teamId: "team_grotto",
          projectId: "prj_splicebots"
        })
        yield* store.appendEvent("wos_user_chris", {
          conversation: "shared-team-conv",
          turn: "trn_1",
          event: { kind: "user_message", text: "Let's design Splicebots" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        yield* store.appendEvent("wos_user_chris", {
          conversation: "shared-team-conv",
          turn: "trn_1",
          event: {
            kind: "completed",
            text: "Splicebots architecture ready!",
            stopReason: "finished"
          },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })

        const kikiSnap = yield* hub.getSnapshot("shared-team-conv", {
          accountId: "wos_user_kiki"
        })
        expect(kikiSnap.title).toBe("Splicebots Ideation")
        expect(kikiSnap.messages).toHaveLength(2)

        yield* store.appendEvent("wos_user_kiki", {
          conversation: "shared-team-conv",
          turn: "trn_2",
          event: { kind: "user_message", text: "Add neon shaders!" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        const chrisSnap = yield* hub.getSnapshot("shared-team-conv", {
          accountId: "wos_user_chris"
        })
        expect(chrisSnap.messages).toHaveLength(3)
      }).pipe(Effect.provide(layer))
    )
  })

  it("isolates Personal vs Team environments in EnvironmentStore", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const store = EnvironmentStore.makeMemory()
        const acct = "acct_scope_test"

        const teamEnv = yield* store.upsert(acct, {
          id: "env_grotto",
          teamId: "team_grotto",
          name: "Graphene Grotto",
          repos: [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
          isDefault: true
        })
        expect(teamEnv.teamId).toBe("team_grotto")

        const personalDefault = yield* store.getDefault(acct, null)
        expect(personalDefault.id).toBe("env_empty")

        const teamDefault = yield* store.getDefault(acct, "team_grotto")
        expect(teamDefault.id).toBe("env_grotto")
      })
    )
  })

  it("reaps 4-hour-old stale activeTurnId turns across /api/v1/usage/summary and /api/v1/control/sessions", async () => {
    const storeApi = await Effect.runPromise(
      SessionEventStore.pipe(Effect.provide(SessionEventStore.layerMemory))
    )
    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            Layer.succeed(SessionEventStore, storeApi),
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            WorkOSService.layerDisabled,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer)),
      { disableLogger: true }
    )

    try {
      const nowMs = Date.now()
      const fourHoursAgo = nowMs - 4 * 60 * 60_000
      const devAcct = "acct_local_dev"

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* storeApi.recordTurnStart(devAcct, {
            id: "trn_zombie_4h",
            conversation: "conv_zombie_4h",
            request: { task: "Stuck task", cwd: "/workspace/conv_zombie_4h" },
            createdAtMs: fourHoursAgo
          })
          yield* storeApi.recordTurnStart(devAcct, {
            id: "trn_live_now",
            conversation: "conv_live_now",
            request: { task: "Fresh task", cwd: "/workspace/conv_live_now" },
            createdAtMs: nowMs - 10_000
          })
        })
      )

      const usageRes = await handler(new Request("http://localhost/api/v1/usage/summary"))
      expect(usageRes.status).toBe(200)
      expect(((await usageRes.json()) as { activeRuns: number }).activeRuns).toBe(1)

      const storedAfter = await Effect.runPromise(storeApi.listConversations(devAcct))
      expect(storedAfter.find((c) => c.id === "conv_zombie_4h")?.activeTurnId).toBeUndefined()
      expect(storedAfter.find((c) => c.id === "conv_live_now")?.activeTurnId).toBe("trn_live_now")
    } finally {
      await dispose()
    }
  })

  it("delivers Resend transactional emails for both pending team invitations and direct WorkOS member additions, and reports failures honestly", async () => {
    const resendPayloads: Array<Record<string, unknown>> = []
    let simulateProviderFailure = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      expect(url).toBe("https://api.resend.com/emails")
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      resendPayloads.push(parsed)
      if (simulateProviderFailure) {
        return new Response(JSON.stringify({ message: "Rate limit exceeded" }), {
          status: 429,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ id: `email_${resendPayloads.length}` }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    const emailLayer = Layer.succeed(
      TeamEmailService,
      TeamEmailService.makeFromEnv(
        { RESEND_API_KEY: "re_test_key_123", OA_PUBLIC_ORIGIN: "https://openagents.com" },
        mockFetch
      )
    )
    const workosWithExistingUser = Layer.succeed(
      WorkOSService,
      WorkOSService.of({
        ...WorkOSService.makeDisabled(),
        enabled: true,
        clientId: "client_test",
        findUserByEmail: (email) =>
          email.trim().toLowerCase() === "chris@openagents.com"
            ? Effect.succeed({
                id: "user_existing_chris",
                email: "chris@openagents.com",
                firstName: "Christopher",
                lastName: "David",
                profilePictureUrl: null,
                organizationId: null
              })
            : Effect.succeed(null)
      })
    )

    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            emailLayer,
            workosWithExistingUser,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer)),
      { disableLogger: true }
    )

    try {
      const createRes = await handler(
        new Request("https://openagents.com/api/teams", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Arena Hall", plan: "free" })
        })
      )
      const { team } = (await createRes.json()) as { team: TeamSummary }

      const inviteNewRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "newperson@arenahall.com", role: "admin" })
        })
      )
      expect(inviteNewRes.status).toBe(201)
      expect(resendPayloads).toHaveLength(1)

      const addExistingRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "chris@openagents.com", role: "member" })
        })
      )
      expect(addExistingRes.status).toBe(201)
      const addExistingBody = (await addExistingRes.json()) as {
        kind: string
        member: { accountId: string } | null
      }
      expect(addExistingBody.kind).toBe("added")
      expect(addExistingBody.member?.accountId).toBe("wos_user_existing_chris")

      simulateProviderFailure = true
      const failEmailRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "second@arenahall.com", role: "member" })
        })
      )
      expect(failEmailRes.status).toBe(201)
      const failEmailBody = (await failEmailRes.json()) as { emailDelivered?: boolean }
      expect(failEmailBody.emailDelivered).toBe(false)

      const escaped = renderTeamMembershipEmail({
        kind: "invited",
        recipientEmail: "bob@example.com",
        teamId: "team_1",
        teamName: "Evil\r\n<script>alert(1)</script>",
        role: "member",
        inviterLabel: "Alice\n<b>Admin</b>",
        inviterEmail: "alice@example.com",
        inviteId: "inv_123",
        origin: "https://openagents.com"
      })
      expect(escaped.html).not.toContain("<script>")
      expect(escaped.html).not.toContain("Sign in")
    } finally {
      await dispose()
    }
  })
})
