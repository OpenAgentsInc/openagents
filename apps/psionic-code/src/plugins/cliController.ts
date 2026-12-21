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
import {
  findVirtualBundledCorePlugin,
  type VirtualBundledPluginEntry
} from "./bundledCoreCatalog.ts"
import { runPluginCliBoundary } from "./capCli.ts"
import {
  collectUnreconciledInstalledPlugins,
  emitEvalOutcome,
  emitPromoteOutcome,
  emitTestOutcome,
  emitValidateOutcome,
  formatBlockedEntrySummaryLine,
  formatEntrySummaryLine,
  formatPluginCliHelp,
  persistWorkspacePluginEnablement,
  resolveInstalledPluginForInspect
} from "./cliFormatters.ts"
export { formatPluginCliHelp }
import {
  PluginEvalRunnerLayer,
  PluginEvalRunnerService,
  evaluateCandidatePluginWithWithoutSync,
  testCandidatePluginSync,
  validateCandidatePluginSync,
  type EvaluateCandidatePluginOptions,
  type PluginValidateReport,
  type PromoteCandidatePluginOptions,
  type TestCandidatePluginOptions,
  type ValidateCandidatePluginOptions
} from "./eval/runner.ts"

export { PluginEvalRunnerLayer, PluginEvalRunnerService }
import { isValidPluginId } from "./manifest.ts"
import { PLUGIN_CONFIG_SCOPES, type PluginConfigScope } from "./namespaceResolver.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins,
  uninstallPlugin,
  type PluginInstallOrigin
} from "./reconciler.ts"
import {
  installRemoteSwarmPluginEffect,
  isRemoteSwarmPluginSource,
  publishPluginDirectoryEffect,
  type SwarmPluginNetworkOptions
} from "./swarmInstallPublish.ts"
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
  | "promote"
  | "publish"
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
      readonly relayUrls: ReadonlyArray<string>
      readonly blossomUrls: ReadonlyArray<string>
      readonly expectedSignerPubkey?: string | undefined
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
      readonly heldoutSuitePath?: string | undefined
      readonly promote?: boolean | undefined
      readonly json: boolean
    }
  | {
      readonly action: "promote"
      readonly targetPath: string
      readonly suitePath?: string | undefined
      readonly heldoutSuitePath?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "publish"
      readonly targetPath: string
      readonly relayUrls: ReadonlyArray<string>
      readonly blossomUrls: ReadonlyArray<string>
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
  readonly promoteOptions?: PromoteCandidatePluginOptions | undefined
  readonly swarmOptions?: SwarmPluginNetworkOptions | undefined
}

const VALID_SCOPES_SET = new Set<string>(PLUGIN_CONFIG_SCOPES)
const VALID_ORIGINS_SET = new Set<string>(["local", "remote", "swarm", "marketplace"])

type ResolvedPluginValidateTarget =
  | { readonly kind: "dir"; readonly resolvedDir: string }
  | { readonly kind: "virtual"; readonly entry: VirtualBundledPluginEntry }
  | { readonly kind: "missing"; readonly resolvedDir: string; readonly error: string }

