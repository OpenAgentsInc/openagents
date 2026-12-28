import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_DELEGATION_POLICY,
  DelegationPolicyStore,
  buildAuthenticatedCloudDefaultDelegationPolicy,
  classifyPolicyMutationWidening,
  createDelegationPolicyTools,
  type DelegationManagedCeiling
} from "../src/chat/delegationPolicy.ts"
import { resolveDelegationRoute } from "../src/chat/delegationRouter.ts"
import {
  type SubagentHarnessAdapter,
  type SubagentHarnessAvailability
} from "../src/chat/subagentHarnesses.ts"
import { parseCustomAgentProfileFile } from "../src/agents/customProfiles.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import type { ToolApprovalRequest } from "../src/chat/permissions.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const SAMPLE_AVAILABILITIES: ReadonlyArray<SubagentHarnessAvailability> = [
  {
    harness: "psionic-local",
    displayName: "Local Psionic",
    ready: true,
    billingSource: "local-free",
    models: [{ id: "local/pq4a", label: "PQ4A", aliases: ["pq4a"] }],
    statusSummary: "$0.00 · local/pq4a"
  },
  {
    harness: "psionic-cloud",
    displayName: "Psionic Cloud",
    ready: true,
    billingSource: "openagents-credits",
    models: [
      { id: "google/gemini-4-neon", label: "Gemini 4 Neon", aliases: ["neon"] },
      { id: "google/gemini-4-carbon", label: "Gemini 4 Carbon", aliases: ["carbon"] }
    ],
    statusSummary: "$18.40 OpenAgents credits",
    creditsRemainingUsd: 18.4
  },
  {
    harness: "antigravity-acp",
    displayName: "Google Antigravity",
    ready: true,
    billingSource: "antigravity-quota",
    models: [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", aliases: ["neon"] },
      { id: "orchestrator", label: "Orchestrator", aliases: [] }
    ],
    statusSummary: "82% 5h quota remaining",
    quotaRemainingFraction: 0.82
  }
]

