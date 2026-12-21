/**
 * Layer 2 — Unified declarative slash CommandRegistry (`ZC-05`, `#14972`).
 *
 * Host kernel retains ONLY irreducible bootstrap commands (`/plugins`, `/exit`) and the
 * `CommandRegistry` dispatcher; all 76+ feature slash commands and bundled slash skills
 * register programmatically from `plugins/coreCommandContributors.ts` gated by active
 * `psionic/*` plugin enablement.
 */
import type { SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/SessionRunner.ts"
import * as Effect from "effect/Effect"
import {
  BUILTIN_COMMANDS,
  TRUST_COMMAND_DESCRIPTOR,
  parseSlashCommand,
  type CommandDescriptor,
  type CommandModalId
} from "../contracts/command.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import { VOICE_COMMAND_DESCRIPTOR } from "../modes/voiceCommands.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  expandCustomCommandPrompt,
  expandSkillPrompt,
  readSkillBody,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import { isPluginStudioWorkflowTrigger } from "../plugins/eval/studio.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import {
  getSlashCommandOwnerPluginId,
  isIrreducibleKernelSlashCommand,
  type SessionActivePluginSnapshot
} from "../plugins/corePluginContributors.ts"
import {
  ALL_BUILTIN_COMMAND_HANDLERS_MAP,
  FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS,
  KERNEL_BOOTSTRAP_COMMAND_HANDLERS,
  evaluateSafeImmediateSlashCommand,
  filterCustomCommandsForCommandRegistry,
  filterSkillsForCommandRegistry,
  type FirstPartySlashCommandContribution
} from "../plugins/coreCommandContributors.ts"
import { registerSlashStopTaskRunner } from "../plugins/coreHarnessAndDomainCommandHandlers.ts"
import {
  TRUST_COMMAND_HANDLER,
  VOICE_COMMAND_HANDLER,
  executeDoctorSlashCommand,
  executeRemoteControlSlashCommand,
  executeStatusSlashCommand,
  extractFencedCodeBlocks,
  parseStatusSlashArgs
} from "../plugins/coreSessionCommandHandlers.ts"
import type {
  CommandHandler,
  CommandModalDispatcher,
  CommandRegistryView,
  CommandSessionAdapter,
  ExtractedCodeBlock,
  ModalOpenRequest,
  ParsedStatusSlashArgs,
  RegisteredCommand,
  SlashActionResult
} from "./commands/types.ts"

export {
  executeDoctorSlashCommand,
  executeRemoteControlSlashCommand,
  executeStatusSlashCommand,
  extractFencedCodeBlocks,
  parseStatusSlashArgs
}
export type {
  CommandHandler,
  CommandModalDispatcher,
  CommandRegistryView,
  CommandSessionAdapter,
  ExtractedCodeBlock,
  ModalOpenRequest,
  ParsedStatusSlashArgs,
  RegisteredCommand,
  SlashActionResult
}

export function stopBackgroundTaskFromSlash(
  runtime: TaskRuntime,
  targetId: string,
  sessionRunner?: SessionRunnerShape
): Effect.Effect<void> {
  const stopEffect = runtime.stopTask(targetId).pipe(Effect.asVoid, Effect.ignore)
  if (sessionRunner) {
    sessionRunner.forkBackgroundSync("slash.tasks.stop", stopEffect)
  }
  return stopEffect
}

registerSlashStopTaskRunner(stopBackgroundTaskFromSlash)

export const BUILTIN_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> =
  ALL_BUILTIN_COMMAND_HANDLERS_MAP

export function commandDescriptorToAutocomplete(
  descriptor: CommandDescriptor
): SlashCommandDescriptor {
  return {
    name: descriptor.name,
    ...(descriptor.argumentHint ? { argsHint: descriptor.argumentHint } : {}),
    description: descriptor.description,
    ...(descriptor.aliases && descriptor.aliases.length > 0 ? { aliases: descriptor.aliases } : {}),
    ...(descriptor.submitImmediately === true ? { submitImmediately: true } : {})
  }
}

export class CommandRegistry {
  private readonly entries: Array<RegisteredCommand> = []
  private readonly byKey = new Map<string, RegisteredCommand>()
  private readonly knownNames = new Set<string>()
  private readonly disabledSkillNames = new Map<string, string>()
  private readonly modalHandlers = new Map<string, CommandModalDispatcher>()
  private readonly activePluginSnapshot: SessionActivePluginSnapshot | undefined

