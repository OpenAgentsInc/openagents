/**
 * Stage 1 (`PLG-01`, `#14928`) & Stage 5 (`PLG-05`, `#14932`) — `psi plugin` CLI Subcommand Controller.
 *
 * Implements:
 *   `psi plugin list | inspect | install | enable | disable | approve | remove [--json]`
 *   `psi plugin validate <path> [--json]`
 *   `psi plugin test <path> [--json]`
 *   `psi plugin eval <path> --ablation with-without [--suite <file>] [--json]`
 *
 * Strictly obeys `local-psionic` bundle purity (`SPEC.md` §1.3):
 *   - Zero `FORBIDDEN_BUNDLE_STRINGS`
 *   - Zero `FORBIDDEN_HELP_TOKENS` (uses "refresh" / "upgrade" / "host" / "vendor")
 *   - USD-first human summaries alongside full developer JSON telemetry under `--json`
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  acceptProgramBinaryPin,
  listAcceptedProgramPins
} from "@openagentsinc/agent/sandbox/binaryPins.ts"
import * as Effect from "effect/Effect"
import {
  buildUninstalledDefaultCatalogEntries,
  installDefaultFirstPartyPlugin,
  listDefaultFirstPartyCatalog,
  resolveBundledFirstPartyRootDir,
  resolveDefaultFirstPartyPluginDir
} from "./defaultCatalog.ts"
import { findVirtualBundledCorePlugin } from "./bundledCoreCatalog.ts"
import {
  PluginEvalRunnerLayer,
  PluginEvalRunnerService,
  evaluateCandidatePluginWithWithout,
  evaluateCandidatePluginWithWithoutSync,
  testCandidatePlugin,
  testCandidatePluginSync,
  validateCandidatePlugin,
  validateCandidatePluginSync,
  type EvaluateCandidatePluginOptions,
  type PluginEvalReport,
  type PluginTestReport,
  type PluginValidateReport,
  type TestCandidatePluginOptions,
  type ValidateCandidatePluginOptions
} from "./eval/runner.ts"

export { PluginEvalRunnerLayer, PluginEvalRunnerService }
import { formatUsdMicrosExact, isValidPluginId } from "./manifest.ts"
import { PLUGIN_CONFIG_SCOPES, type PluginConfigScope } from "./namespaceResolver.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins,
  uninstallPlugin,
  type PluginInstallOrigin,
  type ReconciledPluginEntry
} from "./reconciler.ts"
import {
  PluginTrustStoreError,
  disableAllPlugins,
  enableAllPlugins,
  isVirtualBundledPluginId,
  loadHostTrustLedger,
  resetDefaultPluginEnablement,
  setHostPluginEnablement
} from "./trustStore.ts"

export type PluginCliAction =
  | "list"
  | "inspect"
  | "install"
  | "enable"
  | "disable"
  | "reset-defaults"
  | "approve"
  | "accept-program"
  | "list-programs"
  | "remove"
  | "validate"
  | "test"
  | "eval"
  | "help"

export type ParsedPluginCliCommand =
  | {
      readonly action: "list"
      readonly json: boolean
    }
  | {
      readonly action: "inspect"
      readonly pluginId: string
      readonly json: boolean
    }
  | {
      readonly action: "install"
      readonly sourcePath: string
      readonly enableAfterInstall: boolean
      readonly origin?: PluginInstallOrigin | undefined
      readonly allowUnsignedLocal?: boolean | undefined
      readonly json: boolean
    }
  | {
      readonly action: "enable" | "disable"
      readonly pluginId: string
      readonly all?: boolean | undefined
      readonly scope: PluginConfigScope
      readonly json: boolean
    }
  | {
      readonly action: "reset-defaults"
      readonly json: boolean
    }
  | {
      readonly action: "approve"
      readonly capabilityKey: string
      readonly json: boolean
    }
  | {
      readonly action: "accept-program"
      readonly programName: string
      readonly executablePath?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "list-programs"
      readonly json: boolean
    }
  | {
      readonly action: "remove"
      readonly pluginId: string
      readonly json: boolean
    }
  | {
      readonly action: "validate"
      readonly targetPath: string
      readonly json: boolean
    }
  | {
      readonly action: "test"
      readonly targetPath: string
      readonly json: boolean
    }
  | {
      readonly action: "eval"
      readonly targetPath: string
      readonly ablation: "with-without"
      readonly suitePath?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "help"
    }
  | {
      readonly action: "error"
      readonly message: string
      readonly json: boolean
    }

export interface RunPluginCliOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly pinsFilePath?: string | undefined
  readonly pathEnv?: string | undefined
  readonly trustedFirstPartySigners?: ReadonlySet<string> | undefined
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly validateOptions?: ValidateCandidatePluginOptions | undefined
  readonly testOptions?: TestCandidatePluginOptions | undefined
  readonly evalOptions?: EvaluateCandidatePluginOptions | undefined
}

const VALID_SCOPES_SET = new Set<string>(PLUGIN_CONFIG_SCOPES)
const VALID_ORIGINS_SET = new Set<string>(["local", "remote", "swarm", "marketplace"])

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
    "  install <dir> [--enable]      Verify and unpack a plugin bundle into the local blob store",
    "  enable <namespace/name|--all> Enable an installed plugin or all plugins (--scope user|profile|admin|workspace)",
    "  disable <namespace/name|--all> Disable a plugin or all plugins for bare model mode",
    "  reset-defaults                Restore default first-party plugin enablement",
    "  approve <plugin:kind:id>      Approve a quarantined hook, MCP stdio server, shim, or mod",
    "  accept-program <name> [path]  Pin or re-accept a host program SHA-256 digest in binary-pins.json",
    "  list-programs                 List accepted custom program SHA-256 pins",
    "  remove <namespace/name>       Uninstall a plugin and prune unreferenced blobs",
    "  validate <dir>                Run Manifest v2, SkillScan, skills-guard-v19, and sandbox smoke checks",
    "  test <dir>                    Run contract assertions, HookOnlyCopies, and RollbackToolRegistry checks",
    "  eval <dir>                    Run Psionic Gym paired --ablation with-without (95% Wald CI + ext-eval-v2)",
    "",
    "Flags:",
    "  --json                        Emit machine-readable JSON output",
    "  --scope <scope>               Target scope for enable/disable (default: user)",
    "  --origin <origin>             Bundle source origin for install (local|remote|swarm|marketplace)",
    "  --allow-unsigned-local        Explicitly permit unsigned local development bundles on install",
    "  --ablation <mode>             Ablation harness mode for eval (required: with-without)",
    "  --suite <file>                Benchmark suite JSON path for Psionic Gym eval",
    "  -h, --help                    Show this help message"
  ].join("\n")
}

export function parsePluginCliArgs(argv: ReadonlyArray<string>): ParsedPluginCliCommand {
  const args = argv[0] === "plugin" || argv[0] === "plugins" ? argv.slice(1) : [...argv]
  const json = args.includes("--json")

  if (args.length === 0 || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    return { action: "help" }
  }

  const sub = args[0]!.trim().toLowerCase()
  const positional: Array<string> = []
  let scope: PluginConfigScope = "user"
  let allPlugins = false
  let enableAfterInstall = false
  let installOrigin: PluginInstallOrigin | undefined
  let allowUnsignedLocal: boolean | undefined
  let ablation: string | undefined
  let suitePath: string | undefined

  for (let i = 1; i < args.length; i += 1) {
    const tok = args[i]!
    if (tok === "--json") continue
    if (tok === "--help" || tok === "-h") return { action: "help" }
    if (tok === "--enable") {
      enableAfterInstall = true
      continue
    }
    if (tok === "--all") {
      allPlugins = true
      continue
    }
    if (tok === "--allow-unsigned-local") {
      allowUnsignedLocal = true
      installOrigin = installOrigin ?? "local"
      continue
    }
    if (tok === "--origin") {
      const next = args[i + 1]?.trim().toLowerCase()
      if (!next || !VALID_ORIGINS_SET.has(next)) {
        return {
          action: "error",
          message: `Invalid --origin '${next ?? ""}' (expected: local, remote, swarm, or marketplace).`,
          json
        }
      }
      installOrigin = next as PluginInstallOrigin
      i += 1
      continue
    }
    if (tok.startsWith("--origin=")) {
      const val = tok.slice("--origin=".length).trim().toLowerCase()
      if (!VALID_ORIGINS_SET.has(val)) {
        return {
          action: "error",
          message: `Invalid --origin '${val}' (expected: local, remote, swarm, or marketplace).`,
          json
        }
      }
      installOrigin = val as PluginInstallOrigin
      continue
    }
    if (tok === "--scope") {
      const next = args[i + 1]?.trim().toLowerCase()
      if (!next || !VALID_SCOPES_SET.has(next)) {
        return {
          action: "error",
          message: `Invalid --scope '${next ?? ""}' (expected: user, profile, admin, or workspace).`,
          json
        }
      }
      scope = next as PluginConfigScope
      i += 1
      continue
    }
    if (tok.startsWith("--scope=")) {
      const val = tok.slice("--scope=".length).trim().toLowerCase()
      if (!VALID_SCOPES_SET.has(val)) {
        return {
          action: "error",
          message: `Invalid --scope '${val}' (expected: user, profile, admin, or workspace).`,
          json
        }
      }
      scope = val as PluginConfigScope
      continue
    }
    if (tok === "--ablation") {
      const next = args[i + 1]?.trim().toLowerCase()
      if (!next) {
        return {
          action: "error",
          message: "Flag '--ablation' requires a value (expected: with-without).",
          json
        }
      }
      ablation = next
      i += 1
      continue
    }
    if (tok.startsWith("--ablation=")) {
      ablation = tok.slice("--ablation=".length).trim().toLowerCase()
      continue
    }
    if (tok === "--suite") {
      const next = args[i + 1]?.trim()
      if (!next) {
        return {
          action: "error",
          message: "Flag '--suite' requires a benchmark suite file path.",
          json
        }
      }
      suitePath = next
      i += 1
      continue
    }
    if (tok.startsWith("--suite=")) {
      suitePath = tok.slice("--suite=".length).trim()
      if (!suitePath) {
        return {
          action: "error",
          message: "Flag '--suite' requires a benchmark suite file path.",
          json
        }
      }
      continue
    }
    if (tok.startsWith("-")) {
      return {
        action: "error",
        message: `Unknown flag '${tok}'. Run 'psi plugin --help' for usage.`,
        json
      }
    }
    positional.push(tok)
  }

  switch (sub) {
    case "list":
    case "ls":
      return { action: "list", json }

    case "inspect":
    case "get":
    case "show": {
      const pluginId = positional[0]?.trim().toLowerCase() ?? ""
      if (!isValidPluginId(pluginId)) {
        return {
          action: "error",
          message: "psi plugin inspect requires a valid '<namespace>/<name>' plugin ID.",
          json
        }
      }
      return { action: "inspect", pluginId, json }
    }

    case "install":
    case "add": {
      const sourcePath = positional[0]?.trim() ?? ""
      if (!sourcePath) {
        return {
          action: "error",
          message: "psi plugin install requires a local plugin directory path.",
          json
        }
      }
      return {
        action: "install",
        sourcePath,
        enableAfterInstall,
        ...(installOrigin !== undefined ? { origin: installOrigin } : {}),
        ...(allowUnsignedLocal !== undefined ? { allowUnsignedLocal } : {}),
        json
      }
    }

    case "enable":
    case "disable": {
      if (allPlugins || positional[0]?.trim().toLowerCase() === "all") {
        return {
          action: sub,
          pluginId: "*",
          all: true,
          scope,
          json
        }
      }
      const pluginId = positional[0]?.trim().toLowerCase() ?? ""
      if (!isValidPluginId(pluginId)) {
        return {
          action: "error",
          message: `psi plugin ${sub} requires '<namespace>/<name>' or '--all'.`,
          json
        }
      }
      return {
        action: sub,
        pluginId,
        scope,
        json
      }
    }

    case "reset-defaults":
    case "reset": {
      return {
        action: "reset-defaults",
        json
      }
    }

    case "approve": {
      const capabilityKey = positional[0]?.trim() ?? ""
      if (!capabilityKey) {
        return {
          action: "error",
          message:
            "psi plugin approve requires '<namespace>/<name>:<kind>:<capabilityId>' (e.g. acme/linter:hook:pre-tool-1).",
          json
        }
      }
      return {
        action: "approve",
        capabilityKey,
        json
      }
    }

    case "remove":
    case "uninstall":
    case "rm": {
      const pluginId = positional[0]?.trim().toLowerCase() ?? ""
      if (!isValidPluginId(pluginId)) {
        return {
          action: "error",
          message: "psi plugin remove requires a valid '<namespace>/<name>' plugin ID.",
          json
        }
      }
      return {
        action: "remove",
        pluginId,
        json
      }
    }

    case "validate": {
      const targetPath = positional[0]?.trim() || "."
      return {
        action: "validate",
        targetPath,
        json
      }
    }

    case "test": {
      const targetPath = positional[0]?.trim() || "."
      return {
        action: "test",
        targetPath,
        json
      }
    }

    case "eval": {
      const targetPath = positional[0]?.trim() || "."
      const resolvedAblation = ablation ?? "with-without"
      if (resolvedAblation !== "with-without") {
        return {
          action: "error",
          message: `Invalid --ablation '${resolvedAblation}' (Psionic Gym requires '--ablation with-without').`,
          json
        }
      }
      return {
        action: "eval",
        targetPath,
        ablation: "with-without",
        ...(suitePath ? { suitePath } : {}),
        json
      }
    }

    case "accept-program": {
      const programName = positional[0]?.trim() ?? ""
      if (!programName) {
        return {
          action: "error",
          message: "psi plugin accept-program requires '<name> [path]'.",
          json
        }
      }
      const executablePath = positional[1]?.trim() || undefined
      return {
        action: "accept-program",
        programName,
        ...(executablePath ? { executablePath } : {}),
        json
      }
    }

    case "list-programs": {
      return {
        action: "list-programs",
        json
      }
    }

    default:
      return {
        action: "error",
        message: `Unknown plugin subcommand '${sub}'. Run 'psi plugin --help' for usage.`,
        json
      }
  }
}

function persistWorkspacePluginEnablement(cwd: string, pluginId: string, enabled: boolean): string {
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

function formatEntrySummaryLine(entry: ReconciledPluginEntry): string {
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

function emitValidateOutcome(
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

function emitTestOutcome(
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

function emitEvalOutcome(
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

/**
 * Synchronous `psi plugin` CLI controller (100% backward-compatible with M1 callers,
 * plus synchronous execution support for `validate | test | eval`).
 */
