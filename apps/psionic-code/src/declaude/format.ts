/**
 * Phase DC-1 Declaude Initiative — Crisp terminal table formatters for
 * `psi declaude audit` and `psi declaude migrate`.
 */
import type {
  DeclaudeAuditReport,
  DeclaudeMigrateReport,
  DeclaudeStatus
} from "./schema.ts"

const STATUS_LABEL: Readonly<Record<DeclaudeStatus, string>> = {
  "ready-native": "ready-native   ",
  "auto-migratable": "auto-migratable",
  "manual-review": "manual-review  "
}

export function formatDeclaudeAuditTable(report: DeclaudeAuditReport): string {
  const lines: Array<string> = [
    `Declaude Audit — ${report.targetDir}`,
    `Readiness: ${report.summary.readinessScore}/100  (${report.summary.readyNative} ready-native, ${report.summary.autoMigratable} auto-migratable, ${report.summary.manualReview} manual-review)`,
    ""
  ]

  if (report.items.length === 0) {
    lines.push("No Claude Code artifacts discovered (CLAUDE.md, .claude/*, .mcp.json, SKILL.md).")
    lines.push("")
    lines.push("Next: psi --agent zeratul  (or: psi --local)")
    return lines.join("\n")
  }

  const pathWidth = Math.min(
    44,
    Math.max(12, ...report.items.map((item) => item.path.length))
  )
  const catWidth = 12
  lines.push(
    `${"Status".padEnd(15)}  ${"Category".padEnd(catWidth)}  ${"Path".padEnd(pathWidth)}  Notes`
  )
  lines.push(
    `${"-".repeat(15)}  ${"-".repeat(catWidth)}  ${"-".repeat(pathWidth)}  ${"-".repeat(32)}`
  )

  for (const item of report.items) {
    const shownPath =
      item.path.length > pathWidth ? `...${item.path.slice(-(pathWidth - 3))}` : item.path
    lines.push(
      `${STATUS_LABEL[item.status]}  ${item.category.padEnd(catWidth)}  ${shownPath.padEnd(pathWidth)}  ${item.summary}`
    )
  }

  const manualItems = report.items.filter((i) => i.status === "manual-review")
  if (manualItems.length > 0) {
    lines.push("")
    lines.push(`Manual Review Required (${manualItems.length}):`)
    for (const item of manualItems) {
      lines.push(`  - ${item.path}: ${item.action}`)
    }
  }

  if (report.warnings.length > 0) {
    lines.push("")
    lines.push("Warnings:")
    for (const w of report.warnings) {
      lines.push(`  - ${w}`)
    }
  }

  lines.push("")
  lines.push(`Next: ${report.summary.nextCommand}`)
  return lines.join("\n")
}

export function formatDeclaudeMigrateSummary(report: DeclaudeMigrateReport): string {
  const modeLabel = report.dryRun ? "DRY RUN (no files modified)" : "APPLIED (side-by-side)"
  const lines: Array<string> = [
    `Declaude Migrate [${modeLabel}] — ${report.targetDir}`,
    `Audit readiness: ${report.auditSummary.readinessScore}/100 (${report.auditSummary.manualReview} manual-review item(s))`,
    ""
  ]

  const pathWidth = Math.min(
    44,
    Math.max(12, ...report.actions.map((a) => a.relativePath.length))
  )
  lines.push(`${"Action".padEnd(8)}  ${"Path".padEnd(pathWidth)}  Reason`)
  lines.push(`${"-".repeat(8)}  ${"-".repeat(pathWidth)}  ${"-".repeat(32)}`)

  for (const act of report.actions) {
    const shownPath =
      act.relativePath.length > pathWidth
        ? `...${act.relativePath.slice(-(pathWidth - 3))}`
        : act.relativePath
    lines.push(`${act.kind.padEnd(8)}  ${shownPath.padEnd(pathWidth)}  ${act.reason}`)
  }

  if (report.warnings.length > 0) {
    lines.push("")
    lines.push("Warnings:")
    for (const w of report.warnings) {
      lines.push(`  - ${w}`)
    }
  }

  lines.push("")
  if (report.dryRun) {
    lines.push("Next: psi declaude migrate --apply")
  } else {
    lines.push("Existing CLAUDE.md and .claude/* files were not modified.")
    lines.push("Next: psi --agent zeratul  (or: psi --local)")
  }
  return lines.join("\n")
}