  constructor(
    options: {
      readonly builtins?: ReadonlyArray<CommandDescriptor> | undefined
      readonly excludedBuiltins?: ReadonlySet<string> | undefined
      readonly activePluginSnapshot?: SessionActivePluginSnapshot | undefined
      readonly pluginContributions?: ReadonlyArray<FirstPartySlashCommandContribution> | undefined
      readonly customCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
      readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
      readonly modalHandlers?: ReadonlyMap<string, CommandModalDispatcher> | undefined
    } = {}
  ) {
    this.activePluginSnapshot = options.activePluginSnapshot
    if (options.modalHandlers) {
      for (const [id, handler] of options.modalHandlers) {
        this.modalHandlers.set(id, handler)
      }
    }

    const isAllowed = (commandName: string): boolean => {
      if (isIrreducibleKernelSlashCommand(commandName)) return true
      if (options.excludedBuiltins?.has(commandName)) return false
      if (
        this.activePluginSnapshot &&
        !this.activePluginSnapshot.isSlashCommandAllowed(commandName)
      ) {
        return false
      }
      return true
    }

    if (options.builtins) {
      for (const descriptor of options.builtins) {
        if (!isAllowed(descriptor.name)) continue
        const handler =
          BUILTIN_COMMAND_HANDLERS[descriptor.name] ??
          KERNEL_BOOTSTRAP_COMMAND_HANDLERS[descriptor.name] ??
          (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
          (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
        if (!handler) {
          throw new Error(`Missing built-in command handler for '/${descriptor.name}'`)
        }
        this.register({ descriptor, source: "builtin", execute: handler })
      }
    } else {
      const contributionByName = new Map<string, FirstPartySlashCommandContribution>()
      for (const c of FIRST_PARTY_SLASH_COMMAND_CONTRIBUTIONS) {
        contributionByName.set(c.descriptor.name.toLowerCase(), c)
      }
      for (const extra of options.pluginContributions ?? []) {
        contributionByName.set(extra.descriptor.name.toLowerCase(), extra)
      }

      // Preserve canonical BUILTIN_COMMANDS order across kernel + enabled plugin contributors
      for (const descriptor of BUILTIN_COMMANDS) {
        if (!isAllowed(descriptor.name)) continue
        const kernelHandler = KERNEL_BOOTSTRAP_COMMAND_HANDLERS[descriptor.name]
        if (kernelHandler) {
          this.register({ descriptor, source: "builtin", execute: kernelHandler })
          continue
        }
        const contrib = contributionByName.get(descriptor.name.toLowerCase())
        const handler =
          contrib?.execute ??
          BUILTIN_COMMAND_HANDLERS[descriptor.name] ??
          (descriptor.name === "trust" ? TRUST_COMMAND_HANDLER : undefined) ??
          (descriptor.name === "voice" ? VOICE_COMMAND_HANDLER : undefined)
        if (!handler) {
          throw new Error(`Missing command handler for '/${descriptor.name}'`)
        }
        this.register({ descriptor, source: "builtin", execute: handler })
      }

      if (isWorkspaceTrustFeatureEnabled() && !this.byKey.has("trust") && isAllowed("trust")) {
        this.register({
          descriptor: TRUST_COMMAND_DESCRIPTOR,
          source: "builtin",
          execute: TRUST_COMMAND_HANDLER
        })
      }
      if (!this.byKey.has("voice") && isAllowed("voice")) {
        this.register({
          descriptor: VOICE_COMMAND_DESCRIPTOR,
          source: "builtin",
          execute: VOICE_COMMAND_HANDLER
        })
      }
      for (const extra of options.pluginContributions ?? []) {
        const key = extra.descriptor.name.toLowerCase()
        if (this.byKey.has(key)) continue
        if (options.excludedBuiltins?.has(extra.descriptor.name)) continue
        if (
          this.activePluginSnapshot &&
          !this.activePluginSnapshot.isPluginEnabled(extra.pluginId)
        ) {
          continue
        }
        this.register({
          descriptor: extra.descriptor,
          source: "builtin",
          execute: extra.execute
        })
      }
    }

    const effectiveCustomCommands = filterCustomCommandsForCommandRegistry(
      options.customCommands ?? [],
      this.activePluginSnapshot
    )
    for (const cmd of effectiveCustomCommands) {
      const key = cmd.name.toLowerCase()
      if (this.byKey.has(key)) continue
      const scopeTag = `custom:${cmd.scope}`
      this.register({
        descriptor: {
          name: cmd.name,
          kind: "prompt",
          description: `${cmd.description} [${scopeTag}]`,
          argumentHint: cmd.argumentHint ?? "[args]"
        },
        source: "custom",
        execute: (args) => {
          const expanded = expandCustomCommandPrompt(cmd, args)
          return expanded
            ? { kind: "prompt", prompt: expanded }
            : { kind: "output", text: `Custom command '/${cmd.name}' could not be loaded.` }
        }
      })
    }

    this.registerSkills(options.skills ?? [])
  }

  private registerSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    const filteredSkills = filterSkillsForCommandRegistry(skills, this.activePluginSnapshot)
    for (const skill of filteredSkills) {
      if (skill.userInvocable === false) continue
      const key = skill.name.toLowerCase()
      if (this.byKey.has(key)) continue
      if (skill.enabled === false) {
        if (!this.disabledSkillNames.has(key)) {
          this.disabledSkillNames.set(key, skill.name)
        }
        continue
      }
      this.disabledSkillNames.delete(key)
      const scopeTag = `skill:${skill.scope}`
      const forkSuffix = skill.context === "fork" ? " · fork" : ""
      const summary = skill.description || skill.sidecar?.interface?.shortDescription || skill.name
      this.register({
        descriptor: {
          name: skill.name,
          kind: "prompt",
          description: `${summary.slice(0, 64)} [${scopeTag}${forkSuffix}]`,
          argumentHint: skill.argumentHint ?? "[prompt]"
        },
        source: "skill",
        execute: (args, _raw, ctx) => {
          const liveDisabled =
            skill.enabled === false ||
            ctx.getSkills?.().find((s) => s.name.toLowerCase() === key)?.enabled === false
          if (liveDisabled) {
            return {
              kind: "output",
              text: `Skill '/${skill.name}' is disabled in settings. Run /skills to enable it.`
            }
          }
          const body = readSkillBody(skill)
          const expanded = expandSkillPrompt(skill, args, {
            trustedWorkspace: false,
            cwd: ctx.cwd
          })
          if (!expanded || !body) {
            return { kind: "output", text: `Skill '/${skill.name}' could not be loaded.` }
          }
          ctx.recordInvokedSkill?.(skill, body, "slash")
          if (skill.context === "fork") {
            return {
              kind: "skill-fork",
              skillName: skill.name,
              args,
              prompt: expanded,
              skill
            }
          }
          return { kind: "prompt", prompt: expanded }
        }
      })
    }
  }

  setSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void {
    const retained = this.entries.filter((entry) => entry.source !== "skill")
    this.entries.length = 0
    this.byKey.clear()
    this.knownNames.clear()
    this.disabledSkillNames.clear()
    for (const entry of retained) {
      this.register(entry)
    }
    this.registerSkills(skills)
  }

  isSkillDisabled(name: string): boolean {
    return this.disabledSkillNames.has(name.trim().toLowerCase())
  }

  isSafeImmediateCommand(raw: string): boolean {
    return evaluateSafeImmediateSlashCommand(raw, this.knownNames)
  }

  private register(entry: RegisteredCommand): void {
    this.entries.push(entry)
    const canonicalKey = entry.descriptor.name.toLowerCase()
    this.byKey.set(canonicalKey, entry)
    this.knownNames.add(canonicalKey)
    if (entry.descriptor.aliases) {
      for (const alias of entry.descriptor.aliases) {
        const aliasKey = alias.toLowerCase()
        if (!this.byKey.has(aliasKey)) {
          this.byKey.set(aliasKey, entry)
        }
        this.knownNames.add(aliasKey)
      }
    }
  }

  listEntries(): ReadonlyArray<RegisteredCommand> {
    return this.entries
  }

  listDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.map((e) => e.descriptor)
  }

