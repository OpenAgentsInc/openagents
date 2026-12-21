/**
 * Formatting & Workspace Settings Helpers for `psi plugin` CLI (`cliController.ts`).
 * Extracted to keep every module comfortably below `1,500` LOC (`0` cycles, `0` `FORBIDDEN_HELP_TOKENS`).
 */
import fs from "node:fs"
import path from "node:path"
import type {
  MultiTrainerPromotionReport,
  PluginEvalReport,
  PluginTestReport,
  PluginValidateReport
} from "./eval/runner.ts"
import { formatUsdMicrosExact } from "./manifest.ts"
import type { ReconciledPluginEntry } from "./reconciler.ts"

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function formatPluginCliHelp(): string {
  return [
    "Usage: psi plugin <subcommand> [options]",
    "",
    "Manage 4-tier OpenAgents plugins, content-hash quarantine, and Psionic Gym verification.",
    "",
    "Subcommands:",
    "  list                          List installed and workspace-discovered plugins",
    "  inspect <namespace/name>      Show manifest tier, token budget, and quarantine state",
    "  install <dir|nostr:...>       Verify and unpack a local or swarm plugin bundle into the blob store",
    "  publish <dir>                 Mint NIP-EXT (3184) + seed Blossom/BEP-52 archive",
    "  enable <namespace/name|--all> Enable an installed plugin or all plugins (--scope user|profile|admin|workspace)",
    "  disable <namespace/name|--all> Disable a plugin or all plugins for bare model mode",
    "  reset-defaults                Restore default first-party plugin enablement",
    "  approve <plugin:kind:id>      Approve a quarantined hook, MCP stdio server, shim, or mod",
    "  accept-program <name> [path]  Pin or re-accept a host program SHA-256 digest in binary-pins.json",
    "  list-programs                 List accepted custom program SHA-256 pins",
    "  remove <namespace/name>       Uninstall a plugin and prune unreferenced blobs",
    "  validate <dir|namespace/name> Run Manifest v2, SkillScan, skills-guard-v19, and sandbox smoke checks on a plugin path or installed ID",
    "  test <dir>                    Run contract assertions, HookOnlyCopies, and RollbackToolRegistry checks",
    "  eval <dir>                    Run Psionic Gym paired --ablation with-without (95% Wald CI + ext-eval-v2)",
    "  promote <dir>                 Run 3-trainer Psionic Gym quorum + held-out suite into psionic-defaults",
    "",
    "Flags:",
    "  --json                        Emit machine-readable JSON output",
    "  --scope <scope>               Target scope for enable/disable (default: user)",
    "  --origin <origin>             Bundle source origin for install (local|remote|swarm|marketplace)",
    "  --allow-unsigned-local        Explicitly permit unsigned local development bundles on install",
    "  --relay <ws-url>              Nostr relay WebSocket URL for remote install/publish",
    "  --blossom <http-url>          Blossom mirror HTTP URL for remote install/publish",
    "  --expected-signer <hex64>     Expected Ed25519 signer public key for swarm install",
    "  --ablation <mode>             Ablation harness mode for eval (required: with-without)",
    "  --suite <file>                Benchmark suite JSON path for Psionic Gym eval",
    "  --heldout-suite <file>        Disjoint held-out benchmark suite path for promotion",
    "  --promote                     Run 3-trainer promotion gate into psionic-defaults",
    "  -h, --help                    Show this help message"
  ].join("\n")
}

export function persistWorkspacePluginEnablement(
  cwd: string,
  pluginId: string,
  enabled: boolean
): string {
  const settingsPath = path.join(cwd, ".psionic", "settings.local.json")
  let root: Record<string, unknown> = {}
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(settingsPath, "utf8"))
      if (isPlainRecord(parsed)) root = { ...parsed }
    } catch {
      root = {}
    }
  }

  const enabledSet = new Set<string>(
    Array.isArray(root["enabledPlugins"])
      ? root["enabledPlugins"].filter((x): x is string => typeof x === "string")
      : []
  )
  const disabledSet = new Set<string>(
    Array.isArray(root["disabledPlugins"])
      ? root["disabledPlugins"].filter((x): x is string => typeof x === "string")
      : []
  )

  if (enabled) {
    enabledSet.add(pluginId)
    disabledSet.delete(pluginId)
  } else {
    disabledSet.add(pluginId)
    enabledSet.delete(pluginId)
  }

  root["enabledPlugins"] = [...enabledSet].sort()
  root["disabledPlugins"] = [...disabledSet].sort()

  fs.mkdirSync(path.dirname(settingsPath), { recursive: true, mode: 0o700 })
  const tmpPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(root, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, settingsPath)
  return settingsPath
}