function resolvePluginValidateTarget(
  rawTarget: string,
  options: {
    readonly cwd: string
    readonly homeDir: string
    readonly pluginsRootDir?: string | undefined
  }
): ResolvedPluginValidateTarget {
  const directPath = path.resolve(options.cwd, rawTarget)
  if (fs.existsSync(directPath)) {
    return { kind: "dir", resolvedDir: directPath }
  }

  const catalogOpts = { homeDir: options.homeDir, pluginsRootDir: options.pluginsRootDir }
  const defaultDir = resolveDefaultFirstPartyPluginDir(rawTarget, catalogOpts)
  if (defaultDir && fs.existsSync(defaultDir)) {
    return { kind: "dir", resolvedDir: defaultDir }
  }

  const normalizedId = rawTarget.trim().toLowerCase()
  const virtualMatch = findVirtualBundledCorePlugin(normalizedId)
  if (virtualMatch?.spec.dirName) {
    const virtualDir = path.join(resolveBundledFirstPartyRootDir(), virtualMatch.spec.dirName)
    if (fs.existsSync(path.join(virtualDir, "openagents-plugin.json"))) {
      return { kind: "dir", resolvedDir: virtualDir }
    }
  }

  const catalog = reconcilePlugins({
    cwd: options.cwd,
    homeDir: options.homeDir,
    pluginsRootDir: options.pluginsRootDir,
    includeBundledCoreCatalog: true
  })
  const installedEntry = catalog.entries.find((e) => e.snapshot.pluginId === normalizedId)
  if (installedEntry?.blobDir && fs.existsSync(installedEntry.blobDir)) {
    return { kind: "dir", resolvedDir: installedEntry.blobDir }
  }
  const ledgerInstalled = loadHostTrustLedger({
    homeDir: options.homeDir,
    pluginsRootDir: options.pluginsRootDir
  }).installed[normalizedId]
  if (ledgerInstalled?.blobDir && fs.existsSync(ledgerInstalled.blobDir)) {
    return { kind: "dir", resolvedDir: ledgerInstalled.blobDir }
  }

  if (virtualMatch) {
    return { kind: "virtual", entry: virtualMatch }
  }

  if (isValidPluginId(normalizedId)) {
    return {
      kind: "missing",
      resolvedDir: directPath,
      error: `Plugin '${rawTarget}' is not installed and directory '${directPath}' does not exist. 'psi plugin validate' expects a plugin directory path or an installed plugin ID (<namespace>/<name>); did you mean 'psi plugin inspect ${normalizedId}' or 'psi plugin list'?`
    }
  }

  return {
    kind: "missing",
    resolvedDir: directPath,
    error: `Plugin directory '${directPath}' does not exist. 'psi plugin validate' expects a plugin directory path or an installed '<namespace>/<name>' plugin ID (run 'psi plugin list' to see installed plugins, or 'psi plugin inspect <namespace>/<name>' to inspect metadata).`
  }
}

function buildVirtualBundledValidateReport(entry: VirtualBundledPluginEntry): PluginValidateReport {
  return {
    ok: true,
    pluginDir: `bundled://${entry.pluginId}`,
    pluginId: entry.manifest.pluginId,
    version: entry.manifest.version,
    trustTier: entry.manifest.trustTier,
    releaseDigest: entry.releaseDigest,
    startupEstimatedTokens: entry.manifest.startupEstimatedTokens,
    manifestValid: true,
    skillScanPassed: true,
    hooksSchemaValid: true,
    skillsGuardV19: {
      version: "skills-guard-v19",
      passed: true,
      scannedFiles: [],
      criticalCount: 0,
      warningCount: 0,
      findings: []
    },
    smokeTest: {
      passed: true,
      pluginId: entry.manifest.pluginId,
      modsLoaded: 0,
      toolsSmokeTested: 0,
      hangsDetected: 0,
      stallsDetected: 0,
      isolationProbe: null,
      toolResults: [],
      errors: []
    },
    errors: []
  }
}

