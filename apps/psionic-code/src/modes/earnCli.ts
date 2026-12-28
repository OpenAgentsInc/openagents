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
import fs from "node:fs"
import {
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SURFACE_VALUE,
  mergeEarnAndTraceSellerReceipts
} from "@openagentsinc/shared/earn-concierge.ts"
import { isValidModularModuleId } from "@openagentsinc/shared/modular-span-bridge.ts"
import type { TraceAttribution, TraceVisibility } from "@openagentsinc/shared/trace-broker.ts"
import {
  importForeignConversationsToDir,
  readTraceLedgerReceipts,
  resolveTraceSellerDir
} from "@openagentsinc/trace-seller"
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
import {
  computeEarnLocalOverview,
  DEFAULT_EARN_SCAN_LIMIT,
  EarnToolController,
  runEarnComputeCartridgeDiloco,
  scanEarnUnsoldTraces
} from "../earn/earnTools.ts"
import type { CartridgeSparkSettlementDriver } from "../earn/cartridgeDiloco.ts"
import { extractScrubbedAtifBugSlice } from "../earn/bugSlice.ts"
import { executeDaveRefund, prepareDaveRefund } from "../earn/earnRefund.ts"
import {
  listNipMktGitHubBounties,
  type NipMktBountyEventLike
} from "../earn/githubBounties.ts"
import {
  controlEarnComputeRuntime,
  isValidEarnComputeRole,
  runGovernedW5DilocoCampaign,
  type EarnComputeRole
} from "../earn/earnLanesLive.ts"

export interface EarnCliDependencies extends EarnConciergeSessionOptions {
  readonly stdout?: ((chunk: string) => void) | undefined
  readonly stderr?: ((chunk: string) => void) | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly sparkSettlementDriver?: CartridgeSparkSettlementDriver | undefined
}

const HELP_TEXT = [
  "Usage: psionic-code earn <subcommand> [options]",
  "",
  "Subcommands:",
  "  status  [--json]                     Show Earn Mode status, wallet balance, unsold traces, and 5 lanes",
  "  on      [--json]                     Enable Earn Mode (default-on; 0 silent uploads)",
  "  off     [--json]                     Pause Earn Mode and hide the ⚡ /earn rail hint",
  "  scan    [--limit N] [--json]         Scan local & foreign coding sessions (Claude, Codex, Hermes, Cursor, Grok, Gemini) & estimate sats",
  "  import  <file-or-dir> [--out <dir>]  Convert ChatGPT/Claude/Hermes/any conversation export to canonical ATIF-v2.0 locally",
  "  sell    [--visibility private|public] [--attribution npub|anonymous|none] [--limit N] [--dry-run] [--yes] [--json]",
  "                                       Scrub eligible traces via Coax Wasm, negotiate with Dave, and settle 0-fee Spark L2 sats",
  "  compute [status | start | stop] [--role validator|rollout|seed|train|auto] | --role train --target cartridge:<slug> [--peers N] [--byzantine N] [--rounds K] [--json]",
  "                                       Control Owner-First Compute Governor workers (<5ms abort) or run W5 Cartridge DiLoCo [LIVE]",
  "  bug     --atif <file> --repro <cmd> [--error-code <ID>] [--subsystem <name>] [--fault-step N] [--json]",
  "                                       Extract a Wasm-scrubbed [-3..+1] ATIF-v2.0 failure slice (openagents.bug-report.v1) [LIVE]",
  "  bounties [--events <file.json>] [--stack <tag>] [--repo <owner/repo>] [--opt-in|--opt-out] [--json]",
  "                                       List NIP-MKT (kind:30192) Spark-escrowed GitHub issue bounties [LIVE]",
  "  optimize [--opt-in|--opt-out] [--json]",
  "                                       Inspect /rsi Vault Pareto & PLG-06 70/20/10 royalty lane readiness [LIVE]",
  "  refund  [--amount N] [--dry-run] [--yes] [--json]",
  "                                       Return sats back to Sovereign Agent #4 (Dave) over 0-fee Spark L2 (auto-discovers Dave)",
  "  history [--limit N] [--json]         List settled Sovereign Agent #4 (Dave) Spark L2 payouts & refunds",
  "  ask     <prompt...> [--json]         Ask the $0.00 Cloud Gemini Helium Earn Concierge",
  ""
].join("\n")

interface ParsedEarnCli {
  readonly sub: string
  readonly positionals: ReadonlyArray<string>
  readonly json: boolean
  readonly help: boolean
  readonly yes: boolean
  readonly dryRun: boolean
  readonly visibility?: TraceVisibility | undefined
  readonly attribution?: TraceAttribution | undefined
  readonly amountSats?: number | undefined
  readonly limit?: number | undefined
  readonly outDir?: string | undefined
}