export function runPluginCli(
  argv: ReadonlyArray<string>,
  options: RunPluginCliOptions = {}
): number {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const writeOut = options.writeStdout ?? ((s: string) => process.stdout.write(s))
  const writeErr = options.writeStderr ?? ((s: string) => process.stderr.write(s))
  const parsed = parsePluginCliArgs(argv)

  const emitJson = (payload: unknown): void => {
    writeOut(`${JSON.stringify(payload, null, 2)}\n`)
  }
  const emitError = (err: unknown, asJson: boolean): number => {
    const message = err instanceof Error ? err.message : String(err)
    if (asJson) {
      emitJson({ ok: false, error: message })
    } else {
      writeErr(`Error: ${message}\n`)
    }
    return 1
  }

  if (parsed.action === "help") {
    writeOut(`${formatPluginCliHelp()}\n`)
    return 0
  }

  if (parsed.action === "error") {
    return emitError(parsed.message, parsed.json)
  }

  try {
    switch (parsed.action) {
      case "list": {
        const catalog = reconcilePlugins({
          cwd,
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          includeBundledCoreCatalog: true
        })
        const existingIds = new Set(catalog.entries.map((e) => e.snapshot.pluginId))
        const availableDefaults = buildUninstalledDefaultCatalogEntries(existingIds)
        if (parsed.json) {
          emitJson({
            ok: true,
            plugins: catalog.entries.map((e) => ({
              pluginId: e.snapshot.pluginId,
              version: e.snapshot.version,
              releaseDigest: e.snapshot.releaseDigest,
              trustTier: e.snapshot.trustTier,
              sourceFormat: e.snapshot.sourceFormat,
              installed: e.installed,
              enabled: e.enabled,
              decidingScope: e.decidingScope,
              integrityOk: e.integrityOk,
              startupEstimatedTokens: e.snapshot.startupEstimatedTokens,
              quarantineState: e.snapshot.quarantineState
            })),
            defaultCatalog: availableDefaults.map((e) => ({
              catalog: "psionic-defaults",
              pluginId: e.snapshot.pluginId,
              version: e.snapshot.version,
              releaseDigest: e.snapshot.releaseDigest,
              trustTier: e.snapshot.trustTier,
              startupEstimatedTokens: e.snapshot.startupEstimatedTokens,
              description:
                listDefaultFirstPartyCatalog().find((d) => d.pluginId === e.snapshot.pluginId)
                  ?.manifest.description ?? ""
            })),
            blockedUninstalledWorkspacePlugins: catalog.blockedUninstalledWorkspacePlugins,
            warnings: catalog.warnings
          })
          return 0
        }

        if (catalog.entries.length === 0) {
          writeOut("No plugins installed or discovered.\n")
        } else {
          writeOut(`Plugins (${catalog.entries.length}):\n`)
          for (const entry of catalog.entries) {
            writeOut(`${formatEntrySummaryLine(entry)}\n`)
          }
        }
        if (availableDefaults.length > 0) {
          writeOut(
            `Available psionic-defaults (${availableDefaults.map((d) => d.snapshot.pluginId).join(", ")}) — install with 'psi plugin install <id> --enable'.\n`
          )
        }
        return 0
      }

      case "inspect": {
        const catalog = reconcilePlugins({
          cwd,
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          includeBundledCoreCatalog: true
        })
        const entry = catalog.entries.find((e) => e.snapshot.pluginId === parsed.pluginId)
        if (!entry) {
          return emitError(`Plugin '${parsed.pluginId}' not found.`, parsed.json)
        }
        if (parsed.json) {
          emitJson({
            ok: true,
            installed: entry.installed,
            enabled: entry.enabled,
            decidingScope: entry.decidingScope,
            integrityOk: entry.integrityOk,
            blobDir: entry.blobDir,
            grant: entry.grant,
            snapshot: entry.snapshot,
            effectiveCapabilities: entry.effectiveSnapshot.capabilities
          })
          return 0
        }

        const snap = entry.snapshot
        const lines: Array<string> = [
          `${snap.pluginId} v${snap.version}`,
          `  Digest:     ${snap.releaseDigest}`,
          `  Tier:       ${snap.trustTier} (${snap.sourceFormat})`,
          `  Status:     ${entry.installed ? (entry.enabled ? "enabled" : "installed (disabled)") : "uninstalled"} (scope: ${entry.decidingScope})`,
          `  Integrity:  ${entry.integrityOk ? "verified" : `failed (${entry.integrityReason ?? "tampered"})`}`,
          `  Tokens:     ~${snap.startupEstimatedTokens} estimated startup tokens`,
          `  Quarantine: ${snap.quarantineState.status}`
        ]
        for (const item of snap.quarantineState.pendingItems) {
          lines.push(
            `    - ${item.capabilityKey} [${item.sha256.slice(0, 12)}] (${item.markerFile}): ${item.reason}`
          )
        }
        writeOut(`${lines.join("\n")}\n`)
        return 0
      }

      case "install": {
        const bundledDefaultDir = !fs.existsSync(path.resolve(cwd, parsed.sourcePath))
          ? resolveDefaultFirstPartyPluginDir(parsed.sourcePath)
          : undefined
        const installed = bundledDefaultDir
          ? installDefaultFirstPartyPlugin(parsed.sourcePath, {
              homeDir,
              pluginsRootDir: options.pluginsRootDir,
              enable: parsed.enableAfterInstall,
              approveCapabilities: parsed.enableAfterInstall
            })
          : installPluginFromDirectory(path.resolve(cwd, parsed.sourcePath), {
              homeDir,
              pluginsRootDir: options.pluginsRootDir,
              ...(parsed.origin !== undefined ? { origin: parsed.origin } : {}),
              ...(parsed.allowUnsignedLocal !== undefined
                ? { allowUnsignedLocal: parsed.allowUnsignedLocal }
                : {}),
              ...(options.trustedFirstPartySigners !== undefined
                ? { trustedFirstPartySigners: options.trustedFirstPartySigners }
                : {}),
              ...(options.requireSignatureForRemoteOrigin !== undefined
                ? { requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin }
                : {})
            })
        if (!bundledDefaultDir && parsed.enableAfterInstall) {
          setHostPluginEnablement(
            {
              pluginId: installed.snapshot.pluginId,
              scope: "user",
              enabled: true
            },
            { homeDir, pluginsRootDir: options.pluginsRootDir }
          )
        }
        if (parsed.json) {
          emitJson({
            ok: true,
            enabled: parsed.enableAfterInstall,
            deduplicated: installed.deduplicated,
            blobDir: installed.blobDir,
            ignoredExecutableEntrypoints: installed.ignoredExecutableEntrypoints,
            warnings: installed.warnings,
            snapshot: installed.snapshot
          })
          return 0
        }

        writeOut(
          `Installed ${installed.snapshot.pluginId}@${installed.snapshot.version} (${installed.snapshot.releaseDigest.slice(0, 12)}, tier=${installed.snapshot.trustTier}, ~${installed.snapshot.startupEstimatedTokens} tok)${parsed.enableAfterInstall ? " [enabled]" : " [disabled — run 'psi plugin enable' to activate]"}.\n`
        )
        if (installed.snapshot.quarantineState.pendingItems.length > 0) {
          writeOut(
            `Quarantined ${installed.snapshot.quarantineState.pendingItems.length} executable capability item(s); review with 'psi plugin inspect ${installed.snapshot.pluginId}' and approve via 'psi plugin approve <key>'.\n`
          )
        }
        return 0
      }

      case "enable":
      case "disable": {
        const enableFlag = parsed.action === "enable"
        if (parsed.all) {
          const catalogBefore = reconcilePlugins({
            cwd,
            homeDir,
            pluginsRootDir: options.pluginsRootDir,
            includeBundledCoreCatalog: true
          })
          if (enableFlag) {
            enableAllPlugins({ homeDir, pluginsRootDir: options.pluginsRootDir })
          } else {
            disableAllPlugins({
              homeDir,
              pluginsRootDir: options.pluginsRootDir,
              extraPluginIds: catalogBefore.entries.map((e) => e.snapshot.pluginId)
            })
          }
          const catalogAfter = reconcilePlugins({
            cwd,
            homeDir,
            pluginsRootDir: options.pluginsRootDir,
            includeBundledCoreCatalog: true
          })
          const activeCount = catalogAfter.activeSnapshots.length
          if (parsed.json) {
            emitJson({
              ok: true,
              all: true,
              enabled: enableFlag,
              activeCount,
              bareModelMode: activeCount === 0
            })
          } else if (enableFlag) {
            writeOut(`Enabled all extensions (${activeCount} active).\n`)
          } else {
            writeOut("Disabled all extensions (bare model mode active; 0 extensions enabled).\n")
          }
          return 0
        }
        if (parsed.scope === "workspace") {
          const ledger = loadHostTrustLedger({
            homeDir,
            pluginsRootDir: options.pluginsRootDir
          })
          if (
            enableFlag &&
            !ledger.installed[parsed.pluginId] &&
            !isVirtualBundledPluginId(parsed.pluginId)
          ) {
            throw new PluginTrustStoreError({
              reason: "plugin_not_installed",
              pluginId: parsed.pluginId,
              message: `Cannot enable uninstalled plugin '${parsed.pluginId}' in workspace scope; install it first.`
            })
          }
          const settingsFile = persistWorkspacePluginEnablement(cwd, parsed.pluginId, enableFlag)
          if (parsed.json) {
            emitJson({
              ok: true,
              pluginId: parsed.pluginId,
              enabled: enableFlag,
              scope: "workspace",
              settingsFile
            })
          } else {
            writeOut(
              `${enableFlag ? "Enabled" : "Disabled"} ${parsed.pluginId} in workspace scope (${settingsFile}).\n`
            )
          }
          return 0
        }

        setHostPluginEnablement(
          {
            pluginId: parsed.pluginId,
            scope: parsed.scope,
            enabled: enableFlag
          },
          { homeDir, pluginsRootDir: options.pluginsRootDir }
        )
        if (parsed.json) {
          emitJson({
            ok: true,
            pluginId: parsed.pluginId,
            enabled: enableFlag,
            scope: parsed.scope
          })
        } else {
          writeOut(
            `${enableFlag ? "Enabled" : "Disabled"} ${parsed.pluginId} in ${parsed.scope} scope.\n`
          )
        }
        return 0
      }

      case "reset-defaults": {
        resetDefaultPluginEnablement({
          homeDir,
          pluginsRootDir: options.pluginsRootDir
        })
        const catalogAfter = reconcilePlugins({
          cwd,
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          includeBundledCoreCatalog: true
        })
        if (parsed.json) {
          emitJson({
            ok: true,
            resetDefaults: true,
            activeCount: catalogAfter.activeSnapshots.length
          })
        } else {
          writeOut(
            `Restored default extension settings (${catalogAfter.activeSnapshots.length} active).\n`
          )
        }
        return 0
      }

      case "approve": {
        const approved = approvePluginCapability(parsed.capabilityKey, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir
        })
        if (parsed.json) {
          emitJson({
            ok: true,
            capabilityKey: approved.capabilityKey,
            approvedSha256: approved.approvedSha256,
            quarantineState: approved.snapshot.quarantineState
          })
        } else {
          writeOut(
            `Approved ${approved.capabilityKey} at digest ${approved.approvedSha256.slice(0, 12)} (status: ${approved.snapshot.quarantineState.status}).\n`
          )
        }
        return 0
      }

      case "remove": {
        const res = uninstallPlugin(parsed.pluginId, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir
        })
        if (!res.removed) {
          return emitError(`Plugin '${parsed.pluginId}' is not installed.`, parsed.json)
        }
        if (parsed.json) {
          emitJson({
            ok: true,
            pluginId: parsed.pluginId,
            removed: true,
            releaseDigest: res.releaseDigest
          })
        } else {
          writeOut(`Removed ${parsed.pluginId}.\n`)
        }
        return 0
      }

      case "validate": {
        const virtualMatch = findVirtualBundledCorePlugin(parsed.targetPath)
        const virtualDir = virtualMatch?.spec.dirName
          ? path.join(resolveBundledFirstPartyRootDir(), virtualMatch.spec.dirName)
          : undefined
        const resolvedTarget =
          resolveDefaultFirstPartyPluginDir(parsed.targetPath) ??
          (virtualDir && fs.existsSync(path.join(virtualDir, "openagents-plugin.json"))
            ? virtualDir
            : undefined) ??
          path.resolve(cwd, parsed.targetPath)
        const report = validateCandidatePluginSync(resolvedTarget, options.validateOptions)
        return emitValidateOutcome(report, parsed.json, writeOut, writeErr)
      }

      case "test": {
        const resolvedTarget =
          resolveDefaultFirstPartyPluginDir(parsed.targetPath) ??
          path.resolve(cwd, parsed.targetPath)
        const report = testCandidatePluginSync(resolvedTarget, options.testOptions)
        return emitTestOutcome(report, parsed.json, writeOut, writeErr)
      }

      case "eval": {
        const resolvedTarget =
          resolveDefaultFirstPartyPluginDir(parsed.targetPath) ??
          path.resolve(cwd, parsed.targetPath)
        const resolvedSuite = parsed.suitePath ? path.resolve(cwd, parsed.suitePath) : undefined
        const report = evaluateCandidatePluginWithWithoutSync(resolvedTarget, {
          ablation: parsed.ablation,
          ...(resolvedSuite
            ? { suitePath: resolvedSuite }
            : options.evalOptions?.suitePath
              ? { suitePath: options.evalOptions.suitePath }
              : {}),
          ...(options.evalOptions?.suite ? { suite: options.evalOptions.suite } : {}),
          ...(options.evalOptions?.baselinePlugins
            ? { baselinePlugins: options.evalOptions.baselinePlugins }
            : {}),
          ...(options.evalOptions?.priorEvalReceipts
            ? { priorEvalReceipts: options.evalOptions.priorEvalReceipts }
            : {}),
          ...(options.evalOptions?.restraintThreshold !== undefined
            ? { restraintThreshold: options.evalOptions.restraintThreshold }
            : {}),
          ...(options.evalOptions?.evaluatorPubkey
            ? { evaluatorPubkey: options.evalOptions.evaluatorPubkey }
            : {}),
          ...(options.evalOptions?.createdAtSec !== undefined
            ? { createdAtSec: options.evalOptions.createdAtSec }
            : {}),
          ...(options.evalOptions?.validatesClaimEventId !== undefined
            ? { validatesClaimEventId: options.evalOptions.validatesClaimEventId }
            : {}),
          ...(options.evalOptions?.bountySchedule !== undefined
            ? { bountySchedule: options.evalOptions.bountySchedule }
            : {}),
          ...(options.evalOptions?.sequentialStopping
            ? { sequentialStopping: options.evalOptions.sequentialStopping }
            : {})
        })
        return emitEvalOutcome(report, parsed.json, writeOut, writeErr)
      }

      case "accept-program": {
        const accepted = acceptProgramBinaryPin(parsed.programName, parsed.executablePath, {
          cwd,
          homeDir,
          ...(options.pinsFilePath ? { pinsFilePath: options.pinsFilePath } : {}),
          ...(options.pathEnv !== undefined ? { pathEnv: options.pathEnv } : {})
        })
        if (parsed.json) {
          emitJson({
            ok: true,
            programName: accepted.programName,
            realpath: accepted.record.realpath,
            sha256: accepted.record.sha256,
            record: accepted.record
          })
        } else {
          writeOut(
            `Accepted program '${accepted.programName}' -> ${accepted.record.realpath} (sha256:${accepted.record.sha256.slice(0, 16)}…).\n`
          )
        }
        return 0
      }

      case "list-programs": {
        const programs = listAcceptedProgramPins({
          homeDir,
          ...(options.pinsFilePath ? { pinsFilePath: options.pinsFilePath } : {})
        })
        if (parsed.json) {
          emitJson({ ok: true, programs })
        } else if (programs.length === 0) {
          writeOut("No custom programs pinned.\n")
        } else {
          writeOut(`Accepted programs (${programs.length}):\n`)
          for (const entry of programs) {
            writeOut(
              `  ${entry.programName} -> ${entry.record.realpath} [sha256:${entry.record.sha256.slice(0, 16)}…]\n`
            )
          }
        }
        return 0
      }
    }
  } catch (err) {
    return emitError(err, parsed.json)
  }
}

