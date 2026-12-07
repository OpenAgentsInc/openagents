import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  HOME_IOS_TESTFLIGHT_BUILD,
  HOME_RELEASE_TAG,
  HOME_RELEASE_VERSION
} from "../client/pages/HomePage.ts"
import {
  clearWorkspaceContextHint,
  readSessionEnvHint,
  readWorkspaceContextHint,
  writeSessionEnvHint,
  writeWorkspaceContextHint
} from "../client/services/LocalCache.ts"
import {
  buildHillclimbedCodingSystemPrompt,
  createEmptyFaithCheckReceipts,
  evaluateFaithCheckReply,
  replyExplicitlyNotesLocalOnlyCommit
} from "@openagentsinc/agent/oaHarnessCore.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { foldCloudEventsToSnapshot } from "@openagentsinc/shared/cloud-wire.ts"
import {
  COMPOSER_CONTEXT_TOOL_NAME,
  decodeComposerContextToolArgs,
  encodeComposerContextToolArgs
} from "@openagentsinc/shared/composer.ts"
import {
  builtInEnvironments,
  DEFAULT_ENV_ID,
  DEFAULT_PREBAKED_REPOS,
  EMPTY_ENV_ID,
  ensureBuiltInEnvironments,
  LEGACY_OPENAGENTS_ENV_ID,
  resolveActiveEnvironment,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"

describe("Issue #14203 & P0 User-Scoped Environment / Sandbox Hardening", () => {
  it("never seeds private OpenAgentsInc/openagents.com and defaults every user to Empty Workspace", () => {
    expect(DEFAULT_PREBAKED_REPOS).toEqual([])
    expect(DEFAULT_ENV_ID).toBe(EMPTY_ENV_ID)

    const builtins = builtInEnvironments(1000)
    expect(builtins).toHaveLength(1)
    expect(builtins[0]!.id).toBe(EMPTY_ENV_ID)
    expect(builtins[0]!.name).toBe("Empty Workspace")
    expect(builtins[0]!.repos).toEqual([])
    expect(builtins[0]!.isDefault).toBe(true)

    // Legacy Convex accounts that previously stored `env_openagents_default` must have it stripped
    const legacySeeded: SandboxEnvironment = {
      id: LEGACY_OPENAGENTS_ENV_ID,
      name: "OpenAgents Fullstack",
      description: "legacy",
      image: "oa-sandbox:trixie-coax",
      repos: [
        { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
        { slug: "OpenAgentsInc/openagents.com", ref: "main", dir: "openagents.com" }
      ],
      setupCommand: "",
      isDefault: true,
      builtIn: true,
      updatedAtMs: 500
    }
    const tenantTriage: SandboxEnvironment = {
      id: "env_tenant_triage",
      name: "Tenant Triage",
      description: "Private customer repo",
      image: "oa-sandbox:trixie-coax",
      repos: [{ slug: "acme-corp/tenant-triage", ref: "main", dir: "tenant-triage" }],
      setupCommand: "",
      isDefault: false,
      builtIn: false,
      updatedAtMs: 1000
    }

    const ensured = ensureBuiltInEnvironments([legacySeeded, tenantTriage], 2000)
    expect(ensured.some((e) => e.id === LEGACY_OPENAGENTS_ENV_ID)).toBe(false)
    expect(
      ensured.some((e) =>
        e.repos.some((r) => r.slug.toLowerCase() === "openagentsinc/openagents.com")
      )
    ).toBe(false)
    expect(ensured.some((e) => e.id === EMPTY_ENV_ID && e.isDefault)).toBe(true)
    expect(ensured.some((e) => e.id === "env_tenant_triage")).toBe(true)

    // Resolving with explicit custom activeEnvId keeps Tenant Triage selected
    const active = resolveActiveEnvironment({
      environments: ensured,
      activeEnvId: "env_tenant_triage",
      activeTeam: null,
      activeProject: null
    })
    expect(active.id).toBe("env_tenant_triage")
    expect(active.repos.map((r) => r.slug)).toEqual(["acme-corp/tenant-triage"])
  })

  it.effect("EnvironmentStore blocks legacy env_openagents_default lookup and isolates accounts", () =>
    Effect.gen(function*() {
      const store = EnvironmentStore.makeMemory()
      const userA = "acct_user_a"
      const userB = "acct_user_b"

      const createdA = yield* store.upsert(userA, {
        id: "env_tenant_triage",
        name: "Tenant Triage",
        repos: [{ slug: "acme/tenant-triage", ref: "main" }]
      })
      expect(createdA.id).toBe("env_tenant_triage")

      // User B CANNOT see or fetch User A's custom environment
      const listB = yield* store.list(userB)
      expect(listB.map((e) => e.id)).toEqual([EMPTY_ENV_ID])
      expect(yield* store.get(userB, "env_tenant_triage")).toBeNull()

      // Legacy env_openagents_default returns null for every account
      expect(yield* store.get(userA, LEGACY_OPENAGENTS_ENV_ID)).toBeNull()
      expect(yield* store.get(userB, LEGACY_OPENAGENTS_ENV_ID)).toBeNull()
    })
  )

  it("persists activeEnvId + per-session env hints scoped by accountId and wipes cleanly on logout", () => {
    const bag = new Map<string, string>()
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => bag.get(k) ?? null,
        setItem: (k: string, v: string) => {
          bag.set(k, String(v))
        },
        removeItem: (k: string) => {
          bag.delete(k)
        },
        clear: () => {
          bag.clear()
        }
      }
    })
    try {
      clearWorkspaceContextHint()
      writeWorkspaceContextHint({
        activeTeamId: null,
        activeProjectId: null,
        activeEnvId: "env_tenant_triage",
        accountId: "acct_user_a"
      })
      writeSessionEnvHint("sess-triage-1", "env_tenant_triage", "acct_user_a")

      // Same account reloads -> restores exact custom environment
      expect(readWorkspaceContextHint("acct_user_a").activeEnvId).toBe("env_tenant_triage")
      expect(readSessionEnvHint("sess-triage-1", "acct_user_a")).toBe("env_tenant_triage")

      // Different account on same browser -> NEVER inherits User A's workspace/session hint
      expect(readWorkspaceContextHint("acct_user_b").activeEnvId).toBeNull()
      expect(readSessionEnvHint("sess-triage-1", "acct_user_b")).toBeNull()

      // Sign-out wipes both hints cleanly
      clearWorkspaceContextHint()
      expect(readWorkspaceContextHint("acct_user_a").activeEnvId).toBeNull()
      expect(readSessionEnvHint("sess-triage-1", "acct_user_a")).toBeNull()
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevStorage
      })
    }
  })

  it("encodes and folds per-session environmentId through cloud events into SessionSnapshot", () => {
    const encoded = encodeComposerContextToolArgs({
      environmentId: "env_tenant_triage"
    })
    expect(encoded).toBeDefined()
    const decoded = decodeComposerContextToolArgs(COMPOSER_CONTEXT_TOOL_NAME, encoded!)
    expect(decoded?.environmentId).toBe("env_tenant_triage")

    const snap = foldCloudEventsToSnapshot(
      "sess-reload-1",
      {
        title: "Tenant Triage audit",
        workspace: "/workspace/sess-reload-1",
        lastEventId: 1
      },
      [
        {
          eventId: 1,
          conversation: "sess-reload-1",
          turn: "trn_1",
          sequence: 1,
          kind: "user_message",
          text: "Inspect tenant-triage",
          toolId: "",
          toolName: COMPOSER_CONTEXT_TOOL_NAME,
          toolArgs: encoded!,
          diff: "",
          failed: false,
          approvalStatus: "",
          stopReason: "",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          costMsat: 0,
          sourceDevice: "web",
          workspace: "/workspace/sess-reload-1",
          usage: null,
          createdAtMs: 1000
        }
      ]
    )
    expect(snap.environmentId).toBe("env_tenant_triage")
  })

  it("injects Cloud Sandbox ephemeral-git push rules and catches unpushed sandbox commits in FaithCheck", () => {
    const cloudPrompt = buildHillclimbedCodingSystemPrompt({
      cwd: "/workspace/sess-1",
      cloudSandbox: true
    })
    expect(cloudPrompt).toContain("Cloud Sandbox Git Persistence")
    expect(cloudPrompt).toContain("EPHEMERAL Cloud Sandbox")
    expect(cloudPrompt).toContain("git push")

    const localPrompt = buildHillclimbedCodingSystemPrompt({
      cwd: "/Users/dev/project",
      cloudSandbox: false
    })
    expect(localPrompt).not.toContain("EPHEMERAL Cloud Sandbox")
    expect(localPrompt).toContain("Git safety: NEVER run `git commit` or `git push`")

    const committedNotPushed = {
      ...createEmptyFaithCheckReceipts(),
      hasEdited: true,
      ranTest: true,
      lastTestOk: true,
      gitCommitted: true,
      gitPushed: false
    }

    // Bug #2 repro: agent reports local commit hash f46b5b9 without pushing or warning -> FLAGGED!
    const caught = evaluateFaithCheckReply(
      "Saved the audit report and committed the changes as `f46b5b9`.",
      committedNotPushed,
      { cloudSandbox: true }
    )
    expect(caught).not.toBeNull()
    expect(caught).toContain("ephemeral Cloud Sandbox")
    expect(caught).toContain("git push")

    // If the agent explicitly warns it stayed local to the sandbox -> ALLOWED
    expect(
      replyExplicitlyNotesLocalOnlyCommit(
        "Committed `f46b5b9` locally to the ephemeral sandbox only (not pushed to GitHub)."
      )
    ).toBe(true)
    expect(
      evaluateFaithCheckReply(
        "Committed `f46b5b9` locally to the ephemeral sandbox only (not pushed to GitHub).",
        committedNotPushed,
        { cloudSandbox: true }
      )
    ).toBeNull()

    // If the agent actually pushed -> ALLOWED
    expect(
      evaluateFaithCheckReply(
        "Committed and pushed `f46b5b9` to `origin/main`.",
        { ...committedNotPushed, gitPushed: true },
        { cloudSandbox: true }
      )
    ).toBeNull()

    // Non-sandbox local run with local commit -> ALLOWED
    expect(
      evaluateFaithCheckReply(
        "Saved the audit report and committed the changes as `f46b5b9`.",
        committedNotPushed,
        { cloudSandbox: false }
      )
    ).toBeNull()
  })

  it("keeps homepage release stamps equal to apps/desktop/VERSION and the iOS build number", () => {
    const appsDir = resolve(import.meta.dirname, "../../..")
    const desktopVersion = readFileSync(resolve(appsDir, "desktop/VERSION"), "utf8")
      .trim()
      .replace(/^[vV]/, "")
    const iosBuild = /CURRENT_PROJECT_VERSION:\s*"?(\d+)"?/.exec(
      readFileSync(resolve(appsDir, "ios/project.yml"), "utf8")
    )?.[1]
    expect(HOME_RELEASE_VERSION).toBe(desktopVersion)
    expect(HOME_RELEASE_TAG).toBe(`v${desktopVersion}`)
    expect(HOME_IOS_TESTFLIGHT_BUILD).toBe(iosBuild)
  })
})
