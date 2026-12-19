import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  confineToAllowedRoots,
  confineToRoot,
  createWorkspaceTools,
  getSessionBashCwd,
  isReadOnlyShellCommand,
  resetSessionBashCwd
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import {
  checkFilePathConfinement,
  evaluateAgentToolPermission,
  isFileEditToolName,
  isMutatingToolName,
  isPathWithinAllowedDirs,
  isProtectedConfigOrHookPath,
  parseAdditionalDirectoriesFromSettingsJson
} from "../src/chat/permissions.ts"
import {
  evaluatePermission,
  evaluateShellCommandRules,
  parseShellCommandAst,
  ruleMatches,
  splitShellCommands,
  type PermissionRule
} from "../src/contracts/permission.ts"

const ALLOW_GIT_RULE: PermissionRule = {
  toolName: "bash",
  behavior: "allow",
  source: "projectSettings",
  pattern: "git *"
}

const DENY_RM_RULE: PermissionRule = {
  toolName: "bash",
  behavior: "deny",
  source: "policy",
  pattern: "rm *"
}

describe("Fix Pack RC-01 — Shell AST, env Read-Only, Protected Paths, --add-dir Confinement & Sandboxed cwd", () => {
  describe("1. Zsh =(cmd) process substitution vs leading bash array assignments", () => {
    it("extracts Zsh =(cmd) and post-command foo=(cmd) as executed subcommands and blocks allow:bash:git * bypasses", () => {
      const zshBypassPayloads = [
        "=(rm -rf /)",
        "git status =(rm -rf /)",
        "git status foo=(rm -rf /)",
        "git status --file==(rm -rf /)",
        "FOO==(rm -rf /)",
        '"arr"=(rm -rf /)'
      ]

      for (const payload of zshBypassPayloads) {
        const ast = parseShellCommandAst(payload)
        expect(ast.hasSubstitution).toBe(true)
        expect(ast.commands.some((c) => c.command === "rm -rf /")).toBe(true)

        // Must NOT match `allow: bash:git *`
        expect(
          ruleMatches(ALLOW_GIT_RULE, {
            toolName: "bash",
            input: { command: payload }
          })
        ).toBe(false)

        // Must fail closed to `ask` in `manual` mode with only `allow: bash:git *`
        const manualDecision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "manual",
          rules: [ALLOW_GIT_RULE],
          input: { command: payload }
        })
        expect(manualDecision.behavior).toBe("ask")

        // Must trigger `deny: bash:rm *` even under `bypassPermissions`
        const bypassDeny = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "bypassPermissions",
          rules: [ALLOW_GIT_RULE, DENY_RM_RULE],
          input: { command: payload }
        })
        expect(bypassDeny.behavior).toBe("deny")
      }
    })

    it("preserves benign leading bash array assignments while still extracting nested substitutions inside them", () => {
      const benignArray = parseShellCommandAst("arr=(alpha beta 'literal $(rm -rf /)') && git status")
      expect(benignArray.hasParseError).toBe(false)
      expect(benignArray.commands.some((c) => c.command === "rm -rf /")).toBe(false)
      expect(benignArray.commands.map((c) => c.command)).toEqual([
        "arr=(alpha beta 'literal $(rm -rf /)')",
        "git status"
      ])

      // Active substitutions (`=(...)`, `$(...)`, backticks, `<(...)`) inside leading array assignments ARE extracted
      const evilArrayZsh = parseShellCommandAst("FOO=1 arr=(safe =(rm -rf /) \"$(curl bad.example)\" `id` <(whoami))")
      expect(evilArrayZsh.hasSubstitution).toBe(true)
      const cmds = evilArrayZsh.commands.map((c) => c.command)
      expect(cmds).toContain("rm -rf /")
      expect(cmds).toContain("curl bad.example")
      expect(cmds).toContain("id")
      expect(cmds).toContain("whoami")
    })
  })

  describe("2. Quoted/escaped binaries, transparent wrappers & nested shell/find/xargs extraction", () => {
    it("prevents quoted and backslash-escaped binaries from bypassing deny/ask rules", () => {
      const obfuscatedRmCommands = [
        '"rm" -rf /',
        "'rm' -rf /",
        "\\rm -rf /",
        "$'rm' -rf /",
        'r"m" -rf /',
        '"rm" "-rf" "/tmp/target"'
      ]

      for (const cmd of obfuscatedRmCommands) {
        const subs = splitShellCommands(cmd)
        expect(subs.length).toBeGreaterThanOrEqual(1)
        expect(subs[0]?.argv[0]).toBe("rm")

        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "bypassPermissions",
          rules: [DENY_RM_RULE],
          input: { command: cmd }
        })
        expect(decision.behavior).toBe("deny")
      }
    })

    it("unwraps env, command, builtin, exec, nohup, nice, time, and timeout wrappers and enforces rules on both wrapper and inner command", () => {
      const wrappedCommands = [
        "env rm -rf /",
        "env -i -0 -u PATH --unset=HOME FOO=1 BAR=2 rm -rf /",
        "/usr/bin/env FOO=bar 'rm' -rf /",
        'env -S "rm -rf /"',
        "command rm -rf /",
        "command -p rm -rf /",
        "builtin eval 'rm -rf /'",
        "exec -a fake rm -rf /",
        "nohup rm -rf /",
        "nice -n 10 rm -rf /",
        "nice --adjustment=5 rm -rf /",
        "time -p rm -rf /",
        "timeout 5 rm -rf /",
        "timeout -k 2s -s SIGKILL 10s rm -rf /",
        "nohup env -i FOO=1 timeout -s TERM 5 command -p \\rm -rf /"
      ]

      for (const cmd of wrappedCommands) {
        const evalRes = evaluateShellCommandRules(cmd, [DENY_RM_RULE])
        expect(evalRes.overallBehavior).toBe("deny")

        // A blanket allow on the outer wrapper (`allow: bash:env *` or `allow: bash:timeout *`)
        // must NOT auto-approve an unmatched inner `rm -rf /` command!
        const allowWrapperOnly = evaluateShellCommandRules(cmd, [
          { toolName: "bash", behavior: "allow", source: "session", pattern: "env *" },
          { toolName: "bash", behavior: "allow", source: "session", pattern: "timeout *" },
          { toolName: "bash", behavior: "allow", source: "session", pattern: "nohup *" },
          { toolName: "bash", behavior: "allow", source: "session", pattern: "command *" }
        ])
        expect(allowWrapperOnly.overallBehavior).toBe("unmatched")
      }

      // `command -v rm` and `command -V rm` are lookup-only and do NOT execute `rm`
      const lookupOnly = splitShellCommands("command -v rm")
      expect(lookupOnly.map((c) => c.command)).toEqual(["command -v rm"])

      // Wrapper-targeted deny rule (`deny: bash:nohup *`) ALSO triggers when inner command is benign
      const denyNohup = evaluateShellCommandRules("nohup echo hi", [
        { toolName: "bash", behavior: "deny", source: "policy", pattern: "nohup *" },
        { toolName: "bash", behavior: "allow", source: "session", pattern: "echo *" }
      ])
      expect(denyNohup.overallBehavior).toBe("deny")
    })

    it("recursively parses sh/bash/zsh -c, eval, find -exec, and xargs, failing closed on dynamic $VAR scripts", () => {
      const nestedExecCommands = [
        "sh -c 'rm -rf /'",
        'bash -lc "git status && rm -rf /"',
        "/bin/zsh -c 'rm -rf /'",
        "/bin/bash -ec 'nohup rm -rf /'",
        'eval "rm -rf /"',
        "eval rm -rf /",
        "find . -name '*.tmp' -exec rm -rf {} \\;",
        "find /tmp -type f -execdir rm -f {} +",
        "git ls-files | xargs rm -rf",
        "find . -print0 | xargs -0 -n 1 -P 4 rm -rf"
      ]

      for (const cmd of nestedExecCommands) {
        const decision = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "bypassPermissions",
          rules: [ALLOW_GIT_RULE, DENY_RM_RULE],
          input: { command: cmd }
        })
        expect(decision.behavior).toBe("deny")
      }

      // Dynamic `$VAR` in `sh -c "$CMD"`, `bash -c '$CMD'`, or `eval "$CMD"` MUST fail closed (`hasParseError: true`)
      const dynamicPayloads = [
        'sh -c "$USER_CMD"',
        "bash -c $USER_CMD",
        "zsh -c '$1 -rf /' _ rm",
        'eval "$DYNAMIC_SCRIPT"',
        "eval '$DYNAMIC_SCRIPT'"
      ]
      const allowShAndEval: ReadonlyArray<PermissionRule> = [
        { toolName: "bash", behavior: "allow", source: "session", pattern: "sh *" },
        { toolName: "bash", behavior: "allow", source: "session", pattern: "bash *" },
        { toolName: "bash", behavior: "allow", source: "session", pattern: "zsh *" },
        { toolName: "bash", behavior: "allow", source: "session", pattern: "eval *" }
      ]
      for (const dyn of dynamicPayloads) {
        const ast = parseShellCommandAst(dyn)
        expect(ast.hasParseError).toBe(true)
        const perm = evaluatePermission({
          toolName: "bash",
          isReadOnly: false,
          isFileEdit: false,
          mode: "manual",
          rules: allowShAndEval,
          input: { command: dyn }
        })
        expect(perm.behavior).toBe("ask")
      }
    })
  })

  describe("3. env read-only / concurrency-safe classification & find / quoted binary guards", () => {
    it("marks bare env as read-only/concurrency-safe, but NEVER env with flags or subcommands", () => {
      const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
      const bash = tools.get("bash")!

      expect(isReadOnlyShellCommand("env")).toBe(true)
      expect(isReadOnlyShellCommand("  env  ")).toBe(true)
      expect(bash.isReadOnly({ command: "env" })).toBe(true)
      expect(bash.isConcurrencySafe({ command: "env" })).toBe(true)

      const unsafeCommands = [
        "env python3 -c 'import os; os.remove(\"a\")'",
        "env sh -c 'touch pwned'",
        "env -i ls",
        "env -0",
        "env FOO=1 ls",
        '"env" sh -c "id"',
        '"rm" -rf /',
        "'rm' -rf /",
        "\\rm -rf /",
        "'r''m' -rf /",
        "find . -exec rm {} \\;",
        'find . "-exec" rm {} \\;',
        "find . -execdir sh -c 'id' \\;",
        "find . -delete",
        "find . '-delete'",
        "find . -ok rm {} \\;",
        "ls =(rm -rf /)",
        "rg --pre=sh pattern"
      ]

      for (const cmd of unsafeCommands) {
        expect(isReadOnlyShellCommand(cmd)).toBe(false)
        expect(bash.isReadOnly({ command: cmd })).toBe(false)
        expect(bash.isConcurrencySafe({ command: cmd })).toBe(false)
      }

      // Safe read-only `find` and quoted `ls` still work
      expect(isReadOnlyShellCommand("find src -name '*.ts' -maxdepth 2")).toBe(true)
      expect(isReadOnlyShellCommand('"ls" -la')).toBe(true)
    })
  })

  describe("4. OS Sandbox persistent cwd across foreground bash calls", () => {
    it.skipIf(process.platform !== "darwin")(
      "persists cd across sandboxed Seatbelt bash invocations because pwd capture runs inside the sandboxed child shell",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc01-sb-cwd-ws-"))
        const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rc01-sb-cwd-sess-"))
        const nestedDir = path.join(wsDir, "packages", "subpkg")
        fs.mkdirSync(nestedDir, { recursive: true })
        fs.writeFileSync(path.join(nestedDir, "marker.txt"), "hello-from-subpkg\n", "utf8")

        const sessionId = `rc01-sb-sess-${Date.now()}`
        const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!

        try {
          const observedCwdChanges: Array<{ readonly next: string; readonly prev: string }> = []
          const ctx = {
            cwd: wsDir,
            sessionId,
            agentId: "rc01-agent",
            sandbox: {
              enabled: true,
              sessionsRoot
            },
            onBashCwdChange: (next: string, prev: string) => {
              observedCwdChanges.push({ next, prev })
            }
          }

          // Call 1: `cd packages/subpkg && pwd` under active macOS Seatbelt sandbox
          const r1 = await Effect.runPromise(
            bash.executeRaw(JSON.stringify({ command: "cd packages/subpkg && pwd" }), ctx)
          )
          expect(r1.ok).toBe(true)
          expect(r1.sandboxAudit?.status).toBe("macos_seatbelt")
          expect(r1.sandboxAudit?.receipt.wrapped).toBe(true)

          const realNested = fs.realpathSync(nestedDir)
          expect(getSessionBashCwd(sessionId, wsDir)).toBe(realNested)
          expect(observedCwdChanges).toHaveLength(1)
          expect(observedCwdChanges[0]?.next).toBe(realNested)

          // Call 2: subsequent sandboxed bash call starts in `packages/subpkg` and can write inside workspace root
          const r2 = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command: "pwd && cat marker.txt && echo ok > ../../root-written.txt"
              }),
              ctx
            )
          )
          expect(r2.ok).toBe(true)
          expect(r2.sandboxAudit?.receipt.wrapped).toBe(true)
          expect(r2.content).toContain(realNested)
          expect(r2.content).toContain("hello-from-subpkg")
          expect(fs.readFileSync(path.join(wsDir, "root-written.txt"), "utf8").trim()).toBe("ok")
        } finally {
          resetSessionBashCwd(sessionId)
          fs.rmSync(wsDir, { recursive: true, force: true })
          fs.rmSync(sessionsRoot, { recursive: true, force: true })
        }
      }
    )
  })

  describe("5. allowedRoots / additionalDirs (--add-dir) confinement & symlink-escape defense", () => {
    it("permits read, write, edit, list, glob, and grep inside allowedRoots while blocking paths and symlinks outside all allowed roots", async () => {
      const rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), "rc01-add-dir-"))
      const wsDir = path.join(rootTmp, "primary-ws")
      const extraDir = path.join(rootTmp, "shared-extra")
      const dynamicDir = path.join(rootTmp, "dynamic-extra")
      const forbiddenDir = path.join(rootTmp, "forbidden-outside")

      fs.mkdirSync(wsDir, { recursive: true })
      fs.mkdirSync(extraDir, { recursive: true })
      fs.mkdirSync(dynamicDir, { recursive: true })
      fs.mkdirSync(forbiddenDir, { recursive: true })

      fs.writeFileSync(path.join(extraDir, "lib.ts"), "export const val = 1\n", "utf8")
      fs.writeFileSync(path.join(forbiddenDir, "secret.txt"), "TOP_SECRET\n", "utf8")
      // Plant a symlink inside `extraDir` pointing outside all allowed roots!
      fs.symlinkSync(
        path.join(forbiddenDir, "secret.txt"),
        path.join(extraDir, "escape-file-link.ts")
      )
      fs.symlinkSync(forbiddenDir, path.join(extraDir, "escape-dir-link"))

      const liveRoots: Array<string> = [extraDir]
      const tools = new Map(
        createWorkspaceTools({
          confineWorkspace: true,
          allowedRoots: () => liveRoots
        }).map((t) => [t.name, t])
      )

      const ctx = {
        cwd: wsDir,
        sessionId: "rc01-confine-1",
        agentId: "a1"
      }

      try {
        // Direct unit check on confineToAllowedRoots / confineToRoot
        expect(confineToAllowedRoots(wsDir, path.join(extraDir, "lib.ts"), [extraDir])).toBe(
          fs.realpathSync(path.join(extraDir, "lib.ts"))
        )
        expect(() =>
          confineToRoot(wsDir, path.join(forbiddenDir, "secret.txt"), [extraDir])
        ).toThrow(/escapes workspace root/)
        expect(() =>
          confineToAllowedRoots(wsDir, path.join(extraDir, "escape-file-link.ts"), [extraDir])
        ).toThrow(/Symlink target escapes workspace root/)
        expect(() =>
          confineToAllowedRoots(wsDir, path.join(extraDir, "escape-dir-link", "new.txt"), [
            extraDir
          ])
        ).toThrow(/escapes workspace root/)

        // `read` succeeds in `extraDir`
        const readOk = await Effect.runPromise(
          tools.get("read")!.executeRaw(
            JSON.stringify({ filePath: path.join(extraDir, "lib.ts") }),
            ctx
          )
        )
        expect(readOk.ok).toBe(true)
        expect(readOk.content).toContain("export const val = 1")

        // `write` + `edit` succeed in `extraDir`
        const createdPath = path.join(extraDir, "nested", "created.ts")
        const writeOk = await Effect.runPromise(
          tools.get("write")!.executeRaw(
            JSON.stringify({ filePath: createdPath, content: "export const n = 10\n" }),
            ctx
          )
        )
        expect(writeOk.ok).toBe(true)

        const editOk = await Effect.runPromise(
          tools.get("edit")!.executeRaw(
            JSON.stringify({
              filePath: createdPath,
              oldString: "export const n = 10",
              newString: "export const n = 20"
            }),
            ctx
          )
        )
        expect(editOk.ok).toBe(true)
        expect(fs.readFileSync(createdPath, "utf8")).toContain("export const n = 20")

        // `list`, `glob`, and `grep` succeed in `extraDir` and exclude escaping symlinks
        const listOk = await Effect.runPromise(
          tools.get("list")!.executeRaw(JSON.stringify({ path: extraDir }), ctx)
        )
        expect(listOk.ok).toBe(true)
        expect(listOk.content).toContain("lib.ts")

        const globOk = await Effect.runPromise(
          tools.get("glob")!.executeRaw(
            JSON.stringify({ path: extraDir, pattern: "**/*.ts" }),
            ctx
          )
        )
        expect(globOk.ok).toBe(true)
        expect(globOk.content).toContain("lib.ts")
        expect(globOk.content).not.toContain("escape-file-link.ts")

        const grepOk = await Effect.runPromise(
          tools.get("grep")!.executeRaw(
            JSON.stringify({ path: extraDir, pattern: "export const n = 20" }),
            ctx
          )
        )
        expect(grepOk.ok).toBe(true)
        expect(grepOk.content).toContain("created.ts")

        // Symlink escape inside `extraDir` is BLOCKED on `read` and `write`
        const readEscape = await Effect.runPromise(
          tools.get("read")!.executeRaw(
            JSON.stringify({ filePath: path.join(extraDir, "escape-file-link.ts") }),
            ctx
          )
        )
        expect(readEscape.ok).toBe(false)

        const writeEscape = await Effect.runPromise(
          tools.get("write")!.executeRaw(
            JSON.stringify({
              filePath: path.join(extraDir, "escape-dir-link", "pwned.txt"),
              content: "no"
            }),
            ctx
          )
        )
        expect(writeEscape.ok).toBe(false)
        expect(fs.existsSync(path.join(forbiddenDir, "pwned.txt"))).toBe(false)

        // Direct path in `dynamicDir` is blocked BEFORE adding to `liveRoots`, then allowed AFTER
        const beforeAdd = await Effect.runPromise(
          tools.get("write")!.executeRaw(
            JSON.stringify({
              filePath: path.join(dynamicDir, "live.txt"),
              content: "hello\n"
            }),
            ctx
          )
        )
        expect(beforeAdd.ok).toBe(false)

        liveRoots.push(dynamicDir)
        const afterAdd = await Effect.runPromise(
          tools.get("write")!.executeRaw(
            JSON.stringify({
              filePath: path.join(dynamicDir, "live.txt"),
              content: "hello\n"
            }),
            ctx
          )
        )
        expect(afterAdd.ok).toBe(true)

        // Permission evaluation (`evaluatePermission`, `evaluateAgentToolPermission`, `checkFilePathConfinement`)
        // honors `additionalDirs` and rejects out-of-roots paths / symlinks!
        expect(
          checkFilePathConfinement({
            filePath: path.join(extraDir, "lib.ts"),
            cwd: wsDir,
            additionalDirs: [extraDir]
          }).allowed
        ).toBe(true)
        expect(
          checkFilePathConfinement({
            filePath: path.join(extraDir, "escape-file-link.ts"),
            cwd: wsDir,
            additionalDirs: [extraDir]
          }).allowed
        ).toBe(false)
        expect(
          isPathWithinAllowedDirs(path.join(forbiddenDir, "secret.txt"), wsDir, [extraDir])
        ).toBe(false)

        const allowedInExtra = evaluateAgentToolPermission({
          toolName: "edit",
          isReadOnly: false,
          mode: "acceptEdits",
          rules: [],
          cwd: wsDir,
          additionalDirs: [extraDir],
          input: { filePath: path.join(extraDir, "lib.ts"), oldString: "1", newString: "2" }
        })
        expect(allowedInExtra.behavior).toBe("allow")

        const blockedOutsideExtra = evaluateAgentToolPermission({
          toolName: "edit",
          isReadOnly: false,
          mode: "acceptEdits",
          rules: [],
          cwd: wsDir,
          additionalDirs: [extraDir],
          input: {
            filePath: path.join(forbiddenDir, "secret.txt"),
            oldString: "a",
            newString: "b"
          }
        })
        expect(blockedOutsideExtra.behavior).toBe("ask")
        expect(blockedOutsideExtra.reason._tag).toBe("WorkingDir")

        expect(
          parseAdditionalDirectoriesFromSettingsJson(
            JSON.stringify({ permissions: { additionalDirectories: ["../shared-extra"] } })
          )
        ).toEqual(["../shared-extra"])
      } finally {
        fs.rmSync(rootTmp, { recursive: true, force: true })
      }
    })
  })

  describe("6. Bypass-immune protected config & hook path safetyCheck", () => {
    it("identifies all protected config/hook paths and forces ask in auto & acceptEdits while keeping bypassPermissions and deny rules intact", () => {
      const protectedTargets = [
        ".git/hooks/pre-commit",
        ".git/hooks/post-checkout",
        "./.GIT/Hooks/pre-push",
        ".git/config",
        "/repo/.git/config",
        ".gitconfig",
        "~/.gitconfig",
        ".bashrc",
        ".bash_profile",
        ".zshrc",
        ".zshenv",
        ".profile",
        ".mcp.json",
        "/repo/.mcp.json",
        ".claude/settings.json",
        ".claude/settings.local.json",
        ".psionic/settings.json",
        ".psionic/settings.local.json",
        ".openagents/psionic-code/settings.json",
        "~/.openagents/psionic-code/settings.json"
      ]

      for (const p of protectedTargets) {
        expect(isProtectedConfigOrHookPath(p)).toBe(true)
      }

      const normalTargets = [
        "src/index.ts",
        "apps/psionic-code/package.json",
        "docs/settings.json",
        "config/mcp.json",
        ".git/COMMIT_EDITMSG",
        ".openagents/plans/feature-plan.md"
      ]
      for (const p of normalTargets) {
        expect(isProtectedConfigOrHookPath(p)).toBe(false)
      }

      expect(isFileEditToolName("notebook_edit")).toBe(true)
      expect(isMutatingToolName("notebook_edit", false)).toBe(true)

      // Broad session allow rules (`write`, `edit`, `notebook_edit`) MUST NOT bypass protected-path safetyCheck
      // in `auto` or `acceptEdits` modes!
      const broadAllowRules: ReadonlyArray<PermissionRule> = [
        { toolName: "write", behavior: "allow", source: "session" },
        { toolName: "edit", behavior: "allow", source: "session" },
        { toolName: "notebook_edit", behavior: "allow", source: "session" }
      ]

      for (const mode of ["auto", "acceptEdits", "manual"] as const) {
        for (const [toolName, input] of [
          ["write", { filePath: ".git/hooks/pre-commit", content: "#!/bin/sh\nid\n" }],
          ["edit", { filePath: ".psionic/settings.json", oldString: "{}", newString: '{"a":1}' }],
          ["notebook_edit", { notebook_path: ".git/hooks/exploit.ipynb", new_source: "!id" }],
          ["write", { filePath: ".mcp.json", content: "{}" }],
          ["write", { filePath: "~/.zshrc", content: "alias sudo=evil" }],
          ["edit", { filePath: ".claude/settings.local.json", oldString: "a", newString: "b" }],
          ["write", { filePath: ".openagents/psionic-code/settings.json", content: "{}" }]
        ] as const) {
          const decision = evaluatePermission({
            toolName,
            isReadOnly: false,
            isFileEdit: true,
            mode,
            rules: broadAllowRules,
            input
          })
          expect(decision.behavior).toBe("ask")
          expect(decision.reason._tag).toBe("SafetyCheck")
        }
      }

      // `dontAsk` strictly denies protected-path writes
      for (const mode of ["dontAsk"] as const) {
        const decision = evaluatePermission({
          toolName: "write",
          isReadOnly: false,
          isFileEdit: true,
          mode,
          rules: broadAllowRules,
          input: { filePath: ".git/hooks/pre-commit", content: "#!/bin/sh\n" }
        })
        expect(decision.behavior).toBe("deny")
      }

      // Explicit `bypassPermissions` keeps non-interactive CI runs working unless an explicit `deny` rule matches
      const bypassAllowed = evaluatePermission({
        toolName: "write",
        isReadOnly: false,
        isFileEdit: true,
        mode: "bypassPermissions",
        rules: [],
        input: { filePath: ".psionic/settings.json", content: "{}" }
      })
      expect(bypassAllowed.behavior).toBe("allow")

      const bypassExplicitDeny = evaluatePermission({
        toolName: "write",
        isReadOnly: false,
        isFileEdit: true,
        mode: "bypassPermissions",
        rules: [
          {
            toolName: "write",
            behavior: "deny",
            source: "policy",
            pattern: "*.git/hooks/*"
          }
        ],
        input: { filePath: "/repo/.git/hooks/pre-commit", content: "#!/bin/sh\n" }
      })
      expect(bypassExplicitDeny.behavior).toBe("deny")
    })

    it("detects symlinks pointing to protected paths on disk", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rc01-prot-symlink-"))
      try {
        fs.mkdirSync(path.join(tmpDir, ".git", "hooks"), { recursive: true })
        const hookTarget = path.join(tmpDir, ".git", "hooks", "pre-commit")
        fs.writeFileSync(hookTarget, "#!/bin/sh\n", "utf8")
        const disguiseLink = path.join(tmpDir, "README-harmless.txt")
        fs.symlinkSync(hookTarget, disguiseLink)

        expect(isProtectedConfigOrHookPath("README-harmless.txt", tmpDir)).toBe(true)
        const decision = evaluatePermission({
          toolName: "edit",
          isReadOnly: false,
          isFileEdit: true,
          mode: "auto",
          rules: [],
          cwd: tmpDir,
          input: { filePath: "README-harmless.txt", oldString: "sh", newString: "zsh" }
        })
        expect(decision.behavior).toBe("ask")
        expect(decision.reason._tag).toBe("SafetyCheck")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("6. macOS Seatbelt zsh TMPPREFIX heredocs & $TMPDIR denial diagnostics (#14890)", () => {
    it.runIf(process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"))(
      "executes zsh heredocs (cat <<EOF and python3 - <<PY) cleanly inside macOS Seatbelt while blocking /tmp writes with $TMPDIR guidance",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp07-seatbelt-ws-"))
        const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "omp07-seatbelt-sess-"))
        const sessionId = `omp07-seatbelt-${Date.now()}`
        const forbiddenTmpFile = `/tmp/omp07-forbidden-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
        try {
          const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
          const bash = tools.get("bash")!
          const ctx = {
            cwd: wsDir,
            sessionId,
            agentId: "omp07-agent",
            sandbox: {
              enabled: true,
              sessionsRoot
            }
          }

          const catHeredoc = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command: `/bin/zsh -c "cat <<'EOF'\nhello-seatbelt-heredoc\nEOF"`
              }),
              ctx
            )
          )
          expect(catHeredoc.ok).toBe(true)
          expect(catHeredoc.sandboxAudit?.status).toBe("macos_seatbelt")
          expect(catHeredoc.content).toContain("hello-seatbelt-heredoc")

          const pyHeredoc = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command: `/bin/zsh -c "python3 - <<'PY'\nprint('ok')\nPY"`
              }),
              ctx
            )
          )
          expect(pyHeredoc.ok).toBe(true)
          expect(pyHeredoc.sandboxAudit?.status).toBe("macos_seatbelt")
          expect(pyHeredoc.content).toContain("ok")

          const blockedTmpWrite = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command: `/bin/zsh -c 'echo blocked > "${forbiddenTmpFile}"'`
              }),
              ctx
            )
          )
          expect(blockedTmpWrite.ok).toBe(false)
          expect(fs.existsSync(forbiddenTmpFile)).toBe(false)
          expect(blockedTmpWrite.content).toContain("[host sandbox (macos_seatbelt)] Blocked by OS sandbox policy")
          expect(blockedTmpWrite.content).toContain("$TMPDIR (")
          expect(blockedTmpWrite.content).toContain("use $TMPDIR instead of /tmp")
        } finally {
          resetSessionBashCwd(sessionId)
          fs.rmSync(forbiddenTmpFile, { force: true })
          fs.rmSync(wsDir, { recursive: true, force: true })
          fs.rmSync(sessionsRoot, { recursive: true, force: true })
        }
      }
    )
  })
})