function buildMissingPluginValidateReport(
  resolvedDir: string,
  error: string
): PluginValidateReport {
  return {
    ok: false,
    pluginDir: resolvedDir,
    pluginId: null,
    version: null,
    trustTier: null,
    releaseDigest: null,
    startupEstimatedTokens: 0,
    manifestValid: false,
    skillScanPassed: false,
    hooksSchemaValid: false,
    skillsGuardV19: null,
    smokeTest: null,
    errors: [error]
  }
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
  let heldoutSuitePath: string | undefined
  let promoteFlag = false
  let expectedSignerPubkey: string | undefined
  const relayUrls: Array<string> = []
  const blossomUrls: Array<string> = []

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
    if (tok === "--promote") {
      promoteFlag = true
      continue
    }
    if (tok === "--heldout-suite") {
      const next = args[i + 1]?.trim()
      if (!next) {
        return {
          action: "error",
          message: "Flag '--heldout-suite' requires a benchmark suite file path.",
          json
        }
      }
      heldoutSuitePath = next
      i += 1
      continue
    }
    if (tok.startsWith("--heldout-suite=")) {
      heldoutSuitePath = tok.slice("--heldout-suite=".length).trim()
      if (!heldoutSuitePath) {
        return {
          action: "error",
          message: "Flag '--heldout-suite' requires a benchmark suite file path.",
          json
        }
      }
      continue
    }
    if (tok === "--relay") {
      const next = args[i + 1]?.trim()
      if (!next) {
        return { action: "error", message: "Flag '--relay' requires a WebSocket relay URL.", json }
      }
      relayUrls.push(next)
      i += 1
      continue
    }
    if (tok.startsWith("--relay=")) {
      const val = tok.slice("--relay=".length).trim()
      if (!val) {
        return { action: "error", message: "Flag '--relay' requires a WebSocket relay URL.", json }
      }
      relayUrls.push(val)
      continue
    }
    if (tok === "--blossom") {
      const next = args[i + 1]?.trim()
      if (!next) {
        return { action: "error", message: "Flag '--blossom' requires a Blossom server URL.", json }
      }
      blossomUrls.push(next)
      i += 1
      continue
    }
    if (tok.startsWith("--blossom=")) {
      const val = tok.slice("--blossom=".length).trim()
      if (!val) {
        return { action: "error", message: "Flag '--blossom' requires a Blossom server URL.", json }
      }
      blossomUrls.push(val)
      continue
    }
    if (tok === "--expected-signer") {
      const next = args[i + 1]?.trim().toLowerCase()
      if (!next) {
        return {
          action: "error",
          message: "Flag '--expected-signer' requires a 64-hex pubkey.",
          json
        }
      }
      expectedSignerPubkey = next
      i += 1
      continue
    }
    if (tok.startsWith("--expected-signer=")) {
      expectedSignerPubkey = tok.slice("--expected-signer=".length).trim().toLowerCase()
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
        relayUrls,
        blossomUrls,
        ...(expectedSignerPubkey ? { expectedSignerPubkey } : {}),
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
        ...(heldoutSuitePath ? { heldoutSuitePath } : {}),
        ...(promoteFlag ? { promote: true } : {}),
        json
      }
    }

    case "promote": {
      const targetPath = positional[0]?.trim() || "."
      return {
        action: "promote",
        targetPath,
        ...(suitePath ? { suitePath } : {}),
        ...(heldoutSuitePath ? { heldoutSuitePath } : {}),
        json
      }
    }

    case "publish": {
      const targetPath = positional[0]?.trim() || "."
      return {
        action: "publish",
        targetPath,
        relayUrls,
        blossomUrls,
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
        const unreconciledInstalled = collectUnreconciledInstalledPlugins(catalog, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          trustedFirstPartySigners: options.trustedFirstPartySigners,
          requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin
        })
        for (const item of unreconciledInstalled) {
          existingIds.add(item.entry.snapshot.pluginId)
        }
        const catalogOpts = { homeDir, pluginsRootDir: options.pluginsRootDir }
        const availableDefaults = buildUninstalledDefaultCatalogEntries(existingIds, catalogOpts)
        const allCatalogItems = listDefaultFirstPartyCatalog(catalogOpts)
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
            ...(unreconciledInstalled.length > 0
              ? {
                  blockedInstalledPlugins: unreconciledInstalled.map((item) => ({
                    pluginId: item.entry.snapshot.pluginId,
                    version: item.entry.snapshot.version,
                    releaseDigest: item.entry.snapshot.releaseDigest,
                    trustTier: item.entry.snapshot.trustTier,
                    sourceFormat: item.entry.snapshot.sourceFormat,
                    installed: item.entry.installed,
                    enabled: item.entry.enabled,
                    blocked: item.blocked,
                    ...(item.blockedReason !== undefined ? { blockedReason: item.blockedReason } : {}),
                    decidingScope: item.entry.decidingScope,
                    integrityOk: item.entry.integrityOk,
                    startupEstimatedTokens: item.entry.snapshot.startupEstimatedTokens,
                    quarantineState: item.entry.snapshot.quarantineState
                  }))
                }
              : {}),
            defaultCatalog: availableDefaults.map((e) => ({
              catalog: "psionic-defaults",
              pluginId: e.snapshot.pluginId,
              version: e.snapshot.version,
              releaseDigest: e.snapshot.releaseDigest,
              trustTier: e.snapshot.trustTier,
              startupEstimatedTokens: e.snapshot.startupEstimatedTokens,
              description:
                allCatalogItems.find((d) => d.pluginId === e.snapshot.pluginId)?.manifest
                  .description ?? ""
            })),
            blockedUninstalledWorkspacePlugins: catalog.blockedUninstalledWorkspacePlugins,
            warnings: catalog.warnings
          })
          return 0
        }

        if (catalog.entries.length === 0 && unreconciledInstalled.length === 0) {
          writeOut("No plugins installed or discovered.\n")
        } else {
          if (catalog.entries.length > 0) {
            writeOut(`Plugins (${catalog.entries.length}):\n`)
            for (const entry of catalog.entries) {
              writeOut(`${formatEntrySummaryLine(entry)}\n`)
            }
          }
          if (unreconciledInstalled.length > 0) {
            writeOut(`Installed (blocked/unloaded) (${unreconciledInstalled.length}):\n`)
            for (const item of unreconciledInstalled) {
              writeOut(`${formatBlockedEntrySummaryLine(item)}\n`)
            }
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
          trustedFirstPartySigners: options.trustedFirstPartySigners,
          requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin,
          includeBundledCoreCatalog: true
        })
        const resolved = resolveInstalledPluginForInspect(parsed.pluginId, catalog, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          trustedFirstPartySigners: options.trustedFirstPartySigners,
          requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin
        })
        if (!resolved) {
          return emitError(`Plugin '${parsed.pluginId}' not found.`, parsed.json)
        }
        const { entry, blocked, blockedReason } = resolved
        if (parsed.json) {
          emitJson({
            ok: true,
            installed: entry.installed,
            enabled: entry.enabled,
            ...(blocked ? { blocked: true, blockedReason } : {}),
            decidingScope: entry.decidingScope,
            integrityOk: entry.integrityOk,
            ...(entry.integrityReason !== undefined
              ? { integrityReason: entry.integrityReason }
              : {}),
            blobDir: entry.blobDir,
            grant: entry.grant,
            snapshot: entry.snapshot,
            effectiveCapabilities: entry.effectiveSnapshot.capabilities
          })
          return 0
        }

        const snap = entry.snapshot
        const statusLabel = entry.installed
          ? entry.enabled
            ? "enabled"
            : blocked
              ? "installed (disabled; blocked)"
              : "installed (disabled)"
          : "uninstalled"
        const lines: Array<string> = [
          `${snap.pluginId} v${snap.version}`,
          `  Digest:     ${snap.releaseDigest}`,
          `  Tier:       ${snap.trustTier} (${snap.sourceFormat})`,
          `  Status:     ${statusLabel} (scope: ${entry.decidingScope})`,
          ...(blockedReason ? [`  Blocked:    ${blockedReason}`] : []),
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
        if (isRemoteSwarmPluginSource(parsed.sourcePath, cwd)) {
          return emitError(
            `Remote swarm install '${parsed.sourcePath}' requires async CLI execution (psi plugin install ${parsed.sourcePath}).`,
            parsed.json
          )
        }
        const bundledDefaultDir = !fs.existsSync(path.resolve(cwd, parsed.sourcePath))
          ? resolveDefaultFirstPartyPluginDir(parsed.sourcePath, {
              homeDir,
              pluginsRootDir: options.pluginsRootDir
            })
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
        const target = resolvePluginValidateTarget(parsed.targetPath, {
          cwd,
          homeDir,
          pluginsRootDir: options.pluginsRootDir
        })
        const report =
          target.kind === "virtual"
            ? buildVirtualBundledValidateReport(target.entry)
            : target.kind === "missing"
              ? buildMissingPluginValidateReport(target.resolvedDir, target.error)
              : validateCandidatePluginSync(target.resolvedDir, options.validateOptions)
        return emitValidateOutcome(report, parsed.json, writeOut, writeErr)
      }

      case "test": {
        const resolvedTarget =
          resolveDefaultFirstPartyPluginDir(parsed.targetPath, {
            homeDir,
            pluginsRootDir: options.pluginsRootDir
          }) ?? path.resolve(cwd, parsed.targetPath)
        const report = testCandidatePluginSync(resolvedTarget, options.testOptions)
        return emitTestOutcome(report, parsed.json, writeOut, writeErr)
      }

      case "eval": {
        if (parsed.promote) {
          return emitError(
            "Multi-trainer Psionic Gym promotion requires async CLI execution (psi plugin promote <dir> or runPluginCliEffect).",
            parsed.json
          )
        }
        const resolvedTarget =
          resolveDefaultFirstPartyPluginDir(parsed.targetPath, {
            homeDir,
            pluginsRootDir: options.pluginsRootDir
          }) ?? path.resolve(cwd, parsed.targetPath)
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

      case "promote":
      case "publish": {
        return emitError(
          `'psi plugin ${parsed.action}' requires async CLI execution (runPluginCliEffect / runPluginCliAsync).`,
          parsed.json
        )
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
    const homeDir = path.resolve(options.homeDir ?? os.homedir())
    const writeOut = options.writeStdout ?? ((s: string) => process.stdout.write(s))
    const writeErr = options.writeStderr ?? ((s: string) => process.stderr.write(s))
    const parsed = parsePluginCliArgs(argv)
    const evalRunner = yield* PluginEvalRunnerService
    const catalogOpts = { homeDir, pluginsRootDir: options.pluginsRootDir }

    const emitErr = (err: unknown, asJson: boolean): number => {
      const message = err instanceof Error ? err.message : String(err)
      if (asJson) {
        writeOut(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`)
      } else {
        writeErr(`Error: ${message}\n`)
      }
      return 1
    }

    if (
      parsed.action === "install" &&
      (isRemoteSwarmPluginSource(parsed.sourcePath, cwd) ||
        ((parsed.relayUrls.length > 0 ||
          parsed.blossomUrls.length > 0 ||
          (options.swarmOptions?.relayUrls?.length ?? 0) > 0 ||
          (options.swarmOptions?.blossomUrls?.length ?? 0) > 0) &&
          !fs.existsSync(path.resolve(cwd, parsed.sourcePath)) &&
          !resolveDefaultFirstPartyPluginDir(parsed.sourcePath, catalogOpts)))
    ) {
      const mergedRelays = [...parsed.relayUrls, ...(options.swarmOptions?.relayUrls ?? [])]
      const mergedBlossom = [...parsed.blossomUrls, ...(options.swarmOptions?.blossomUrls ?? [])]
      const remoteExit = yield* Effect.result(
        installRemoteSwarmPluginEffect(parsed.sourcePath, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          ...options.swarmOptions,
          ...(mergedRelays.length > 0 ? { relayUrls: mergedRelays } : {}),
          ...(mergedBlossom.length > 0 ? { blossomUrls: mergedBlossom } : {}),
          ...(parsed.expectedSignerPubkey
            ? { expectedEd25519SignerPubkey: parsed.expectedSignerPubkey }
            : options.swarmOptions?.expectedEd25519SignerPubkey
              ? { expectedEd25519SignerPubkey: options.swarmOptions.expectedEd25519SignerPubkey }
              : {}),
          ...(options.trustedFirstPartySigners !== undefined
            ? { trustedFirstPartySigners: options.trustedFirstPartySigners }
            : {}),
          ...(options.requireSignatureForRemoteOrigin !== undefined
            ? { requireSignatureForRemoteOrigin: options.requireSignatureForRemoteOrigin }
            : {})
        })
      )
      if (remoteExit._tag === "Failure") {
        return emitErr(remoteExit.failure, parsed.json)
      }
      const { installed, verifiedArchive, nipExtCoord } = remoteExit.success
      if (parsed.enableAfterInstall) {
        setHostPluginEnablement(
          { pluginId: installed.snapshot.pluginId, scope: "user", enabled: true },
          catalogOpts
        )
      }
      if (parsed.json) {
        writeOut(
          `${JSON.stringify(
            {
              ok: true,
              enabled: parsed.enableAfterInstall,
              deduplicated: installed.deduplicated,
              blobDir: installed.blobDir,
              archiveReleaseDigest: verifiedArchive.releaseDigest,
              bep52PiecesRoot: verifiedArchive.bep52PiecesRoot,
              sourceKind: verifiedArchive.sourceKind,
              nipExtCoord,
              snapshot: installed.snapshot
            },
            null,
            2
          )}\n`
        )
        return 0
      }
      writeOut(
        `Installed ${installed.snapshot.pluginId}@${installed.snapshot.version} from ${verifiedArchive.sourceKind} (${installed.snapshot.releaseDigest.slice(0, 12)}, btmh:${verifiedArchive.bep52PiecesRoot.slice(0, 12)})${parsed.enableAfterInstall ? " [enabled]" : ""}.\n`
      )
      return 0
    }

    if (parsed.action === "publish") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath, catalogOpts) ??
        path.resolve(cwd, parsed.targetPath)
      const mergedRelays = [...parsed.relayUrls, ...(options.swarmOptions?.relayUrls ?? [])]
      const mergedBlossom = [...parsed.blossomUrls, ...(options.swarmOptions?.blossomUrls ?? [])]
      const pubExit = yield* Effect.result(
        publishPluginDirectoryEffect(resolvedTarget, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          ...options.swarmOptions,
          ...(mergedRelays.length > 0 ? { relayUrls: mergedRelays } : {}),
          ...(mergedBlossom.length > 0 ? { blossomUrls: mergedBlossom } : {})
        })
      )
      if (pubExit._tag === "Failure") {
        return emitErr(pubExit.failure, parsed.json)
      }
      const pub = pubExit.success
      if (parsed.json) {
        writeOut(
          `${JSON.stringify(
            {
              ok: true,
              pluginId: pub.pluginId,
              version: pub.version,
              directoryReleaseDigest: pub.directoryReleaseDigest,
              archiveReleaseDigest: pub.archiveReleaseDigest,
              bep52PiecesRoot: pub.bep52PiecesRoot,
              archiveByteLength: pub.archiveByteLength,
              nipExtCoord: pub.nipExtCoord,
              nipExtEventId: pub.prepared.signedNipExtEvent.id,
              nip35EventId: pub.prepared.nip35TorrentEvent.id,
              uploadedBlossomUrls: pub.uploadedBlossomUrls,
              publishedRelays: pub.publishedRelays
            },
            null,
            2
          )}\n`
        )
        return 0
      }
      writeOut(
        `Published ${pub.pluginId}@${pub.version} (${pub.nipExtCoord}, archive:${pub.archiveReleaseDigest.slice(0, 12)}, btmh:${pub.bep52PiecesRoot.slice(0, 12)}) to ${pub.publishedRelays.length} relay(s) and ${pub.uploadedBlossomUrls.length} Blossom server(s).\n`
      )
      return 0
    }

    if (parsed.action === "validate") {
      const target = resolvePluginValidateTarget(parsed.targetPath, {
        cwd,
        homeDir,
        pluginsRootDir: options.pluginsRootDir
      })
      const report =
        target.kind === "virtual"
          ? buildVirtualBundledValidateReport(target.entry)
          : target.kind === "missing"
            ? buildMissingPluginValidateReport(target.resolvedDir, target.error)
            : yield* evalRunner.validate(target.resolvedDir, options.validateOptions)
      return emitValidateOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "test") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath, catalogOpts) ??
        path.resolve(cwd, parsed.targetPath)
      const report = yield* evalRunner.test(resolvedTarget, options.testOptions)
      return emitTestOutcome(report, parsed.json, writeOut, writeErr)
    }

    if (parsed.action === "promote" || (parsed.action === "eval" && parsed.promote === true)) {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath, catalogOpts) ??
        path.resolve(cwd, parsed.targetPath)
      const resolvedSuite = parsed.suitePath ? path.resolve(cwd, parsed.suitePath) : undefined
      const resolvedHeldout = parsed.heldoutSuitePath
        ? path.resolve(cwd, parsed.heldoutSuitePath)
        : undefined
      const promoExit = yield* Effect.result(
        evalRunner.promoteToDefaults(resolvedTarget, {
          homeDir,
          pluginsRootDir: options.pluginsRootDir,
          ...options.promoteOptions,
          ...(resolvedSuite ? { primarySuitePath: resolvedSuite } : {}),
          ...(resolvedHeldout ? { heldoutSuitePath: resolvedHeldout } : {})
        })
      )
      if (promoExit._tag === "Failure") {
        return emitErr(promoExit.failure, parsed.json)
      }
      return emitPromoteOutcome(promoExit.success, parsed.json, writeOut)
    }

    if (parsed.action === "eval") {
      const resolvedTarget =
        resolveDefaultFirstPartyPluginDir(parsed.targetPath, catalogOpts) ??
        path.resolve(cwd, parsed.targetPath)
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

export function runPluginCliAsync(
  argv: ReadonlyArray<string>,
  options: RunPluginCliOptions = {}
): Promise<number> {
  return runPluginCliBoundary(
    runPluginCliEffect(argv, options).pipe(Effect.provide(PluginEvalRunnerLayer))
  )
}
