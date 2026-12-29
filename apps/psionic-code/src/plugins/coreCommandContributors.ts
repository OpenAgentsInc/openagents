/**
 * Programmatic Slash-Command & Safe-Immediate Plugin Contributors (`ZC-05`, `#14972`).
 *
 * Assigns every built-in slash command and bundled slash skill to its owning `psionic/*`
 * plugin while keeping ONLY `/plugins` (`/plugin`) and `/exit` (`/quit`, `/q`) as
 * irreducible host-kernel bootstrap commands when 100% of plugins are disabled.
 */
import { cloudCapabilities } from "#capabilities/cloud"
import { earnCapabilities } from "#capabilities/earn"
import { walletCapabilities } from "#capabilities/wallet"
import {
  BUILTIN_COMMANDS,
  TRUST_COMMAND_DESCRIPTOR,
  type CommandDescriptor,
  type CommandModalId
} from "../contracts/command.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { VOICE_COMMAND_DESCRIPTOR } from "../modes/voiceCommands.ts"
import type { DiscoveredCustomCommand, DiscoveredSkillEntry } from "../skills/discovery.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import type { CommandHandler } from "../chat/commands/types.ts"
import { runPluginCli } from "./cliController.ts"
import {
  CORE_PLUGIN_IDS,
  DOMAIN_FIRST_PARTY_PLUGIN_IDS,
  IRREDUCIBLE_KERNEL_SLASH_COMMANDS,
  getSlashCommandOwnerPluginId,
  isIrreducibleKernelSlashCommand,
  isSlashCommandAllowedByPlugins,
  type AnyFirstPartyPluginId,
  type SessionActivePluginSnapshot
} from "./corePluginContributors.ts"
import { HARNESS_AND_DOMAIN_COMMAND_HANDLERS } from "./coreHarnessAndDomainCommandHandlers.ts"
import {
  SESSION_AND_SURFACE_COMMAND_HANDLERS,
  TRUST_COMMAND_HANDLER,
  VOICE_COMMAND_HANDLER
} from "./coreSessionCommandHandlers.ts"
import { resolveActiveCorePluginIds } from "@openagentsinc/shared/core-plugin-catalog.ts"
import { loadHostTrustLedger } from "./trustStore.ts"

export type SafeImmediatePolicy =
  | false
  | "any-args"
  | "no-args"
  | "status-or-list"
  | ((restTokensLower: ReadonlyArray<string>) => boolean)

export interface FirstPartySlashCommandContribution {
  readonly pluginId: AnyFirstPartyPluginId
  readonly descriptor: CommandDescriptor
  readonly execute: CommandHandler
  readonly safeImmediate?: SafeImmediatePolicy | undefined
  readonly modalId?: CommandModalId | string | undefined
}

export interface KernelBootstrapSlashCommand {
  readonly descriptor: CommandDescriptor
  readonly execute: CommandHandler
  readonly safeImmediate: SafeImmediatePolicy
  readonly modalId?: CommandModalId | string | undefined
}

export const KERNEL_BOOTSTRAP_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  exit: (_args, _raw, ctx) => {
    ctx.disposeLsp()
    return { kind: "exit" }
  },
  plugins: (args, _raw, ctx) => {
    const trimmed = args.trim()
    if (ctx.executePluginsCommand) {
      const res = ctx.executePluginsCommand(trimmed)
      return {
        kind: "output",
        text: res.text,
        ...(res.openModal ? { openModal: res.openModal } : {}),
        ...(res.modalArgs ? { modalArgs: res.modalArgs } : {})
      }
    }
    const chunks: Array<string> = []
    runPluginCli(
      trimmed.length === 0
        ? ["plugin", "list"]
        : ["plugin", ...trimmed.split(/\s+/).filter(Boolean)],
      {
        cwd: ctx.cwd,
        ...(ctx.getHomeDir?.() ? { homeDir: ctx.getHomeDir() } : {}),
        writeStdout: (c) => chunks.push(c),
        writeStderr: (c) => chunks.push(c)
      }
    )
    return {
      kind: "output",
      text: chunks.join("").trim() || "No plugins installed.",
      ...(trimmed.length === 0 ? { openModal: "plugins" as const } : {})
    }
  }
}

