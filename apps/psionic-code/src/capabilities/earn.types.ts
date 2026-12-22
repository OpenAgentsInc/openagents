/**
 * Shared TypeScript contract for `#capabilities/earn` subpath imports (`#14977`, `#14978`).
 *
 * Resolved to `earn.disabled.ts` across `local-psionic` (`v0.2`) and `< 0.6.0` builds,
 * guaranteeing `0` cloud/wallet/trace-broker bytes in offline purity builds.
 * Resolved to `earn.live.ts` strictly under `--conditions=psionic-earn` (`0.6.0+`).
 */
import type { ScrollBoxRenderable } from "@opentui/core"
import type { CommandDescriptor } from "../contracts/command.ts"

export interface EarnSlashCommandOutcome {
  readonly kind: "output"
  readonly text: string
  readonly openModal?: "earn" | undefined
  readonly modalArgs?: string | undefined
  readonly modalPayload?: {
    readonly initialPrompt?: string | undefined
  } | undefined
}

export interface EarnCapabilities {
  readonly earnEnabled: boolean
  getBuiltinSlashCommands(): ReadonlyArray<CommandDescriptor>
  handleSlashCommand(args: string): EarnSlashCommandOutcome | undefined
  hydrateFooterBadge(
    onBadgeText: (badge: string) => void,
    options?: {
      readonly isPluginEnabled?: (() => boolean) | undefined
    }
  ): Promise<() => void>
  createEarnTranscriptControllerSync(
    scrollBox: ScrollBoxRenderable,
    options?: Record<string, unknown>
  ): unknown
  createEarnTranscriptController(
    scrollBox: ScrollBoxRenderable,
    options?: Record<string, unknown>
  ): Promise<unknown>
  createConciergeSession(options?: Record<string, unknown>): Promise<unknown>
  runEarnCli(argv: ReadonlyArray<string>): Promise<number>
}
