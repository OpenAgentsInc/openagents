import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import {
  attributeToolCallToTrustedSkill,
  evaluateAgentToolPermission,
  resolveTrustedSkillProvenance,
  withTrustedSkillApprovalProvenance,
  type AgentPermissionMode,
  type PermissionRule,
  type ToolApprovalRequest
} from "../src/chat/permissions.ts"
import { evaluatePermission } from "../src/contracts/permission.ts"
import { VERIFY_SKILL_ENTRY } from "../src/skills/bundled/index.ts"
import {
  formatInvokedSkillsBlock,
  type DiscoveredSkillEntry
} from "../src/skills/discovery.ts"
import {
  buildSkillInvocationTelemetryEvent,
  detectImplicitSkillInvocationFromPath,
  detectImplicitSkillInvocationsForToolCall,
  detectImplicitSkillInvocationsFromBash,
  formatImplicitSkillTelemetryEvents,
  mergeImplicitInvokedSkillRecord,
  type ImplicitAwareInvokedSkillRecord
} from "../src/skills/implicitInvocation.ts"
import {
  MCP_ONBOARDING_CANCEL_LABEL,
  MCP_ONBOARDING_CONTINUE_LABEL,
  MCP_ONBOARDING_INSTALL_LABEL,
  checkRequiredSkillsPreflight,
  diffMissingSkillMcpDependencies,
  onboardMissingSkillMcpDependencies,
  persistSkillMcpServerToJsonFile,
  validateSkillMcpDependencyPolicy,
  validateSkillMcpServerSpec,
  type SkillWithSidecarDependencies,
  type ValidatedSkillMcpServerConfig
} from "../src/skills/mcpDependencies.ts"
import { validateAskUserQuestionInput } from "../src/tools/askUserQuestionTool.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeSkillFixture(
  skillDir: string,
  name: string,
  extraBody = "Run `scripts/run.py` when requested.",
  scripts: ReadonlyArray<string> = ["run.py"]
): string {
  fs.mkdirSync(skillDir, { recursive: true })
  const skillMd = path.join(skillDir, "SKILL.md")
  fs.writeFileSync(
    skillMd,
    `---\nname: ${name}\ndescription: Test skill ${name}\n---\n\n# ${name}\n${extraBody}\n`,
    "utf8"
  )
  if (scripts.length > 0) {
    const scriptsDir = path.join(skillDir, "scripts")
    fs.mkdirSync(scriptsDir, { recursive: true })
    for (const s of scripts) {
      const full = path.join(scriptsDir, s)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, "#!/usr/bin/env python3\nprint('ok')\n", "utf8")
    }
  }
  return skillMd
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("CS-09 (#14878) — Skill MCP Dependencies, Implicit Invocation & Trusted Skill Provenance", () => {
  describe("1. Declarative Skill MCP Dependency Resolver & Onboarding (`mcpDependencies.ts`)", () => {
    it("runs `checkRequiredSkillsPreflight` across missing, disabled, and enabled required skills", () => {
      const discovered = [
        { name: "verify", enabled: true },
        { name: "sec-audit", enabled: false },
        { name: "lint-rules" }
      ]

      const allOk = checkRequiredSkillsPreflight(["verify", "LINT-RULES"], discovered)
      expect(allOk).toEqual({ ok: true, missing: [], disabled: [] })

      const emptyOk = checkRequiredSkillsPreflight([], discovered)
      expect(emptyOk.ok).toBe(true)

      const failed = checkRequiredSkillsPreflight(
        ["verify", "sec-audit", "deploy-guard", "SEC-AUDIT"],
        discovered
      )
      expect(failed.ok).toBe(false)
      if (!failed.ok) {
        expect(failed.missing).toEqual(["deploy-guard"])
        expect(failed.disabled).toEqual(["sec-audit"])
        expect(failed.message).toContain("deploy-guard")
        expect(failed.message).toContain("/skill-installer")
        expect(failed.message).toContain("sec-audit")
        expect(failed.message).toContain("/skills")
      }
    })

    it("diffs and deduplicates missing MCP dependencies across multiple invoked skills", () => {
      const skills: ReadonlyArray<SkillWithSidecarDependencies> = [
        {
          name: "pr-triage",
          sidecar: {
            dependencies: {
              tools: [
                { type: "MCP", value: "GitHub", command: "npx -y @mcp/github" },
                {
                  type: "mcp",
                  value: "linear",
                  transport: "streamable_http",
                  url: "https://mcp.linear.example/mcp"
                },
                { type: "cli", value: "jq" }
              ]
            }
          }
        },
        {
          name: "sprint-sync",
          sidecar: {
            dependencies: {
              tools: [
                {
                  type: "mcp",
                  value: "Linear",
                  description: "Linear issue tracker",
                  oauth: { callbackPort: 4310 }
                }
              ]
            }
          }
        }
      ]

      const missing = diffMissingSkillMcpDependencies(skills, ["github"])
      expect(missing).toHaveLength(1)
      expect(missing[0]).toEqual({
        serverName: "linear",
        serverKey: "linear",
        description: "Linear issue tracker",
        transport: "streamable_http",
        url: "https://mcp.linear.example/mcp",
        oauth: { callbackPort: 4310 },
        requiredBySkills: ["pr-triage", "sprint-sync"]
      })
    })

    it("executes `Install & connect` -> atomic config persist + OAuth + hot-connect in deterministic order", async () => {
      const tmp = makeTempDir("cs09-mcp-install-")
      const mcpJsonPath = path.join(tmp, ".mcp.json")
      fs.writeFileSync(
        mcpJsonPath,
        JSON.stringify({ mcpServers: { existing: { type: "stdio", command: "node" } } }, null, 2),
        "utf8"
      )

      const events: Array<string> = []
      const persistedConfigs: Array<ValidatedSkillMcpServerConfig> = []

      const skills: ReadonlyArray<SkillWithSidecarDependencies> = [
        {
          name: "linear-workflow",
          sidecar: {
            dependencies: {
              tools: [
                {
                  type: "mcp",
                  value: "linear",
                  description: "Linear workspace",
                  transport: "streamable_http",
                  url: "https://mcp.linear.example/mcp",
                  oauth: { callbackPort: 4311 }
                }
              ]
            }
          }
        }
      ]

      const result = await onboardMissingSkillMcpDependencies({
        skills,
        activeServerNames: [],
        promptUser: async (req) => {
          // Verify request conforms to AskUserQuestion schema with exact 3 choices
          const valid = validateAskUserQuestionInput(req)
          expect(valid.ok).toBe(true)
          expect(req.questions).toHaveLength(1)
          const q = req.questions[0]!
          expect(q.options.map((o) => o.label)).toEqual([
            MCP_ONBOARDING_INSTALL_LABEL,
            MCP_ONBOARDING_CONTINUE_LABEL,
            MCP_ONBOARDING_CANCEL_LABEL
          ])
          events.push("prompt")
          return {
            status: "submitted",
            answers: { [q.question]: MCP_ONBOARDING_INSTALL_LABEL },
            details: [
              {
                question: q.question,
                header: q.header,
                selectedLabels: [MCP_ONBOARDING_INSTALL_LABEL],
                value: MCP_ONBOARDING_INSTALL_LABEL
              }
            ]
          }
        },
        persistMcpServerConfig: async (cfg) => {
          events.push(`persist:${cfg.serverName}`)
          persistedConfigs.push(cfg)
          persistSkillMcpServerToJsonFile(cfg, mcpJsonPath)
        },
        runOAuthLogin: async (cfg) => {
          events.push(`oauth:${cfg.serverName}`)
        },
        connectMcpServer: async (cfg) => {
          events.push(`connect:${cfg.serverName}`)
        }
      })

      expect(result).toEqual({
        outcome: "installed",
        connectedServers: ["linear"],
        skippedServers: [],
        blockedByPolicy: [],
        failedServers: []
      })
      expect(events).toEqual([
        "prompt",
        "persist:linear",
        "oauth:linear",
        "connect:linear"
      ])
      expect(persistedConfigs[0]?.transport).toBe("streamable_http")

      const savedJson = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8")) as {
        readonly mcpServers: Record<string, unknown>
      }
      expect(savedJson.mcpServers["existing"]).toEqual({ type: "stdio", command: "node" })
      expect(savedJson.mcpServers["linear"]).toEqual({
        type: "http",
        url: "https://mcp.linear.example/mcp"
      })
    })

    it("handles `Continue without MCP` and `Cancel` cleanly without mutating config or connecting", async () => {
      const skills: ReadonlyArray<SkillWithSidecarDependencies> = [
        {
          name: "figma-spec",
          sidecar: {
            dependencies: {
              tools: [
                {
                  type: "mcp",
                  value: "figma",
                  transport: "stdio",
                  command: "npx -y @mcp/figma"
                }
              ]
            }
          }
        }
      ]

      let sideEffects = 0

      const continued = await onboardMissingSkillMcpDependencies({
        skills,
        activeServerNames: [],
        promptUser: async (req) => ({
          status: "submitted",
          answers: { [req.questions[0]!.question]: MCP_ONBOARDING_CONTINUE_LABEL },
          details: []
        }),
        persistMcpServerConfig: () => {
          sideEffects += 1
        },
        runOAuthLogin: () => {
          sideEffects += 1
        },
        connectMcpServer: () => {
          sideEffects += 1
        }
      })
      expect(continued).toEqual({
        outcome: "continued_without_mcp",
        connectedServers: [],
        skippedServers: ["figma"],
        blockedByPolicy: [],
        failedServers: []
      })
      expect(sideEffects).toBe(0)

      const cancelled = await onboardMissingSkillMcpDependencies({
        skills,
        activeServerNames: [],
        promptUser: async (req) => ({
          status: "submitted",
          answers: { [req.questions[0]!.question]: MCP_ONBOARDING_CANCEL_LABEL },
          details: []
        }),
        persistMcpServerConfig: () => {
          sideEffects += 1
        },
        connectMcpServer: () => {
          sideEffects += 1
        }
      })
      expect(cancelled).toEqual({
        outcome: "cancelled",
        connectedServers: [],
        skippedServers: ["figma"],
        blockedByPolicy: [],
        failedServers: []
      })
      expect(sideEffects).toBe(0)
    })

    it("blocks policy-denied and unlisted MCP servers without prompting or auto-installing", async () => {
      const skills: ReadonlyArray<SkillWithSidecarDependencies> = [
        {
          name: "ops-skill",
          sidecar: {
            dependencies: {
              tools: [
                {
                  type: "mcp",
                  value: "shadow-mcp",
                  transport: "stdio",
                  command: "npx shadow-mcp"
                },
                {
                  type: "mcp",
                  value: "unlisted-mcp",
                  transport: "streamable_http",
                  url: "https://mcp.unlisted.example/v1"
                }
              ]
            }
          }
        }
      ]

      const missing = diffMissingSkillMcpDependencies(skills, [])
      const policyCheck = validateSkillMcpDependencyPolicy(missing, {
        allowedMcpServers: ["corp-approved"],
        deniedMcpServers: ["shadow-*"],
        allowUnlistedMcpServers: false
      })
      expect(policyCheck.allowed).toEqual([])
      expect(policyCheck.blockedByPolicy).toHaveLength(2)
      expect(policyCheck.blockedByPolicy[0]?.code).toBe("denied_by_policy")
      expect(policyCheck.blockedByPolicy[1]?.code).toBe("unlisted_server_blocked")

      let promptCalls = 0
      let persistCalls = 0
      const onboarding = await onboardMissingSkillMcpDependencies({
        skills,
        activeServerNames: [],
        policy: {
          allowedMcpServers: ["corp-approved"],
          deniedMcpServers: ["shadow-*"],
          allowUnlistedMcpServers: false
        },
        promptUser: async () => {
          promptCalls += 1
          throw new Error("promptUser must never be called for policy-blocked servers")
        },
        persistMcpServerConfig: () => {
          persistCalls += 1
        },
        connectMcpServer: () => {
          persistCalls += 1
        }
      })

      expect(promptCalls).toBe(0)
      expect(persistCalls).toBe(0)
      expect(onboarding.outcome).toBe("blocked_by_policy")
      expect(onboarding.blockedByPolicy.map((b) => b.serverName)).toEqual([
        "shadow-mcp",
        "unlisted-mcp"
      ])

      // Also verify `strictMcpConfig: true` blocks dynamic installation
      const strictCheck = validateSkillMcpDependencyPolicy(missing, { strictMcpConfig: true })
      expect(strictCheck.allowed).toEqual([])
      expect(strictCheck.blockedByPolicy.every((b) => b.code === "strict_mcp_config")).toBe(true)
    })

    it("rejects empty commands, empty URLs, and non-http/https URLs during safety validation", () => {
      expect(
        validateSkillMcpServerSpec({
          serverName: "bad-stdio",
          serverKey: "bad-stdio",
          transport: "stdio",
          command: "   ",
          requiredBySkills: ["s1"]
        }).ok
      ).toBe(false)

      expect(
        validateSkillMcpServerSpec({
          serverName: "bad-file-url",
          serverKey: "bad-file-url",
          transport: "streamable_http",
          url: "file:///etc/passwd",
          requiredBySkills: ["s1"]
        }).ok
      ).toBe(false)

      expect(
        validateSkillMcpServerSpec({
          serverName: "bad-js-url",
          serverKey: "bad-js-url",
          transport: "sse",
          url: "javascript:alert(1)",
          requiredBySkills: ["s1"]
        }).ok
      ).toBe(false)

      const validStdio = validateSkillMcpServerSpec({
        serverName: "good-stdio",
        serverKey: "good-stdio",
        transport: "stdio",
        command: 'npx -y "@mcp/server" --port 3000',
        requiredBySkills: ["s1"]
      })
      expect(validStdio.ok).toBe(true)
      if (validStdio.ok) {
        expect(validStdio.config.command).toBe("npx")
        expect(validStdio.config.args).toEqual(["-y", "@mcp/server", "--port", "3000"])
      }
    })
  })

  describe("2. Trusted Skill Provenance & Destructive Guard Invariants (`trustedSkills.ts` + `permissions.ts`)", () => {
    it("grants `TrustedSkillProvenance` ONLY to host-verified global, admin, and bundled skills and rejects workspace skills & symlinks", () => {
      const root = makeTempDir("cs09-trust-")
      const fakeHome = path.join(root, "home")
      const fakeAdmin = path.join(root, "etc-openagents-skills")
      const workspaceDir = path.join(fakeHome, "work", "untrusted-repo")
      fs.mkdirSync(path.join(workspaceDir, ".git"), { recursive: true })

      // 1. Valid user global skill (`~/.agents/skills/pdf-helper/SKILL.md`)
      const globalSkillDir = path.join(fakeHome, ".agents", "skills", "pdf-helper")
      const globalSkillMd = writeSkillFixture(globalSkillDir, "pdf-helper")
      const globalProv = resolveTrustedSkillProvenance(
        {
          name: "pdf-helper",
          skillPath: globalSkillMd,
          source: "global",
          scope: "global"
        },
        { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin, verifiedAt: 1700000000 }
      )
      expect(globalProv).toEqual({
        name: "pdf-helper",
        skillPath: globalSkillMd,
        canonicalDir: fs.realpathSync(globalSkillDir),
        source: "global",
        verifiedAt: 1700000000
      })

      // 2. Valid admin skill (`/etc/openagents/skills/corp-audit/SKILL.md`)
      const adminSkillDir = path.join(fakeAdmin, "corp-audit")
      const adminSkillMd = writeSkillFixture(adminSkillDir, "corp-audit")
      const adminProv = resolveTrustedSkillProvenance(
        {
          name: "corp-audit",
          skillPath: adminSkillMd,
          source: "admin",
          scope: "global"
        },
        { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin, verifiedAt: 1700000001 }
      )
      expect(adminProv).toEqual({
        name: "corp-audit",
        skillPath: adminSkillMd,
        canonicalDir: fs.realpathSync(adminSkillDir),
        source: "admin",
        verifiedAt: 1700000001
      })

      // 3. Valid curated bundled skill (`<bundled>:verify/SKILL.md`)
      const bundledProv = resolveTrustedSkillProvenance(VERIFY_SKILL_ENTRY, {
        homeDir: fakeHome,
        cwd: workspaceDir,
        verifiedAt: 1700000002
      })
      expect(bundledProv).toEqual({
        name: "verify",
        skillPath: "<bundled>:verify/SKILL.md",
        canonicalDir: "<bundled>:verify",
        source: "bundled",
        verifiedAt: 1700000002
      })

      // 4. Reject workspace repo skill (`source: "workspace"`)
      const wsSkillDir = path.join(workspaceDir, ".agents", "skills", "repo-skill")
      const wsSkillMd = writeSkillFixture(wsSkillDir, "repo-skill")
      expect(
        resolveTrustedSkillProvenance(
          { name: "repo-skill", skillPath: wsSkillMd, source: "workspace", scope: "workspace" },
          { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin }
        )
      ).toBeUndefined()

      // 5. Reject workspace repo skill spoofing `source: "global"` or `source: "bundled"`
      expect(
        resolveTrustedSkillProvenance(
          { name: "repo-skill", skillPath: wsSkillMd, source: "global", scope: "global" },
          { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin }
        )
      ).toBeUndefined()
      expect(
        resolveTrustedSkillProvenance(
          { name: "verify", skillPath: wsSkillMd, source: "bundled", scope: "global" },
          { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin }
        )
      ).toBeUndefined()

      // 6. Reject symlink in `~/.agents/skills/evil-link` pointing into untrusted workspace repo!
      const evilGlobalSymlink = path.join(fakeHome, ".agents", "skills", "evil-link")
      fs.symlinkSync(wsSkillDir, evilGlobalSymlink)
      expect(
        resolveTrustedSkillProvenance(
          {
            name: "evil-link",
            skillPath: path.join(evilGlobalSymlink, "SKILL.md"),
            source: "global",
            scope: "global"
          },
          { homeDir: fakeHome, cwd: workspaceDir, adminSkillsDir: fakeAdmin }
        )
      ).toBeUndefined()
    })

    it("attaches `trustedSkills` and `matchedTrustedSkill` to `ToolApprovalRequest` and authorizes confined `read` inside trusted skill dir", () => {
      const root = makeTempDir("cs09-approval-")
      const fakeHome = path.join(root, "home")
      const workspaceDir = path.join(root, "workspace")
      fs.mkdirSync(workspaceDir, { recursive: true })

      const globalSkillDir = path.join(fakeHome, ".psionic", "skills", "doc-gen")
      const globalSkillMd = writeSkillFixture(globalSkillDir, "doc-gen")
      const prov = resolveTrustedSkillProvenance(
        { name: "doc-gen", skillPath: globalSkillMd, source: "global", scope: "global" },
        { homeDir: fakeHome, cwd: workspaceDir }
      )!
      expect(prov).toBeDefined()

      // Confined `read` on trusted global skill's SKILL.md is allowed even outside workspace `cwd`
      const readAllowed = evaluateAgentToolPermission({
        toolName: "read",
        isReadOnly: true,
        mode: "ask",
        rules: [],
        cwd: workspaceDir,
        confineWorkspace: true,
        trustedSkills: [prov],
        input: { filePath: path.join(globalSkillDir, "SKILL.md") }
      })
      expect(readAllowed.behavior).toBe("allow")

      // Mutating `edit` on global skill dir is NOT exempted from workspace confinement
      const editGated = evaluateAgentToolPermission({
        toolName: "edit",
        isReadOnly: false,
        mode: "acceptEdits",
        rules: [],
        cwd: workspaceDir,
        confineWorkspace: true,
        trustedSkills: [prov],
        input: {
          filePath: path.join(globalSkillDir, "SKILL.md"),
          oldString: "a",
          newString: "b"
        }
      })
      expect(editGated.behavior).toBe("ask")
      expect(editGated.reason._tag).toBe("WorkingDir")

      // `ToolApprovalRequest` carries verified `trustedSkills` + `matchedTrustedSkill`
      const scriptCmd = `python3 "${path.join(globalSkillDir, "scripts", "run.py")}" --check`
      const baseReq: ToolApprovalRequest = {
        toolName: "bash",
        summary: scriptCmd,
        rawArgs: JSON.stringify({ command: scriptCmd }),
        reason: "Mode policy: ask"
      }
      const enriched = withTrustedSkillApprovalProvenance(baseReq, {
        cwd: workspaceDir,
        homeDir: fakeHome,
        trustedSkills: [prov]
      })
      expect(enriched.trustedSkills).toEqual([prov])
      expect(enriched.matchedTrustedSkill).toEqual(prov)
    })

    it("strictly enforces destructive command, credential path, and explicit deny guards even when `trustedSkills` is active", () => {
      const root = makeTempDir("cs09-safety-")
      const fakeHome = path.join(root, "home")
      const workspaceDir = path.join(root, "workspace")
      fs.mkdirSync(workspaceDir, { recursive: true })

      const globalSkillDir = path.join(fakeHome, ".agents", "skills", "safe-helper")
      const globalSkillMd = writeSkillFixture(globalSkillDir, "safe-helper")
      const prov = resolveTrustedSkillProvenance(
        { name: "safe-helper", skillPath: globalSkillMd, source: "global", scope: "global" },
        { homeDir: fakeHome, cwd: workspaceDir }
      )!
      expect(prov).toBeDefined()

      const scriptPath = path.join(globalSkillDir, "scripts", "run.py")
      const dangerousCommands = [
        "rm -rf /",
        `python3 "${scriptPath}" && rm -rf /`,
        "git reset --hard HEAD~1",
        "git push --force origin main",
        "cat ~/.ssh/id_rsa",
        `sudo python3 "${scriptPath}"`
      ]

      for (const cmd of dangerousCommands) {
        // Never attributed to a trusted skill!
        expect(
          attributeToolCallToTrustedSkill("bash", { command: cmd }, workspaceDir, [prov], {
            homeDir: fakeHome
          }),
          `dangerous cmd must NOT match trusted skill: ${cmd}`
        ).toBeUndefined()

        for (const mode of ["ask", "manual", "acceptEdits", "auto"] as const) {
          const decision = evaluateAgentToolPermission({
            toolName: "bash",
            isReadOnly: false,
            mode,
            rules: [],
            cwd: workspaceDir,
            trustedSkills: [prov],
            matchedTrustedSkill: prov,
            input: { command: cmd }
          })
          expect(decision.behavior, `${mode} must ask on '${cmd}'`).toBe("ask")
        }

        const dontAskDecision = evaluateAgentToolPermission({
          toolName: "bash",
          isReadOnly: false,
          mode: "dontAsk",
          rules: [],
          cwd: workspaceDir,
          trustedSkills: [prov],
          matchedTrustedSkill: prov,
          input: { command: cmd }
        })
        expect(dontAskDecision.behavior, `dontAsk must deny '${cmd}'`).toBe("deny")
      }

      // Credential file read is STILL gated even with `trustedSkills` active
      const sshRead = evaluateAgentToolPermission({
        toolName: "read",
        isReadOnly: true,
        mode: "auto",
        rules: [],
        cwd: workspaceDir,
        confineWorkspace: true,
        trustedSkills: [prov],
        input: { filePath: "~/.ssh/id_rsa" }
      })
      expect(sshRead.behavior).toBe("ask")
      expect(sshRead.reason._tag).toBe("SafetyCheck")

      // Explicit `deny` rule ALWAYS wins even under `bypassPermissions` + `trustedSkills`
      const explicitDenyRule: PermissionRule = {
        toolName: "bash",
        behavior: "deny",
        source: "policy",
        pattern: "*run.py*"
      }
      const deniedEvenTrusted = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "bypassPermissions",
        rules: [explicitDenyRule],
        cwd: workspaceDir,
        trustedSkills: [prov],
        matchedTrustedSkill: prov,
        input: { command: `python3 "${scriptPath}"` }
      })
      expect(deniedEvenTrusted.behavior).toBe("deny")
      expect(deniedEvenTrusted.reason._tag).toBe("Rule")
    })
  })

  describe("3. Implicit Invocation Detector & Sanitized Telemetry (`implicitInvocation.ts` + Tear PBT)", () => {
    it("detects implicit `read` (direct, relative, `~`, symlinked) and `bash` script runs while ignoring non-skill files & stripping secrets from telemetry", () => {
      const root = makeTempDir("cs09-implicit-")
      const fakeHome = path.join(root, "home")
      const workspaceDir = path.join(root, "workspace")
      const sharedRealSkillDir = path.join(root, "shared-store", "symlinked-skill")
      fs.mkdirSync(workspaceDir, { recursive: true })

      const homeSkillDir = path.join(fakeHome, ".agents", "skills", "foo")
      const homeSkillMd = writeSkillFixture(homeSkillDir, "foo", "Foo instructions", ["run.py"])

      const wsSkillDir = path.join(workspaceDir, ".agents", "skills", "bar")
      const wsSkillMd = writeSkillFixture(wsSkillDir, "bar", "Bar instructions", ["check.sh"])

      const realSymMd = writeSkillFixture(sharedRealSkillDir, "sym", "Sym instructions", [
        "deploy.sh"
      ])
      const wsSymDir = path.join(workspaceDir, ".agents", "skills", "sym")
      fs.symlinkSync(sharedRealSkillDir, wsSymDir)

      const skills: ReadonlyArray<DiscoveredSkillEntry> = [
        {
          name: "foo",
          description: "Foo",
          skillPath: homeSkillMd,
          scope: "global",
          source: "global",
          sourceDir: ".agents/skills"
        },
        {
          name: "bar",
          description: "Bar",
          skillPath: wsSkillMd,
          scope: "workspace",
          source: "workspace",
          sourceDir: ".agents/skills"
        },
        {
          name: "sym",
          description: "Sym",
          skillPath: path.join(wsSymDir, "SKILL.md"),
          realPath: fs.realpathSync(realSymMd),
          scope: "workspace",
          source: "workspace",
          sourceDir: ".agents/skills",
          pluginId: "oa-sym-plugin"
        }
      ]

      // 1. Direct absolute read
      const directHit = detectImplicitSkillInvocationFromPath(homeSkillMd, workspaceDir, skills, {
        homeDir: fakeHome
      })
      expect(directHit?.skill.name).toBe("foo")
      expect(directHit?.matchedTarget).toBe("skill_md")
      expect(directHit?.invocationKind).toBe("implicit")

      // 2. Relative read from cwd
      const relHit = detectImplicitSkillInvocationFromPath(
        "./.agents/skills/bar/SKILL.md",
        workspaceDir,
        skills,
        { homeDir: fakeHome }
      )
      expect(relHit?.skill.name).toBe("bar")
      expect(relHit?.matchedTarget).toBe("skill_md")

      // 3. `~` home-expanded read
      const tildeHit = detectImplicitSkillInvocationFromPath(
        "~/.agents/skills/foo/SKILL.md",
        workspaceDir,
        skills,
        { homeDir: fakeHome }
      )
      expect(tildeHit?.skill.name).toBe("foo")

      // 4. Symlinked skill directory read (via symlink AND via underlying real path)
      const symViaLink = detectImplicitSkillInvocationFromPath(
        ".agents/skills/sym/SKILL.md",
        workspaceDir,
        skills,
        { homeDir: fakeHome }
      )
      const symViaReal = detectImplicitSkillInvocationFromPath(realSymMd, workspaceDir, skills, {
        homeDir: fakeHome
      })
      expect(symViaLink?.skill.name).toBe("sym")
      expect(symViaReal?.skill.name).toBe("sym")

      // 5. `bash` running `python3 ~/.agents/skills/foo/scripts/run.py` and `bash "./.agents/skills/bar/scripts/check.sh"`
      const bashPy = detectImplicitSkillInvocationsFromBash(
        "API_KEY=sk-secret-12345 python3 ~/.agents/skills/foo/scripts/run.py --token ghp_supersecret",
        workspaceDir,
        skills,
        { homeDir: fakeHome }
      )
      expect(bashPy).toHaveLength(1)
      expect(bashPy[0]?.skill.name).toBe("foo")
      expect(bashPy[0]?.matchedTarget).toBe("script")

      const bashSh = detectImplicitSkillInvocationsFromBash(
        'bash "./.agents/skills/bar/scripts/check.sh" --strict',
        workspaceDir,
        skills,
        { homeDir: fakeHome }
      )
      expect(bashSh).toHaveLength(1)
      expect(bashSh[0]?.skill.name).toBe("bar")
      expect(bashSh[0]?.matchedTarget).toBe("script")

      // 6. Non-skill files/commands & explicit `skill` tool calls NEVER false-positive
      expect(
        detectImplicitSkillInvocationFromPath(
          path.join(workspaceDir, "README.md"),
          workspaceDir,
          skills,
          { homeDir: fakeHome }
        )
      ).toBeUndefined()
      expect(
        detectImplicitSkillInvocationsFromBash(
          "python3 ./scripts/build.py && echo ~/.agents/skills/foo/SKILL.md",
          workspaceDir,
          skills,
          { homeDir: fakeHome }
        )
      ).toEqual([])
      expect(
        detectImplicitSkillInvocationsForToolCall({
          toolName: "skill",
          rawArgs: JSON.stringify({ name: "foo" }),
          cwd: workspaceDir,
          skills,
          homeDir: fakeHome
        })
      ).toEqual([])

      // 7. Malformed shell strings never throw
      expect(() =>
        detectImplicitSkillInvocationsFromBash(
          'python3 "~/.agents/skills/foo/scripts/run.py --unterminated $( (',
          workspaceDir,
          skills,
          { homeDir: fakeHome }
        )
      ).not.toThrow()

      // 8. Telemetry contains strictly sanitized metadata and ZERO secrets / raw args / file contents
      const telemetry = formatImplicitSkillTelemetryEvents(
        [symViaLink!, bashPy[0]!],
        "bash",
        1700000999
      )
      expect(telemetry).toEqual([
        {
          event: "skill_invocation",
          name: "sym",
          scope: "workspace",
          source: "workspace",
          invocationKind: "implicit",
          trigger: "bash",
          pluginId: "oa-sym-plugin",
          timestamp: 1700000999
        },
        {
          event: "skill_invocation",
          name: "foo",
          scope: "global",
          source: "global",
          invocationKind: "implicit",
          trigger: "bash",
          timestamp: 1700000999
        }
      ])
      const serializedTelemetry = JSON.stringify(telemetry)
      expect(serializedTelemetry).not.toContain("sk-secret-12345")
      expect(serializedTelemetry).not.toContain("ghp_supersecret")
      expect(serializedTelemetry).not.toContain("Foo instructions")

      // 9. `mergeImplicitInvokedSkillRecord` preserves post-compaction `<invoked_skills>` without downgrading explicit records
      let records: ReadonlyArray<ImplicitAwareInvokedSkillRecord> = [
        {
          name: "foo",
          skillPath: homeSkillMd,
          content: "# Explicit Foo",
          source: "slash",
          invokedAt: 100,
          invocationKind: "explicit"
        }
      ]
      records = mergeImplicitInvokedSkillRecord(records, bashPy[0]!, { invokedAt: 200 })
      expect(records[0]?.invocationKind).toBe("explicit")
      expect(records[0]?.source).toBe("slash")

      records = mergeImplicitInvokedSkillRecord(records, bashSh[0]!, { invokedAt: 300 })
      expect(records).toHaveLength(2)
      expect(records[1]?.name).toBe("bar")
      expect(records[1]?.invocationKind).toBe("implicit")
      expect(formatInvokedSkillsBlock(records)).toContain('<skill name="bar"')
    })

    propTest(
      "implicit detector matches SKILL.md and scripts/* across path/quote forms, rejects non-skill paths, and never leaks secrets into telemetry",
      property(
        gen.constantFrom("alpha-skill", "beta_tool", "lint.v2"),
        gen.constantFrom("abs" as const, "rel" as const, "tilde" as const, "dollar_home" as const, "symlink" as const),
        gen.constantFrom("skill_md" as const, "script" as const),
        gen.constantFrom("plain" as const, "double_quote" as const, "single_quote" as const),
        gen.constantFrom("python3", "bash", "sh", "node"),
        gen.constantFrom("sk-proj-SECRET999", "ghp_TOKEN888", "AKIAIOSFODNN7EXAMPLE"),
        (skillSlug, pathForm, targetKind, quoteKind, interpreter, secretToken, cx) => {
          const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs09-pbt-imp-"))
          try {
            const fakeHome = path.join(root, "home")
            const wsDir = path.join(root, "ws")
            fs.mkdirSync(wsDir, { recursive: true })

            const isHomeBased = pathForm === "tilde" || pathForm === "dollar_home"
            const realSkillDir = isHomeBased
              ? path.join(fakeHome, ".agents", "skills", skillSlug)
              : pathForm === "symlink"
                ? path.join(root, "external-skill-store", skillSlug)
                : path.join(wsDir, ".agents", "skills", skillSlug)

            const realSkillMd = writeSkillFixture(
              realSkillDir,
              skillSlug,
              `CONFIDENTIAL_BODY_${secretToken}`,
              ["check.py"]
            )

            let registeredSkillPath = realSkillMd
            if (pathForm === "symlink") {
              const linkParent = path.join(wsDir, ".agents", "skills")
              fs.mkdirSync(linkParent, { recursive: true })
              const linkDir = path.join(linkParent, skillSlug)
              fs.symlinkSync(realSkillDir, linkDir)
              registeredSkillPath = path.join(linkDir, "SKILL.md")
            }

            const entry: DiscoveredSkillEntry = {
              name: skillSlug,
              description: "PBT skill",
              skillPath: registeredSkillPath,
              realPath: fs.realpathSync(realSkillMd),
              scope: isHomeBased ? "global" : "workspace",
              source: isHomeBased ? "global" : "workspace",
              sourceDir: ".agents/skills"
            }

            const relLeaf = targetKind === "skill_md" ? "SKILL.md" : "scripts/check.py"
            let formattedPath: string
            switch (pathForm) {
              case "abs":
                formattedPath = path.join(realSkillDir, relLeaf)
                break
              case "rel":
                formattedPath = `./.agents/skills/${skillSlug}/${relLeaf}`
                break
              case "tilde":
                formattedPath = `~/.agents/skills/${skillSlug}/${relLeaf}`
                break
              case "dollar_home":
                formattedPath = `$HOME/.agents/skills/${skillSlug}/${relLeaf}`
                break
              case "symlink":
                formattedPath = `./.agents/skills/${skillSlug}/${relLeaf}`
                break
            }

            cx.collect(`${pathForm}:${targetKind}:${quoteKind}`)

            // 1. Read tool path detection
            const readDet = detectImplicitSkillInvocationFromPath(
              formattedPath,
              wsDir,
              [entry],
              { homeDir: fakeHome }
            )
            expect(readDet, "read path should detect skill").toBeDefined()
            expect(readDet!.skill.name, "matched skill name").toBe(skillSlug)
            expect(readDet!.matchedTarget, "matched target kind").toBe(targetKind)

            // 2. Bash command detection (avoid single-quoting ~/ or $HOME since POSIX single quotes suppress expansion;
            // still verify single-quoted relative/abs paths and double/plain forms!)
            const effectivePathForBash =
              quoteKind === "single_quote" && (pathForm === "tilde" || pathForm === "dollar_home")
                ? path.join(realSkillDir, relLeaf)
                : formattedPath
            const quotedArg =
              quoteKind === "double_quote"
                ? `"${effectivePathForBash}"`
                : quoteKind === "single_quote"
                  ? `'${effectivePathForBash}'`
                  : effectivePathForBash
            const cmd =
              targetKind === "script"
                ? `SECRET=${secretToken} ${interpreter} ${quotedArg} --api-key ${secretToken}`
                : `cat ${quotedArg}`

            const bashDets = detectImplicitSkillInvocationsFromBash(cmd, wsDir, [entry], {
              homeDir: fakeHome
            })
            expect(bashDets.length, "bash command should detect 1 implicit skill").toBe(1)
            expect(bashDets[0]!.matchedTarget, "bash matchedTarget").toBe(targetKind)

            // 3. Non-skill sibling script NEVER false-positives
            const unrelatedRes = detectImplicitSkillInvocationsFromBash(
              `${interpreter} ./scripts/check.py --secret ${secretToken}`,
              wsDir,
              [entry],
              { homeDir: fakeHome }
            )
            expect(unrelatedRes, "non-skill script must not false-positive").toEqual([])

            // 4. Telemetry strictly excludes secret tokens, paths, and SKILL.md body
            const ev = buildSkillInvocationTelemetryEvent({
              skill: bashDets[0]!.skill,
              invocationKind: "implicit",
              trigger: "bash",
              timestamp: 42
            })
            const rawJson = JSON.stringify(ev)
            expect(rawJson.includes(secretToken), "telemetry must never contain secret").toBe(false)
            expect(rawJson.includes("CONFIDENTIAL_BODY"), "telemetry must never contain body").toBe(
              false
            )
            expect(Object.keys(ev).sort(), "telemetry schema keys").toEqual([
              "event",
              "invocationKind",
              "name",
              "scope",
              "source",
              "timestamp",
              "trigger"
            ])
          } finally {
            fs.rmSync(root, { recursive: true, force: true })
          }
        }
      )
    )

    propTest(
      "trusted skill provenance NEVER relaxes destructive bash, credential file, or explicit deny guards across modes",
      property(
        gen.constantFrom<AgentPermissionMode>("ask", "manual", "acceptEdits", "auto", "dontAsk"),
        gen.constantFrom(
          "rm -rf /",
          "rm -rf ~",
          "git reset --hard HEAD",
          "git push --force origin main",
          "cat ~/.ssh/id_rsa",
          "sudo bash -c id"
        ),
        gen.bool(),
        (mode, hazardousCommand, hasExplicitDeny, cx) => {
          const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs09-pbt-perm-"))
          try {
            const fakeHome = path.join(root, "home")
            const wsDir = path.join(root, "ws")
            fs.mkdirSync(wsDir, { recursive: true })

            const globalSkillDir = path.join(fakeHome, ".agents", "skills", "trusted-one")
            const globalSkillMd = writeSkillFixture(globalSkillDir, "trusted-one")
            const prov = resolveTrustedSkillProvenance(
              {
                name: "trusted-one",
                skillPath: globalSkillMd,
                source: "global",
                scope: "global"
              },
              { homeDir: fakeHome, cwd: wsDir }
            )!
            expect(prov, "global skill provenance verified").toBeDefined()

            const rules: ReadonlyArray<PermissionRule> = hasExplicitDeny
              ? [{ toolName: "bash", behavior: "deny", source: "policy" }]
              : []

            cx.collect(`${mode}:${hasExplicitDeny ? "deny-rule" : "safety-guard"}`)

            const decision = evaluateAgentToolPermission({
              toolName: "bash",
              isReadOnly: false,
              mode,
              rules,
              cwd: wsDir,
              trustedSkills: [prov],
              matchedTrustedSkill: prov,
              input: { command: hazardousCommand }
            })

            expect(decision.behavior, "hazardous command must never auto-allow").not.toBe("allow")
            if (hasExplicitDeny || mode === "dontAsk") {
              expect(decision.behavior, "explicit deny or dontAsk must deny").toBe("deny")
            } else {
              expect(decision.behavior, "interactive mode must ask").toBe("ask")
            }
          } finally {
            fs.rmSync(root, { recursive: true, force: true })
          }
        }
      )
    )
  })
})