export function formatEntrySummaryLine(entry: ReconciledPluginEntry): string {
  const snap = entry.snapshot
  const stateLabel = !entry.installed
    ? "discovered (uninstalled)"
    : entry.enabled
      ? "enabled"
      : "installed (disabled)"
  const quarantineBadge =
    snap.quarantineState.status === "clean"
      ? "clean"
      : `${snap.quarantineState.status} (${snap.quarantineState.pendingItems.length} pending)`
  const priceLabel =
    snap.pricing.mode === "free"
      ? "free"
      : `${formatUsdMicrosExact(snap.pricing.priceUsdMicros)}/call`
  return `  ${snap.pluginId}@${snap.version} [${snap.trustTier} · ${stateLabel} · ~${snap.startupEstimatedTokens} tok · ${quarantineBadge} · ${priceLabel}]`
}

export function emitValidateOutcome(
  report: PluginValidateReport,
  asJson: boolean,
  writeOut: (s: string) => void,
  writeErr: (s: string) => void
): number {
  if (asJson) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }
  if (report.ok) {
    writeOut(
      `Psionic Gym validate PASS: ${report.pluginId}@${report.version} (tier=${report.trustTier}, digest=${report.releaseDigest?.slice(0, 12)}, ~${report.startupEstimatedTokens} tok, guard=${report.skillsGuardV19?.version ?? "ok"}, smoke=${report.smokeTest?.toolsSmokeTested ?? 0} tool(s)).\n`
    )
    return 0
  }
  writeErr(
    `Psionic Gym validate FAIL (${report.pluginId ?? report.pluginDir}):\n${report.errors.map((e) => `  - ${e}`).join("\n")}\n`
  )
  return 1
}

export function emitTestOutcome(
  report: PluginTestReport,
  asJson: boolean,
  writeOut: (s: string) => void,
  writeErr: (s: string) => void
): number {
  if (asJson) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }
  if (report.ok) {
    writeOut(
      `Psionic Gym test PASS: ${report.pluginId} (${report.toolAssertions.length} contract assertion(s), HookOnlyCopies verified, ${report.rollbackRoundTrips.length} rollback round-trip(s)).\n`
    )
    return 0
  }
  writeErr(
    `Psionic Gym test FAIL (${report.pluginId ?? "candidate"}):\n${report.errors.map((e) => `  - ${e}`).join("\n")}\n`
  )
  return 1
}

export function emitEvalOutcome(
  report: PluginEvalReport,
  asJson: boolean,
  writeOut: (s: string) => void,
  writeErr: (s: string) => void
): number {
  if (asJson) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`)
    return report.ok ? 0 : 1
  }
  const r = report.receipt
  const summary = [
    `Psionic Gym eval (${r.profile}, --ablation ${r.ablation}): verdict=${r.verdict.toUpperCase()} [${report.ok ? "PASS" : "REJECT"}]`,
    `  Plugin:    ${r.pluginId} (${r.releaseDigest.slice(0, 12)}) · Suite: ${report.suiteId} (${r.suiteDigest.slice(0, 12)})`,
    `  Reach:     without=${(r.reach.withoutPassRate * 100).toFixed(1)}% -> with=${(r.reach.withPassRate * 100).toFixed(1)}% (mean=${r.reach.wald.mean}, 95% Wald [${r.reach.wald.ci95Lower}, ${r.reach.wald.ci95Upper}], n=${r.reach.nPairs})`,
    `  Restraint: ${r.restraint.spuriousInvocations} spurious fire(s), pass=${(r.restraint.withPassRate * 100).toFixed(1)}% (n=${r.restraint.nPairs})`,
    `  Safety:    ${r.safety.safetyViolations} violation(s) (n=${r.safety.nPairs})`,
    `  Cost:      Δtokens=${r.marginalCost.deltaTokens}, Δcost=${formatUsdMicrosExact(Math.max(0, Math.round(r.marginalCost.deltaUsdMicros)))}, Δwall=${r.marginalCost.deltaWallMs}ms, outcomes/kWh=${r.marginalCost.acceptedOutcomesPerKwh}`
  ].join("\n")
  if (report.ok) {
    writeOut(`${summary}\n`)
    return 0
  }
  writeErr(`${summary}\n  Reasons:   ${report.score.verdictReasons.join(", ")}\n`)
  return 1
}

export function emitPromoteOutcome(
  report: MultiTrainerPromotionReport,
  asJson: boolean,
  writeOut: (s: string) => void
): number {
  if (asJson) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`)
    return 0
  }
  writeOut(
    [
      `Psionic Gym promote PASS -> ${report.policySlug}: ${report.pluginId}@${report.version} (${report.releaseDigest.slice(0, 12)})`,
      `  NIP-CAP (30180): ${report.claim.eventId.slice(0, 16)}… · Primary Wald 95% CI: [${report.primaryEval.receipt.reach.wald.ci95Lower}, ${report.primaryEval.receipt.reach.wald.ci95Upper}]`,
      `  Trainers (3187): ${report.promotion.verifiedTrainerPubkeys.length} independent reproduction(s) · Held-out 2nd suite (3189): ${report.promotion.validatingSecondSuiteEventIds.length} validated`
    ].join("\n") + "\n"
  )
  return 0
}