function parseEarnCliArgs(argv: ReadonlyArray<string>): ParsedEarnCli {
  const positionals: Array<string> = []
  let json = false
  let help = false
  let yes = false
  let dryRun = false
  let visibility: TraceVisibility | undefined
  let attribution: TraceAttribution | undefined
  let amountSats: number | undefined
  let limit: number | undefined
  let outDir: string | undefined

  const parseVisibility = (raw: string): TraceVisibility | undefined => {
    const v = raw.trim().toLowerCase()
    return v === "private" || v === "public" ? v : undefined
  }
  const parseAttribution = (raw: string): TraceAttribution | undefined => {
    const a = raw.trim().toLowerCase()
    return a === "npub" || a === "anonymous" || a === "none" ? a : undefined
  }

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
    if (tok === "--yes" || tok === "-y") {
      yes = true
      continue
    }
    if (tok === "--dry-run") {
      dryRun = true
      continue
    }
    if (tok === "--visibility" && argv[i + 1] !== undefined) {
      visibility = parseVisibility(argv[++i]!)
      continue
    }
    if (tok.startsWith("--visibility=")) {
      visibility = parseVisibility(tok.slice("--visibility=".length))
      continue
    }
    if (tok === "--attribution" && argv[i + 1] !== undefined) {
      attribution = parseAttribution(argv[++i]!)
      continue
    }
    if (tok.startsWith("--attribution=")) {
      attribution = parseAttribution(tok.slice("--attribution=".length))
      continue
    }
    if (tok === "--amount" && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[++i]!, 10)
      if (Number.isFinite(parsed) && parsed > 0) amountSats = parsed
      continue
    }
    if (tok.startsWith("--amount=")) {
      const parsed = Number.parseInt(tok.slice("--amount=".length), 10)
      if (Number.isFinite(parsed) && parsed > 0) amountSats = parsed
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
    if (tok === "--out" && argv[i + 1] !== undefined) {
      outDir = argv[++i]!.trim()
      continue
    }
    if (tok.startsWith("--out=")) {
      outDir = tok.slice("--out=".length).trim()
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
    yes,
    dryRun,
    visibility,
    attribution,
    amountSats,
    limit,
    outDir
  }
}

function formatSatsEstimateRange(minSats: number, maxSats: number, prefix = "~₿ "): string {
  const minStr = formatSatsNumber(minSats)
  const maxStr = formatSatsNumber(maxSats)
  return minSats === maxSats ? `${prefix}${minStr} sats` : `${prefix}${minStr}–${maxStr} sats`
}

interface ParsedEarnComputeArgs {
  readonly ok: true
  readonly help: boolean
  readonly json: boolean
  readonly role: "train"
  readonly target: string
  readonly peers: number
  readonly byzantine: number
  readonly rounds: number
  readonly metalLockPath?: string | undefined
  readonly onlyOnAc?: boolean | undefined
  readonly onBattery?: boolean | undefined
  readonly gpuTempC?: number | undefined
  readonly maxGpuTempC?: number | undefined
}

import { checkCh247Blindness } from "../systemone/stackQuarantineGate.ts"

function parseEarnComputeArgs(
  rawArgv: ReadonlyArray<string>
): ParsedEarnComputeArgs | { readonly ok: false; readonly json: boolean; readonly error: string } {
  let help = false
  let json = false
  let role: string | undefined
  let target: string | undefined
  let peers = 4
  let byzantine = 1
  let rounds = 3
  let metalLockPath: string | undefined
  let onlyOnAc: boolean | undefined
  let onBattery: boolean | undefined
  let gpuTempC: number | undefined
  let maxGpuTempC: number | undefined
  let skippedSub = false

  const fail = (error: string) => ({ ok: false as const, json, error })
  const takeVal = (_flag: string, idx: number): { readonly val: string; readonly next: number } | undefined => {
    const nxt = rawArgv[idx + 1]
    if (nxt === undefined || (nxt.startsWith("-") && !/^-\d/.test(nxt))) return undefined
    return { val: nxt, next: idx + 1 }
  }
  const parseStrictInt = (raw: string): number | undefined => {
    const trimmed = raw.trim()
    if (!/^-?\d+$/.test(trimmed)) return undefined
    const n = Number.parseInt(trimmed, 10)
    return Number.isSafeInteger(n) ? n : undefined
  }

  for (let i = 0; i < rawArgv.length; i += 1) {
    const tok = rawArgv[i]!
    if (!skippedSub && tok.trim().toLowerCase() === "compute") {
      skippedSub = true
      continue
    }
    if (tok === "-h" || tok === "--help") {
      help = true
      continue
    }
    if (tok === "--json") {
      json = true
      continue
    }
    if (tok === "--on-battery") {
      onBattery = true
      continue
    }
    if (tok === "--allow-battery") {
      onlyOnAc = false
      continue
    }
    const eqIdx = tok.indexOf("=")
    const flagName = eqIdx > 0 ? tok.slice(0, eqIdx) : tok
    const inlineVal = eqIdx > 0 ? tok.slice(eqIdx + 1) : undefined

    if (
      flagName === "--role" ||
      flagName === "--target" ||
      flagName === "--peers" ||
      flagName === "--byzantine" ||
      flagName === "--rounds" ||
      flagName === "--metal-lock-path" ||
      flagName === "--only-on-ac" ||
      flagName === "--max-gpu-temp-c" ||
      flagName === "--gpu-temp-c"
    ) {
      let rawVal = inlineVal
      if (rawVal === undefined) {
        const taken = takeVal(flagName, i)
        if (!taken) return fail(`Missing value for '${flagName}' in 'psionic-code earn compute'.`)
        rawVal = taken.val
        i = taken.next
      }
      const val = rawVal.trim()
      if (!val) return fail(`Empty value for '${flagName}' in 'psionic-code earn compute'.`)
      if (flagName === "--role") role = val
      else if (flagName === "--target") target = val
      else if (flagName === "--metal-lock-path") metalLockPath = val
      else if (flagName === "--only-on-ac") {
        const lower = val.toLowerCase()
        if (lower !== "true" && lower !== "false" && lower !== "1" && lower !== "0") {
          return fail(`Invalid --only-on-ac '${val}': expected true or false.`)
        }
        onlyOnAc = lower === "true" || lower === "1"
      } else if (flagName === "--peers") {
        const n = parseStrictInt(val)
        if (n === undefined || n < 1 || n > 32) return fail(`Invalid --peers '${val}': expected integer 1..32.`)
        peers = n
      } else if (flagName === "--byzantine") {
        const n = parseStrictInt(val)
        if (n === undefined || n < 0 || n > 10) return fail(`Invalid --byzantine '${val}': expected integer >= 0.`)
        byzantine = n
      } else if (flagName === "--rounds") {
        const n = parseStrictInt(val)
        if (n === undefined || n < 1 || n > 64) return fail(`Invalid --rounds '${val}': expected integer 1..64.`)
        rounds = n
      } else if (flagName === "--max-gpu-temp-c" || flagName === "--gpu-temp-c") {
        const n = Number(val)
        if (!Number.isFinite(n) || n <= 0 || n > 150) return fail(`Invalid ${flagName} '${val}': expected temperature in °C.`)
        if (flagName === "--max-gpu-temp-c") maxGpuTempC = n
        else gpuTempC = n
      }
      continue
    }
    if (tok.startsWith("-")) {
      return fail(`Unrecognized flag '${tok}' in 'psionic-code earn compute'.`)
    }
    return fail(`Unexpected positional argument '${tok}' in 'psionic-code earn compute'.`)
  }

  if (help) {
    return { ok: true, help: true, json, role: "train", target: "cartridge:zealot-gate", peers, byzantine, rounds }
  }
  if (role !== "train") {
    return fail(`Invalid or missing --role '${role ?? ""}': 'psionic-code earn compute' requires '--role train'.`)
  }
  if (!target || !target.startsWith("cartridge:")) {
    return fail(`Invalid or missing --target '${target ?? ""}': expected 'cartridge:<slug>'.`)
  }
  const rawSlug = target.slice("cartridge:".length)
  if (!checkCh247Blindness(rawSlug).clean) {
    return fail(`Refused --target '${target}': Ch. 247 confirm/vault split token is forbidden.`)
  }
  if (!isValidModularModuleId(rawSlug)) {
    return fail(`Invalid --target '${target}': slug must satisfy modular module_id grammar ([a-z0-9][a-z0-9._:-]{0,63}, <= 64 chars, lowercase).`)
  }
  if (3 * byzantine >= peers) {
    return fail(`Byzantine quorum violated: --byzantine (${byzantine}) must satisfy 3 * byzantine < --peers (${peers}).`)
  }
  return {
    ok: true,
    help: false,
    json,
    role: "train",
    target,
    peers,
    byzantine,
    rounds,
    metalLockPath,
    onlyOnAc,
    onBattery,
    gpuTempC,
    maxGpuTempC
  }
}

