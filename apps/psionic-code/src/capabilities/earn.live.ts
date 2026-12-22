/**
 * Live `#capabilities/earn` adapter enabled ONLY in Psionic Code `0.6.0+` Cloud builds
 * (`--conditions=psionic-earn` and `__PSIONIC_FEATURE_EARN__=true`).
 */
import os from "node:os"
import { formatSatsNumber } from "@openagentsinc/wallet"
import { readStoredOpenAgentsAuth } from "../auth/openagentsAuth.ts"
import { EarnConciergeSession, type EarnConciergeSessionOptions } from "../earn/earnConciergeAgent.ts"
import {
  formatEarnRailPill,
  notifyEarnStateChanged,
  readEarnModeStateSync,
  subscribeEarnStateChanges,
  updateEarnModeStateSync
} from "../earn/earnState.ts"
import {
  createEarnTranscriptController as createEarnTranscriptControllerImpl,
  type EarnTranscriptControllerOptions
} from "../tui/earnTranscriptView.ts"
import { isEarnFeatureEnabled } from "../features.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { getPsionicWalletRuntime } from "../wallet/walletRuntime.ts"
import type { EarnCapabilities, EarnSlashCommandOutcome } from "./earn.types.ts"

function effectivePsionicVersion(): string {
  return (
    process.env["PSIONIC_V06_VERSION_OVERRIDE"]?.trim() ||
    process.env["PSIONIC_V05_VERSION_OVERRIDE"]?.trim() ||
    PSIONIC_CODE_VERSION
  )
}

function formatSyncEarnStatusText(): string {
  const homeDir = os.homedir()
  const state = readEarnModeStateSync(homeDir)
  const auth = readStoredOpenAgentsAuth(homeDir)
  let walletLine = "Wallet:     Not initialized (₿ 0 sats)"
  try {
    const snap = getPsionicWalletRuntime().getSnapshot()
    walletLine = `Wallet:     ₿ ${formatSatsNumber(snap.balanceSats)} sats (${snap.initialized ? snap.network : "uninitialized"})${snap.npub ? ` · ${snap.npub.slice(0, 20)}…` : ""}`
  } catch {
    // ignore
  }
  return [
    `Psionic Code Earn Mode · ${state.enabled ? "ON (active)" : "OFF (paused)"}`,
    `Concierge:  Google Gemini Helium (free via OpenAgents Cloud · ${auth?.accessToken ? "logged in" : "run /login"})`,
    walletLine,
    `Earned:     ₿ ${formatSatsNumber(state.stats.totalEarnedSats)} sats across ${state.stats.settledTraceCount} settled trace(s)`,
    "Lanes:",
    `  [LIVE] Agent Traces (ATIF-v2.0 -> Dave NIP-44 v2 -> 0-fee Spark L2 · default=${state.defaultTraceVisibility})`,
    `  [SOON] Spare Compute (owner-first OACI PQ2 & BEP-52 · opt-in=${String(state.lanes.compute.optInWhenLive)})`,
    `  [SOON] GitHub Issues (reproducible triage & NIP-MKT Spark bounties · opt-in=${String(state.lanes.githubIssues.optInWhenLive)})`,
    `  [SOON] Bug Reports (scrubbed ATIF-v2.0 fault slices · opt-in=${String(state.lanes.bugReports.optInWhenLive)})`,
    `  [SOON] Psionic Optimization (/rsi Vault & kernel Pareto bounties + PLG-06 royalties · opt-in=${String(state.lanes.psionicOptimization.optInWhenLive)})`,
    "Run `/earn` in the TUI (or `psi earn ask \"...\"`) to chat with the $0.00 Gemini Helium Earn Concierge."
  ].join("\n")
}

