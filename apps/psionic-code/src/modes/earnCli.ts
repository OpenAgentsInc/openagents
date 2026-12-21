/**
 * `psionic-code earn` / `psi earn` CLI subcommand (`>= 0.6.0`, gated behind `#capabilities/earn`, `#14978`).
 *
 * Subcommands:
 *   - status  [--json]             Show Earn Mode status, wallet readiness, unsold traces, and 5-lane summary
 *   - on      [--json]             Enable Earn Mode (0 silent uploads; passive readiness & /earn rail pill active)
 *   - off     [--json]             Pause Earn Mode
 *   - scan    [--limit N] [--json] Scan local unsold ATIF-v2.0 coding traces & estimate sats
 *   - history [--limit N] [--json] List settled trace-sale Spark L2 receipts
 *   - ask     <prompt...> [--json] Chat with the $0.00 Cloud Google Gemini Helium Earn Concierge
 */
import {
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SURFACE_VALUE
} from "@openagentsinc/shared/earn-concierge.ts"
import { formatSatsNumber } from "@openagentsinc/wallet"
import {
  EarnConciergeSession,
  type EarnConciergeSessionOptions
} from "../earn/earnConciergeAgent.ts"
import {
  notifyEarnStateChanged,
  readEarnModeStateSync,
  updateEarnModeStateSync
} from "../earn/earnState.ts"
import { computeEarnLocalOverview, scanEarnUnsoldTraces } from "../earn/earnTools.ts"

export interface EarnCliDependencies extends EarnConciergeSessionOptions {
  readonly stdout?: ((chunk: string) => void) | undefined
  readonly stderr?: ((chunk: string) => void) | undefined
}

const HELP_TEXT = [
  "Usage: psionic-code earn <subcommand> [options]",
  "",
  "Subcommands:",
  "  status  [--json]             Show Earn Mode status, wallet balance, unsold traces, and 5 lanes",
  "  on      [--json]             Enable Earn Mode (default-on; 0 silent uploads)",
  "  off     [--json]             Pause Earn Mode and hide the ⚡ /earn rail hint",
  "  scan    [--limit N] [--json] Scan local unsold coding sessions & estimate sats value",
  "  history [--limit N] [--json] List settled Sovereign Agent #4 (Dave) Spark L2 payouts",
  "  ask     <prompt...> [--json] Ask the $0.00 Cloud Gemini Helium Earn Concierge",
  ""
].join("\n")

interface ParsedEarnCli {
  readonly sub: string
  readonly positionals: ReadonlyArray<string>
  readonly json: boolean
  readonly help: boolean
  readonly limit?: number | undefined
}

function parseEarnCliArgs(argv: ReadonlyArray<string>): ParsedEarnCli {
  const positionals: Array<string> = []
  let json = false
  let help = false
  let limit: number | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!
    if (tok === "--") {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (tok === "-h" || tok === "--help") {
      help = true
      continue
    }
    if (tok === "--json") {
      json = true
      continue
    }
    if (tok === "--limit" && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[++i]!, 10)
      if (Number.isFinite(parsed) && parsed > 0) limit = parsed
      continue
    }
    if (tok.startsWith("--limit=")) {
      const parsed = Number.parseInt(tok.slice("--limit=".length), 10)
      if (Number.isFinite(parsed) && parsed > 0) limit = parsed
      continue
    }
    positionals.push(tok)
  }

  const sub = (positionals[0] ?? "status").trim().toLowerCase()
  return {
    sub,
    positionals: positionals.slice(1),
    json,
    help,
    limit
  }
}

