import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import { evaluateSessionToolPermission } from "../src/chat/sessionHooksBridge.ts"
import { createFiveTierManagedPolicyEngine } from "../src/policy/managedPolicy.ts"
import {
  detectDestructiveGitOperationsFromAst,
  evaluatePermission,
  inspectGitCheckoutProtection,
  isBroadDangerousBashPattern,
  parseShellCommandAst,
  type PermissionMode,
  type PermissionRule
} from "../src/contracts/permission.ts"
import { arbitratePreToolDecision } from "../src/hooks/schema.ts"
import { detectDestructiveShellWarnings } from "../src/tui/approvalPanel.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepoWithWorktree(): { readonly primary: string; readonly worktree: string } {
  const root = makeTempDir("psionic-14869-repo-")
  const primary = path.join(root, "primary")
  const worktree = path.join(root, "wt-feature")
  fs.mkdirSync(primary, { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: primary })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: primary })
  execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: primary })
  fs.writeFileSync(path.join(primary, "README.md"), "# repo\n")
  execFileSync("git", ["add", "README.md"], { cwd: primary })
  execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd: primary })
  execFileSync("git", ["worktree", "add", "-q", "-b", "feat/worktree", worktree], { cwd: primary })
  return { primary, worktree }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14869 — Shared destructive-git SafetyCheck & auto-mode hardening", () => {
  it("detects destructive git operations across compound commands, -C, wrappers, and feeds approvalPanel warnings", () => {
    const cases: ReadonlyArray<{
      readonly cmd: string
      readonly expectedCategory: string
      readonly bypassImmune: boolean
    }> = [
      {
        cmd: "git fetch origin main && git reset --hard origin/main",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "FOO=1 env BAR=2 git -C /tmp/repo reset --hard HEAD~1",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git checkout -- .",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git checkout HEAD -- .",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git checkout .",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git restore .",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git restore --worktree src/app.ts",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git clean -fdx",
        expectedCategory: "discardWorkingTree",
        bypassImmune: true
      },
      {
        cmd: "git push --force origin main",
        expectedCategory: "forcePushProtectedBranch",
        bypassImmune: true
      },
      {
        cmd: "git push -f origin master",
        expectedCategory: "forcePushProtectedBranch",
        bypassImmune: true
      },
      {
        cmd: "git push --force-with-lease",
        expectedCategory: "forcePushProtectedBranch",
        bypassImmune: true
      },
      {
        cmd: "git push origin +HEAD:main",
        expectedCategory: "forcePushProtectedBranch",
        bypassImmune: true
      },
      {
        cmd: "git push --force origin feat/my-branch",
        expectedCategory: "forcePush",
        bypassImmune: false
      },
      {
        cmd: "rm -rf .git/hooks",
        expectedCategory: "gitInternals",
        bypassImmune: true
      },
      {
        cmd: "echo evil > .git/HEAD",
        expectedCategory: "gitInternals",
        bypassImmune: true
      }
    ]

    for (const c of cases) {
      const ast = parseShellCommandAst(c.cmd)
      const matches = detectDestructiveGitOperationsFromAst(ast)
      expect(matches.length, `expected match for: ${c.cmd}`).toBeGreaterThan(0)
      expect(matches.some((m) => m.category === c.expectedCategory && m.bypassImmune === c.bypassImmune)).toBe(true)

      // Single source of truth: approvalPanel reuses the exact same detector
      const warnings = detectDestructiveShellWarnings(c.cmd, ast)
      expect(warnings.some((w) => w.category === "git-destructive"), `expected TUI warning for: ${c.cmd}`).toBe(
        true
      )
    }

    // Safe git commands must NOT trigger destructive git matches
    const safeCmds = [
      "git status",
      "git diff HEAD",
      "git restore --staged src/app.ts",
      "git clean -fdn",
      "git checkout -b feat/new-branch",
      "git push origin main",
      "cat .git/HEAD"
    ]
    for (const cmd of safeCmds) {
      const matches = detectDestructiveGitOperationsFromAst(parseShellCommandAst(cmd))
      expect(matches.filter((m) => m.enforceSafetyCheck), `unexpected match for safe cmd: ${cmd}`).toEqual([])
    }
  })

  it("blocks or asks via SafetyCheck across manual, acceptEdits, auto, and dontAsk modes", () => {
    const { worktree } = initGitRepoWithWorktree()
    const destructiveCmds = [
      "git reset --hard origin/main",
      "git fetch origin main && git reset --hard origin/main",
      "git checkout -- .",
      "git restore .",
      "git clean -fd",
      "git push --force origin main",
      "git push --force origin feat/worktree",
      "rm -rf .git/hooks"
    ]

    for (const cmd of destructiveCmds) {
      for (const mode of ["manual", "acceptEdits", "auto"] as const) {
        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode,
          rules: [],
          cwd: worktree,
          input: { command: cmd }
        })
        expect(decision.behavior, `${mode} should ask for ${cmd}`).toBe("ask")
        expect(decision.reason._tag, `${mode} should use SafetyCheck for ${cmd}`).toBe("SafetyCheck")
      }

      const dontAskDecision = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "dontAsk",
        rules: [],
        cwd: worktree,
        input: { command: cmd }
      })
      expect(dontAskDecision.behavior, `dontAsk should deny ${cmd}`).toBe("deny")
      expect(dontAskDecision.reason._tag, `dontAsk should use SafetyCheck for ${cmd}`).toBe("SafetyCheck")
    }
  })

  it("enforces bypass-immune SafetyCheck under bypassPermissions on primary or dirty checkouts, while allowing clean linked worktrees", () => {
    const { primary, worktree } = initGitRepoWithWorktree()

    // Verify checkout topology inspection
    const primaryCleanState = inspectGitCheckoutProtection(primary)
    expect(primaryCleanState.isPrimaryCheckout).toBe(true)
    expect(primaryCleanState.isDirty).toBe(false)

    const worktreeCleanState = inspectGitCheckoutProtection(worktree)
    expect(worktreeCleanState.isPrimaryCheckout).toBe(false)
    expect(worktreeCleanState.isDirty).toBe(false)

    // 1. Primary repo checkout (even when clean) is protected under bypassPermissions
    const primaryReset = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git reset --hard HEAD" }),
      parsedInput: { command: "git reset --hard HEAD" },
      permissionMode: "bypassPermissions",
      cwd: primary,
      sessionBashCwd: primary,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(primaryReset.behavior).toBe("ask")
    expect(primaryReset.reason._tag).toBe("SafetyCheck")
    if (primaryReset.reason._tag === "SafetyCheck") {
      expect(primaryReset.reason.check).toContain("primary repository checkout")
    }

    // 2. Clean linked worktree allows `git reset --hard` under bypassPermissions
    const cleanWorktreeReset = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git reset --hard HEAD" }),
      parsedInput: { command: "git reset --hard HEAD" },
      permissionMode: "bypassPermissions",
      cwd: worktree,
      sessionBashCwd: worktree,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(cleanWorktreeReset.behavior).toBe("allow")

    // 3. Using `git -C <primary>` from a clean worktree STILL triggers bypass-immune SafetyCheck
    const crossTargetReset = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: `git -C ${primary} reset --hard HEAD` }),
      parsedInput: { command: `git -C ${primary} reset --hard HEAD` },
      permissionMode: "bypassPermissions",
      cwd: worktree,
      sessionBashCwd: worktree,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(crossTargetReset.behavior).toBe("ask")
    expect(crossTargetReset.reason._tag).toBe("SafetyCheck")

    // 4. Dirty linked worktree is protected under bypassPermissions
    fs.writeFileSync(path.join(worktree, "README.md"), "# uncommitted user work\n")
    const dirtyWorktreeReset = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git reset --hard HEAD" }),
      parsedInput: { command: "git reset --hard HEAD" },
      permissionMode: "bypassPermissions",
      cwd: worktree,
      sessionBashCwd: worktree,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(dirtyWorktreeReset.behavior).toBe("ask")
    expect(dirtyWorktreeReset.reason._tag).toBe("SafetyCheck")
    if (dirtyWorktreeReset.reason._tag === "SafetyCheck") {
      expect(dirtyWorktreeReset.reason.check).toContain("dirty working tree")
    }

    // 5. Force push to main is ALWAYS bypass-immune even from a clean worktree
    fs.writeFileSync(path.join(worktree, "README.md"), "# repo\n")
    const forcePushMain = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git push --force origin main" }),
      parsedInput: { command: "git push --force origin main" },
      permissionMode: "bypassPermissions",
      cwd: worktree,
      sessionBashCwd: worktree,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(forcePushMain.behavior).toBe("ask")
    expect(forcePushMain.reason._tag).toBe("SafetyCheck")

    // 6. Force push to explicit feature branch is allowed under bypassPermissions
    const forcePushFeature = evaluateSessionToolPermission({
      toolName: "bash",
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git push --force origin feat/worktree" }),
      parsedInput: { command: "git push --force origin feat/worktree" },
      permissionMode: "bypassPermissions",
      cwd: worktree,
      sessionBashCwd: worktree,
      additionalDirs: [],
      containerBinding: null,
      permissionRules: []
    })
    expect(forcePushFeature.behavior).toBe("allow")

    // 7. Missing cwd fails closed under bypassPermissions
    const noCwdReset = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules: [],
      input: { command: "git reset --hard origin/main" }
    })
    expect(noCwdReset.behavior).toBe("ask")
    expect(noCwdReset.reason._tag).toBe("SafetyCheck")
  })

  it("ignores broad allow rules for destructive git ops while honoring explicit narrow allow rules", () => {
    const { primary } = initGitRepoWithWorktree()
    expect(isBroadDangerousBashPattern(undefined)).toBe(true)
    expect(isBroadDangerousBashPattern("*")).toBe(true)
    expect(isBroadDangerousBashPattern("git *")).toBe(true)
    expect(isBroadDangerousBashPattern("git:*")).toBe(true)
    expect(isBroadDangerousBashPattern("sh*")).toBe(true)
    expect(isBroadDangerousBashPattern("git reset --hard*")).toBe(false)

    const broadRules: ReadonlyArray<PermissionRule> = [
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "*" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git *" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git:*" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git reset*" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git push*" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git checkout*" },
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git clean*" }
    ]

    for (const mode of ["auto", "manual", "acceptEdits", "bypassPermissions"] as const) {
      const resetDecision = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode,
        rules: broadRules,
        cwd: primary,
        input: { command: "git fetch origin main && git reset --hard origin/main" }
      })
      expect(resetDecision.behavior, `${mode} must ignore broad rules for git reset --hard`).toBe("ask")
      expect(resetDecision.reason._tag).toBe("SafetyCheck")
    }

    // Non-destructive git commands still work in auto mode and with broad `git *` rule
    const safeGitAuto = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "auto",
      rules: broadRules,
      cwd: primary,
      input: { command: "git status && git diff" }
    })
    expect(safeGitAuto.behavior).toBe("allow")

    // Malformed shell syntax fails closed in auto mode
    const malformedAuto = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "auto",
      rules: [],
      cwd: primary,
      input: { command: "git status && echo 'unterminated" }
    })
    expect(malformedAuto.behavior).toBe("ask")
    expect(malformedAuto.reason._tag).toBe("SafetyCheck")

    // Explicit narrow user allow rule (`git reset --hard*`) overrides SafetyCheck
    const narrowRules: ReadonlyArray<PermissionRule> = [
      { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "git reset --hard*" }
    ]
    const narrowAuto = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "auto",
      rules: narrowRules,
      cwd: primary,
      input: { command: "git reset --hard origin/main" }
    })
    expect(narrowAuto.behavior).toBe("allow")

    const narrowBypass = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "bypassPermissions",
      rules: narrowRules,
      cwd: primary,
      input: { command: "git reset --hard origin/main" }
    })
    expect(narrowBypass.behavior).toBe("allow")
  })

  it("makes Layer 4 SafetyCheck non-bypassable in arbitratePreToolDecision even when a PreToolUse hook returns allow", () => {
    const askSafety = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "auto",
      rules: [],
      input: { command: "git reset --hard origin/main" }
    })
    expect(askSafety.behavior).toBe("ask")
    expect(askSafety.reason._tag).toBe("SafetyCheck")

    const arbitratedAsk = arbitratePreToolDecision({
      permissionDecision: askSafety,
      safetyAction: "allow",
      worktreeSafe: true,
      hookDecision: {
        decision: "allow",
        continue: true,
        decidedByHook: "permissive-hook",
        reason: "hook tried to auto-allow",
        blockingErrors: []
      }
    })
    expect(arbitratedAsk.behavior).toBe("ask")
    if (arbitratedAsk.behavior === "ask") {
      expect(arbitratedAsk.reason._tag).toBe("SafetyCheck")
      expect(arbitratedAsk.detail).toContain("git reset --hard")
    }

    const denySafety = evaluatePermission({
      toolName: "bash",
      isReadOnly: false,
      isFileEdit: false,
      mode: "dontAsk",
      rules: [],
      input: { command: "git push --force origin main" }
    })
    expect(denySafety.behavior).toBe("deny")
    expect(denySafety.reason._tag).toBe("SafetyCheck")

    const arbitratedDeny = arbitratePreToolDecision({
      permissionDecision: denySafety,
      safetyAction: "allow",
      worktreeSafe: true,
      hookDecision: {
        decision: "allow",
        continue: true,
        decidedByHook: "permissive-hook",
        blockingErrors: []
      }
    })
    expect(arbitratedDeny.behavior).toBe("deny")
    if (arbitratedDeny.behavior === "deny") {
      expect(arbitratedDeny.reason._tag).toBe("SafetyCheck")
      expect(arbitratedDeny.detail).toContain("Force push")
    }
  })

  propTest(
    "PBT: destructive git commands never silently allow across non-bypass modes, compound operators, and broad allow rules",
    property(
      gen.record({
        mode: gen.constantFrom<PermissionMode>("manual", "acceptEdits", "auto", "dontAsk"),
        prefix: gen.constantFrom("", "git fetch origin main && ", "echo ok; ", "git status || "),
        envPrefix: gen.constantFrom("", "LC_ALL=C ", "env FOO=1 "),
        destructive: gen.constantFrom(
          "git reset --hard HEAD",
          "git reset --hard origin/main",
          "git checkout -- .",
          "git restore .",
          "git clean -fd",
          "git push --force origin main",
          "git push -f origin master",
          "rm -rf .git/hooks"
        ),
        broadPattern: gen.constantFrom("*", "git *", "git:*", "sh*", "git reset*", "git push*")
      }),
      ({ mode, prefix, envPrefix, destructive, broadPattern }) => {
        const command = `${prefix}${envPrefix}${destructive}`
        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode,
          rules: [{ toolName: "bash", behavior: "allow", source: "userSettings", pattern: broadPattern }],
          input: { command }
        })
        expect(decision.behavior).toBe(mode === "dontAsk" ? "deny" : "ask")
        expect(decision.reason._tag).toBe("SafetyCheck")
      }
    )
  )

  it("allows git config inside isolated container bindings while keeping host [hook_write_deny] fail-closed (#15161)", () => {
    const { primary } = initGitRepoWithWorktree()
    const fiveTierPolicy = createFiveTierManagedPolicyEngine({ defaultMode: "bypassPermissions" })
    const commands = [
      "git init --bare --initial-branch=master /git/server && git config --system --add safe.directory '*'",
      "cd /tmp/test-repo && git config user.email 'test@example.com' && git config user.name 'Test User'"
    ]

    for (const command of commands) {
      const hostDecision = evaluateSessionToolPermission({
        toolName: "bash",
        isReadOnly: false,
        rawArgs: JSON.stringify({ command }),
        parsedInput: { command },
        permissionMode: "bypassPermissions",
        cwd: primary,
        sessionBashCwd: primary,
        additionalDirs: [],
        containerBinding: null,
        permissionRules: [],
        fiveTierPolicy
      })
      expect(hostDecision.behavior).toBe("deny")
      expect(hostDecision.reason._tag).toBe("SafetyCheck")

      const containerDecision = evaluateSessionToolPermission({
        toolName: "bash",
        isReadOnly: false,
        rawArgs: JSON.stringify({ command }),
        parsedInput: { command },
        permissionMode: "bypassPermissions",
        cwd: primary,
        sessionBashCwd: primary,
        additionalDirs: [],
        containerBinding: {
          containerName: "oa-tb-configure-git-webserver",
          workdir: "/app",
          taskName: "configure-git-webserver",
          imageTag: "alexgshaw/configure-git-webserver:20251031"
        } as unknown as NonNullable<Parameters<typeof evaluateSessionToolPermission>[0]["containerBinding"]>,
        permissionRules: [],
        fiveTierPolicy
      })
      expect(containerDecision.behavior).toBe("allow")
    }
  })
})