export const ALL_BUILTIN_COMMAND_HANDLERS_MAP: Readonly<Record<string, CommandHandler>> = {
  ...KERNEL_BOOTSTRAP_COMMAND_HANDLERS,
  ...SESSION_AND_SURFACE_COMMAND_HANDLERS,
  ...HARNESS_AND_DOMAIN_COMMAND_HANDLERS
}

const NO_ARG_SAFE_NAMES = new Set<string>([
  "status",
  "usage",
  "cost",
  "context",
  "doctor",
  "files",
  "skills",
  "plugins",
  "plugin",
  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
  __PSIONIC_FEATURE_WALLET__ &&
  walletCapabilities.walletEnabled
    ? ["wallet"]
    : []),
  "tools",
  "log",
  "transcript",
  "checkpoints",
  "sessions",
  "version",
  "release-notes",
  "changelog",
  "whats-new",
  "stats",
  "terminal-setup",
  ...(cloudCapabilities.cloudEnabled ? ["whoami", "credits", "claim"] : []),
  "model",
  "models",
  "agent",
  "profile",
  "analysis",
  "upgrade-model",
  "model-upgrade",
  "effort"
])

const ANY_ARG_SAFE_NAMES = new Set<string>([
  "help",
  "export",
  "find",
  "theme",
  "tui",
  "config",
  "settings",
  "todos",
  "tasks",
  "cron",
  "workflows",
  "permissions",
  "perm",
  "permission",
  "bypass",
  "persistent",
  "btw",
  "copy",
  "keybindings",
  "team",
  "color",
  "exit",
  "quit",
  "q"
])

const STATUS_OR_LIST_SAFE_NAMES = new Set<string>(["hooks", "mcp", "output-style"])
const DECISION_READONLY_SUBCOMMANDS = new Set(["status", "receipts", "trace", "manifest"])
const MODULE_READONLY_SUBCOMMANDS = new Set(["ls", "list", "status", "inspect"])
const MEMORY_READONLY_SUBCOMMANDS = new Set(["list", "verify"])
const GOAL_IMMEDIATE_SUBCOMMANDS = new Set(["status", "pause", "clear"])
const RSI_IMMEDIATE_SUBCOMMANDS = new Set(["help", "status", "scorecard", "pause", "clear"])
const EARN_IMMEDIATE_SUBCOMMANDS = new Set([
  "status",
  "on",
  "enable",
  "off",
  "disable",
  "pause",
  "history",
  "receipts"
])
const REWIND_READONLY_SUBCOMMANDS = new Set(["list", "help", "-h", "--help"])
const MODE_PERMISSION_SUBCOMMANDS = new Set([
  "ask",
  "manual",
  "acceptedits",
  "dontask",
  "bypasspermissions"
])

