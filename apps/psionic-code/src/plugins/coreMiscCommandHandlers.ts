/**
 * Plugin-Owned Slash Command Handlers — Misc Session & Commerce (`ZC-05`, `#14972`).
 */
import { cloudCapabilities } from "#capabilities/cloud"
import { earnCapabilities } from "#capabilities/earn"
import { walletCapabilities } from "#capabilities/wallet"
import type {
  CommandHandler,
  CommandSessionAdapter,
  SlashActionResult
} from "../chat/commands/types.ts"
import { ALLOWED_SESSION_COLORS, type SessionAccentColor } from "../tools/configTool.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import { executeRemoteControlSlashCommand } from "./coreSessionCommandHandlers.ts"

export const CORE_MISC_COMMAND_HANDLERS: Readonly<Record<string, CommandHandler>> = {
  feedback: (args, _raw, ctx) => {
    const summary = args.trim()
    const ep = ctx.getEndpoint()
    const stats = ctx.getStats()
    const title = encodeURIComponent(
      summary.length > 0 ? `[psionic-code] ${summary}` : "[psionic-code] Feedback / Bug Report"
    )
    const body = encodeURIComponent(
      [
        "### Summary",
        summary.length > 0 ? summary : "(describe the issue or feedback here)",
        "",
        "### Local Environment (Redacted — Zero Telemetry Sent)",
        `- Version: ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `- Platform: ${process.platform} (${process.arch})`,
        `- Model: ${ep.model} (${ep.provider})`,
        `- Turns in session: ${stats.turns}`,
        `- Permission mode: ${ctx.getPermissionMode()}`
      ].join("\n")
    )
    const issueUrl = `https://github.com/OpenAgentsInc/openagents/issues/new?title=${title}&body=${body}`
    return {
      kind: "output",
      text: [
        "Local Feedback & Bug Report (zero automatic telemetry sent):",
        `  Version:    ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}`,
        `  Platform:   ${process.platform}/${process.arch}`,
        `  Model:      ${ep.model} (${ep.provider})`,
        ...(summary.length > 0 ? [`  Summary:    ${summary}`] : []),
        "",
        `Open GitHub issue: ${issueUrl}`
      ].join("\n")
    }
  },

  color: (args, _raw, ctx) => {
    const target = args.trim().toLowerCase()
    const current = ctx.getSessionColor?.() ?? "default"
    if (target.length === 0 || target === "list" || target === "status") {
      return {
        kind: "output",
        text: [
          `Session accent color: ${current}`,
          `Available: ${ALLOWED_SESSION_COLORS.join(", ")}`,
          "Usage: /color <default|cyan|violet|emerald|amber|rose|blue>"
        ].join("\n"),
        ...(target.length === 0 ? { openModal: "color" as const } : {}),
        modalPayload: { current, options: ALLOWED_SESSION_COLORS }
      }
    }
    if ((ALLOWED_SESSION_COLORS as ReadonlyArray<string>).includes(target)) {
      const next = (ctx.setSessionColor?.(target as SessionAccentColor) ??
        target) as SessionAccentColor
      return {
        kind: "output",
        text: `Session accent color set to '${next}'.`,
        modalPayload: { current: next, options: ALLOWED_SESSION_COLORS }
      }
    }
    return {
      kind: "output",
      text: `Invalid color '${target}'. Allowed: ${ALLOWED_SESSION_COLORS.join(", ")}.`
    }
  },

  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
  __PSIONIC_FEATURE_WALLET__ &&
  walletCapabilities.walletEnabled
    ? {
        wallet: (args: string) =>
          walletCapabilities.handleSlashCommand(args) ?? {
            kind: "output" as const,
            text: ""
          }
      }
    : {}),

  ...(typeof __PSIONIC_FEATURE_EARN__ !== "undefined" &&
  __PSIONIC_FEATURE_EARN__ &&
  earnCapabilities.earnEnabled
    ? {
        earn: (args: string) =>
          earnCapabilities.handleSlashCommand(args) ?? {
            kind: "output" as const,
            text: ""
          }
      }
    : {}),

  continue: (args) => {
    const trimmed = args.trim()
    return {
      kind: "prompt",
      prompt:
        trimmed.length > 0
          ? `Continue from the previous checkpoint with a fresh watchdog budget: ${trimmed}`
          : "Continue from the previous checkpoint with a fresh watchdog budget: pivot past the repeating failure and take the next concrete edit or targeted check."
    }
  },

  ...(cloudCapabilities.remoteEnabled
    ? {
        "remote-control": (
          args: string,
          _raw: string,
          ctx: CommandSessionAdapter
        ): SlashActionResult => executeRemoteControlSlashCommand(args, ctx)
      }
    : {})
}
