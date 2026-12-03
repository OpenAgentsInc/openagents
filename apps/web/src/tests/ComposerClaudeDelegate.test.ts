// Firm reason: 6 (Approved apps/web TypeScript Effect v4 unit tests for direct /claude and @claude composer delegation, #14284 & #14285).
import { describe, expect, it } from "vitest"
import {
  buildMentionPopoverItems,
  detectComposerTrigger,
  parseComposerDelegateCommand,
  type ComposerExternalDelegate
} from "@openagentsinc/shared/composer.ts"
import {
  parseBareSubagentSnapshot,
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus
} from "../client/bare/schemas.ts"

const CLAUDE_DELEGATE: ComposerExternalDelegate = {
  id: "claude",
  label: "@claude",
  mention: "@claude",
  slashCommand: "claude",
  detail: "Delegate task to local Claude Code (Agent SDK)"
}

describe("Composer /claude and @claude autocomplete triggers (#14285)", () => {
  it("surfaces /claude, /delegate, and @claude ONLY when externalDelegates are enabled", () => {
    const slashTrigger = detectComposerTrigger("/cla")
    expect(slashTrigger?.kind).toBe("slash-command")

    const disabledSlash = buildMentionPopoverItems({
      trigger: slashTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(disabledSlash.some((item) => item.kind === "slash" && item.command === "claude")).toBe(false)

    const enabledSlash = buildMentionPopoverItems({
      trigger: slashTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: [],
      externalDelegates: [CLAUDE_DELEGATE]
    })
    expect(enabledSlash.some((item) => item.kind === "slash" && item.command === "claude")).toBe(true)

    const mentionTrigger = detectComposerTrigger("@cl")
    expect(mentionTrigger?.kind).toBe("mention")

    const disabledMention = buildMentionPopoverItems({
      trigger: mentionTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(disabledMention.some((item) => item.kind === "delegate")).toBe(false)

    const enabledMention = buildMentionPopoverItems({
      trigger: mentionTrigger!,
      files: [],
      prs: [],
      threads: [],
      models: [],
      externalDelegates: [CLAUDE_DELEGATE]
    })
    expect(enabledMention[0]).toMatchObject({
      kind: "delegate",
      delegateId: "claude",
      mention: "@claude"
    })
  })

  it("parses direct /claude, /delegate claude, leading @claude with flags, and mid-prompt @claude mentions", () => {
    expect(
      parseComposerDelegateCommand("/claude --worktree --model claude-sonnet-4-6 --plan Audit auth.ts")
    ).toEqual({
      kind: "direct",
      delegateId: "claude",
      task: "Audit auth.ts",
      description: "Audit auth.ts",
      worktree: true,
      model: "claude-sonnet-4-6",
      permissionMode: "plan"
    })

    expect(
      parseComposerDelegateCommand("/delegate claude --worktree=fix-login Fix OAuth redirect")
    ).toEqual({
      kind: "direct",
      delegateId: "claude",
      task: "Fix OAuth redirect",
      description: "Fix OAuth redirect",
      worktree: "fix-login"
    })

    expect(parseComposerDelegateCommand("@claude --no-worktree Add unit tests")).toEqual({
      kind: "direct",
      delegateId: "claude",
      task: "Add unit tests",
      description: "Add unit tests",
      worktree: false
    })

    expect(parseComposerDelegateCommand("/claude")).toEqual({
      kind: "direct_missing_task",
      delegateId: "claude"
    })

    expect(parseComposerDelegateCommand("@claude   ")).toEqual({
      kind: "direct_missing_task",
      delegateId: "claude"
    })

    expect(
      parseComposerDelegateCommand("Review auth.ts and have @claude write migration tests.")
    ).toEqual({
      kind: "inline_mention",
      delegateId: "claude",
      prompt: "Review auth.ts and have @claude write migration tests."
    })

    expect(parseComposerDelegateCommand("Hello world")).toBeNull()
  })

  it("parses Claude delegate status, prefs, and subagent runtime/cost/turns metadata (#14284)", () => {
    const status = parseClaudeDelegateStatus({
      enabled: true,
      configured: true,
      ready: true,
      binaryPath: "/Users/test/.local/bin/claude",
      detectedVersion: "2.1.332",
      minMcpInitializeVersionMet: true,
      authMode: "local_cli",
      hasApiKey: false,
      hasLocalCliAuth: true,
      activeRuns: 1,
      error: null,
      checkedAtMs: 123456
    })
    expect(status?.ready).toBe(true)
    expect(status?.detectedVersion).toBe("2.1.332")

    const prefs = parseClaudeDelegatePrefs({
      claudeDelegateEnabled: true,
      claudeDelegateBinaryPath: "/opt/claude",
      claudeDelegateAuthMode: "api_key",
      claudeDelegateModel: "claude-sonnet-4-6",
      claudeDelegatePermissionMode: "acceptEdits",
      claudeDelegateMaxBudgetUsd: 7.5,
      claudeDelegateWorktreeByDefault: true
    })
    expect(prefs?.authMode).toBe("api_key")
    expect(prefs?.permissionMode).toBe("acceptEdits")
    expect(prefs?.maxBudgetUsd).toBe(7.5)

    const snap = parseBareSubagentSnapshot({
      id: "ext_claude_123",
      parentSessionId: "ses_1",
      agent: "claude",
      title: "Fix bug",
      description: "Fix bug",
      prompt: "Fix bug",
      directory: "/tmp/wt",
      status: "completed",
      startedAtMs: 1000,
      endedAtMs: 2500,
      toolCount: 3,
      currentAction: "",
      waitingPermission: false,
      reply: "Done",
      errorText: "",
      runtime: "claude-sdk",
      costUsd: 0.042,
      turns: 2,
      worktreePath: "/tmp/wt"
    })
    expect(snap?.runtime).toBe("claude-sdk")
    expect(snap?.costUsd).toBe(0.042)
    expect(snap?.turns).toBe(2)
    expect(snap?.worktreePath).toBe("/tmp/wt")
  })
})