function resolveSafeImmediatePolicyForCommand(commandName: string): SafeImmediatePolicy {
  const name = commandName.toLowerCase()
  if (ANY_ARG_SAFE_NAMES.has(name)) return "any-args"
  if (NO_ARG_SAFE_NAMES.has(name)) return "no-args"
  if (STATUS_OR_LIST_SAFE_NAMES.has(name)) return "status-or-list"
  if (name === "diff") {
    return (rest) =>
      rest.length === 0 || (rest.length === 1 && (rest[0] === "--staged" || rest[0] === "staged"))
  }
  if (name === "agents") {
    return (rest) =>
      rest.length === 0 ||
      (rest.length === 1 &&
        (rest[0] === "model" ||
          rest[0] === "models" ||
          rest[0] === "effort" ||
          rest[0] === "reasoning"))
  }
  if (cloudCapabilities.cloudEnabled && (name === "provider" || name === "providers")) {
    return (rest) => rest.length === 0 || (rest.length === 1 && rest[0] === "list")
  }
  if (name === "trust") {
    return (rest) =>
      isWorkspaceTrustFeatureEnabled() &&
      (rest.length === 0 || (rest.length === 1 && rest[0] === "status"))
  }
  if (cloudCapabilities.remoteEnabled && name === "remote-control") {
    return (rest) => rest.length === 0 || (rest.length === 1 && rest[0] === "status")
  }
  if (name === "codemode" || name === "coordinator") {
    return (rest) => rest.length === 1 && rest[0] === "status"
  }
  if (name === "decision") {
    return (rest) =>
      rest.length === 0 ||
      (rest.length === 1 && DECISION_READONLY_SUBCOMMANDS.has(rest[0]!)) ||
      (rest[0] === "probe" &&
        !rest.includes("--save") &&
        !rest.includes("--save-fixture"))
  }
  if (name === "module" || name === "modules") {
    return (rest) =>
      rest.length === 0 ||
      (rest.length <= 2 && rest[0] !== undefined && MODULE_READONLY_SUBCOMMANDS.has(rest[0]))
  }
  if (name === "memory") {
    return (rest) =>
      rest.length === 0 || (rest.length === 1 && MEMORY_READONLY_SUBCOMMANDS.has(rest[0]!))
  }
  if (name === "goal") {
    return (rest) =>
      rest.length === 0 || (rest.length === 1 && GOAL_IMMEDIATE_SUBCOMMANDS.has(rest[0]!))
  }
  if (name === "rsi") {
    return (rest) => rest.length >= 1 && RSI_IMMEDIATE_SUBCOMMANDS.has(rest[0]!)
  }
  if (
    typeof __PSIONIC_FEATURE_EARN__ !== "undefined" &&
    __PSIONIC_FEATURE_EARN__ &&
    earnCapabilities.earnEnabled &&
    name === "earn"
  ) {
    return (rest) => rest.length === 1 && EARN_IMMEDIATE_SUBCOMMANDS.has(rest[0]!)
  }
  if (name === "rewind" || name === "undo") {
    return (rest) => rest.length === 1 && REWIND_READONLY_SUBCOMMANDS.has(rest[0]!)
  }
  if (name === "mode") {
    return (rest) =>
      rest.length === 0 || (rest.length === 1 && MODE_PERMISSION_SUBCOMMANDS.has(rest[0]!))
  }
  return false
}

export const KERNEL_BOOTSTRAP_COMMANDS: ReadonlyArray<KernelBootstrapSlashCommand> =
  BUILTIN_COMMANDS.filter((d) => isIrreducibleKernelSlashCommand(d.name)).map((descriptor) => ({
    descriptor,
    execute: KERNEL_BOOTSTRAP_COMMAND_HANDLERS[descriptor.name]!,
    safeImmediate: resolveSafeImmediatePolicyForCommand(descriptor.name),
    ...(descriptor.modal ? { modalId: descriptor.modal } : {})
  }))

