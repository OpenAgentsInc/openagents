import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Db } from "@openagentsinc/server-core/server"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
// @ts-expect-error ESM script module outside src/
import * as desktopBridgeMod from "../../scripts/desktop-host-bridge.mjs"
import {
  createMultiInstanceAcpDriverPool,
  type SandboxDriverStartTurnInput
} from "../sandbox/provider-drivers.ts"
import {
  AcpRegistryChecksumError,
  AcpRegistryError,
  AcpRegistryService,
  BUNDLED_ACP_REGISTRY_CATALOG,
  computeSha256Hex
} from "../server/AcpRegistryService.ts"
import { AgentRuntimeError, AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { createEffuseWebSyncRuntime } from "../server/createServerLayer.ts"
import { makeD1TeamsRepository } from "../server/domains/d1-accounts-billing/index.ts"
import { D7_LIVE_QUERIES, makeAgentRuntimesRepo } from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import { loadManagedPolicyFromEnv, ManagedPolicy } from "../server/ManagedPolicy.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { RUNTIME_ROUTE_SPECS, RuntimeRoutes } from "../server/routes/runtimeRoutes.ts"
import {
  AcpRegistryAgent,
  AcpRegistryCatalog,
  BUILTIN_RUNTIME_PRESETS,
  defaultCapabilitiesForRuntimeKind,
  NATIVE_OPENAGENTS_RUNTIME_ID,
  nativeRuntimeIdForProviderAccount,
  resolveKnownAgentExtension,
  type AgentRuntimeRecord,
  type ResolvedRuntimeLaunchSpec
} from "@openagentsinc/shared/agent-runtimes.ts"
import { DEFAULT_AUTH_META_BY_RUNTIME } from "../mcp/runtimeAuthMeta.ts"
import { findExecutableOnPath, KNOWN_PROBE_CLIS } from "../server/RuntimeHealthProbe.ts"
import {
  assertRuntimeAllowedByPolicy,
  isRuntimeAllowedByPolicy
} from "@openagentsinc/shared/managed-policy.ts"
import type { CanonicalCloudEventInput } from "@openagentsinc/shared/provider-adapter-core.ts"

const DESKTOP_ACP_RUNTIME_CAPABILITY = desktopBridgeMod.DESKTOP_ACP_RUNTIME_CAPABILITY as string
const DESKTOP_ACP_RUNTIME_COMMAND_PREFIX =
  desktopBridgeMod.DESKTOP_ACP_RUNTIME_COMMAND_PREFIX as string
const DESKTOP_PROVIDER_TURN_COMMAND_PREFIX =
  desktopBridgeMod.DESKTOP_PROVIDER_TURN_COMMAND_PREFIX as string
const executeDesktopAcpRuntimeCommand = desktopBridgeMod.executeDesktopAcpRuntimeCommand as (
  command: string,
  opts?: Record<string, unknown>
) => Promise<{ readonly exitCode: number; readonly stdout: string } | null>
const executeDesktopProviderTurnCommand = desktopBridgeMod.executeDesktopProviderTurnCommand as (
  command: string,
  opts?: Record<string, unknown>
) => Promise<{ readonly exitCode: number; readonly stdout: string } | null>
const installDesktopAcpDistribution = desktopBridgeMod.installDesktopAcpDistribution as (
  spec: Record<string, unknown>,
  opts?: Record<string, unknown>
) => Promise<{
  readonly ok: boolean
  readonly command: string | null
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly verifiedSha256: string | null
}>
const probeLocalAcpRuntimes = desktopBridgeMod.probeLocalAcpRuntimes as (
  opts?: Record<string, unknown>
) => { readonly platform: string; readonly runtimes: ReadonlyArray<{ readonly id: string }> }

const aliceIdentity = {
  subject: "acct_alice_rt_01",
  issuer: "https://openagents.com",
  email: "alice-rt@openagents.com",
  sid: "sid_alice_rt_1",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_rt_02",
  issuer: "https://openagents.com",
  email: "bob-rt@openagents.com",
  sid: "sid_bob_rt_1",
  trust: "L1"
}

const charlieIdentity = {
  subject: "acct_charlie_rt_03",
  issuer: "https://openagents.com",
  email: "charlie-rt@openagents.com",
  sid: "sid_charlie_rt_1",
  trust: "L1"
}

// ---- Pure Stored-ZIP Builder for Deterministic Checksum & Zip-Slip Tests ----

const crc32Table = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = crc32Table[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const buildStoredZip = (
  entries: ReadonlyArray<{ readonly name: string; readonly content: string | Buffer }>
): Buffer => {
  const localParts: Array<Buffer> = []
  const cdParts: Array<Buffer> = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8")
    const dataBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8")
    const checksum = crc32(dataBuf)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(dataBuf.length, 18)
    local.writeUInt32LE(dataBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)

    const cd = Buffer.alloc(46 + nameBuf.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(0x031e, 4) // Unix creator
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(0, 12)
    cd.writeUInt16LE(0, 14)
    cd.writeUInt32LE(checksum, 16)
    cd.writeUInt32LE(dataBuf.length, 20)
    cd.writeUInt32LE(dataBuf.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt16LE(0, 34)
    cd.writeUInt16LE(0, 36)
    cd.writeUInt32LE((0o100755 << 16) >>> 0, 38)
    cd.writeUInt32LE(offset, 42)
    nameBuf.copy(cd, 46)

    localParts.push(local, dataBuf)
    cdParts.push(cd)
    offset += local.length + dataBuf.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

// ---- 1. Confect `agentRuntimes` Table, Spec & Impl Tests ----

describe("Effuse agent_runtimes table, CRUD, multi-instance & team RBAC (#44 / ACP-3)", () => {
  it("exposes agentRuntimes:list in D7_LIVE_QUERIES and never exposes endpoint secrets publicly", () => {
    const names = D7_LIVE_QUERIES.map((q) => q.name).filter((n) => n.startsWith("agentRuntimes:"))
    expect(names).toEqual(["agentRuntimes:list"])
  })

  describe("agentRuntimes CRUD, isolation, policy lock, and team scoping", () => {
    it.effect("rejects unauthenticated callers on LiveQuery agentRuntimes:list", () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const lq = D7_LIVE_QUERIES.find((q) => q.name === "agentRuntimes:list")!
          const res = yield* Effect.result(
            lq.run({}, { actor: undefined, socketId: "conn_unauth" }).pipe(
              Effect.provideService(Db, booted.db)
            )
          )
          assert(Result.isFailure(res))
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )

    it.effect("enforces multi-instance CRUD, account isolation, team RBAC, and policy locks", () =>
      Effect.gen(function* () {
        const syncRuntime = createEffuseWebSyncRuntime({ env: { APP_ENV: "development" } })
        try {
          const booted = yield* syncRuntime.ensureBooted
          const repo = makeAgentRuntimesRepo({
            db: booted.db,
            blobRegistry: booted.blobRegistry,
            liveQueryInvalidator: booted.liveQueryInvalidator
          })
          const teamsRepo = makeD1TeamsRepository({
            db: booted.db,
            liveQueryInvalidator: booted.liveQueryInvalidator
          })
          const localCaps = defaultCapabilitiesForRuntimeKind("acp_local", "desktop")

          // Alice registers TWO distinct Hermes instances simultaneously
          const hermesResearchRes = yield* repo.upsert(aliceIdentity.subject, {
            runtimeId: "hermes-research",
            accountId: aliceIdentity.subject,
            displayName: "Hermes Research",
            kind: "acp_local",
            registryAgentId: "hermes",
            transportConfig: {
              kind: "acp_stdio",
              command: "hermes",
              args: ["acp", "-p", "research"]
            },
            hostScope: "desktop",
            capabilities: localCaps,
            status: "connected",
            managedPolicyLocked: false,
            createdAtMs: 1_000_000,
            updatedAtMs: 1_000_000
          })
          expect(hermesResearchRes.ok).toBe(true)
          if (hermesResearchRes.ok) {
            expect(hermesResearchRes.record.runtimeId).toBe("hermes-research")
          }

          const hermesOpsRes = yield* repo.upsert(aliceIdentity.subject, {
            runtimeId: "hermes-ops",
            accountId: aliceIdentity.subject,
            displayName: "Hermes Ops",
            kind: "acp_local",
            registryAgentId: "hermes",
            transportConfig: {
              kind: "acp_stdio",
              command: "hermes",
              args: ["acp", "-p", "ops"]
            },
            hostScope: "desktop",
            capabilities: localCaps,
            status: "connected",
            managedPolicyLocked: false,
            createdAtMs: 1_000_100,
            updatedAtMs: 1_000_100
          })
          expect(hermesOpsRes.ok).toBe(true)

          const aliceList = yield* repo.list(aliceIdentity.subject)
          expect(aliceList.map((r) => r.runtimeId)).toEqual(["hermes-ops", "hermes-research"])

          // Patch status on hermes-research
          const patched = yield* repo.updateStatus(aliceIdentity.subject, {
            runtimeId: "hermes-research",
            status: "degraded",
            lastError: "Desktop bridge offline",
            lastCheckedAtMs: 1_000_200,
            nowMs: 1_000_200
          })
          expect(patched.status).toBe("ok")
          if (patched.status === "ok") {
            expect(patched.record.status).toBe("degraded")
            expect(patched.record.lastError).toBe("Desktop bridge offline")
          }

          // Bob cannot read, update, or remove Alice's personal runtimes
          const bobList = yield* repo.list(bobIdentity.subject)
          expect(bobList).toHaveLength(0)

          const bobGet = yield* repo.get(bobIdentity.subject, "hermes-research")
          expect(bobGet).toBeNull()

          const bobRemove = yield* repo.remove(bobIdentity.subject, "hermes-research")
          expect(bobRemove.ok).toBe(false)
          if (!bobRemove.ok) expect(bobRemove.code).toBe("forbidden")

          // Team scoping: Alice creates team with Bob as member (Charlie is non-member)
          const team = yield* teamsRepo.createTeam(
            aliceIdentity.subject,
            { name: "ACP Platform", plan: "pro" },
            { email: aliceIdentity.email }
          )
          const inv = yield* teamsRepo.inviteMember(aliceIdentity.subject, team.id, {
            email: bobIdentity.email,
            role: "member"
          })
          if (inv.kind === "invited" && inv.invitation) {
            yield* teamsRepo.acceptInvitation(bobIdentity.subject, inv.invitation.id, {
              email: bobIdentity.email
            })
          }

          const teamUpsert = yield* repo.upsert(aliceIdentity.subject, {
            runtimeId: "team-devin-acp",
            accountId: aliceIdentity.subject,
            teamId: team.id,
            displayName: "Team Devin ACP",
            kind: "acp_registry",
            registryAgentId: "devin",
            transportConfig: {
              kind: "acp_registry",
              registryAgentId: "devin"
            },
            hostScope: "cloud",
            capabilities: defaultCapabilitiesForRuntimeKind("acp_registry", "cloud"),
            status: "connected",
            managedPolicyLocked: true,
            createdAtMs: 1_000_300,
            updatedAtMs: 1_000_300
          })
          expect(teamUpsert.ok).toBe(true)

          // Bob (member) CAN read via list({ teamId }), CANNOT remove (non-admin)
          const bobTeamList = yield* repo.list(bobIdentity.subject, { teamId: team.id })
          expect(bobTeamList.map((r) => r.runtimeId)).toEqual(["team-devin-acp"])

          const bobTeamRemove = yield* repo.remove(bobIdentity.subject, "team-devin-acp")
          expect(bobTeamRemove.ok).toBe(false)
          if (!bobTeamRemove.ok) expect(bobTeamRemove.code).toBe("forbidden")

          // Even Alice cannot remove a policy-locked runtime
          const aliceLockedRemove = yield* repo.remove(aliceIdentity.subject, "team-devin-acp")
          expect(aliceLockedRemove.ok).toBe(false)
          if (!aliceLockedRemove.ok) expect(aliceLockedRemove.code).toBe("policy_blocked")

          // Charlie (non-member) sees zero runtimes for the team
          const charlieTeamList = yield* repo.list(charlieIdentity.subject, { teamId: team.id })
          expect(charlieTeamList).toHaveLength(0)

          // Alice removes unlocked personal runtime cleanly
          const removed = yield* repo.remove(aliceIdentity.subject, "hermes-ops")
          expect(removed.ok).toBe(true)
          if (removed.ok) expect(removed.deleted).toBe(true)
        } finally {
          yield* Effect.promise(() => syncRuntime.close())
        }
      })
    )
  })
})

// ---- 2. Official ACP Registry Schema, Resolution, SHA-256 & Zip-Slip Tests ----

describe("Official ACP Registry Service, Bundled Snapshot & SHA-256 Installer (#44 / ACP-3)", () => {
  it("validates all bundled non-quarantined agents against official AcpRegistryCatalog schema and excludes quarantined agents", () => {
    const decoded = Schema.decodeUnknownSync(AcpRegistryCatalog)(BUNDLED_ACP_REGISTRY_CATALOG)
    expect(decoded.version).toMatch(/^\d+\.\d+\.\d+/)
    // Official repo has 46 agent manifests minus 5 quarantined = 41 active non-quarantined agents
    expect(decoded.agents.length).toBeGreaterThanOrEqual(41)

    const ids = new Set(decoded.agents.map((a) => a.id))
    for (const expectedId of [
      "devin",
      "grok-build",
      "muse-code",
      "opencode",
      "cursor",
      "goose",
      "kiro",
      "claude-acp",
      "codex-acp",
      "gemini"
    ]) {
      expect(ids.has(expectedId)).toBe(true)
    }
    // Quarantined agents MUST be excluded from bundled catalog
    for (const quarantinedId of [
      "agoragentic-acp",
      "deepagents",
      "fast-agent",
      "minion-code",
      "vtcode"
    ]) {
      expect(ids.has(quarantinedId)).toBe(false)
    }
  })

  it("resolves exact commands, args, env, and extension hints for devin, grok-build, muse-code, hermes, and openclaw", async () => {
    const svc = AcpRegistryService.make({ offlineOnly: true })

    // 1. Devin (binary + cognition.ai/* meta hints + ["acp"])
    const devin = await Effect.runPromise(svc.getAgent("devin"))
    expect(devin).not.toBeNull()
    const devinPlan = await Effect.runPromise(
      svc.resolveDistributionForPlatform(devin!, { platformKey: "darwin-aarch64" })
    )
    expect(devinPlan.kind).toBe("binary")
    expect(devinPlan.command).toBe("./bin/devin")
    expect(devinPlan.args).toEqual(["acp"])
    expect(devinPlan.extension?.metaHints?.subagentContextKey).toBe("cognition.ai/subagent_context")
    expect(devinPlan.extension?.metaHints?.streamingMessageIdKey).toBe(
      "cognition.ai/streamingMessageId"
    )

    // 2. Grok Build (npx @xai-official/grok@... agent stdio)
    const grok = await Effect.runPromise(svc.getAgent("grok-build"))
    expect(grok).not.toBeNull()
    const grokPlan = await Effect.runPromise(
      svc.resolveDistributionForPlatform(grok!, { platformKey: "linux-x86_64" })
    )
    expect(grokPlan.kind).toBe("npx")
    expect(grokPlan.command).toBe("npx")
    expect(grokPlan.args[0]).toBe("-y")
    expect(grokPlan.args[1]).toMatch(/^@xai-official\/grok@/)
    expect(grokPlan.args.slice(2)).toEqual(["agent", "stdio"])

    // 3. Muse Code (binary + MUSE_EXPERIMENTAL_ACP=on + ["acp"] + SHA-256)
    const muse = await Effect.runPromise(svc.getAgent("muse-code"))
    expect(muse).not.toBeNull()
    const musePlan = await Effect.runPromise(
      svc.resolveDistributionForPlatform(muse!, { platformKey: "darwin-aarch64" })
    )
    expect(musePlan.kind).toBe("binary")
    expect(musePlan.command).toBe("./muse")
    expect(musePlan.args).toEqual(["acp"])
    expect(musePlan.env["MUSE_EXPERIMENTAL_ACP"]).toBe("on")
    expect(musePlan.sha256).toMatch(/^[a-f0-9]{64}$/)

    // 4. Hermes multi-instance local preset (`hermes acp -p research` & `hermes acp -p ops`)
    const hermesResearch = await Effect.runPromise(
      svc.resolveLocalAcpLaunch(
        {
          kind: "acp_stdio",
          command: "hermes",
          args: ["acp"],
          envSecretKeys: ["HERMES_TOKEN"]
        },
        {
          profile: "research",
          presetId: "hermes",
          secretResolver: (k) =>
            Effect.succeed(k === "HERMES_TOKEN" ? "ephemeral-in-mem-token" : undefined)
        }
      )
    )
    expect(hermesResearch.command).toBe("hermes")
    expect(hermesResearch.args).toEqual(["acp", "-p", "research"])
    expect(hermesResearch.env["HERMES_TOKEN"]).toBe("ephemeral-in-mem-token")
    expect(hermesResearch.unresolvedSecretKeys).toEqual([])

    const hermesExt = resolveKnownAgentExtension("hermes", { profile: "ops" })
    expect(hermesExt?.args).toEqual(["acp", "-p", "ops"])

    // 5. Maple local ACP preset, extension, probe CLI, and auth metadata
    const mapleExt = resolveKnownAgentExtension("maple")
    expect(mapleExt?.command).toBe("maple-agent")
    expect(mapleExt?.args).toEqual(["acp"])
    expect(BUILTIN_RUNTIME_PRESETS.find((p) => p.id === "maple")).toMatchObject({
      id: "maple",
      kind: "acp_local",
      hostScope: "desktop",
      defaultTransportConfig: { kind: "acp_stdio", command: "maple-agent", args: ["acp"] }
    })
    expect(KNOWN_PROBE_CLIS.find((c) => c.id === "maple")).toEqual({
      id: "maple",
      command: "maple-agent",
      presetId: "maple"
    })
    expect(DEFAULT_AUTH_META_BY_RUNTIME["maple"]).toMatchObject({
      envKeys: [],
      terminalCommand: "maple-agent",
      terminalArgs: ["login"]
    })
    const mapleAppPath = "/Applications/Maple Work.app/Contents/MacOS/maple-agent"
    expect(
      findExecutableOnPath("maple-agent", {
        pathEnv: "",
        homeDir: "/Users/tester",
        existsSync: (p) => p === mapleAppPath,
        statSync: () => ({ isFile: () => true }),
        accessSync: () => undefined
      })
    ).toBe(mapleAppPath)

    // 5. OpenClaw local preset (`openclaw acp`)
    const openclawLaunch = await Effect.runPromise(
      svc.resolveLocalAcpLaunch({
        kind: "acp_stdio",
        command: "openclaw",
        args: ["acp"]
      })
    )
    expect(openclawLaunch.command).toBe("openclaw")
    expect(openclawLaunch.args).toEqual(["acp"])

    // 6. Search agents & list built-in presets
    const searchGrok = await Effect.runPromise(svc.searchAgents("grok"))
    expect(searchGrok.some((a) => a.id === "grok-build")).toBe(true)
    const presetIds = svc.listPresets().map((p) => p.id)
    expect(presetIds).toEqual(
      expect.arrayContaining([
        "hermes",
        "openclaw",
        "devin-cloud",
        "openclaw-gateway",
        "hermes-http",
        "a2a"
      ])
    )
  })

  it("falls back gracefully to bundled snapshot when live CDN fails and uses TTL cache on success", async () => {
    let calls = 0
    const failingSvc = AcpRegistryService.make({
      fetchImpl: (async () => {
        calls += 1
        throw new Error("offline")
      }) as typeof fetch
    })
    const fallbackRes = await Effect.runPromise(failingSvc.getCatalog())
    expect(fallbackRes.source).toBe("snapshot")
    expect(fallbackRes.catalog.agents.length).toBeGreaterThanOrEqual(41)
    expect(calls).toBe(1)

    // Subsequent call within TTL hits cache without refetching
    const cachedRes = await Effect.runPromise(failingSvc.getCatalog())
    expect(cachedRes.source).toBe("snapshot")
    expect(calls).toBe(1)

    // Live CDN success
    let cdnCalls = 0
    const liveSvc = AcpRegistryService.make({
      fetchImpl: (async () => {
        cdnCalls += 1
        return new Response(JSON.stringify(BUNDLED_ACP_REGISTRY_CATALOG), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch
    })
    const liveRes = await Effect.runPromise(liveSvc.getCatalog())
    expect(liveRes.source).toBe("cdn")
    expect(cdnCalls).toBe(1)
  })

  it("enforces mandatory SHA-256 verification (accepting valid zip/tar.gz/raw archives and rejecting tampered downloads) and blocks zip-slip traversal", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oa-acp-install-test-"))
    try {
      const scriptBody = "#!/usr/bin/env sh\necho ok\n"
      const validZip = buildStoredZip([{ name: "bin/mock-agent", content: scriptBody }])
      const validZipSha = computeSha256Hex(validZip)
      const tamperedZip = Buffer.concat([validZip, Buffer.from("TAMPERED")])

      const zipAgent = Schema.decodeUnknownSync(AcpRegistryAgent)({
        id: "mock-zip-agent",
        name: "Mock Zip Agent",
        version: "1.2.3",
        description: "Test zip archive agent",
        license_url: "https://example.com/license",
        distribution: {
          binary: {
            "darwin-aarch64": {
              archive: "http://127.0.0.1:9999/mock-agent.zip",
              sha256: validZipSha,
              cmd: "./bin/mock-agent",
              args: ["acp"]
            }
          }
        }
      })

      const svc = AcpRegistryService.make({
        offlineOnly: true,
        defaultInstallRoot: path.join(tmpRoot, "cache"),
        allowInsecureTestUrls: true
      })

      // 1. Tampered bytes MUST fail with AcpRegistryChecksumError and clean up staging
      const tamperedRes = await Effect.runPromise(
        Effect.result(
          svc.installDistribution(zipAgent, {
            platformKey: "darwin-aarch64",
            fetchImpl: (async () => new Response(new Uint8Array(tamperedZip), { status: 200 })) as typeof fetch
          })
        )
      )
      assert(Result.isFailure(tamperedRes))
      expect(tamperedRes.failure).toBeInstanceOf(AcpRegistryChecksumError)
      if (tamperedRes.failure instanceof AcpRegistryChecksumError) {
        expect(tamperedRes.failure.expectedSha256).toBe(validZipSha)
        expect(tamperedRes.failure.actualSha256).toBe(computeSha256Hex(tamperedZip))
      }
      const cacheEntriesAfterTamper = await fs.readdir(path.join(tmpRoot, "cache"))
      expect(cacheEntriesAfterTamper.filter((n) => n.startsWith(".staging-"))).toEqual([])

      // 2. Valid SHA-256 ZIP succeeds, extracts executable, sets +x, and hits cache on 2nd install
      let fetchCount = 0
      const installed = await Effect.runPromise(
        svc.installDistribution(zipAgent, {
          platformKey: "darwin-aarch64",
          fetchImpl: (async () => {
            fetchCount += 1
            return new Response(new Uint8Array(validZip), { status: 200 })
          }) as typeof fetch
        })
      )
      expect(installed.fromCache).toBe(false)
      expect(installed.verifiedSha256).toBe(validZipSha)
      expect(installed.installedPath).not.toBeNull()
      expect(fsSync.existsSync(installed.command)).toBe(true)
      if (process.platform !== "win32") {
        const mode = fsSync.statSync(installed.command).mode
        expect((mode & 0o111) !== 0).toBe(true)
      }
      expect(fetchCount).toBe(1)

      const cachedInstall = await Effect.runPromise(
        svc.installDistribution(zipAgent, {
          platformKey: "darwin-aarch64",
          fetchImpl: (async () => {
            fetchCount += 1
            return new Response(new Uint8Array(validZip), { status: 200 })
          }) as typeof fetch
        })
      )
      expect(cachedInstall.fromCache).toBe(true)
      expect(fetchCount).toBe(1)

      // 3. Valid .tar.gz with SHA-256 succeeds
      const tarSrcDir = path.join(tmpRoot, "tar-src")
      await fs.mkdir(path.join(tarSrcDir, "bin"), { recursive: true })
      await fs.writeFile(path.join(tarSrcDir, "bin", "tar-agent"), scriptBody, { mode: 0o755 })
      const tarPath = path.join(tmpRoot, "tar-agent.tar.gz")
      execFileSync("tar", ["-czf", tarPath, "-C", tarSrcDir, "bin/tar-agent"])
      const tarBytes = await fs.readFile(tarPath)
      const tarSha = computeSha256Hex(tarBytes)

      const tarAgent = Schema.decodeUnknownSync(AcpRegistryAgent)({
        id: "mock-tar-agent",
        name: "Mock Tar Agent",
        version: "2.0.0",
        description: "Test tar.gz archive agent",
        license_url: "https://example.com/license",
        distribution: {
          binary: {
            "linux-x86_64": {
              archive: "http://127.0.0.1:9999/tar-agent.tar.gz",
              sha256: tarSha,
              cmd: "./bin/tar-agent",
              args: ["acp"]
            }
          }
        }
      })

      const tarInstalled = await Effect.runPromise(
        svc.installDistribution(tarAgent, {
          platformKey: "linux-x86_64",
          fetchImpl: (async () => new Response(new Uint8Array(tarBytes), { status: 200 })) as typeof fetch
        })
      )
      expect(tarInstalled.verifiedSha256).toBe(tarSha)
      expect(fsSync.existsSync(tarInstalled.command)).toBe(true)

      // 4. Zip-slip traversal (`../../escape.sh`) MUST be rejected!
      const slipZip = buildStoredZip([{ name: "../../escape.sh", content: "pwned" }])
      const slipSha = computeSha256Hex(slipZip)
      const slipAgent = Schema.decodeUnknownSync(AcpRegistryAgent)({
        id: "mock-slip-agent",
        name: "Mock Zip Slip",
        version: "1.0.0",
        description: "Zip slip test",
        license_url: "https://example.com/license",
        distribution: {
          binary: {
            "darwin-aarch64": {
              archive: "http://127.0.0.1:9999/slip.zip",
              sha256: slipSha,
              cmd: "./escape.sh"
            }
          }
        }
      })
      const slipRes = await Effect.runPromise(
        Effect.result(
          svc.installDistribution(slipAgent, {
            platformKey: "darwin-aarch64",
            fetchImpl: (async () => new Response(new Uint8Array(slipZip), { status: 200 })) as typeof fetch
          })
        )
      )
      assert(Result.isFailure(slipRes))
      expect(slipRes.failure).toBeInstanceOf(AcpRegistryError)
      if (slipRes.failure instanceof AcpRegistryError) {
        expect(slipRes.failure.code).toBe("unsafe_archive_path")
      }
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})

// ---- 3. AgentRuntimeStore Projection & ManagedPolicy Guardrail Tests ----

describe("AgentRuntimeStore native projection & ManagedPolicy enforcement (#44 / ACP-3)", () => {
  it("projects existing ProviderAccountService accounts as native runtimes and enforces ManagedPolicy", async () => {
    const providerAccounts = ProviderAccountService.makeMemory({
      verifyLiveCredentialsOnSave: false
    })
    const savedAnthropic = await Effect.runPromise(
      providerAccounts.saveCredential("acct_proj", {
        provider: "anthropic",
        authKind: "api_key",
        label: "Work Claude Key",
        apiKey: "sk-ant-api03-TESTKEY1234567890ABCDEF"
      })
    )

    // Policy allowing only `native:*` and `devin`, and blocking custom local ACP (`allowCustomLocalAcp: false`)
    const policy = await Effect.runPromise(
      loadManagedPolicyFromEnv({
        OA_POLICY_ORGANIZATION: "SecureCorp",
        OA_POLICY_ALLOWED_RUNTIMES: "native:*,devin",
        OA_POLICY_ALLOW_CUSTOM_LOCAL_ACP: "false"
      })
    )
    expect(policy.summary.allowedRuntimes).toEqual(["devin", "native:*"])
    expect(policy.summary.allowCustomLocalAcp).toBe(false)
    expect(
      isRuntimeAllowedByPolicy(policy.summary, { kind: "acp_registry", registryAgentId: "devin" })
    ).toBe(true)
    expect(
      isRuntimeAllowedByPolicy(policy.summary, { kind: "acp_registry", registryAgentId: "grok-build" })
    ).toBe(false)
    expect(() =>
      assertRuntimeAllowedByPolicy(policy.summary, { kind: "acp_local", runtimeId: "hermes-1" })
    ).toThrow(/Custom local ACP runtimes are disabled/)

    const store = AgentRuntimeStore.makeMemory({
      providerAccounts,
      policy,
      registry: AcpRegistryService.make({ offlineOnly: true })
    })

    // Projected native runtimes include OpenAgents Managed + saved Anthropic account
    const initial = await Effect.runPromise(store.listRuntimes("acct_proj"))
    const ids = initial.map((r) => r.runtimeId)
    expect(ids).toContain(NATIVE_OPENAGENTS_RUNTIME_ID)
    expect(ids).toContain(nativeRuntimeIdForProviderAccount(savedAnthropic.providerAccountId))

    // Policy allows registering Devin
    const devinRt = await Effect.runPromise(
      store.registerRuntime("acct_proj", {
        displayName: "Devin Cloud",
        kind: "acp_registry",
        transportConfig: {
          kind: "acp_registry",
          registryAgentId: "devin",
          env: {
            SAFE_FLAG: "1",
            DEVIN_API_KEY: "sk-secret-value-never-persisted"
          }
        }
      })
    )
    expect(devinRt.registryAgentId).toBe("devin")
    // Sensitive env key value MUST be scrubbed into `envSecretKeys`, never stored raw!
    if (devinRt.transportConfig.kind === "acp_registry") {
      expect(devinRt.transportConfig.env).toEqual({ SAFE_FLAG: "1" })
      expect(devinRt.transportConfig.envSecretKeys).toEqual(["DEVIN_API_KEY"])
    }
    expect(JSON.stringify(devinRt)).not.toContain("sk-secret-value-never-persisted")

    // Policy blocks custom local ACP (`acp_local`)
    const blockedLocal = await Effect.runPromise(
      Effect.result(
        store.registerRuntime("acct_proj", {
          displayName: "Hermes Local",
          kind: "acp_local",
          transportConfig: { kind: "acp_stdio", command: "hermes", args: ["acp"] }
        })
      )
    )
    assert(Result.isFailure(blockedLocal))
    expect(blockedLocal.failure).toBeInstanceOf(AgentRuntimeError)
    expect(blockedLocal.failure.status).toBe(403)
    expect(blockedLocal.failure.code).toBe("policy_blocked")

    // Policy blocks non-allowlisted registry agent (`grok-build`)
    const blockedGrok = await Effect.runPromise(
      Effect.result(
        store.registerRuntime("acct_proj", {
          displayName: "Grok Build",
          kind: "acp_registry",
          transportConfig: { kind: "acp_registry", registryAgentId: "grok-build" }
        })
      )
    )
    assert(Result.isFailure(blockedGrok))
    expect(blockedGrok.failure.status).toBe(403)
    expect(blockedGrok.failure.code).toBe("policy_blocked")

    // Refuses removing projected native runtime
    const removeNative = await Effect.runPromise(
      Effect.result(store.removeRuntime("acct_proj", NATIVE_OPENAGENTS_RUNTIME_ID))
    )
    assert(Result.isFailure(removeNative))
    expect(removeNative.failure.status).toBe(403)
  })
})

// ---- 4. HTTP Routes (`/api/runtimes*`) Tests ----

describe("RuntimeRoutes HTTP API, Static AuthScope & Policy Enforcement (#44 / ACP-3)", () => {
  const SESSION_SECRET = "test-session-secret-runtime-routes-789012"

  const makeCookie = (accountId: string) =>
    `${SESSION_COOKIE_NAME}=${signSessionToken(
      { accountId, kind: "person", label: accountId, email: `${accountId}@openagents.com` },
      SESSION_SECRET
    )}`

  it("declares valid static RouteAuthScope policies for all 8 runtime routes", () => {
    expect(RUNTIME_ROUTE_SPECS).toHaveLength(8)
    for (const spec of RUNTIME_ROUTE_SPECS) {
      expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
      expect(spec.authScope).toBe("authenticated")
      expect(spec.path.startsWith("/api/runtimes")).toBe(true)
      expect(spec.summary.length).toBeGreaterThan(5)
    }
  })

  it("enforces 401 auth, serves registry search, full CRUD, launch resolution with redacted secrets, and 403 policy blocks", async () => {
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: SESSION_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const providerLayer = ProviderAccountService.layerMemory({
      verifyLiveCredentialsOnSave: false
    })
    const registryLayer = AcpRegistryService.layerBundled
    const policyLayer = ManagedPolicy.layerFromDocument(
      {
        organization: "RouteCorp",
        allowedRuntimes: ["native:*", "devin", "muse-code", "grok-build"],
        allowCustomLocalAcp: false
      },
      "test:route-policy"
    ).pipe(Layer.orDie)

    const depsLayer = Layer.mergeAll(authLayer, providerLayer, registryLayer, policyLayer)
    const storeLayer = AgentRuntimeStore.layerMemory().pipe(Layer.provide(depsLayer))
    const appLayer = RuntimeRoutes.pipe(
      Layer.provide(Layer.mergeAll(depsLayer, storeLayer, HttpServer.layerServices))
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    const aliceCookie = makeCookie("acct_http_alice")

    try {
      // 1. Unauthenticated requests MUST fail with 401
      const unauthChecks: ReadonlyArray<readonly [string, string]> = [
        ["GET", "/api/runtimes"],
        ["GET", "/api/runtimes/registry"],
        ["GET", "/api/runtimes/rt_123"],
        ["POST", "/api/runtimes"],
        ["PATCH", "/api/runtimes/rt_123"],
        ["DELETE", "/api/runtimes/rt_123"],
        ["POST", "/api/runtimes/rt_123/resolve-launch"],
        ["POST", "/api/runtimes/rt_123/health-check"]
      ]
      for (const [method, p] of unauthChecks) {
        const res = await handler(
          new Request(`http://127.0.0.1:5173${p}`, {
            method,
            ...(method === "POST" || method === "PATCH"
              ? { headers: { "content-type": "application/json" }, body: "{}" }
              : {})
          })
        )
        expect(res.status).toBe(401)
      }

      // 2. GET /api/runtimes/registry?q=devin returns Devin + devin-cloud preset (NOT shadowed by :id!)
      const regRes = await handler(
        new Request("http://127.0.0.1:5173/api/runtimes/registry?q=devin", {
          headers: { cookie: aliceCookie }
        })
      )
      expect(regRes.status).toBe(200)
      const regBody = (await regRes.json()) as {
        readonly agents: ReadonlyArray<{ readonly id: string }>
        readonly presets: ReadonlyArray<{ readonly id: string }>
      }
      expect(regBody.agents.some((a) => a.id === "devin")).toBe(true)
      expect(regBody.presets.some((p) => p.id === "devin-cloud")).toBe(true)

      // 3. POST /api/runtimes creates Muse Code runtime & redacts secret env values
      const createRes = await handler(
        new Request("http://127.0.0.1:5173/api/runtimes", {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({
            displayName: "Muse Code Lab",
            kind: "acp_registry",
            transportConfig: {
              kind: "acp_registry",
              registryAgentId: "muse-code",
              env: {
                MUSE_API_KEY: "sk-muse-super-secret-value-99999"
              }
            }
          })
        })
      )
      expect(createRes.status).toBe(201)
      const createBody = (await createRes.json()) as { readonly runtime: AgentRuntimeRecord }
      const rtId = createBody.runtime.runtimeId
      expect(JSON.stringify(createBody)).not.toContain("sk-muse-super-secret-value-99999")

      // 4. POST /api/runtimes/:id/resolve-launch resolves MUSE_EXPERIMENTAL_ACP=on + redactedSecretKeys
      const launchRes = await handler(
        new Request(`http://127.0.0.1:5173/api/runtimes/${encodeURIComponent(rtId)}/resolve-launch`, {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({ platform: "darwin-aarch64" })
        })
      )
      expect(launchRes.status).toBe(200)
      const launchBody = (await launchRes.json()) as { readonly launch: ResolvedRuntimeLaunchSpec }
      expect(launchBody.launch.command).toBe("./muse")
      expect(launchBody.launch.args).toEqual(["acp"])
      expect(launchBody.launch.env["MUSE_EXPERIMENTAL_ACP"]).toBe("on")
      expect(launchBody.launch.redactedSecretKeys).toEqual(["MUSE_API_KEY"])

      // 5. PATCH /api/runtimes/:id updates displayName & status
      const patchRes = await handler(
        new Request(`http://127.0.0.1:5173/api/runtimes/${encodeURIComponent(rtId)}`, {
          method: "PATCH",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({ displayName: "Muse Code Primary", status: "degraded" })
        })
      )
      expect(patchRes.status).toBe(200)
      const patchBody = (await patchRes.json()) as { readonly runtime: AgentRuntimeRecord }
      expect(patchBody.runtime.displayName).toBe("Muse Code Primary")
      expect(patchBody.runtime.status).toBe("degraded")

      // 6. POST /api/runtimes blocked by ManagedPolicy returns 403 policy_blocked
      const blockedRes = await handler(
        new Request("http://127.0.0.1:5173/api/runtimes", {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({
            displayName: "Blocked Hermes",
            kind: "acp_local",
            transportConfig: { kind: "acp_stdio", command: "hermes", args: ["acp"] }
          })
        })
      )
      expect(blockedRes.status).toBe(403)
      const blockedBody = (await blockedRes.json()) as { readonly code: string }
      expect(blockedBody.code).toBe("policy_blocked")

      // 7. GET /api/runtimes includes persisted + projected native runtimes + policy summary
      const listRes = await handler(
        new Request("http://127.0.0.1:5173/api/runtimes", {
          headers: { cookie: aliceCookie }
        })
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as {
        readonly runtimes: ReadonlyArray<AgentRuntimeRecord>
        readonly policy: { readonly allowCustomLocalAcp: boolean }
      }
      expect(listBody.runtimes.some((r) => r.runtimeId === rtId)).toBe(true)
      expect(listBody.runtimes.some((r) => r.runtimeId === NATIVE_OPENAGENTS_RUNTIME_ID)).toBe(true)
      expect(listBody.policy.allowCustomLocalAcp).toBe(false)

      // 8. DELETE /api/runtimes/:id removes runtime cleanly
      const delRes = await handler(
        new Request(`http://127.0.0.1:5173/api/runtimes/${encodeURIComponent(rtId)}`, {
          method: "DELETE",
          headers: { cookie: aliceCookie }
        })
      )
      expect(delRes.status).toBe(200)
      const delBody = (await delRes.json()) as { readonly removed: boolean }
      expect(delBody.removed).toBe(true)
    } finally {
      await dispose()
    }
  })
})

// ---- 5. Concurrent Multi-Instance ACP Integration Test (Sandbox & Desktop Bridge) ----

describe("Concurrent Multi-Instance ACP Launch (Sandbox & Desktop Host Bridge) (#44 / ACP-3)", () => {
  const mockAcpAgentSource = `
import readline from "node:readline"
const agentLabel = process.env.MOCK_ACP_AGENT_NAME || "unknown"
const profileArgIdx = process.argv.indexOf("-p")
const profile = profileArgIdx >= 0 ? (process.argv[profileArgIdx + 1] || "") : ""
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
let sessionCount = 0
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return
  let msg
  try { msg = JSON.parse(trimmed) } catch { return }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: agentLabel, version: "1.0.0" } }
    })
  } else if (msg.method === "session/new") {
    sessionCount += 1
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: agentLabel + "-sess-" + sessionCount + "-pid-" + process.pid }
    })
  } else if (msg.method === "session/prompt") {
    const promptText = msg.params?.prompt?.[0]?.text || ""
    const reply = JSON.stringify({
      agent: agentLabel,
      profile,
      pid: process.pid,
      argv: process.argv.slice(2),
      echo: promptText
    })
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params?.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: reply }
        }
      }
    })
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { stopReason: "end_turn" }
    })
  }
})
`

  it("runs mock grok-build and two distinct hermes profiles concurrently in sandbox pool with zero collision", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-acp-multi-sandbox-"))
    const scriptPath = path.join(tmpDir, "mock-acp-agent.mjs")
    await fs.writeFile(scriptPath, mockAcpAgentSource, "utf8")

    const pool = createMultiInstanceAcpDriverPool()
    try {
      const makeTurnInput = (
        sessionId: string,
        turnId: string,
        task: string
      ): SandboxDriverStartTurnInput => ({
        sessionId,
        turnId,
        task,
        cwd: tmpDir,
        model: "default",
        permissionMode: "bypass",
        gated: false,
        provider: "openagents",
        loopbackBaseUrl: "http://127.0.0.1:1",
        providerProxySecret: "unused",
        providerTokenSecret: "unused",
        mcpGatewayUrl: "http://127.0.0.1:1/mcp",
        mcpGatewaySecret: "unused"
      })

      const runConcurrentAgent = (spec: {
        readonly sessionId: string
        readonly runtimeId: string
        readonly registryAgentId: string
        readonly args: ReadonlyArray<string>
        readonly envName: string
        readonly task: string
      }) =>
        new Promise<{
          readonly events: ReadonlyArray<CanonicalCloudEventInput>
          readonly parsed: {
            readonly agent: string
            readonly profile: string
            readonly pid: number
            readonly argv: ReadonlyArray<string>
            readonly echo: string
          }
        }>((resolve, reject) => {
          const events: Array<CanonicalCloudEventInput> = []
          const handle = pool.getOrCreate(spec.sessionId, "acp", {
            runtimeLaunch: {
              runtimeId: spec.runtimeId,
              registryAgentId: spec.registryAgentId,
              command: process.execPath,
              args: [scriptPath, ...spec.args],
              cwd: tmpDir,
              env: { MOCK_ACP_AGENT_NAME: spec.envName }
            },
            onEvent: (ev) => {
              events.push(ev)
              if (ev.kind === "completed") {
                const text = events
                  .filter((e) => e.kind === "text_delta")
                  .map((e) => e.text ?? "")
                  .join("")
                try {
                  resolve({ events, parsed: JSON.parse(text) })
                } catch (err) {
                  reject(err)
                }
              } else if (ev.kind === "failed") {
                reject(new Error(ev.text || "ACP turn failed"))
              }
            }
          })
          expect(handle.runtimeId).toBe(spec.runtimeId)
          void handle.sendTurn(makeTurnInput(spec.sessionId, `trn_${spec.runtimeId}`, spec.task))
        })

      const [grokOut, hermesResearchOut, hermesOpsOut] = await Promise.all([
        runConcurrentAgent({
          sessionId: "sess_grok",
          runtimeId: "rt_grok_build",
          registryAgentId: "grok-build",
          args: ["agent", "stdio"],
          envName: "grok-build",
          task: "hello from grok thread"
        }),
        runConcurrentAgent({
          sessionId: "sess_hermes_research",
          runtimeId: "rt_hermes_research",
          registryAgentId: "hermes",
          args: ["acp", "-p", "research"],
          envName: "hermes-research",
          task: "hello from research thread"
        }),
        runConcurrentAgent({
          sessionId: "sess_hermes_ops",
          runtimeId: "rt_hermes_ops",
          registryAgentId: "hermes",
          args: ["acp", "-p", "ops"],
          envName: "hermes-ops",
          task: "hello from ops thread"
        })
      ])

      expect(pool.size()).toBe(3)

      expect(grokOut.parsed.agent).toBe("grok-build")
      expect(grokOut.parsed.echo).toBe("hello from grok thread")
      expect(grokOut.parsed.argv).toEqual(["agent", "stdio"])

      expect(hermesResearchOut.parsed.agent).toBe("hermes-research")
      expect(hermesResearchOut.parsed.profile).toBe("research")
      expect(hermesResearchOut.parsed.echo).toBe("hello from research thread")

      expect(hermesOpsOut.parsed.agent).toBe("hermes-ops")
      expect(hermesOpsOut.parsed.profile).toBe("ops")
      expect(hermesOpsOut.parsed.echo).toBe("hello from ops thread")

      // All three ran in completely separate concurrent OS child processes
      const pids = new Set([
        grokOut.parsed.pid,
        hermesResearchOut.parsed.pid,
        hermesOpsOut.parsed.pid
      ])
      expect(pids.size).toBe(3)
    } finally {
      await pool.disposeAll()
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it("spawns two distinct mock ACP runtimes concurrently via Desktop Host Bridge with zero collision", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-acp-multi-desktop-"))
    const realTmpDir = await fs.realpath(tmpDir)
    const scriptPath = path.join(realTmpDir, "mock-acp-agent.mjs")
    await fs.writeFile(scriptPath, mockAcpAgentSource, "utf8")

    try {
      const cmdGrok = `${DESKTOP_PROVIDER_TURN_COMMAND_PREFIX}${JSON.stringify({
        action: "start",
        threadId: "thr_desktop_grok",
        turnId: "trn_desktop_grok",
        cwd: realTmpDir,
        harness: "acp",
        provider: "openagents",
        task: "desktop grok prompt",
        runtimeLaunch: {
          runtimeId: "rt_desktop_grok",
          registryAgentId: "grok-build",
          command: process.execPath,
          args: [scriptPath, "agent", "stdio"],
          env: { MOCK_ACP_AGENT_NAME: "desktop-grok" }
        }
      })}`

      const cmdHermes = `${DESKTOP_PROVIDER_TURN_COMMAND_PREFIX}${JSON.stringify({
        action: "start",
        threadId: "thr_desktop_hermes",
        turnId: "trn_desktop_hermes",
        cwd: realTmpDir,
        harness: "acp",
        provider: "openagents",
        task: "desktop hermes prompt",
        runtimeLaunch: {
          runtimeId: "rt_desktop_hermes",
          registryAgentId: "hermes",
          command: process.execPath,
          args: [scriptPath, "acp", "-p", "research"],
          env: { MOCK_ACP_AGENT_NAME: "desktop-hermes" }
        }
      })}`

      const [resGrok, resHermes] = await Promise.all([
        executeDesktopProviderTurnCommand(cmdGrok, { realRoots: [realTmpDir] }),
        executeDesktopProviderTurnCommand(cmdHermes, { realRoots: [realTmpDir] })
      ])

      expect(resGrok?.exitCode).toBe(0)
      expect(resHermes?.exitCode).toBe(0)

      const bodyGrok = JSON.parse(resGrok!.stdout) as {
        readonly ok: boolean
        readonly runtimeId?: string
        readonly registryAgentId?: string
        readonly events: ReadonlyArray<{ readonly kind: string; readonly text?: string }>
      }
      const bodyHermes = JSON.parse(resHermes!.stdout) as {
        readonly ok: boolean
        readonly runtimeId?: string
        readonly registryAgentId?: string
        readonly events: ReadonlyArray<{ readonly kind: string; readonly text?: string }>
      }

      expect(bodyGrok.ok).toBe(true)
      expect(bodyGrok.runtimeId).toBe("rt_desktop_grok")
      expect(bodyGrok.registryAgentId).toBe("grok-build")
      const grokPayload = JSON.parse(
        bodyGrok.events
          .filter((e) => e.kind === "text_delta")
          .map((e) => e.text ?? "")
          .join("")
      ) as { readonly agent: string; readonly pid: number; readonly echo: string }

      expect(bodyHermes.ok).toBe(true)
      expect(bodyHermes.runtimeId).toBe("rt_desktop_hermes")
      expect(bodyHermes.registryAgentId).toBe("hermes")
      const hermesPayload = JSON.parse(
        bodyHermes.events
          .filter((e) => e.kind === "text_delta")
          .map((e) => e.text ?? "")
          .join("")
      ) as { readonly agent: string; readonly profile: string; readonly pid: number; readonly echo: string }

      expect(grokPayload.agent).toBe("desktop-grok")
      expect(grokPayload.echo).toBe("desktop grok prompt")
      expect(hermesPayload.agent).toBe("desktop-hermes")
      expect(hermesPayload.profile).toBe("research")
      expect(hermesPayload.echo).toBe("desktop hermes prompt")
      expect(grokPayload.pid).not.toBe(hermesPayload.pid)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})

// ---- 6. Desktop Host Bridge ACP Installer, Prober & Byte-Identical Parity Tests ----

describe("Desktop Host Bridge ACP Installer, Local Prober & Parity (#44 / ACP-3)", () => {
  it("keeps scripts/desktop-host-bridge.mjs as a thin forwarding shim to public/desktop-host-bridge.mjs", () => {
    const scriptsPath = path.resolve(process.cwd(), "scripts/desktop-host-bridge.mjs")
    const publicPath = path.resolve(process.cwd(), "public/desktop-host-bridge.mjs")
    const scriptsSrc = fsSync.readFileSync(scriptsPath, "utf8")
    expect(scriptsSrc).toContain("../public/desktop-host-bridge.mjs")
    expect(scriptsSrc.split("\n").length).toBeLessThanOrEqual(50)
    expect(fsSync.existsSync(publicPath)).toBe(true)
    expect(DESKTOP_ACP_RUNTIME_CAPABILITY).toBe("acp_runtimes")
  })

  it("enforces SHA-256 checksum verification in installDesktopAcpDistribution and passively probes local ACP CLIs", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-desktop-acp-test-"))
    try {
      // 1. Passive local CLI probe detects mock `hermes` and `openclaw` binaries on synthetic PATH
      const binDir = path.join(tmpDir, "bin")
      await fs.mkdir(binDir, { recursive: true })
      await fs.writeFile(path.join(binDir, "hermes"), "#!/bin/sh\necho hermes\n", { mode: 0o755 })
      await fs.writeFile(path.join(binDir, "openclaw"), "#!/bin/sh\necho openclaw\n", { mode: 0o755 })

      const probed = probeLocalAcpRuntimes({ pathEnv: binDir, homeDir: tmpDir })
      const foundIds = probed.runtimes.map((r: { readonly id: string }) => r.id)
      expect(foundIds).toContain("hermes")
      expect(foundIds).toContain("openclaw")

      const cmdRes = await executeDesktopAcpRuntimeCommand(
        `${DESKTOP_ACP_RUNTIME_COMMAND_PREFIX}${JSON.stringify({ action: "probe" })}`,
        { probeOpts: { pathEnv: binDir, homeDir: tmpDir } }
      )
      expect(cmdRes?.exitCode).toBe(0)
      const cmdJson = JSON.parse(cmdRes!.stdout) as {
        readonly ok: boolean
        readonly runtimes: ReadonlyArray<{ readonly id: string }>
      }
      expect(cmdJson.ok).toBe(true)
      expect(cmdJson.runtimes.some((r) => r.id === "hermes")).toBe(true)

      // 2. Desktop binary installer enforces SHA-256 strictly
      const binBytes = Buffer.from("#!/bin/sh\necho ok\n", "utf8")
      const validSha = createHash("sha256").update(binBytes).digest("hex")
      const tamperedBytes = Buffer.from("#!/bin/sh\necho tampered\n", "utf8")

      await expect(
        installDesktopAcpDistribution(
          {
            kind: "binary",
            agentId: "muse-code",
            version: "1.4.24",
            archiveUrl: "https://example.com/muse-macos",
            sha256: validSha,
            cmd: "./muse",
            args: ["acp"],
            env: { MUSE_EXPERIMENTAL_ACP: "on" }
          },
          {
            installRoot: path.join(tmpDir, "install-cache"),
            fetchImpl: (async () => new Response(new Uint8Array(tamperedBytes), { status: 200 })) as typeof fetch
          }
        )
      ).rejects.toThrow(/SHA-256 checksum mismatch/)

      const okInstall = await installDesktopAcpDistribution(
        {
          kind: "binary",
          agentId: "muse-code",
          version: "1.4.24",
          archiveUrl: "https://example.com/muse-macos",
          sha256: validSha,
          cmd: "./muse",
          args: ["acp"],
          env: { MUSE_EXPERIMENTAL_ACP: "on" }
        },
        {
          installRoot: path.join(tmpDir, "install-cache"),
          fetchImpl: (async () => new Response(new Uint8Array(binBytes), { status: 200 })) as typeof fetch
        }
      )
      expect(okInstall.ok).toBe(true)
      expect(okInstall.verifiedSha256).toBe(validSha)
      expect(okInstall.env["MUSE_EXPERIMENTAL_ACP"]).toBe("on")
      expect(fsSync.existsSync(okInstall.command!)).toBe(true)

      // 3. npx distribution resolves cleanly
      const npxInstall = await installDesktopAcpDistribution({
        kind: "npx",
        package: "@xai-official/grok@1.0.94",
        args: ["agent", "stdio"]
      })
      expect(npxInstall.command).toBe("npx")
      expect(npxInstall.args).toEqual(["-y", "@xai-official/grok@1.0.94", "agent", "stdio"])
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})
