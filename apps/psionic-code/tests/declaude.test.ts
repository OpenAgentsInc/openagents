import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { discoverLocalAgentMcpServers } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  discoverWorkspaceInstructions,
  NestedInstructionTracker
} from "@openagentsinc/agent/psionic-engine/context/workspaceInstructions.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import { discoverCustomAgentProfiles } from "../src/agents/customProfiles.ts"
import { parseCliArgs } from "../src/cliArgs.ts"
import {
  auditClaudeRepo,
  DeclaudeAuditReportSchema,
  DeclaudeMigrateReportSchema,
  migrateClaudeRepo,
  runDeclaudeCliEffect
} from "../src/declaude/index.ts"
import { discoverAllSkills, discoverCustomSlashCommands } from "../src/skills/discovery.ts"

const tempDirs: Array<string> = []

function makeTempRepo(prefix = "oa-declaude-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  // Minimal valid `.git` directory so repo-root and git-pointer checks succeed
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true })
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8")
  return dir
}

function writeRel(root: string, rel: string, content: string): string {
  const full = path.join(root, ...rel.split("/"))
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, "utf8")
  return full
}

function snapshotTree(root: string): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue
      const full = path.join(dir, entry.name)
      const rel = path.relative(root, full).replaceAll("\\", "/")
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.set(rel, fs.readFileSync(full, "utf8"))
    }
  }
  walk(root)
  return out
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function seedRealisticClaudeRepo(root: string): void {
  writeRel(root, "docs/arch.md", "# Architecture\nKeep modules pure.\n")
  writeRel(root, "CLAUDE.md", "# Project Rules\n\n@include docs/arch.md\nUse Effect v4.\n")
  writeRel(root, "CLAUDE.local.md", "Local developer override note.\n")
  writeRel(root, "packages/billing/CLAUDE.md", "# Billing Rules\nUse integer cents.\n")
  writeRel(root, "packages/billing/ledger.ts", "export const cents = 100\n")

  writeRel(
    root,
    ".claude/agents/reviewer.md",
    "---\nname: reviewer\ndescription: Code review specialist\n---\nReview PRs carefully.\n"
  )
  writeRel(
    root,
    ".claude-plugin/agents/opus-helper.md",
    "---\nname: opus-helper\ndescription: Pinned Claude helper\nmodel: claude-opus-5.6\nhooks:\n  PreToolUse: []\n---\nHelp with deep tasks.\n"
  )
  writeRel(
    root,
    ".claude/rules/sql.md",
    "---\npaths:\n  - packages/billing/**/*.ts\n---\nAlways parameterize SQL queries.\n"
  )
  writeRel(root, ".claude/rules/general.md", "Always run tests before merging.\n")
  writeRel(
    root,
    ".claude/commands/release.md",
    "---\ndescription: Run release checklist\n---\nVerify build and tag $ARGUMENTS.\n"
  )
  writeRel(
    root,
    ".claude/settings.json",
    JSON.stringify(
      {
        model: "claude-opus-5.6",
        env: {
          ANTHROPIC_API_KEY: "sk-ant-do-not-leak-this-secret",
          ANTHROPIC_MODEL: "claude-sonnet-5.6"
        },
        permissions: {
          defaultMode: "ask",
          allow: ["Bash(npm test:*)"],
          deny: ["MultiEdit", "Bash(rm -rf:*)"],
          ask: ["Edit"]
        },
        hooks: {
          PreToolUse: [
            {
              matcher: "MultiEdit|Bash",
              hooks: [
                {
                  type: "command",
                  command: "$CLAUDE_PROJECT_DIR/scripts/guard.sh && exit 2"
                }
              ]
            }
          ],
          Stop: [
            {
              hooks: [{ type: "command", command: "echo '{\"hookSpecificOutput\":true}'" }]
            }
          ]
        }
      },
      null,
      2
    )
  )
  writeRel(
    root,
    ".mcp.json",
    JSON.stringify(
      {
        mcpServers: {
          postgres: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
            env: { DATABASE_URL: "${DATABASE_URL}" }
          }
        }
      },
      null,
      2
    )
  )
  writeRel(
    root,
    ".claude/.mcp.json",
    JSON.stringify(
      {
        mcpServers: {
          linear: {
            url: "https://mcp.linear.app/mcp",
            headers: { Authorization: "Bearer ${LINEAR_API_KEY}" }
          }
        }
      },
      null,
      2
    )
  )
  writeRel(
    root,
    ".claude/skills/deploy/SKILL.md",
    "---\nname: deploy\ndescription: Deploy workflow\n---\nRun deploy checks.\n"
  )
  writeRel(
    root,
    ".agents/skills/native-lint/SKILL.md",
    "---\nname: native-lint\ndescription: Native lint skill\n---\nRun lint.\n"
  )
}