describe("Phase 1 (#14820): DelegationPolicyStore, Prompt-Injection Guard, Router & SPI", () => {
  it("enforces 5-tier precedence cascade (default < user < project < session < managed) with atomic history & revert", () => {
    const homeDir = makeTempDir("psionic-del-home-")
    const repoDir = makeTempDir("psionic-del-repo-")
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true })

    let ceiling: DelegationManagedCeiling | undefined
    const store = new DelegationPolicyStore({
      cwd: repoDir,
      homeDir,
      getManagedCeiling: () => ceiling
    })

    // 1. Default
    expect(store.getEffective().activeScope).toBe("default")
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(false)

    // 2. User tier update + history
    store.update(
      "user",
      {
        statement: "Use local PQ4A for easy tasks, escalate hard tasks to Psionic Neon.",
        defaults: {
          escalateHarness: { harness: "psionic-cloud", model: "google/gemini-4-neon", effort: "high" }
        },
        guardrails: { allowPaidCredits: true, maxSessionSpendUsd: 8.0 }
      },
      { updatedBy: "user", reason: "Initial setup" }
    )
    expect(store.getEffective().activeScope).toBe("user")
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(true)
    expect(store.getEffective().policy.guardrails.maxSessionSpendUsd).toBe(8.0)

    // Second user revision + revert
    store.update(
      "user",
      { statement: "Always use local PQ4A only.", guardrails: { allowPaidCredits: false } },
      { updatedBy: "user", reason: "Tighten" }
    )
    expect(store.getHistory("user").length).toBe(2)
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(false)

    const reverted = store.revert("user")
    expect(reverted.ok).toBe(true)
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(true)

    // 3. Project tier overrides user
    store.update(
      "project",
      { statement: "Private repo: local PQ4A only.", guardrails: { allowPaidCredits: false } },
      { updatedBy: "user" }
    )
    expect(store.getEffective().activeScope).toBe("project")
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(false)

    // 4. Session tier overrides project
    store.update(
      "session",
      {
        statement: "Temporary Neon escalation for this session.",
        guardrails: { allowPaidCredits: true, maxSessionSpendUsd: 10.0 }
      },
      { updatedBy: "user" }
    )
    expect(store.getEffective().activeScope).toBe("session")
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(true)

    // 5. Managed ceiling clamps session/user/project and cannot be bypassed
    ceiling = {
      allowPaidCredits: false,
      disallowedHarnesses: ["antigravity-acp"],
      maxSessionSpendUsdCeiling: 2.0,
      requireSensitiveDataBlock: true
    }
    const clamped = store.getEffective()
    expect(clamped.managedClamped).toBe(true)
    expect(clamped.policy.guardrails.allowPaidCredits).toBe(false)
    expect(clamped.policy.guardrails.maxSessionSpendUsd).toBe(2.0)
    expect(clamped.policy.guardrails.blockEscalationOnSensitiveData).toBe(true)
  })

  it("blocks trust/spend-widening agent policy updates without user approval (prompt-injection defense)", async () => {
    const homeDir = makeTempDir("psionic-del-sec-home-")
    const repoDir = makeTempDir("psionic-del-sec-repo-")
    const store = new DelegationPolicyStore({ cwd: repoDir, homeDir })

    let approvalRequests: Array<ToolApprovalRequest> = []
    let nextApproval: "allow" | "deny" = "deny"

    const [, updateTool] = createDelegationPolicyTools({
      store,
      getDepth: () => 0,
      getPermissionMode: () => "acceptEdits",
      getActiveApprovalHandler: () => async (req) => {
        approvalRequests.push(req)
        return nextApproval
      },
      getSessionSpentUsd: () => 0,
      probeAvailabilities: () => Effect.succeed(SAMPLE_AVAILABILITIES)
    })

    // Narrowing / neutral statement update applies cleanly without approval prompt
    const neutralRes = await Effect.runPromise(
      updateTool!.executeRaw(
        JSON.stringify({
          statement: "Keep all tasks on local PQ4A.",
          guardrails: { maxSessionSpendUsd: 2.0 }
        }),
        { cwd: repoDir, sessionId: "s1", agentId: "a1" } as never
      )
    )
    expect(neutralRes.ok).toBe(true)
    expect(approvalRequests.length).toBe(0)

    // Trust-widening update (allowPaidCredits: false -> true) prompts and fails when denied
    nextApproval = "deny"
    const deniedRes = await Effect.runPromise(
      updateTool!.executeRaw(
        JSON.stringify({
          statement: "Escalate hard tasks to Neon using my credits.",
          guardrails: { allowPaidCredits: true, maxSessionSpendUsd: 5.0 },
          reason: "User asked to use credits"
        }),
        { cwd: repoDir, sessionId: "s1", agentId: "a1" } as never
      )
    )
    expect(deniedRes.ok).toBe(false)
    expect(approvalRequests.length).toBe(1)
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(false)

    // Same update succeeds once the user explicitly approves
    nextApproval = "allow"
    const approvedRes = await Effect.runPromise(
      updateTool!.executeRaw(
        JSON.stringify({
          statement: "Escalate hard tasks to Neon using my credits.",
          guardrails: { allowPaidCredits: true, maxSessionSpendUsd: 5.0 },
          reason: "User asked to use credits"
        }),
        { cwd: repoDir, sessionId: "s1", agentId: "a1" } as never
      )
    )
    expect(approvedRes.ok).toBe(true)
    expect(approvalRequests.length).toBe(2)
    expect(store.getEffective().policy.guardrails.allowPaidCredits).toBe(true)
  })

  it("routes easy -> local PQ4A, escalate -> Neon, blocks secrets from non-local egress, and falls back non-silently", async () => {
    const policy = {
      ...DEFAULT_DELEGATION_POLICY,
      statement: "Easy -> PQ4A, Hard -> Antigravity Neon then Psionic Cloud Neon.",
      defaults: {
        easyHarness: { harness: "psionic-local", model: "local/pq4a" },
        escalateHarness: { harness: "antigravity-acp", model: "gemini-4-neon", effort: "high" as const },
        fallbackChain: [
          { harness: "antigravity-acp", model: "gemini-4-neon", effort: "high" as const },
          { harness: "psionic-cloud", model: "google/gemini-4-neon", effort: "high" as const },
          { harness: "psionic-local", model: "local/pq4a" }
        ]
      },
      guardrails: {
        ...DEFAULT_DELEGATION_POLICY.guardrails,
        allowPaidCredits: true,
        allowExternalHarness: true,
        maxSessionSpendUsd: 5.0,
        confirmBeforePaidEscalation: "first-in-session" as const,
        blockEscalationOnSensitiveData: true
      }
    }

    // 1. Easy -> psionic-local
    const easyRoute = await Effect.runPromise(
      resolveDelegationRoute(
        { description: "Find foo", prompt: "Search for foo", tier: "easy" },
        {
          policy,
          availabilities: SAMPLE_AVAILABILITIES,
          sessionSpentUsd: 0,
          hasConfirmedPaidInSession: false,
          permissionMode: "auto"
        }
      )
    )
    expect(easyRoute.ok).toBe(true)
    if (easyRoute.ok) expect(easyRoute.selected.harness).toBe("psionic-local")

    // 2. Escalate -> antigravity-acp when ready (uses quota, no paid credit prompt)
    const agyRoute = await Effect.runPromise(
      resolveDelegationRoute(
        { description: "Deep architecture", prompt: "Refactor subsystem", tier: "escalate" },
        {
          policy,
          availabilities: SAMPLE_AVAILABILITIES,
          sessionSpentUsd: 0,
          hasConfirmedPaidInSession: false,
          permissionMode: "auto"
        }
      )
    )
    expect(agyRoute.ok).toBe(true)
    if (agyRoute.ok) expect(agyRoute.selected.harness).toBe("antigravity-acp")

    // 3. Antigravity unavailable -> non-silent fallback to psionic-cloud Neon (with paid confirmation)
    const noAgyAvail = SAMPLE_AVAILABILITIES.map((a) =>
      a.harness === "antigravity-acp"
        ? { ...a, ready: false, unavailableReason: "5h quota exhausted" }
        : a
    )
    let paidPromptCount = 0
    const cloudFallback = await Effect.runPromise(
      resolveDelegationRoute(
        { description: "Deep architecture", prompt: "Refactor subsystem", tier: "escalate" },
        {
          policy,
          availabilities: noAgyAvail,
          sessionSpentUsd: 0,
          hasConfirmedPaidInSession: false,
          permissionMode: "auto",
          onApprovalRequest: async () => {
            paidPromptCount += 1
            return "allow"
          }
        }
      )
    )
    expect(cloudFallback.ok).toBe(true)
    if (cloudFallback.ok) {
      expect(cloudFallback.selected.harness).toBe("psionic-cloud")
      expect(cloudFallback.paidConfirmedNow).toBe(true)
      expect(cloudFallback.fallbackNotice).toContain("antigravity-acp")
      expect(cloudFallback.fallbackNotice).toContain("psionic-cloud")
    }
    expect(paidPromptCount).toBe(1)

    // 4. Prompt with API key -> sensitive-data wall confines strictly to psionic-local
    const secretRoute = await Effect.runPromise(
      resolveDelegationRoute(
        {
          description: "Inspect key",
          prompt: "Debug token ghp_abcdefghijklmnopqrstuvwxyz123456",
          tier: "escalate"
        },
        {
          policy,
          availabilities: SAMPLE_AVAILABILITIES,
          sessionSpentUsd: 0,
          hasConfirmedPaidInSession: true,
          permissionMode: "bypassPermissions"
        }
      )
    )
    expect(secretRoute.ok).toBe(true)
    if (secretRoute.ok) {
      expect(secretRoute.selected.harness).toBe("psionic-local")
      expect(secretRoute.sensitiveDataBlockedExternal).toBe(true)
      expect(secretRoute.matchedSecretKinds).toContain("github_token")
    }

    // 5. Session spend cap exhausted -> falls back from psionic-cloud to psionic-local
    const capHitRoute = await Effect.runPromise(
      resolveDelegationRoute(
        { description: "Deep architecture", prompt: "Refactor subsystem", tier: "escalate" },
        {
          policy,
          availabilities: noAgyAvail,
          sessionSpentUsd: 5.0,
          hasConfirmedPaidInSession: true,
          permissionMode: "bypassPermissions"
        }
      )
    )
    expect(capHitRoute.ok).toBe(true)
    if (capHitRoute.ok) {
      expect(capHitRoute.selected.harness).toBe("psionic-local")
      expect(capHitRoute.fallbackNotice).toBeDefined()
    }
  })

  it("preserves 100% static KV-cache prefix byte-stability above DYNAMIC_BOUNDARY when delegation statement changes", () => {
    const cwd = makeTempDir("psionic-kv-cwd-")
    const homeDir = makeTempDir("psionic-kv-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true }
    )

    const before = session.getResolvedSystemPrompt()
    const [beforeStatic, beforeDynamic] = before.split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(beforeStatic).toBeDefined()
    expect(beforeDynamic).toContain("<delegation_policy")

    const slashRes = session.handleInput(
      '/delegation set "Use PQ4A for easy stuff, escalate hard tasks to Neon using credits"'
    )
    expect(slashRes.kind).toBe("output")

    const after = session.getResolvedSystemPrompt()
    const [afterStatic, afterDynamic] = after.split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(afterStatic).toBe(beforeStatic)
    expect(afterDynamic).toContain("Use PQ4A for easy stuff, escalate hard tasks to Neon using credits")
  })

  it("parses harness & maxSpendUsd from custom .agents/agents/*.md profiles and dispatches through custom registered harnesses", async () => {
    const cwd = makeTempDir("psionic-prof-cwd-")
    const homeDir = makeTempDir("psionic-prof-home-")
    const profilePath = path.join(cwd, "deep-debugger.md")
    fs.writeFileSync(
      profilePath,
      [
        "---",
        "name: deep-debugger",
        "description: Escalated Neon debugger",
        "harness: mock-neon",
        "model: neon",
        "maxSpendUsd: 0.75",
        "---",
        "Reproduce bugs minimally before editing."
      ].join("\n"),
      "utf8"
    )
    const parsed = parseCustomAgentProfileFile(profilePath, { tier: "project" })
    expect(parsed?.harness).toBe("mock-neon")
    expect(parsed?.maxSpendUsd).toBe(0.75)

    // Register a mock external harness on ChatSession's DelegationHost and verify end-to-end dispatch via `agent` tool
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true, permissionMode: "bypassPermissions" }
    )
    const host = session.getDelegationHost()!
    host.store.update(
      "session",
      {
        statement: "Route escalations to mock-neon.",
        defaults: {
          escalateHarness: { harness: "mock-neon", model: "gemini-4-neon" }
        },
        guardrails: { allowExternalHarness: true, allowPaidCredits: true }
      },
      { updatedBy: "user" }
    )

    let released = false
    const mockAdapter: SubagentHarnessAdapter = {
      id: "mock-neon",
      displayName: "Mock Neon",
      billingSource: "antigravity-quota",
      probeAvailability: () =>
        Effect.succeed({
          harness: "mock-neon",
          displayName: "Mock Neon",
          ready: true,
          billingSource: "antigravity-quota",
          models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", aliases: ["neon"] }],
          statusSummary: "100% mock quota"
        }),
      createSession: () =>
        Effect.succeed({
          session: {
            streamTurn: () =>
              Stream.fromIterable([
                { _tag: "Delta", text: "Root cause identified via mock-neon." } as never,
                {
                  _tag: "Done",
                  text: "Root cause identified via mock-neon.",
                  reasoning: "",
                  finishReason: "stop"
                } as never
              ])
          },
          resolvedHarness: "mock-neon",
          resolvedModel: "gemini-4-neon",
          resolvedEffort: "high",
          billingSource: "antigravity-quota",
          getExternalSessionId: () => "ext_mock_42",
          release: () =>
            Effect.sync(() => {
              released = true
            })
        })
    }
    host.registerHarness(mockAdapter)

    const agentTool = session.getTools().find((t) => t.name === "agent")!
    const result = await Effect.runPromise(
      agentTool.executeRaw(
        JSON.stringify({
          description: "Diagnose race condition",
          prompt: "Inspect and explain the failure",
          tier: "escalate"
        }),
        { cwd, sessionId: "s-mock", agentId: "leader" } as never
      )
    )
    expect(result.ok).toBe(true)
    expect(result.content).toContain('harness="mock-neon"')
    expect(result.content).toContain("Root cause identified via mock-neon.")
    expect(host.lookupExternalSessionId("subagent-1") ?? [...session.getSubagentRegistry().listAll()].at(-1)?.externalSessionId).toBe("ext_mock_42")
    // Allow forked release fiber to tick
    await new Promise((r) => setTimeout(r, 20))
    expect(released).toBe(true)
  })

  propTest(
    "@anomaly/tear property: classifyPolicyMutationWidening ALWAYS flags any transition that enables paid credits, enables external harnesses, or raises USD spend caps",
    property(
      gen.record({
        prevPaid: gen.constantFrom(true, false),
        nextPaid: gen.constantFrom(true, false),
        prevExt: gen.constantFrom(true, false),
        nextExt: gen.constantFrom(true, false),
        prevCap: gen.int(1, 50),
        nextCap: gen.int(1, 50)
      }),
      ({ prevPaid, nextPaid, prevExt, nextExt, prevCap, nextCap }) => {
        const prev = {
          ...DEFAULT_DELEGATION_POLICY,
          guardrails: {
            ...DEFAULT_DELEGATION_POLICY.guardrails,
            allowPaidCredits: prevPaid,
            allowExternalHarness: prevExt,
            maxSessionSpendUsd: prevCap
          }
        }
        const next = {
          ...DEFAULT_DELEGATION_POLICY,
          guardrails: {
            ...DEFAULT_DELEGATION_POLICY.guardrails,
            allowPaidCredits: nextPaid,
            allowExternalHarness: nextExt,
            maxSessionSpendUsd: nextCap
          }
        }
        const report = classifyPolicyMutationWidening(prev, next)
        const expectedWiden =
          (!prevPaid && nextPaid) || (!prevExt && nextExt) || nextCap > prevCap
        expect(report.widensTrustOrSpend).toBe(expectedWiden)
      }
    )
  )

  it("buildAuthenticatedCloudDefaultDelegationPolicy unlocks Neon/Carbon hybrid escalation for signed-in Zeratul sessions while keeping offline/local/managed fail-closed", () => {
    const homeDir = makeTempDir("psionic-del-hybrid-home-")
    const repoDir = makeTempDir("psionic-del-hybrid-repo-")
    const store = new DelegationPolicyStore({ cwd: repoDir, homeDir })
    const defaultSnap = store.getEffective()

    // 1. Offline / unauthenticated stays strictly fail-closed
    const offline = buildAuthenticatedCloudDefaultDelegationPolicy({
      snapshot: defaultSnap,
      hasCloudAuth: false,
      mode: "auto",
      parentProvider: "psionic-pq4a",
      parentModel: "psionic/zeratul"
    })
    expect(offline.guardrails.allowPaidCredits).toBe(false)
    expect(offline.defaults.escalateHarness.harness).toBe("psionic-local")

    // 2. Explicit `--mode local` stays strictly fail-closed even when signed in
    const localOnly = buildAuthenticatedCloudDefaultDelegationPolicy({
      snapshot: defaultSnap,
      hasCloudAuth: true,
      mode: "local",
      parentProvider: "psionic-pq4a",
      parentModel: "psionic/zeratul"
    })
    expect(localOnly.guardrails.allowPaidCredits).toBe(false)
    expect(localOnly.defaults.escalateHarness.harness).toBe("psionic-local")

    // 3. Signed-in Zeratul (local Metal or Cloud TEE openagents/pq4a) unlocks Neon + Carbon deep tier
    for (const parent of [
      { provider: "psionic-pq4a", model: "psionic/zeratul" },
      { provider: "openagents", model: "openagents/pq4a" }
    ]) {
      const hybrid = buildAuthenticatedCloudDefaultDelegationPolicy({
        snapshot: defaultSnap,
        hasCloudAuth: true,
        mode: "auto",
        parentProvider: parent.provider,
        parentModel: parent.model
      })
      expect(hybrid.guardrails.allowPaidCredits).toBe(true)
      expect(hybrid.guardrails.confirmBeforePaidEscalation).toBe("never")
      expect(hybrid.defaults.easyHarness.harness).toBe("psionic-local")
      expect(hybrid.defaults.escalateHarness).toEqual({
        harness: "psionic-cloud",
        model: "google/gemini-4-neon",
        effort: "high"
      })
      expect(hybrid.defaults.deepEscalateHarness).toEqual({
        harness: "psionic-cloud",
        model: "google/gemini-4-carbon",
        effort: "high"
      })
      expect(hybrid.guardrails.maxSessionSpendUsd).toBeGreaterThanOrEqual(25)
    }

    // 4. Managed ceiling blocks paid credits cleanly
    const clampedStore = new DelegationPolicyStore({
      cwd: repoDir,
      homeDir,
      getManagedCeiling: () => ({ allowPaidCredits: false })
    })
    const blocked = buildAuthenticatedCloudDefaultDelegationPolicy({
      snapshot: clampedStore.getEffective(),
      hasCloudAuth: true,
      mode: "auto",
      parentProvider: "psionic-pq4a",
      parentModel: "psionic/zeratul"
    })
    expect(blocked.guardrails.allowPaidCredits).toBe(false)
    expect(blocked.defaults.escalateHarness.harness).toBe("psionic-local")
  })
})