  listBuiltinDescriptors(): ReadonlyArray<CommandDescriptor> {
    return this.entries.filter((e) => e.source === "builtin").map((e) => e.descriptor)
  }

  toAutocompleteDescriptors(): ReadonlyArray<SlashCommandDescriptor> {
    return this.entries.map((e) => commandDescriptorToAutocomplete(e.descriptor))
  }

  getKnownCommandNames(): ReadonlySet<string> {
    return this.knownNames
  }

  resolve(name: string): RegisteredCommand | undefined {
    return this.byKey.get(name.trim().toLowerCase())
  }

  formatHelp(): string {
    const lines: Array<string> = ["Available commands:"]
    const builtins = this.entries.filter((e) => e.source === "builtin")
    for (const entry of builtins) {
      const d = entry.descriptor
      const hint = d.argumentHint ? ` ${d.argumentHint}` : ""
      const label = `/${d.name}${hint}`.padEnd(24, " ")
      const aliasSuffix =
        d.aliases && d.aliases.length > 0
          ? ` (alias: ${d.aliases.map((a) => `/${a}`).join(", ")})`
          : ""
      lines.push(`  ${label} ${d.description}${aliasSuffix}`)
    }
    const dynamic = this.entries.filter((e) => e.source !== "builtin")
    if (dynamic.length > 0) {
      lines.push("")
      lines.push("Custom commands & skills:")
      for (const entry of dynamic) {
        const d = entry.descriptor
        const label = `/${d.name}`.padEnd(24, " ")
        lines.push(`  ${label} ${d.description}`)
      }
    }
    return lines.join("\n")
  }