export async function runEarnCli(
  argv: ReadonlyArray<string>,
  deps: EarnCliDependencies = {}
): Promise<number> {
  const out = deps.stdout ?? ((chunk: string) => process.stdout.write(chunk))
  const err = deps.stderr ?? ((chunk: string) => process.stderr.write(chunk))
  const parsed = parseEarnCliArgs(argv)

  if (parsed.help || parsed.sub === "help") {
    out(HELP_TEXT)
    return 0
  }

  try {
    if (parsed.sub === "on" || parsed.sub === "enable") {
      const next = updateEarnModeStateSync({ enabled: true }, deps.homeDir)
      notifyEarnStateChanged()
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, enabled: next.enabled, state: next }, null, 2)}\n`)
      } else {
        out(
          `Earn Mode enabled (default trace visibility: ${next.defaultTraceVisibility}; 0 silent uploads).\n`
        )
      }
      return 0
    }

    if (parsed.sub === "off" || parsed.sub === "disable" || parsed.sub === "pause") {
      const next = updateEarnModeStateSync({ enabled: false }, deps.homeDir)
      notifyEarnStateChanged()
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, enabled: next.enabled, state: next }, null, 2)}\n`)
      } else {
        out("Earn Mode paused. Re-enable anytime with `psionic-code earn on` or `/earn on`.\n")
      }
      return 0
    }

    if (parsed.sub === "status") {
      const overview = await computeEarnLocalOverview(deps)
      if (parsed.json) {
        out(`${JSON.stringify(overview, null, 2)}\n`)
        return 0
      }
      const lines = [
        `Psionic Code Earn Mode · ${overview.state.enabled ? "ON (active)" : "OFF (paused)"}`,
        `Concierge:  ${EARN_CONCIERGE_MODEL_ID} (free via OpenAgents Cloud · ${overview.cloudAuthenticated ? `logged in${overview.cloudEmail ? ` as ${overview.cloudEmail}` : ""}` : "run psionic-code login"})`,
        `Wallet:     ₿ ${formatSatsNumber(overview.walletBalanceSats)} sats (${overview.walletInitialized ? "initialized" : "not initialized"})`,
        `Unsold:     ${overview.unsoldEligibleCount} eligible trace(s) (~₿ ${formatSatsNumber(overview.estimatedPrivateTotalSats)}–${formatSatsNumber(overview.estimatedPublicTotalSats)} sats)`,
        `Settled:    ₿ ${formatSatsNumber(overview.state.stats.totalEarnedSats)} sats across ${overview.state.stats.settledTraceCount} trace(s)`,
        "Lanes:",
        ...overview.lanes.map(
          (l) =>
            `  [${l.availability === "live" ? "LIVE" : "SOON"}] ${l.label} — ${l.summary}`
        )
      ]
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.sub === "scan" || parsed.sub === "traces") {
      const traces = await scanEarnUnsoldTraces({
        sessionDirs: deps.sessionDirs,
        traceSellerDir: deps.traceSellerDir,
        limit: parsed.limit ?? 20
      })
      if (parsed.json) {
        out(`${JSON.stringify({ count: traces.length, traces }, null, 2)}\n`)
        return 0
      }
      if (traces.length === 0) {
        out("No unsold eligible coding sessions found locally yet.\n")
        return 0
      }
      const privTotal = traces.reduce((s, t) => s + t.estimatedPrivateSats, 0)
      const pubTotal = traces.reduce((s, t) => s + t.estimatedPublicSats, 0)
      out(
        [
          `Found ${traces.length} unsold eligible coding session(s) (~₿ ${formatSatsNumber(privTotal)} private / ~₿ ${formatSatsNumber(pubTotal)} public sats):`,
          ...traces.map(
            (t) =>
              `  • ${t.sessionId} · ${t.stepCount} steps (${t.toolCallCount} tools) · ~₿ ${formatSatsNumber(t.estimatedPrivateSats)}–${formatSatsNumber(t.estimatedPublicSats)} sats`
          ),
          "Open `/earn` in Psionic Code to scrub secrets, review the Dave NIP-44 v2 Offer Card, and settle 0-fee Spark sats."
        ].join("\n") + "\n"
      )
      return 0
    }

    if (parsed.sub === "history" || parsed.sub === "receipts") {
      const state = readEarnModeStateSync(deps.homeDir)
      const limit = parsed.limit ?? 20
      const receipts = state.receipts.slice(0, limit)
      if (parsed.json) {
        out(`${JSON.stringify({ stats: state.stats, receipts }, null, 2)}\n`)
        return 0
      }
      if (receipts.length === 0) {
        out("0 settled Earn Mode payouts recorded yet.\n")
        return 0
      }
      out(
        [
          `Earn Mode Payout History · ₿ ${formatSatsNumber(state.stats.totalEarnedSats)} sats (${state.stats.settledTraceCount} traces):`,
          ...receipts.map(
            (r) =>
              `  • +₿ ${formatSatsNumber(r.settledSats)} sats · ${r.acceptedCount} trace(s) (${r.visibility}) · ${r.buyerLabel} · ${new Date(r.settledAtMs).toISOString()}`
          )
        ].join("\n") + "\n"
      )
      return 0
    }

    if (parsed.sub === "ask" || parsed.sub === "chat") {
      const prompt = parsed.positionals.join(" ").trim()
      const session = new EarnConciergeSession(deps)
      let streamedAny = false
      const reply = await session.startSession(prompt || undefined, {
        onTextDelta: parsed.json
          ? undefined
          : (delta) => {
              streamedAny = true
              out(delta)
            }
      })
      if (parsed.json) {
        const overview = await session.getLocalOverview()
        out(
          `${JSON.stringify(
            {
              ok: true,
              model: EARN_CONCIERGE_MODEL_ID,
              surface: EARN_CONCIERGE_SURFACE_VALUE,
              costUsdMicros: 0,
              response: reply,
              pendingOffer: session.getPendingOffer(),
              overview
            },
            null,
            2
          )}\n`
        )
      } else if (!streamedAny) {
        out(`${reply}\n`)
      } else if (!reply.endsWith("\n")) {
        out("\n")
      }
      return 0
    }

    err(`Unknown earn subcommand '${parsed.sub}'.\n\n${HELP_TEXT}`)
    return 2
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (parsed.json) {
      err(`${JSON.stringify({ ok: false, error: msg })}\n`)
    } else {
      err(`Earn error: ${msg}\n`)
    }
    return 1
  }
}
