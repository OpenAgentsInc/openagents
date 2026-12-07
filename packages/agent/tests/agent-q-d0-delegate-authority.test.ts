// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave D0 #authority delegate gate & classification tests)
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_DELEGATION_RECEIPT_SCHEMA,
  AGENT_Q_DELEGATION_SCHEMA_ID,
  classifyToolCapabilityAndReversibility,
  computeQApproachSignature,
  evaluateQAuthorityDelegateGate,
  evaluateQAuthorityReversibilityLandmarkGate,
  extractExternalDelegateCallSpec,
  type QSovereignDelegationReceiptV1
} from "../src/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")

describe("Wave D0 (#14403) — #authority Delegate Gate, Symbolic Classification Fix & Wire Contract", () => {
  it("classifies delegate_agent, delegate_antigravity, delegate_claude, and external_agents dynamic calls as capability=send with taintSource=null", () => {
    const cases = [
      {
        tool: "delegate_agent",
        input: { target: "antigravity", mode: "worktree_patch", prompt: "Fix parser" },
        expectedTier: 2,
        expectedReadOnly: false
      },
      {
        tool: "delegate_agent",
        input: { target: "claude", mode: "read_only", prompt: "Audit types" },
        expectedTier: 1,
        expectedReadOnly: true
      },
      {
        tool: "delegate_agent",
        input: { target: "claude", mode: "in_place", prompt: "Hotfix" },
        expectedTier: 3,
        expectedReadOnly: false
      },
      {
        tool: "call_dynamic_tool",
        input: {
          namespace: "external_agents",
          toolName: "delegate_antigravity",
          arguments: { prompt: "Implement ACP pool" }
        },
        expectedTier: 2,
        expectedReadOnly: false
      },
      {
        tool: "call_dynamic_tool",
        input: {
          namespace: "external_agents",
          toolName: "delegate_claude",
          arguments: { worktree: false, prompt: "Direct edit" }
        },
        expectedTier: 3,
        expectedReadOnly: false
      }
    ] as const

    for (const c of cases) {
      const cls = classifyToolCapabilityAndReversibility(c.tool, c.input)
      expect(cls.capability).toBe("send")
      expect(cls.reversibilityTier).toBe(c.expectedTier)
      expect(cls.isReadOnlyProbe).toBe(c.expectedReadOnly)
      expect(cls.isProductionSourceMutation).toBe(false)
      // CRITICAL: delegating to external coding agents MUST NOT falsely taint clean sessions!
      expect(cls.taintSource).toBeNull()
    }

    // Meanwhile untrusted 3rd-party MCP servers and websearch DO still taint sessions
    expect(classifyToolCapabilityAndReversibility("websearch", { query: "foo" }).taintSource).toBe(
      "websearch"
    )
    expect(
      classifyToolCapabilityAndReversibility("call_dynamic_tool", {
        namespace: "github_third_party",
        toolName: "read_issue"
      }).taintSource
    ).toBe("mcp:github_third_party")

    // Built-in q-context read-only MCP does NOT taint sessions
    expect(
      classifyToolCapabilityAndReversibility("call_dynamic_tool", {
        namespace: "q-context",
        toolName: "GetQSymbolicLedger"
      }).taintSource
    ).toBeNull()
  })

  it("allows worktree_patch delegation while subgoals are unlocked, narrows tainted sessions to ASK, and narrows in_place to ASK", () => {
    // 1. Clean session + worktree_patch + unlockedSubgoals=3 -> ADMITTED!
    const cleanWorktree = evaluateQAuthorityDelegateGate({
      delegateConnected: true,
      mode: "worktree_patch",
      configuredDecision: "allow",
      tainted: false,
      secretScrubbed: true,
      insideWorkspace: true
    })
    expect(cleanWorktree).toEqual({
      decision: "allow",
      reason: "delegate_policy_admitted"
    })

    // Also passes landmark gate even when unlockedSubgoals > 0 because reversibilityTier is 2 (not 4)
    const landmarkCheck = evaluateQAuthorityReversibilityLandmarkGate({
      reversibilityTier: 2,
      hasReversiblePass: false,
      unlockedSubgoals: 3,
      regressedSubgoals: 0,
      configuredDecision: "allow",
      capability: "send",
      tainted: false,
      insideWorkspace: true
    })
    expect(landmarkCheck.decision).toBe("allow")

    // 2. Tainted session + worktree_patch -> narrows 'Always Allow' to 'ask' via QA_CAP_SEND!
    const taintedWorktree = evaluateQAuthorityDelegateGate({
      delegateConnected: true,
      mode: "worktree_patch",
      configuredDecision: "allow",
      tainted: true,
      secretScrubbed: true,
      insideWorkspace: true
    })
    expect(taintedWorktree).toEqual({
      decision: "ask",
      reason: "tainted_session_narrowed_always_allow_to_ask"
    })

    // 3. Clean session + in_place -> narrows 'allow' to 'ask'
    const cleanInPlace = evaluateQAuthorityDelegateGate({
      delegateConnected: true,
      mode: "in_place",
      configuredDecision: "allow",
      tainted: false,
      secretScrubbed: true,
      insideWorkspace: true
    })
    expect(cleanInPlace).toEqual({
      decision: "ask",
      reason: "in_place_delegate_requires_explicit_approval"
    })

    // 4. Fail-closed checks: disconnected, unscrubbed, outside workspace, invalid mode
    expect(
      evaluateQAuthorityDelegateGate({
        delegateConnected: false,
        mode: "worktree_patch",
        configuredDecision: "allow",
        tainted: false,
        secretScrubbed: true,
        insideWorkspace: true
      }).decision
    ).toBe("deny")
    expect(
      evaluateQAuthorityDelegateGate({
        delegateConnected: true,
        mode: "worktree_patch",
        configuredDecision: "allow",
        tainted: false,
        secretScrubbed: false,
        insideWorkspace: true
      }).decision
    ).toBe("deny")
    expect(
      evaluateQAuthorityDelegateGate({
        delegateConnected: true,
        mode: "worktree_patch",
        configuredDecision: "allow",
        tainted: false,
        secretScrubbed: true,
        insideWorkspace: false
      }).decision
    ).toBe("deny")
    expect(
      evaluateQAuthorityDelegateGate({
        delegateConnected: true,
        mode: 99,
        configuredDecision: "allow",
        tainted: false,
        secretScrubbed: true,
        insideWorkspace: true
      }).decision
    ).toBe("deny")
  })

  it("validates openagents.agent-q.delegation.v1 wire schema and deterministic approach signatures", () => {
    expect(AGENT_Q_DELEGATION_SCHEMA_ID).toBe("openagents.agent-q.delegation.v1")
    expect(AGENT_Q_DELEGATION_RECEIPT_SCHEMA).toBe("openagents.agent-q.delegation.v1")

    const schemaPath = path.join(REPO_ROOT, "protocols/proto/coder/agent-q-delegation-v1.json")
    const parsed = JSON.parse(fs.readFileSync(schemaPath, "utf8")) as {
      id: string
      required: ReadonlyArray<string>
      golden: QSovereignDelegationReceiptV1
    }
    expect(parsed.id).toBe("openagents.agent-q.delegation.v1")
    for (const reqKey of parsed.required) {
      expect(parsed.golden).toHaveProperty(reqKey)
    }
    expect(parsed.golden.schema).toBe("openagents.agent-q.delegation.v1")
    expect(parsed.golden.handle).toBe("sub-01")
    expect(parsed.golden.patchLandingStatus).toBe("applied_cleanly")

    expect(
      extractExternalDelegateCallSpec("delegate_agent", {
        target: "agy",
        mode: "plan",
        prompt: "Inspect AST"
      })
    ).toEqual({
      target: "antigravity",
      mode: "read_only",
      isStatusOnly: false
    })

    expect(
      computeQApproachSignature("delegate_agent", {
        target: "antigravity",
        mode: "worktree_patch",
        prompt: "Fix   whitespace   bug"
      })
    ).toBe("delegate:antigravity:worktree_patch:Fix whitespace bug")
  })
})