export const FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS: ReadonlyArray<FirstPartySlashCommandContribution> =
  (() => {
    const out: Array<FirstPartySlashCommandContribution> = []
    const seen = new Set<string>()
    for (const descriptor of BUILTIN_COMMANDS) {
      if (isIrreducibleKernelSlashCommand(descriptor.name)) continue
      const owner = getSlashCommandOwnerPluginId(descriptor.name) ?? CORE_PLUGIN_IDS.sessionCommands
      const execute =
        ALL_BUILTIN_COMMAND_HANDLERS_MAP[descriptor.name] ??
        (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
        (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
      if (!execute) continue
      seen.add(descriptor.name.toLowerCase())
      out.push({
        pluginId: owner,
        descriptor,
        execute,
        safeImmediate: resolveSafeImmediatePolicyForCommand(descriptor.name),
        ...(descriptor.modal ? { modalId: descriptor.modal } : {})
      })
    }
    if (!seen.has("trust")) {
      out.push({
        pluginId: CORE_PLUGIN_IDS.projectInstructions,
        descriptor: TRUST_COMMAND_DESCRIPTOR,
        execute: TRUST_COMMAND_HANDLER,
        safeImmediate: resolveSafeImmediatePolicyForCommand("trust")
      })
    }
    if (!seen.has("voice")) {
      out.push({
        pluginId: CORE_PLUGIN_IDS.sessionCommands,
        descriptor: VOICE_COMMAND_DESCRIPTOR,
        execute: VOICE_COMMAND_HANDLER,
        safeImmediate: false
      })
    }
    return out
  })()

const SAFE_IMMEDIATE_POLICY_INDEX: ReadonlyMap<string, SafeImmediatePolicy> = (() => {
  const map = new Map<string, SafeImmediatePolicy>()
  const addEntry = (descriptor: CommandDescriptor, policy: SafeImmediatePolicy | undefined) => {
    if (!policy) return
    map.set(descriptor.name.toLowerCase(), policy)
    for (const alias of descriptor.aliases ?? []) {
      const aliasPolicy = resolveSafeImmediatePolicyForCommand(alias) || policy
      map.set(alias.toLowerCase(), aliasPolicy)
    }
  }
  for (const k of KERNEL_BOOTSTRAP_COMMANDS) {
    addEntry(k.descriptor, k.safeImmediate)
  }
  for (const c of FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS) {
    if (c.descriptor.name === "trust" && !isWorkspaceTrustFeatureEnabled()) continue
    addEntry(c.descriptor, c.safeImmediate)
  }
  const decisionPolicy = resolveSafeImmediatePolicyForCommand("decision")
  if (decisionPolicy && !map.has("decision")) {
    map.set("decision", decisionPolicy)
  }
  return map
})()

export const REGISTERED_SAFE_IMMEDIATE_COMMAND_NAMES: ReadonlySet<string> = new Set(
  SAFE_IMMEDIATE_POLICY_INDEX.keys()
)

export type AllowedSlashCommandsFilter =
  | ReadonlySet<string>
  | ReadonlyArray<{ readonly name: string; readonly aliases?: ReadonlyArray<string> | undefined }>
  | { readonly getKnownCommandNames: () => ReadonlySet<string> }

function isNameInAllowedFilter(
  name: string,
  filter: AllowedSlashCommandsFilter | undefined
): boolean {
  if (!filter) return true
  if (IRREDUCIBLE_KERNEL_SLASH_COMMANDS.has(name)) return true
  if (filter instanceof Set) {
    return filter.has(name)
  }
  if ("getKnownCommandNames" in filter && typeof filter.getKnownCommandNames === "function") {
    return filter.getKnownCommandNames().has(name)
  }
  const list = filter as ReadonlyArray<{
    readonly name: string
    readonly aliases?: ReadonlyArray<string> | undefined
  }>
  return list.some(
    (d) =>
      d.name.toLowerCase() === name ||
      Boolean(d.aliases?.some((a: string) => a.toLowerCase() === name))
  )
}

export function evaluateSafeImmediatePolicy(
  policy: SafeImmediatePolicy | undefined,
  restTokensLower: ReadonlyArray<string>
): boolean {
  if (!policy) return false
  if (policy === "any-args") return true
  if (policy === "no-args") return restTokensLower.length === 0
  if (policy === "status-or-list") {
    return (
      restTokensLower.length === 0 ||
      (restTokensLower.length === 1 &&
        (restTokensLower[0] === "status" || restTokensLower[0] === "list"))
    )
  }
  return policy(restTokensLower)
}

export function evaluateSafeImmediateSlashCommand(
  raw: string,
  allowedFilter?: AllowedSlashCommandsFilter | undefined
): boolean {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("/")) return false
  const firstToken = trimmed.split(/\s+/, 1)[0] ?? ""
  if (firstToken.indexOf("/", 1) !== -1) return false
  const body = trimmed.slice(1).trim()
  if (body.length === 0) return false
  const tokens = body.split(/\s+/)
  const name = (tokens[0] ?? "").toLowerCase()
  if (!isNameInAllowedFilter(name, allowedFilter)) {
    return false
  }
  const policy = SAFE_IMMEDIATE_POLICY_INDEX.get(name)
  if (!policy) return false
  const restTokens = tokens.slice(1).map((tok) => tok.toLowerCase())
  return evaluateSafeImmediatePolicy(policy, restTokens)
}

export function filterSkillsForCommandRegistry(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  snapshot?: SessionActivePluginSnapshot | undefined
): ReadonlyArray<DiscoveredSkillEntry> {
  if (!snapshot) return skills
  if (snapshot.bareModelMode || !snapshot.isPluginEnabled(CORE_PLUGIN_IDS.skills)) {
    return []
  }
  return skills
}

export function filterCustomCommandsForCommandRegistry(
  customCommands: ReadonlyArray<DiscoveredCustomCommand>,
  snapshot?: SessionActivePluginSnapshot | undefined
): ReadonlyArray<DiscoveredCustomCommand> {
  if (!snapshot) return customCommands
  if (snapshot.bareModelMode) {
    return []
  }
  return customCommands.filter((cmd) => {
    if ((cmd as { readonly scope?: string }).scope === "plugin") {
      return true
    }
    return snapshot.isPluginEnabled(CORE_PLUGIN_IDS.sessionCommands)
  })
}

export function resolveHostLedgerEnabledPluginIds(
  homeDir?: string | undefined
): ReadonlySet<string> {
  try {
    const ledger = loadHostTrustLedger({ homeDir })
    const disabled = [
      ...ledger.scopedRules.admin.disabled,
      ...ledger.scopedRules.user.disabled,
      ...ledger.scopedRules.profile.disabled
    ]
    const enabled = [
      ...ledger.scopedRules.admin.enabled,
      ...ledger.scopedRules.user.enabled,
      ...ledger.scopedRules.profile.enabled
    ]
    const active = new Set(
      resolveActiveCorePluginIds({
        enabledPlugins: enabled,
        disabledPlugins: disabled,
        disableAllDefaults: ledger.disableAllDefaults === true,
        includeDomainDefaults: false
      })
    )
    // Mirror `computeSessionActivePluginSnapshot` domain defaults when not bareModel / explicitly disabled
    if (active.size > 0) {
      if (
        !disabled.includes(DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers) &&
        (active.has(CORE_PLUGIN_IDS.shell) || active.has(CORE_PLUGIN_IDS.filesystem))
      ) {
        active.add(DOMAIN_FIRST_PARTY_PLUGIN_IDS.containers)
      }
      if (
        !disabled.includes(DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller) &&
        active.has(CORE_PLUGIN_IDS.cloudCommerce)
      ) {
        active.add(DOMAIN_FIRST_PARTY_PLUGIN_IDS.traceSeller)
      }
      if (
        !disabled.includes(DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler) &&
        active.has(CORE_PLUGIN_IDS.tasksWorkflows)
      ) {
        active.add(DOMAIN_FIRST_PARTY_PLUGIN_IDS.scheduler)
      }
    }
    return active
  } catch {
    return resolveActiveCorePluginIds({ includeDomainDefaults: true })
  }
}

export function getHostActiveCommandDescriptors(
  homeDir?: string | undefined
): ReadonlyArray<CommandDescriptor> {
  const activePlugins = resolveHostLedgerEnabledPluginIds(homeDir)
  return BUILTIN_COMMANDS.filter((cmd) => isSlashCommandAllowedByPlugins(cmd.name, activePlugins))
}

export function getHostActiveSlashCommandDescriptors(
  homeDir?: string | undefined
): ReadonlyArray<SlashCommandDescriptor> {
  return getHostActiveCommandDescriptors(homeDir).map((cmd) => ({
    name: cmd.name,
    ...(cmd.argumentHint ? { argsHint: cmd.argumentHint } : {}),
    description: cmd.description,
    ...(cmd.aliases && cmd.aliases.length > 0 ? { aliases: cmd.aliases } : {}),
    ...(cmd.submitImmediately === true ? { submitImmediately: true } : {})
  }))
}

export function isHostSlashCommandEnabled(
  commandName: string,
  session?:
    | {
        readonly getSlashCommandDescriptors: () => ReadonlyArray<{
          readonly name: string
          readonly aliases?: ReadonlyArray<string> | undefined
        }>
      }
    | undefined,
  homeDir?: string | undefined
): boolean {
  const clean = commandName.trim().replace(/^\/+/, "").toLowerCase()
  if (isIrreducibleKernelSlashCommand(clean)) return true
  const descriptors = session
    ? session.getSlashCommandDescriptors()
    : getHostActiveSlashCommandDescriptors(homeDir)
  return descriptors.some(
    (d) =>
      d.name.toLowerCase() === clean || Boolean(d.aliases?.some((a) => a.toLowerCase() === clean))
  )
}