export async function runEarnCli(
  argv: ReadonlyArray<string>,
  deps: EarnCliDependencies = {}
): Promise<number> {
  const out = deps.stdout ?? deps.writeStdout ?? ((chunk: string) => process.stdout.write(chunk))
  const err = deps.stderr ?? deps.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))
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
      if (deps.walletRuntime?.getSnapshot().initialized) {
        await deps.walletRuntime.refresh().catch(() => {})
      }
      const overview = await computeEarnLocalOverview(deps)
      if (parsed.json) {
        out(`${JSON.stringify(overview, null, 2)}\n`)
        return 0
      }
      const refundedTotal = overview.state.receipts
        .filter((r) => r.kind === "refund")
        .reduce((acc, r) => acc + Math.max(0, Math.trunc(r.settledSats)), 0)
      const refundedSuffix =
        refundedTotal > 0 ? ` · Refunded: ₿ ${formatSatsNumber(refundedTotal)} sats` : ""
      const lines = [
        `Psionic Code Earn Mode · ${overview.state.enabled ? "ON (active)" : "OFF (paused)"}`,
        `Concierge:  ${EARN_CONCIERGE_MODEL_ID} (free via OpenAgents Cloud · ${overview.cloudAuthenticated ? `logged in${overview.cloudEmail ? ` as ${overview.cloudEmail}` : ""}` : "run psionic-code login"})`,
        `Wallet:     ₿ ${formatSatsNumber(overview.walletBalanceSats)} sats (${overview.walletInitialized ? "initialized" : "not initialized"})`,
        `Unsold:     ${overview.unsoldEligibleCount} eligible trace(s) (estimate: ${formatSatsEstimateRange(overview.estimatedPrivateTotalSats, overview.estimatedPublicTotalSats)}; final payout quoted on offer)`,
        `Settled:    ₿ ${formatSatsNumber(overview.state.stats.totalEarnedSats)} sats across ${overview.state.stats.settledTraceCount} trace(s)${refundedSuffix}`,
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
        homeDir: deps.homeDir,
        sessionDirs: deps.sessionDirs,
        traceSellerDir: deps.traceSellerDir,
        limit: parsed.limit ?? DEFAULT_EARN_SCAN_LIMIT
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
          `Found ${traces.length} unsold eligible coding session(s) (estimate: ~₿ ${formatSatsNumber(privTotal)} private / ~₿ ${formatSatsNumber(pubTotal)} public sats):`,
          ...traces.map((t) => {
            const reapTag =
              t.expiresInDays !== undefined ? ` [reaps in ${t.expiresInDays}d]` : ""
            return `  • [${t.sourceHarness}]${reapTag} ${t.sessionId} · ${t.stepCount} steps (${t.toolCallCount} tools) · est. ${formatSatsEstimateRange(t.estimatedPrivateSats, t.estimatedPublicSats, "₿ ")}`
          }),
          "Open `/earn` in Psionic Code to scrub secrets, review the Dave NIP-44 v2 Offer Card, and settle 0-fee Spark sats."
        ].join("\n") + "\n"
      )
      return 0
    }

    if (parsed.sub === "import") {
      const targetPath = parsed.positionals[0]?.trim()
      if (!targetPath) {
        err("Usage: psionic-code earn import <file-or-dir> [--out <dir>] [--json]\n")
        return 2
      }
      const res = await importForeignConversationsToDir({
        inputPath: targetPath,
        outputDir: parsed.outDir,
        homeDir: deps.homeDir,
        traceSellerDir: deps.traceSellerDir
      })
      notifyEarnStateChanged()
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, ...res }, null, 2)}\n`)
        return 0
      }
      const eligibleCount = res.imported.filter((x) => x.eligible).length
      const registrationNote = res.registeredForScan
        ? `Registered ${res.outputDir} for \`psionic-code earn scan\` and \`/earn\`.`
        : undefined
      out(
        [
          `Imported ${res.imported.length} canonical ATIF-v2.0 trace(s) (${eligibleCount} eligible for sale, ${res.skipped} skipped) into ${res.outputDir}:`,
          ...res.imported.slice(0, 20).map(
            (x) =>
              `  • [${x.sourceHarness}] ${x.sessionId} (${x.detectedFormat}) · ${x.stepCount} steps (${x.toolCallCount} tools)${x.eligible ? " · eligible" : ""}`
          ),
          ...(registrationNote ? [registrationNote] : []),
          "0 bytes uploaded. Run `psionic-code earn traces` or open `/earn` to scrub secrets & negotiate with Dave."
        ].join("\n") + "\n"
      )
      return 0
    }

    if (parsed.sub === "sell") {
      const state = readEarnModeStateSync(deps.homeDir)
      const visibility: TraceVisibility = parsed.visibility ?? state.defaultTraceVisibility
      const attribution: TraceAttribution = parsed.attribution ?? state.defaultTraceAttribution
      const controller = new EarnToolController(deps)

      const scanRaw = JSON.parse(
        await controller.executeTool("earn_scan_traces", { limit: parsed.limit ?? 10 })
      ) as Record<string, unknown>
      if (scanRaw["ok"] === false || Number(scanRaw["count"] ?? 0) === 0) {
        if (parsed.json) {
          out(`${JSON.stringify({ ok: false, code: "no_eligible_traces", error: "No unsold eligible coding traces found locally." }, null, 2)}\n`)
        } else {
          out("No unsold eligible coding traces found locally (4+ steps & 2+ tool calls qualify).\n")
        }
        return 1
      }

      const prepRaw = JSON.parse(
        await controller.executeTool("earn_prepare_traces", {
          visibility,
          limit: parsed.limit ?? 5
        })
      ) as Record<string, unknown>
      if (prepRaw["ok"] === false || Number(prepRaw["preparedCount"] ?? 0) === 0) {
        const msg = String(prepRaw["error"] ?? "No eligible traces passed Coax Wasm secret scrubbing.")
        if (parsed.json) {
          out(`${JSON.stringify({ ok: false, code: "prepare_failed", error: msg, prepare: prepRaw }, null, 2)}\n`)
        } else {
          err(`Earn sell prepare failed: ${msg}\n`)
        }
        return 1
      }

      const negRaw = JSON.parse(
        await controller.executeTool("earn_negotiate_dave", { visibility, attribution })
      ) as Record<string, unknown>
      const pending = controller.getPendingOffer()
      const acceptedCount = pending
        ? pending.quote.perTraceOffers.filter((o) => o.accepted).length
        : Number(negRaw["acceptedCount"] ?? 0)
      if (
        negRaw["ok"] === false ||
        !pending ||
        acceptedCount === 0 ||
        pending.totalPayoutSats <= 0
      ) {
        const code =
          typeof negRaw["code"] === "string" && negRaw["code"].length > 0
            ? negRaw["code"]
            : acceptedCount === 0 || (pending?.totalPayoutSats ?? 0) <= 0
              ? "no_accepted_traces"
              : "negotiate_failed"
        const msg = String(
          negRaw["error"] ??
            (code === "no_accepted_traces"
              ? "Dave accepted 0 traces (0 sats) — traces were already sold or rejected."
              : "Negotiation with Sovereign Agent Dave failed.")
        )
        if (parsed.json) {
          out(`${JSON.stringify({ ok: false, code, error: msg, negotiate: negRaw }, null, 2)}\n`)
        } else {
          err(`Earn sell negotiation failed: ${msg}\n`)
        }
        return 1
      }

      if (!parsed.yes || parsed.dryRun) {
        if (parsed.json) {
          out(
            `${JSON.stringify(
              {
                ok: true,
                settled: false,
                dryRun: parsed.dryRun,
                awaitingConfirmation: true,
                quoteId: pending.quoteId,
                daveNpub: pending.daveNpub,
                daveVerifiedBalanceSats: pending.daveVerifiedBalanceSats,
                traceCount: pending.traceCount,
                totalPayoutSats: pending.totalPayoutSats,
                visibility: pending.visibility,
                attribution: pending.attribution,
                termsVersion: pending.termsVersion,
                redactionsApplied: pending.redactionsApplied,
                offerCard: pending.offerCardText,
                nextStep: `Re-run with --yes to sign kind:31920 and settle +₿ ${formatSatsNumber(pending.totalPayoutSats)} sats over 0-fee Spark L2.`
              },
              null,
              2
            )}\n`
          )
        } else {
          out(
            [
              pending.offerCardText,
              "",
              `Dry-run / staged only (0 bytes uploaded, 0 sats settled).`,
              `Re-run \`psionic-code earn sell --visibility ${visibility} --attribution ${attribution} --yes\` to sign kind:31920 and settle +₿ ${formatSatsNumber(pending.totalPayoutSats)} sats over 0-fee Spark L2.`
            ].join("\n") + "\n"
          )
        }
        return 0
      }

      const approvalToken = controller.mintHumanApprovalForPendingOffer()
      const confirmRaw = JSON.parse(
        await controller.executeTool("earn_confirm_trace_sale", {
          quoteId: pending.quoteId,
          userApprovalToken: approvalToken
        })
      ) as Record<string, unknown>
      if (confirmRaw["ok"] === false) {
        const msg = String(confirmRaw["error"] ?? "Settlement with Sovereign Agent Dave failed.")
        if (parsed.json) {
          out(`${JSON.stringify({ ok: false, code: "confirm_failed", error: msg, confirm: confirmRaw }, null, 2)}\n`)
        } else {
          err(`Earn sell settlement failed: ${msg}\n`)
        }
        return 1
      }

      if (parsed.json) {
        out(
          `${JSON.stringify(
            {
              ok: true,
              settled: true,
              quoteId: pending.quoteId,
              daveNpub: pending.daveNpub,
              traceCount: pending.traceCount,
              settledSats: confirmRaw["settledSats"],
              purchaseId: confirmRaw["purchaseId"],
              sparkTransferId: confirmRaw["sparkTransferId"],
              agreementEventId: confirmRaw["agreementEventId"],
              visibility: confirmRaw["visibility"],
              ...(confirmRaw["walletBalanceSats"] !== undefined
                ? { walletBalanceSats: confirmRaw["walletBalanceSats"] }
                : {})
            },
            null,
            2
          )}\n`
        )
      } else {
        const balSuffix =
          typeof confirmRaw["walletBalanceSats"] === "number"
            ? ` · Wallet balance: ₿ ${formatSatsNumber(confirmRaw["walletBalanceSats"])} sats`
            : ""
        out(
          [
            `Settled +₿ ${formatSatsNumber(Number(confirmRaw["settledSats"] ?? 0))} sats over 0-fee Spark L2 (${String(confirmRaw["visibility"] ?? visibility)})${balSuffix}`,
            `  Quote:     ${pending.quoteId}`,
            `  Transfer:  ${String(confirmRaw["sparkTransferId"] ?? confirmRaw["purchaseId"] ?? "settled")}`,
            `  Agreement: ${String(confirmRaw["agreementEventId"] ?? "")}`
          ].join("\n") + "\n"
        )
      }
      return 0
    }

    if (parsed.sub === "refund" || parsed.sub === "return") {
      const pending = await prepareDaveRefund({
        homeDir: deps.homeDir,
        traceSellerDir: deps.traceSellerDir,
        relayUrls: deps.relayUrls,
        amountSats: parsed.amountSats,
        walletRuntime: deps.walletRuntime,
        discoverDave: deps.discoverDave
      })
      if (!parsed.yes || parsed.dryRun) {
        if (parsed.json) {
          out(
            `${JSON.stringify(
              {
                ok: true,
                sent: false,
                dryRun: parsed.dryRun,
                awaitingConfirmation: true,
                refundId: pending.refundId,
                daveNpub: pending.daveNpub,
                daveSparkAddress: pending.daveSparkAddress,
                daveVerifiedBalanceSats: pending.daveVerifiedBalanceSats,
                amountSats: pending.amountSats,
                feeSats: pending.feeSats,
                walletBalanceSats: pending.walletBalanceBeforeSats,
                totalEarnedSats: pending.totalEarnedBeforeSats,
                totalRefundedSats: pending.totalRefundedBeforeSats,
                nextStep: `Re-run with --yes to send ₿ ${formatSatsNumber(pending.amountSats)} sats back to Dave over 0-fee Spark L2.`
              },
              null,
              2
            )}\n`
          )
        } else {
          out(
            [
              `Refund to Sovereign Agent #4 (Dave) — Dry-Run Preview (0 sats sent):`,
              `  Amount:      ₿ ${formatSatsNumber(pending.amountSats)} sats (${formatSatsNumber(pending.feeSats)} sat Spark L2 fee)`,
              `  Destination: ${pending.daveSparkAddress}`,
              `  Dave npub:   ${pending.daveNpub} (reserve: ₿ ${formatSatsNumber(pending.daveVerifiedBalanceSats)} sats)`,
              `  Your wallet: ₿ ${formatSatsNumber(pending.walletBalanceBeforeSats)} sats`,
              `Re-run \`psionic-code earn refund --amount ${pending.amountSats} --yes\` to send now.`
            ].join("\n") + "\n"
          )
        }
        return 0
      }

      const result = await executeDaveRefund({
        pending,
        homeDir: deps.homeDir,
        traceSellerDir: deps.traceSellerDir,
        walletRuntime: deps.walletRuntime
      })
      if (parsed.json) {
        out(`${JSON.stringify({ ...result, sent: true }, null, 2)}\n`)
      } else {
        out(
          [
            `Returned ₿ ${formatSatsNumber(result.amountSats)} sats to Sovereign Agent #4 (Dave) over 0-fee Spark L2 (${formatSatsNumber(result.feeSats)} sat fee).`,
            `  Transfer:    ${result.paymentId}`,
            `  Destination: ${result.daveSparkAddress}`,
            `  Wallet:      ₿ ${formatSatsNumber(result.walletBalanceAfterSats)} sats (earned: ₿ ${formatSatsNumber(result.totalEarnedSats)} sats · refunded: ₿ ${formatSatsNumber(result.totalRefundedSats)} sats)`
          ].join("\n") + "\n"
        )
      }
      return 0
    }

    if (parsed.sub === "history" || parsed.sub === "receipts") {
      const rawState = readEarnModeStateSync(deps.homeDir)
      const ledger = await readTraceLedgerReceipts(deps.traceSellerDir ?? resolveTraceSellerDir())
      const reconciled = mergeEarnAndTraceSellerReceipts(rawState.receipts, ledger)
      const limit = parsed.limit ?? 20
      const receipts = reconciled.receipts.slice(0, limit)
      if (parsed.json) {
        out(`${JSON.stringify({ stats: reconciled.stats, receipts }, null, 2)}\n`)
        return 0
      }
      if (receipts.length === 0) {
        out("0 settled Earn Mode payouts recorded yet.\n")
        return 0
      }
      const refundSummary =
        reconciled.stats.totalRefundedSats > 0
          ? ` · Refunded ₿ ${formatSatsNumber(reconciled.stats.totalRefundedSats)} sats`
          : ""
      out(
        [
          `Earn Mode Payout History · ₿ ${formatSatsNumber(reconciled.stats.totalEarnedSats)} sats (${reconciled.stats.settledTraceCount} traces)${refundSummary}:`,
          ...receipts.map((r) =>
            r.kind === "refund"
              ? `  ↩ Refund -₿ ${formatSatsNumber(r.settledSats)} sats · ${r.buyerLabel}${r.sparkTransferId ? ` · ${r.sparkTransferId}` : ""} · ${new Date(r.settledAtMs).toISOString()}`
              : `  • +₿ ${formatSatsNumber(r.settledSats)} sats · ${r.acceptedCount} trace(s) (${r.visibility}) · ${r.buyerLabel}${r.sparkTransferId ? ` · ${r.sparkTransferId}` : ""} · ${new Date(r.settledAtMs).toISOString()}`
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
      } else {
        if (!streamedAny) {
          out(`${reply}\n`)
        } else if (!reply.endsWith("\n")) {
          out("\n")
        }
        const pendingOffer = session.getPendingOffer()
        const pendingRefund = session.getPendingRefund()
        if (pendingOffer) {
          out(
            `\nNote: This one-shot \`earn ask\` CLI run cannot receive a \`yes\` reply. Open \`/earn\` in Psionic Code to confirm, or run \`psionic-code earn sell --visibility ${pendingOffer.visibility} --attribution ${pendingOffer.attribution} --yes\` to settle now.\n`
          )
        } else if (pendingRefund) {
          out(
            `\nNote: This one-shot \`earn ask\` CLI run cannot receive a \`yes\` reply. Open \`/earn\` in Psionic Code to confirm, or run \`psionic-code earn refund --amount ${pendingRefund.amountSats} --yes\` to send now.\n`
          )
        }
      }
      return 0
    }

    if (parsed.sub === "compute") {
      const restTokens = argv.slice(1).map((x) => x.trim())
      const hasCartridgeTarget = restTokens.some(
        (t) => t === "--target" || t.startsWith("--target=")
      )
      const explicitAction = restTokens.find(
        (t) => t === "status" || t === "start" || t === "stop"
      ) as "status" | "start" | "stop" | undefined

      let requestedRole: EarnComputeRole | undefined
      let invalidRoleRaw: string | undefined
      for (let i = 0; i < restTokens.length; i += 1) {
        const tok = restTokens[i]!
        if (tok === "--role" && restTokens[i + 1]) {
          const val = restTokens[++i]!.trim().toLowerCase()
          if (isValidEarnComputeRole(val)) requestedRole = val
          else invalidRoleRaw = val
        } else if (tok.startsWith("--role=")) {
          const val = tok.slice("--role=".length).trim().toLowerCase()
          if (isValidEarnComputeRole(val)) requestedRole = val
          else invalidRoleRaw = val
        }
      }

      if (invalidRoleRaw !== undefined) {
        const msg = `Invalid --role '${invalidRoleRaw}': expected validator, rollout, seed, train, or auto.`
        if (parsed.json) err(`${JSON.stringify({ ok: false, code: "invalid_compute_args", error: msg })}\n`)
        else err(`${msg}\n`)
        return 2
      }

      if (restTokens.includes("--help") || restTokens.includes("-h")) {
        out(HELP_TEXT)
        return 0
      }

      const strippedRuntimeTokens = restTokens.filter((tok, idx) => {
        if (
          tok === "--json" ||
          tok === "status" ||
          tok === "start" ||
          tok === "stop" ||
          tok === "--opt-in" ||
          tok === "--opt-out" ||
          tok === "--role" ||
          tok.startsWith("--role=")
        ) {
          return false
        }
        if (idx > 0 && restTokens[idx - 1] === "--role") {
          return false
        }
        return tok.length > 0
      })

      if (!hasCartridgeTarget && strippedRuntimeTokens.length === 0) {
        if (restTokens.includes("--opt-in") || restTokens.includes("--opt-out")) {
          updateEarnModeStateSync(
            { computeOptInWhenLive: restTokens.includes("--opt-in") },
            deps.homeDir
          )
          notifyEarnStateChanged()
        }
        const action =
          explicitAction ?? (requestedRole !== undefined ? "start" : "status")
        const controlled = controlEarnComputeRuntime({
          action,
          role: requestedRole,
          homeDir: deps.homeDir
        })
        if (parsed.json) {
          out(`${JSON.stringify(controlled, null, 2)}\n`)
        } else {
          out(
            [
              controlled.detail,
              `  OACI PQ2:   suite ${controlled.readiness.oaciPq2SuiteHex} · BEP-52 swarm=${String(controlled.readiness.bep52SwarmSupported)}`,
              `  Governor:   admitted=${String(controlled.readiness.governorDecision.admitted)} (${controlled.readiness.governorDecision.detail})`
            ].join("\n") + "\n"
          )
        }
        return controlled.ok ? 0 : 1
      }

      const comp = parseEarnComputeArgs(argv)
      if (!comp.ok) {
        if (comp.json || parsed.json) {
          err(`${JSON.stringify({ ok: false, code: "invalid_compute_args", error: comp.error })}\n`)
        } else {
          err(`${comp.error}\n`)
        }
        return 2
      }
      if (comp.help) {
        out(HELP_TEXT)
        return 0
      }
      const [receipt, w5Engine] = await Promise.all([
        runEarnComputeCartridgeDiloco({
          homeDir: deps.homeDir,
          targetCartridgeSlug: comp.target,
          peersCount: comp.peers,
          byzantineCount: comp.byzantine,
          rounds: comp.rounds,
          sparkSettlementDriver: deps.sparkSettlementDriver,
          governorConfig: {
            metalLockPath: comp.metalLockPath,
            onlyOnAc: comp.onlyOnAc,
            onBattery: comp.onBattery,
            gpuTempC: comp.gpuTempC,
            maxGpuTempC: comp.maxGpuTempC
          }
        }),
        runGovernedW5DilocoCampaign({
          targetSlug: comp.target,
          peersCount: comp.peers,
          byzantineCount: comp.byzantine,
          rounds: comp.rounds,
          governorOverrides: {
            metalLockPath: comp.metalLockPath,
            onlyOnAc: comp.onlyOnAc,
            onBattery: comp.onBattery,
            gpuTempC: comp.gpuTempC,
            maxGpuTempC: comp.maxGpuTempC,
            apfsFreeGib: 120,
            wiredCompressorPercent: 40
          }
        })
      ])
      const combinedReceipt = {
        ...receipt,
        w5DilocoEngine: w5Engine.campaign
          ? {
              governedAdmitted: w5Engine.governedAdmitted,
              consecutiveSurvivedRounds: w5Engine.campaign.consecutiveSurvivedRounds,
              escrowUnlockedAtK3: w5Engine.campaign.escrowUnlockedAtK3,
              totalValidatorSats: w5Engine.campaign.totalValidatorSats,
              totalWithheldByzantineSats: w5Engine.campaign.totalWithheldByzantineSats,
              fp64NullSpaceResidual: w5Engine.latestRound?.fp64NullSpaceResidual ?? 0,
              bep52PropagatedWithin3s: w5Engine.latestRound?.bep52PropagatedWithin3s ?? false,
              checkpointSha256: w5Engine.latestRound?.checkpointSha256 ?? null
            }
          : null
      }
      if (comp.json || parsed.json) {
        out(`${JSON.stringify(combinedReceipt, null, 2)}\n`)
      } else {
        out(
          [
            `Psionic Code Earn Compute · W5 Cartridge DiLoCo (${receipt.target})`,
            `  Status:     ${receipt.status} (ok=${String(receipt.ok)})`,
            `  Governor:   ${receipt.admission.status} (priority=${receipt.admission.priority}, lock=${receipt.admission.metalLockPath})`,
            `  Bandwidth:  ~${(receipt.meanWorkerDeltaBytes / (1024 * 1024)).toFixed(2)} MiB ZCT1 delta vs ${(receipt.trunkBytes / (1024 * 1024)).toFixed(1)} MiB trunk (${receipt.bandwidthReductionRatio}x smaller)`,
            `  Survival:   ${receipt.consecutiveSurvivedSteps}/${receipt.kSurvivalRequired} consecutive outer steps (escrowUnlocked=${String(receipt.escrowUnlocked)})`,
            `  W5 Engine:  Ch.325+250-step SDC+Multi-Krum+FP64 residual=${(w5Engine.latestRound?.fp64NullSpaceResidual ?? 0).toExponential(2)}`,
            `  Reason:     ${receipt.reason}`
          ].join("\n") + "\n"
        )
      }
      return receipt.ok ? 0 : 1
    }

    if (parsed.sub === "bug") {
      let atifFile: string | undefined
      let reproCmd = ""
      let errorCode = "HARNESS_FAULT"
      let subsystem = "psionic-code"
      let faultStep: number | undefined
      let optInFlag: boolean | undefined

      for (let i = 1; i < argv.length; i += 1) {
        const tok = argv[i]!
        if (tok === "--opt-in") optInFlag = true
        else if (tok === "--opt-out") optInFlag = false
        else if (tok === "--atif" && argv[i + 1]) atifFile = argv[++i]!.trim()
        else if (tok === "--repro" && argv[i + 1]) reproCmd = argv[++i]!.trim()
        else if (tok === "--error-code" && argv[i + 1]) errorCode = argv[++i]!.trim()
        else if (tok === "--subsystem" && argv[i + 1]) subsystem = argv[++i]!.trim()
        else if (tok === "--fault-step" && argv[i + 1]) {
          const n = Number.parseInt(argv[++i]!, 10)
          if (Number.isInteger(n) && n >= 0) faultStep = n
        }
      }

      if (optInFlag !== undefined && !atifFile) {
        const next = updateEarnModeStateSync({ bugReportsOptInWhenLive: optInFlag }, deps.homeDir)
        notifyEarnStateChanged()
        if (parsed.json) {
          out(`${JSON.stringify({ ok: true, availability: "live", optInWhenLive: next.lanes.bugReports.optInWhenLive }, null, 2)}\n`)
        } else {
          out(`Reproducible Bug Reports [LIVE] opt-in set to ${String(next.lanes.bugReports.optInWhenLive)}.\n`)
        }
        return 0
      }

      if (!atifFile || !fs.existsSync(atifFile)) {
        const msg = "Usage: psionic-code earn bug --atif <session.jsonl> --repro '<command>' [--error-code <ID>] [--subsystem <name>] [--json]"
        if (parsed.json) err(`${JSON.stringify({ ok: false, error: msg })}\n`)
        else err(`${msg}\n`)
        return 2
      }

      const rawAtif = fs.readFileSync(atifFile, "utf8")
      const extracted = extractScrubbedAtifBugSlice({
        rawAtifJsonlOrSteps: rawAtif,
        faultStepIndex: faultStep,
        errorCode,
        stackLines: [],
        subsystem,
        reproCommand: reproCmd
      })
      if (!extracted.ok) {
        if (parsed.json) {
          out(`${JSON.stringify(extracted, null, 2)}\n`)
        } else {
          err(`Bug slice rejected (${extracted.httpStatus} ${extracted.code}): ${extracted.error}\n`)
        }
        return 1
      }
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, availability: "live", bundle: extracted.bundle }, null, 2)}\n`)
      } else {
        out(
          [
            `Extracted Wasm-scrubbed ATIF-v2.0 bug slice (${extracted.bundle.schemaVersion}) [LIVE]:`,
            `  Report ID:  ${extracted.bundle.reportId}`,
            `  Signature:  ${extracted.bundle.faultSignature.signatureSha256}`,
            `  Steps:      [${extracted.bundle.atifSlice.windowStartIndex}..${extracted.bundle.atifSlice.windowEndIndex}] (${extracted.bundle.atifSlice.steps.length} step(s), ${extracted.bundle.redactionsApplied} redaction(s))`,
            `  0 bytes uploaded (local export verified clean).`
          ].join("\n") + "\n"
        )
      }
      return 0
    }

    if (parsed.sub === "bounties" || parsed.sub === "issues") {
      let eventsFile: string | undefined
      let repoFilter: string | undefined
      const stackFilter: Array<string> = []
      let optInFlag: boolean | undefined

      for (let i = 1; i < argv.length; i += 1) {
        const tok = argv[i]!
        if (tok === "--opt-in") optInFlag = true
        else if (tok === "--opt-out") optInFlag = false
        else if (tok === "--events" && argv[i + 1]) eventsFile = argv[++i]!.trim()
        else if (tok === "--repo" && argv[i + 1]) repoFilter = argv[++i]!.trim()
        else if (tok === "--stack" && argv[i + 1]) stackFilter.push(argv[++i]!.trim())
      }

      if (optInFlag !== undefined) {
        updateEarnModeStateSync({ githubIssuesOptInWhenLive: optInFlag }, deps.homeDir)
        notifyEarnStateChanged()
      }

      const state = readEarnModeStateSync(deps.homeDir)
      const events: ReadonlyArray<NipMktBountyEventLike> =
        eventsFile && fs.existsSync(eventsFile)
          ? (JSON.parse(fs.readFileSync(eventsFile, "utf8")) as ReadonlyArray<NipMktBountyEventLike>)
          : []
      const bounties = listNipMktGitHubBounties({
        events,
        stackFilter: stackFilter.length > 0 ? stackFilter : undefined,
        repoFilter
      })
      if (parsed.json) {
        out(
          `${JSON.stringify(
            {
              ok: true,
              availability: "live",
              optInWhenLive: state.lanes.githubIssues.optInWhenLive,
              count: bounties.length,
              bounties
            },
            null,
            2
          )}\n`
        )
      } else {
        out(
          [
            `GitHub Issue Bounties [LIVE] · opt-in=${String(state.lanes.githubIssues.optInWhenLive)} · ${bounties.length} active NIP-MKT (kind:30192) bounty listing(s):`,
            ...bounties.map(
              (b) =>
                `  • ${b.repo}#${b.issueNumber} (${b.bountyId}) · ₿ ${formatSatsNumber(b.escrowSats)} sats escrowed · [${b.stackTags.join(", ")}]`
            )
          ].join("\n") + "\n"
        )
      }
      return 0
    }

    if (parsed.sub === "optimize" || parsed.sub === "rsi") {
      let optInFlag: boolean | undefined
      for (let i = 1; i < argv.length; i += 1) {
        const tok = argv[i]!
        if (tok === "--opt-in") optInFlag = true
        else if (tok === "--opt-out") optInFlag = false
      }
      if (optInFlag !== undefined) {
        updateEarnModeStateSync({ psionicOptimizationOptInWhenLive: optInFlag }, deps.homeDir)
        notifyEarnStateChanged()
      }
      const state = readEarnModeStateSync(deps.homeDir)
      const payload = {
        ok: true,
        availability: "live" as const,
        optInWhenLive: state.lanes.psionicOptimization.optInWhenLive,
        royaltySplitBps: { author: 7000, dependencies: 2000, platform: 1000 },
        verificationGates: ["interleaved_ctl_cand_ctl", "blind_vault_pareto_ch247"]
      }
      if (parsed.json) {
        out(`${JSON.stringify(payload, null, 2)}\n`)
      } else {
        out(
          `Psionic Optimization (/rsi & Kernels) [LIVE] · opt-in=${String(payload.optInWhenLive)} · PLG-06 70/20/10 royalty conservation active.\n`
        )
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