  registerModalHandler(
    modalId: CommandModalId | string,
    handler: CommandModalDispatcher
  ): () => void {
    const key = modalId.trim().toLowerCase()
    this.modalHandlers.set(key, handler)
    return () => {
      if (this.modalHandlers.get(key) === handler) {
        this.modalHandlers.delete(key)
      }
    }
  }

  unregisterModalHandler(modalId: CommandModalId | string): boolean {
    return this.modalHandlers.delete(modalId.trim().toLowerCase())
  }

  hasModalHandler(modalId: CommandModalId | string): boolean {
    const key = modalId.trim().toLowerCase()
    return this.modalHandlers.has(key) || this.modalHandlers.has("*")
  }

  listRegisteredModals(): ReadonlyArray<string> {
    return [...this.modalHandlers.keys()]
  }

  getModalHandlersSnapshot(): ReadonlyMap<string, CommandModalDispatcher> {
    return new Map(this.modalHandlers)
  }

  dispatch(rawInput: string, ctx: CommandSessionAdapter): SlashActionResult {
    const parsed = parseSlashCommand(rawInput, {
      knownCommandNames: this.knownNames
    })
    if (!parsed) {
      const studioAllowed =
        !this.activePluginSnapshot ||
        this.activePluginSnapshot.isSlashCommandAllowed("plugin-studio")
      if (studioAllowed && isPluginStudioWorkflowTrigger(rawInput)) {
        return { kind: "plugin-studio-draft", rawInput: rawInput.trim() }
      }
      return { kind: "prompt", prompt: rawInput.trim() }
    }
    const entry = this.resolve(parsed.name)
    if (!entry) {
      if (
        this.activePluginSnapshot &&
        !this.activePluginSnapshot.isSlashCommandAllowed(parsed.name)
      ) {
        const owner = getSlashCommandOwnerPluginId(parsed.name)
        return {
          kind: "output",
          text: owner
            ? `Command '/${parsed.name}' is disabled (plugin '${owner}' is off). Run /plugins to manage plugins.`
            : `Command '/${parsed.name}' is disabled in Bare Model Mode. Run /plugins to manage plugins.`
        }
      }
      const disabledSkillName =
        this.disabledSkillNames.get(parsed.name) ??
        ctx.getSkills?.().find((s) => s.name.toLowerCase() === parsed.name && s.enabled === false)
          ?.name
      if (disabledSkillName) {
        return {
          kind: "output",
          text: `Skill '/${disabledSkillName}' is disabled in settings. Run /skills to enable it.`
        }
      }
      const helpHint = this.resolve("help")
        ? "Type /help for available commands."
        : "Run /plugins to manage available commands."
      return {
        kind: "output",
        text: `Unknown command '/${parsed.name}'. ${helpHint}`
      }
    }
    const result = entry.execute(parsed.args, rawInput, ctx, this)
    const modalId =
      "openModal" in result && result.openModal
        ? result.openModal
        : parsed.args.length === 0 && entry.descriptor.modal
          ? entry.descriptor.modal
          : undefined
    if (modalId) {
      const normalizedId = modalId.toLowerCase()
      const dispatcher = this.modalHandlers.get(normalizedId) ?? this.modalHandlers.get("*")
      if (dispatcher) {
        const intercepted = dispatcher(
          {
            modalId: normalizedId,
            commandName: entry.descriptor.name,
            args: parsed.args,
            rawInput,
            payload: result.kind === "output" ? result.modalPayload : undefined
          },
          ctx
        )
        if (intercepted) {
          return intercepted
        }
      }
    }
    return result
  }
}