export const earnCapabilities: EarnCapabilities = {
  get earnEnabled(): boolean {
    return isEarnFeatureEnabled(effectivePsionicVersion())
  },

  getBuiltinSlashCommands() {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) return []
    return [
      {
        name: "earn",
        kind: "local",
        description: "Open zero-cost Gemini Helium Earn Mode chat (sell traces, preview upcoming lanes)",
        argumentHint: "[on|off|status|lanes|traces|history|<question>]",
        submitImmediately: true
      }
    ]
  },

  handleSlashCommand(args: string): EarnSlashCommandOutcome | undefined {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) return undefined
    const trimmed = args.trim()
    const lower = trimmed.toLowerCase()

    if (lower === "on" || lower === "enable") {
      const next = updateEarnModeStateSync({ enabled: true })
      notifyEarnStateChanged()
      return {
        kind: "output",
        text: `Earn Mode is now ON (default trace visibility: ${next.defaultTraceVisibility}; 0 silent uploads — confirm sales inside /earn).`
      }
    }
    if (lower === "off" || lower === "disable" || lower === "pause") {
      updateEarnModeStateSync({ enabled: false })
      notifyEarnStateChanged()
      return {
        kind: "output",
        text: "Earn Mode is now OFF (rail hints and passive readiness checks paused; run `/earn on` anytime)."
      }
    }
    if (lower === "status") {
      return {
        kind: "output",
        text: formatSyncEarnStatusText()
      }
    }
    if (lower === "history" || lower === "receipts") {
      const state = readEarnModeStateSync()
      if (state.receipts.length === 0) {
        return {
          kind: "output",
          text: "Earn Mode History · 0 settled sales yet. Run `/earn` to scan and sell eligible local traces."
        }
      }
      const rows = state.receipts
        .slice(0, 10)
        .map(
          (r) =>
            `  • +₿ ${formatSatsNumber(r.settledSats)} sats · ${r.acceptedCount} trace(s) (${r.visibility}) · ${r.buyerLabel} · ${r.purchaseId}`
        )
      return {
        kind: "output",
        text: [
          `Earn Mode History · ₿ ${formatSatsNumber(state.stats.totalEarnedSats)} sats total (${state.stats.settledTraceCount} traces):`,
          ...rows
        ].join("\n")
      }
    }
    if (lower === "lanes") {
      const prompt =
        "Probe my local readiness across all 5 Earn Mode lanes (Agent Traces, Spare Compute, GitHub Issues, Reproducible Bug Reports, and Psionic Optimization) and summarize my current opt-in settings."
      return {
        kind: "output",
        text: "",
        openModal: "earn",
        modalArgs: prompt,
        modalPayload: { initialPrompt: prompt }
      }
    }
    if (lower.startsWith("traces")) {
      const vis = lower.includes("public") ? "public" : lower.includes("private") ? "private" : undefined
      const prompt = vis
        ? `Scan and prepare my unsold local coding traces for ${vis} sale, show redaction counts, and negotiate a quote with Dave.`
        : "Scan my local coding traces, summarize how many sats they are worth privately vs publicly, and guide me to sell them."
      return {
        kind: "output",
        text: "",
        openModal: "earn",
        modalArgs: prompt,
        modalPayload: { initialPrompt: prompt }
      }
    }

    return {
      kind: "output",
      text: "",
      openModal: "earn",
      modalArgs: trimmed,
      modalPayload: {
        ...(trimmed.length > 0 ? { initialPrompt: trimmed } : {})
      }
    }
  },

  async hydrateFooterBadge(onBadgeText, options) {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) return () => {}
    let disposed = false
    const computeAndEmit = async () => {
      if (disposed) return
      const pluginEnabled = options?.isPluginEnabled ? options.isPluginEnabled() : true
      const state = readEarnModeStateSync()
      if (!pluginEnabled || !state.enabled || !state.showRailHints) {
        onBadgeText("")
        return
      }
      onBadgeText(
        formatEarnRailPill({
          pluginEnabled,
          earnModeEnabled: state.enabled,
          showRailHints: state.showRailHints
        })
      )
    }
    void computeAndEmit()
    const unsub = subscribeEarnStateChanges(() => {
      void computeAndEmit()
    })
    return () => {
      disposed = true
      unsub()
    }
  },

  createEarnTranscriptControllerSync(scrollBox, options) {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) return undefined
    return createEarnTranscriptControllerImpl(
      scrollBox,
      (options ?? {}) as EarnTranscriptControllerOptions
    )
  },

  async createEarnTranscriptController(scrollBox, options) {
    return this.createEarnTranscriptControllerSync(scrollBox, options)
  },

  async createConciergeSession(options) {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) return undefined
    return new EarnConciergeSession((options ?? {}) as EarnConciergeSessionOptions)
  },

  async runEarnCli(argv) {
    if (!isEarnFeatureEnabled(effectivePsionicVersion())) {
      process.stderr.write("Earn Mode requires Psionic Code >= 0.6.0 Cloud build.\n")
      return 2
    }
    const { runEarnCli } = await import("../modes/earnCli.ts")
    return runEarnCli(argv)
  }
}
