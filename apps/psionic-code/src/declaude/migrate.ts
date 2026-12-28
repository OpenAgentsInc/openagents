/**
 * Phase DC-1 Declaude Initiative — Non-destructive, idempotent side-by-side migrator
 * (`psi declaude migrate [dir] [--dry-run] [--apply] [--json] [--force]`).
 *
 * Never mutates or deletes `CLAUDE.md`, `CLAUDE.local.md`, `.claude/*`, or `.mcp.json`
 * so teams can run `psi --agent zeratul` or `psi --local` in parallel on Day 1.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import {
  auditClaudeRepo,
  DECLAUDE_BRIDGE_END,
  DECLAUDE_BRIDGE_START,
  validateAuditTargetDir
} from "./audit.ts"
import {
  DECLAUDE_CONFIG_SCHEMA_ID,
  DECLAUDE_MIGRATE_SCHEMA_ID,
  type DeclaudeAuditReport,
  type DeclaudeMigrateAction,
  type DeclaudeMigrateReport
} from "./schema.ts"

export interface MigrateClaudeRepoOptions {
  readonly apply?: boolean | undefined
  readonly dryRun?: boolean | undefined
  readonly force?: boolean | undefined
  readonly homeDir?: string | undefined
}

interface PlannedWrite {
  readonly relativePath: string
  readonly fullPath: string
  readonly content: string
  readonly summary: string
  readonly kind: "create" | "update" | "skip"
  readonly reason: string
}

function buildAgentsBridgeBlock(): string {
  return [
    DECLAUDE_BRIDGE_START,
    "## Psionic Code (Declaude Side-By-Side Bridge)",
    "",
    "This repository supports both Psionic Code (`psi`) and existing Claude Code workflows side-by-side.",
    "Root instructions are imported directly from `CLAUDE.md` below so teammates stay in sync without duplication.",
    "",
    "@include CLAUDE.md",
    "",
    "- Default Psionic Code permission mode: `bypassPermissions` (`Allow all`).",
    "- Run locally with zero cloud bytes: `psi --local`",
    "- Run hybrid Zeratul mode: `psi --agent zeratul`",
    "- Migration audit & hook checklist: `.psionic/declaude-report.md`",
    DECLAUDE_BRIDGE_END
  ].join("\n")
}

function buildNewAgentsMd(): string {
  return ["# AGENTS", "", buildAgentsBridgeBlock(), ""].join("\n")
}

function mergeAgentsMd(existing: string): string {
  const bridge = buildAgentsBridgeBlock()
  const startIdx = existing.indexOf(DECLAUDE_BRIDGE_START)
  const endIdx = existing.indexOf(DECLAUDE_BRIDGE_END)
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx)
    const after = existing.slice(endIdx + DECLAUDE_BRIDGE_END.length)
    return `${before}${bridge}${after}`
  }
  const trimmed = existing.replace(/\s+$/, "")
  return `${trimmed}\n\n${bridge}\n`
}

function buildPsionicConfigJson(
  existingRaw: string | undefined,
  audit: DeclaudeAuditReport
): string {
  let base: Record<string, unknown> = {}
  if (existingRaw) {
    try {
      const parsed: unknown = JSON.parse(existingRaw)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) }
      }
    } catch {
      base = {}
    }
  }

  const nextObj: Record<string, unknown> = {
    schemaVersion: typeof base["schemaVersion"] === "number" ? base["schemaVersion"] : 1,
    ...base,
    declaude: {
      schema: DECLAUDE_CONFIG_SCHEMA_ID,
      source: "claude-code",
      defaultPermissionMode: "bypassPermissions",
      recommendedAgent: "zeratul",
      mcpServers: audit.mcpServers.map((s) => ({
        name: s.name,
        sourcePath: s.sourcePath,
        transport: s.transport,
        ...(s.command !== undefined ? { command: s.command } : {}),
        ...(s.args !== undefined ? { args: [...s.args] } : {}),
        ...(s.url !== undefined ? { url: s.url } : {}),
        envRefs: [...s.envRefs],
        envRequired: [...s.envRequired],
        disabled: s.disabled
      }))
    }
  }
  return `${JSON.stringify(nextObj, null, 2)}\n`
}

function buildDeclaudeReportMarkdown(
  audit: DeclaudeAuditReport,
  plannedPaths: ReadonlyArray<string>
): string {
  const lines: Array<string> = [
    "# Psionic Code Declaude Migration Report",
    "",
    `- **Readiness Score:** \`${audit.summary.readinessScore}/100\``,
    `- **Items Audited:** \`${audit.summary.totalItems}\` (\`${audit.summary.readyNative}\` ready-native, \`${audit.summary.autoMigratable}\` auto-migratable, \`${audit.summary.manualReview}\` manual-review)`,
    `- **Default Permission Mode:** \`bypassPermissions\` (\`Allow all\`)`,
    `- **Non-Destructive Guarantee:** Existing \`CLAUDE.md\`, \`.claude/*\`, and \`.mcp.json\` files are left untouched.`,
    ""
  ]

  if (plannedPaths.length > 0) {
    lines.push("## Side-By-Side Generated Files", "")
    for (const p of plannedPaths) {
      lines.push(`- \`${p}\``)
    }
    lines.push("")
  }

  if (audit.mcpServers.length > 0) {
    lines.push("## MCP Servers Mapped", "")
    for (const srv of audit.mcpServers) {
      const envNote =
        srv.envRequired.length > 0
          ? ` — export env vars: ${srv.envRequired.map((v) => `\`${v}\``).join(", ")}`
          : srv.envRefs.length > 0
            ? ` — env refs: ${srv.envRefs.map((v) => `\`${v}\``).join(", ")}`
            : ""
      lines.push(`- \`${srv.name}\` (\`${srv.transport}\`, from \`${srv.sourcePath}\`)${envNote}`)
    }
    lines.push("")
  }

  const manualItems = audit.items.filter((i) => i.status === "manual-review")
  lines.push("## Manual Review Checklist", "")
  if (manualItems.length === 0) {
    lines.push("- None. All discovered artifacts are ready for Psionic Code.")
  } else {
    for (const item of manualItems) {
      const flagText = item.flags.length > 0 ? ` (${item.flags.join(", ")})` : ""
      lines.push(`- [ ] \`${item.path}\`${flagText}: ${item.summary}`)
      lines.push(`  - Detail: ${item.detail}`)
      lines.push(`  - Action: ${item.action}`)
    }
  }
  lines.push("")

  lines.push("## Next Commands", "")
  lines.push("```sh")
  lines.push("psi --agent zeratul")
  lines.push("psi --local")
  lines.push("```")
  lines.push("")
  return lines.join("\n")
}

function planSingleFileWrite(input: {
  readonly rootDir: string
  readonly relativePath: string
  readonly content: string
  readonly summary: string
  readonly force: boolean
  readonly preserveIfUnmarked?: boolean | undefined
}): PlannedWrite {
  const fullPath = path.join(input.rootDir, ...input.relativePath.split("/"))
  if (!fs.existsSync(fullPath)) {
    return {
      relativePath: input.relativePath,
      fullPath,
      content: input.content,
      summary: input.summary,
      kind: "create",
      reason: "New side-by-side file"
    }
  }
  const existing = fs.readFileSync(fullPath, "utf8")
  if (existing === input.content) {
    return {
      relativePath: input.relativePath,
      fullPath,
      content: input.content,
      summary: input.summary,
      kind: "skip",
      reason: "Already up to date (idempotent)"
    }
  }
  if (!input.force) {
    return {
      relativePath: input.relativePath,
      fullPath,
      content: input.content,
      summary: input.summary,
      kind: "skip",
      reason: input.preserveIfUnmarked
        ? "Existing AGENTS.md preserved (pass --force to append side-by-side bridge)"
        : "Existing file differs (pass --force to overwrite)"
    }
  }
  return {
    relativePath: input.relativePath,
    fullPath,
    content: input.content,
    summary: input.summary,
    kind: "update",
    reason: "Updated with --force"
  }
}

export const migrateClaudeRepo = Effect.fn("Declaude.migrate")(function* (
  targetDir: string,
  options: MigrateClaudeRepoOptions = {}
) {
  const rootDir = yield* validateAuditTargetDir(targetDir, { homeDir: options.homeDir })
  // Dry-run is ALWAYS default unless `--apply` is passed (and explicit `--dry-run` overrides `--apply`).
  const dryRun = options.dryRun === true || options.apply !== true
  const force = options.force === true

  const audit = yield* auditClaudeRepo(rootDir, { homeDir: options.homeDir })
  const planned: Array<PlannedWrite> = []
  const warnings: Array<string> = [...audit.warnings]

  // 1. Root `AGENTS.md` side-by-side bridge when root `CLAUDE.md` exists
  const rootClaudeMd = path.join(rootDir, "CLAUDE.md")
  if (fs.existsSync(rootClaudeMd)) {
    const agentsFull = path.join(rootDir, "AGENTS.md")
    if (!fs.existsSync(agentsFull)) {
      planned.push({
        relativePath: "AGENTS.md",
        fullPath: agentsFull,
        content: buildNewAgentsMd(),
        summary: "Create root AGENTS.md bridging CLAUDE.md via @include",
        kind: "create",
        reason: "Root CLAUDE.md detected without AGENTS.md"
      })
    } else {
      const existingAgents = fs.readFileSync(agentsFull, "utf8")
      const mergedAgents = mergeAgentsMd(existingAgents)
      const alreadyHasMarker = existingAgents.includes(DECLAUDE_BRIDGE_START)
      if (existingAgents === mergedAgents) {
        planned.push({
          relativePath: "AGENTS.md",
          fullPath: agentsFull,
          content: mergedAgents,
          summary: "Root AGENTS.md Declaude bridge",
          kind: "skip",
          reason: "Already up to date (idempotent)"
        })
      } else if (alreadyHasMarker || force) {
        planned.push({
          relativePath: "AGENTS.md",
          fullPath: agentsFull,
          content: mergedAgents,
          summary: "Update side-by-side Declaude bridge section in AGENTS.md",
          kind: "update",
          reason: alreadyHasMarker ? "Refresh existing Declaude bridge block" : "Append bridge with --force"
        })
      } else {
        planned.push({
          relativePath: "AGENTS.md",
          fullPath: agentsFull,
          content: mergedAgents,
          summary: "Preserve existing root AGENTS.md",
          kind: "skip",
          reason: "Existing AGENTS.md preserved (pass --force to append side-by-side bridge)"
        })
      }
    }
  }

  // 2. Mirror `.claude/rules/*.md` -> `.agents/rules/*.md` (preserving `paths:` frontmatter)
  const claudeRulesDir = path.join(rootDir, ".claude", "rules")
  if (fs.existsSync(claudeRulesDir)) {
    try {
      const entries = fs.readdirSync(claudeRulesDir, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue
        const srcPath = path.join(claudeRulesDir, entry.name)
        const content = fs.readFileSync(srcPath, "utf8")
        planned.push(
          planSingleFileWrite({
            rootDir,
            relativePath: `.agents/rules/${entry.name}`,
            content,
            summary: `Mirror .claude/rules/${entry.name} to .agents/rules/${entry.name}`,
            force
          })
        )
      }
    } catch {
      warnings.push("Could not read .claude/rules/ directory.")
    }
  }

  // 3. Mirror `.claude/skills/*/SKILL.md` -> `.agents/skills/*/SKILL.md`
  for (const item of audit.items) {
    if (
      item.category === "skills" &&
      (item.path.startsWith(".claude/skills/") || item.path.startsWith(".claude-plugin/skills/"))
    ) {
      // Skip skills flagged with inline shell directives so we don't blindly promote untrusted shell directives!
      if (item.flags.includes("inline-shell-directive")) {
        warnings.push(
          `Skipped auto-mirroring ${item.path} due to inline shell directive; review manually first.`
        )
        continue
      }
      const subPath = item.path.replace(/^\.claude(?:-plugin)?\/skills\//, "")
      const srcPath = path.join(rootDir, ...item.path.split("/"))
      if (!fs.existsSync(srcPath)) continue
      const content = fs.readFileSync(srcPath, "utf8")
      planned.push(
        planSingleFileWrite({
          rootDir,
          relativePath: `.agents/skills/${subPath}`,
          content,
          summary: `Mirror ${item.path} to .agents/skills/${subPath}`,
          force
        })
      )
    }
  }

  // 4. Emit `.psionic/config.json` (merge non-destructively with any existing config)
  const psionicConfigFull = path.join(rootDir, ".psionic", "config.json")
  const existingPsionicConfig = fs.existsSync(psionicConfigFull)
    ? fs.readFileSync(psionicConfigFull, "utf8")
    : undefined
  const nextPsionicConfig = buildPsionicConfigJson(existingPsionicConfig, audit)
  planned.push({
    relativePath: ".psionic/config.json",
    fullPath: psionicConfigFull,
    content: nextPsionicConfig,
    summary: "Write Psionic Code workspace config with MCP server summary",
    kind:
      existingPsionicConfig === undefined
        ? "create"
        : existingPsionicConfig === nextPsionicConfig
          ? "skip"
          : "update",
    reason:
      existingPsionicConfig === undefined
        ? "New workspace config"
        : existingPsionicConfig === nextPsionicConfig
          ? "Already up to date (idempotent)"
          : "Update declaude workspace config section"
  })

  // Execute non-report side-by-side writes first (only when not dryRun) so that
  // `.psionic/declaude-report.md` reflects the true post-migration audit state and
  // running `psi declaude migrate --apply` twice is strictly 100% idempotent.
  const actions: Array<DeclaudeMigrateAction> = []
  for (const item of planned) {
    const willWrite = !dryRun && (item.kind === "create" || item.kind === "update")
    if (willWrite) {
      yield* Effect.sync(() => {
        fs.mkdirSync(path.dirname(item.fullPath), { recursive: true })
        fs.writeFileSync(item.fullPath, item.content, "utf8")
      })
    }
    actions.push({
      kind: item.kind,
      relativePath: item.relativePath,
      summary: item.summary,
      reason: item.reason,
      changed: willWrite
    })
  }

  // 5. Emit `.psionic/declaude-report.md` from post-migration audit state when applying
  const reportAudit = dryRun
    ? audit
    : yield* auditClaudeRepo(rootDir, { homeDir: options.homeDir })
  const generatedRelPaths = planned
    .map((p) => p.relativePath)
    .concat(".psionic/declaude-report.md")
    .sort()
  const reportContent = buildDeclaudeReportMarkdown(reportAudit, generatedRelPaths)
  const reportFull = path.join(rootDir, ".psionic", "declaude-report.md")
  const existingReport = fs.existsSync(reportFull) ? fs.readFileSync(reportFull, "utf8") : undefined
  const reportKind: "create" | "update" | "skip" =
    existingReport === undefined
      ? "create"
      : existingReport === reportContent
        ? "skip"
        : "update"
  const reportReason =
    existingReport === undefined
      ? "New migration checklist"
      : existingReport === reportContent
        ? "Already up to date (idempotent)"
        : "Refresh migration checklist"
  const writeReport = !dryRun && (reportKind === "create" || reportKind === "update")
  if (writeReport) {
    yield* Effect.sync(() => {
      fs.mkdirSync(path.dirname(reportFull), { recursive: true })
      fs.writeFileSync(reportFull, reportContent, "utf8")
    })
  }
  actions.push({
    kind: reportKind,
    relativePath: ".psionic/declaude-report.md",
    summary: "Write Declaude migration notes and manual-review checklist",
    reason: reportReason,
    changed: writeReport
  })

  const report: DeclaudeMigrateReport = {
    schema: DECLAUDE_MIGRATE_SCHEMA_ID,
    targetDir: rootDir,
    dryRun,
    applied: !dryRun,
    force,
    actions,
    auditSummary: reportAudit.summary,
    warnings
  }
  return report
})