/**
 * Full Effect-native `psi plugin` CLI controller running `validate | test | eval` over
 * out-of-thread `ModWorkerSupervisor` (`worker_threads`), `RollbackToolRegistry` round-trips,
 * and live Stage-4 `Jev` `routeTurnCapabilityShortlist`.
 */
export const runPluginCliEffect = (
  argv: ReadonlyArray<string>,
  options: RunPluginCliOptions = {}
): Effect.Effect<number, never, PluginEvalRunnerService> =>
  Effect.gen(function* () {
    const cwd = path.resolve(options.cwd ?? process.cwd())
    const writeOut = options.writeStdout ?? ((s: string) => process.stdout.write(s))
    const writeErr = options.writeStderr ?? ((s: string) => process.stderr.write(s))
    const parsed = parsePluginCliArgs(argv)
    const evalRunner = yield* PluginEvalRunnerService

    const emitErr = (err: unknown, asJson: boolean): number => {
      const message = err instanceof Error ? err.message : String(err)
      if (asJson) {
        writeOut(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`)
      } else {
        writeErr(`Error: ${message}\n`)
      }
      return 1
    }

    if (parsed.action === "validate") {
      const virtualMatch = findVirtualBundledCorePlugin(parsed.targetPath)
      const virtualDir = virtualMatch?.spec.dirName
        ? path.join(resolveBundledFirstPartyRootDir(), virtualMatch.spec.dirName)
        : undefined
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ??
        (virtualDir && fs.existsSync(path.join(virtualDir, "openagents-plugin.json"))
          ? virtualDir
          : undefined) ??
        path.resolve(cwd, parsed.targetPath)
      const report = yield* evalRunner.validate(resolvedTarget, options.validateOptions)
      return emitValidateOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "test") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ?? path.resolve(cwd, parsed.targetPath)
      const report = yield* evalRunner.test(resolvedTarget, options.testOptions)
      return emitTestOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "eval") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ?? path.resolve(cwd, parsed.targetPath)
      const resolvedSuite = parsed.suitePath ? path.resolve(cwd, parsed.suitePath) : undefined
      const evalExit = yield* Effect.result(
        evalRunner.evaluateWithWithout(resolvedTarget, {
          ...options.evalOptions,
          ablation: parsed.ablation,
          ...(resolvedSuite ? { suitePath: resolvedSuite } : {})
        })
      )
      if (evalExit._tag === "Failure") {
        return emitErr(evalExit.failure, parsed.json)
      }
      return emitEvalOutcome(evalExit.success, parsed.json, writeOut, writeErr)
    }

    return runPluginCli(argv, options)
  })

export async function runPluginCliAsync(
  argv: ReadonlyArray<string>,
  options: RunPluginCliOptions = {}
): Promise<number> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const writeOut = options.writeStdout ?? ((s: string) => process.stdout.write(s))
  const writeErr = options.writeStderr ?? ((s: string) => process.stderr.write(s))
  const parsed = parsePluginCliArgs(argv)

  const emitErr = (err: unknown, asJson: boolean): number => {
    const message = err instanceof Error ? err.message : String(err)
    if (asJson) {
      writeOut(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`)
    } else {
      writeErr(`Error: ${message}\n`)
    }
    return 1
  }

  try {
    if (parsed.action === "validate") {
      const virtualMatch = findVirtualBundledCorePlugin(parsed.targetPath)
      const virtualDir = virtualMatch?.spec.dirName
        ? path.join(resolveBundledFirstPartyRootDir(), virtualMatch.spec.dirName)
        : undefined
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ??
        (virtualDir && fs.existsSync(path.join(virtualDir, "openagents-plugin.json"))
          ? virtualDir
          : undefined) ??
        path.resolve(cwd, parsed.targetPath)
      const report = await validateCandidatePlugin(resolvedTarget, options.validateOptions)
      return emitValidateOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "test") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ?? path.resolve(cwd, parsed.targetPath)
      const report = await testCandidatePlugin(resolvedTarget, options.testOptions)
      return emitTestOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "eval") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath) ?? path.resolve(cwd, parsed.targetPath)
      const resolvedSuite = parsed.suitePath ? path.resolve(cwd, parsed.suitePath) : undefined
      const report = await evaluateCandidatePluginWithWithout(resolvedTarget, {
        ...options.evalOptions,
        ablation: parsed.ablation,
        ...(resolvedSuite ? { suitePath: resolvedSuite } : {})
      })
      return emitEvalOutcome(report, parsed.json, writeOut, writeErr)
    }
  } catch (err) {
    return emitErr(err, "json" in parsed && Boolean(parsed.json))
  }

  return runPluginCli(argv, options)
}