describe("Phase DC-1: psi declaude CLI & zero-config Claude fallback", () => {
  it("parses declaude subcommands and flags via parseCliArgs", () => {
    const auditParsed = parseCliArgs(["declaude", "audit", "./repo", "--json", "--strict"])
    expect(auditParsed.mode).toBe("declaude")
    expect(auditParsed.declaudeArgs).toEqual(["audit", "./repo", "--json", "--strict"])
    expect(auditParsed.json).toBe(true)

    const migrateParsed = parseCliArgs(["declaude", "migrate", "--apply", "--force"])
    expect(migrateParsed.mode).toBe("declaude")
    expect(migrateParsed.declaudeArgs).toEqual(["migrate", "--apply", "--force"])
  })

  it("audits all 7 Claude artifact categories, flags hooks/env/model/permissions, and never leaks secret values", async () => {
    const root = makeTempRepo()
    seedRealisticClaudeRepo(root)

    const report = await Effect.runPromise(auditClaudeRepo(root))
    expect(() => Schema.decodeUnknownSync(DeclaudeAuditReportSchema)(report)).not.toThrow()

    const byPath = new Map(report.items.map((i) => [i.path, i]))
    expect(byPath.get("CLAUDE.md")?.status).toBe("auto-migratable")
    expect(byPath.get("packages/billing/CLAUDE.md")?.status).toBe("ready-native")
    expect(byPath.get(".claude/agents/reviewer.md")?.status).toBe("ready-native")
    expect(byPath.get(".claude-plugin/agents/opus-helper.md")?.status).toBe("manual-review")
    expect(byPath.get(".claude/rules/sql.md")?.status).toBe("auto-migratable")
    expect(byPath.get(".claude/commands/release.md")?.status).toBe("ready-native")
    expect(byPath.get(".claude/settings.json#hooks")?.status).toBe("manual-review")
    expect(byPath.get(".claude/settings.json#hooks")?.flags).toContain("claude-hook-env-vars")
    expect(byPath.get(".claude/settings.json#hooks")?.flags).toContain("claude-hook-payload-or-exit-code")
    expect(byPath.get(".claude/settings.json#hooks")?.flags).toContain("claude-only-tool-matcher")
    expect(byPath.get(".claude/settings.json#permissions")?.status).toBe("manual-review")
    expect(byPath.get(".claude/settings.json#env")?.status).toBe("manual-review")
    expect(byPath.get(".claude/settings.json#model")?.status).toBe("manual-review")
    expect(byPath.get(".mcp.json#postgres")?.status).toBe("ready-native")
    expect(byPath.get(".claude/.mcp.json#linear")?.status).toBe("auto-migratable")
    expect(byPath.get(".claude/skills/deploy/SKILL.md")?.status).toBe("auto-migratable")
    expect(byPath.get(".agents/skills/native-lint/SKILL.md")?.status).toBe("ready-native")

    const jsonOut = JSON.stringify(report)
    expect(jsonOut).not.toContain("sk-ant-do-not-leak-this-secret")

    const strictRes = await Effect.runPromise(
      runDeclaudeCliEffect(["audit", root, "--json", "--strict"])
    )
    expect(strictRes.exitCode).toBe(1)
    expect(strictRes.stdout).not.toContain("sk-ant-do-not-leak-this-secret")
  })

  it("handles malformed settings.json gracefully without throwing", async () => {
    const root = makeTempRepo()
    writeRel(root, ".claude/settings.json", "{ malformed json [")

    const report = await Effect.runPromise(auditClaudeRepo(root))
    expect(report.items).toHaveLength(1)
    expect(report.items[0]!.status).toBe("manual-review")
    expect(report.items[0]!.flags).toContain("malformed-json")
  })

  it("keeps --dry-run completely read-only and makes --apply non-destructive and idempotent", async () => {
    const root = makeTempRepo()
    seedRealisticClaudeRepo(root)
    const before = snapshotTree(root)

    // Default migrate = --dry-run
    const dryRes = await Effect.runPromise(migrateClaudeRepo(root))
    expect(() => Schema.decodeUnknownSync(DeclaudeMigrateReportSchema)(dryRes)).not.toThrow()
    expect(dryRes.dryRun).toBe(true)
    expect(dryRes.applied).toBe(false)
    expect(dryRes.actions.every((a) => a.changed === false)).toBe(true)
    expect(snapshotTree(root)).toEqual(before)

    // First --apply
    const firstApply = await Effect.runPromise(migrateClaudeRepo(root, { apply: true }))
    expect(firstApply.dryRun).toBe(false)
    expect(firstApply.applied).toBe(true)
    expect(firstApply.actions.some((a) => a.changed)).toBe(true)

    // Every original Claude file is 100% untouched byte-for-byte
    const afterFirst = snapshotTree(root)
    for (const [rel, originalContent] of before.entries()) {
      expect(afterFirst.get(rel)).toBe(originalContent)
    }

    // Side-by-side generated files exist and preserve metadata
    expect(afterFirst.get("AGENTS.md")).toContain("@include CLAUDE.md")
    expect(afterFirst.get(".agents/rules/sql.md")).toContain("packages/billing/**/*.ts")
    expect(afterFirst.get(".agents/skills/deploy/SKILL.md")).toContain("name: deploy")
    expect(afterFirst.get(".psionic/config.json")).toContain('"defaultPermissionMode": "bypassPermissions"')
    expect(afterFirst.get(".psionic/config.json")).toContain('"postgres"')
    expect(afterFirst.get(".psionic/config.json")).toContain('"linear"')
    expect(afterFirst.get(".psionic/declaude-report.md")).toContain("Manual Review Checklist")

    // Second --apply is 100% idempotent (0 writes, 0 byte diff)
    const secondApply = await Effect.runPromise(migrateClaudeRepo(root, { apply: true }))
    expect(secondApply.actions.every((a) => a.kind === "skip" && a.changed === false)).toBe(true)
    expect(snapshotTree(root)).toEqual(afterFirst)
  })

  it("preserves existing AGENTS.md without --force and appends bridge non-destructively with --force", async () => {
    const root = makeTempRepo()
    writeRel(root, "CLAUDE.md", "Claude rule.\n")
    writeRel(root, "AGENTS.md", "# Existing Custom Agents\nKeep this section.\n")

    const noForce = await Effect.runPromise(migrateClaudeRepo(root, { apply: true }))
    const agentsSkip = noForce.actions.find((a) => a.relativePath === "AGENTS.md")
    expect(agentsSkip?.kind).toBe("skip")
    expect(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8")).toBe(
      "# Existing Custom Agents\nKeep this section.\n"
    )

    const withForce = await Effect.runPromise(
      migrateClaudeRepo(root, { apply: true, force: true })
    )
    const agentsUpdate = withForce.actions.find((a) => a.relativePath === "AGENTS.md")
    expect(agentsUpdate?.kind).toBe("update")
    const updated = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8")
    expect(updated).toContain("# Existing Custom Agents")
    expect(updated).toContain("@include CLAUDE.md")

    // Running --apply --force again is still idempotent
    const secondForce = await Effect.runPromise(
      migrateClaudeRepo(root, { apply: true, force: true })
    )
    expect(secondForce.actions.find((a) => a.relativePath === "AGENTS.md")?.kind).toBe("skip")
  })

  it("discovers all Claude repo artifacts natively BEFORE migrate (zero-config fallback A3)", () => {
    const root = makeTempRepo()
    seedRealisticClaudeRepo(root)
    const fakeHome = makeTempRepo("oa-declaude-home-")

    // 1. Root CLAUDE.md + CLAUDE.local.md + unconditional .claude/rules/general.md
    const instructions = discoverWorkspaceInstructions(root, {
      homeDir: fakeHome,
      includeGlobalScopes: false
    })
    const instrPaths = instructions.map((f) => f.relativePath.replaceAll("\\", "/"))
    expect(instrPaths).toContain("CLAUDE.md")
    expect(instrPaths).toContain("CLAUDE.local.md")
    expect(instrPaths).toContain(".claude/rules/general.md")
    // Conditional rule with `paths:` does not inject until matching path is touched
    expect(instrPaths).not.toContain(".claude/rules/sql.md")

    // Mid-session NestedInstructionTracker injects nested CLAUDE.md AND conditional .claude/rules/sql.md
    const tracker = new NestedInstructionTracker({
      cwd: root,
      initialInstructionPaths: instructions.map((i) => i.filePath)
    })
    const nested = tracker.recordTouchedPath("packages/billing/ledger.ts")
    const nestedPaths = nested.instructions.map((f) => f.relativePath.replaceAll("\\", "/"))
    expect(nestedPaths).toContain("packages/billing/CLAUDE.md")
    expect(nestedPaths).toContain(".claude/rules/sql.md")

    // 2. .claude/agents/ and .claude-plugin/agents/
    const agents = discoverCustomAgentProfiles(root, { homeDir: fakeHome })
    const agentNames = agents.map((a) => a.name)
    expect(agentNames).toContain("reviewer")
    expect(agentNames).toContain("opus-helper")

    // 3. .claude/commands/
    const commands = discoverCustomSlashCommands(root, { homeDir: fakeHome })
    expect(commands.map((c) => c.name)).toContain("release")

    // 4. .mcp.json AND .claude/.mcp.json
    const mcps = discoverLocalAgentMcpServers({ workspaceDir: root, homeDir: fakeHome })
    const mcpNames = mcps.map((m) => m.name)
    expect(mcpNames).toContain("postgres")
    expect(mcpNames).toContain("linear")

    // 5. .claude/skills/*/SKILL.md and .agents/skills/*/SKILL.md
    const skills = discoverAllSkills(root, { homeDir: fakeHome, adminSkillsDir: null })
    const skillNames = skills.map((s) => s.name)
    expect(skillNames).toContain("deploy")
    expect(skillNames).toContain("native-lint")
  })
})
