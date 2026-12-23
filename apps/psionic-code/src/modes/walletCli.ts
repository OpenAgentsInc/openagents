/**
 * `psionic-code wallet` / `psi wallet` CLI subcommand (`>= 0.5.0`, gated behind `#capabilities/wallet`).
 *
 * Subcommands:
 * - status   [--sync] [--json]
 * - create   [--force] [--json]
 * - import   <mnemonic...> [--force] [--json]
 * - receive  [--method lightning|spark|onchain] [--amount <sats>] [--memo <text>] [--qr|--no-qr] [--json]
 * - send     <destination> [--amount <sats>] [--speed fast|medium|slow] [--memo <text>] [--privacy full|pseudonymous|redacted|aggregate] [--dry-run] [--yes] [--json]
 * - history  [--limit <n>] [--json]
 * - deposits [--claim] [--json]
 * - policy   [--auto-approve <sats>] [--max-single <sats>] [--daily-limit <sats>] [--allow-onchain true|false] [--explorer-disclosure full|pseudonymous|redacted|aggregate] [--json]
 */
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  classifyWalletDestination,
  formatDestinationKindLabel,
  formatExplorerDisclosureDisplay,
  formatExplorerDisclosureShort,
  formatSatsAsBtc,
  formatSatsNumber,
  parseExplorerDisclosureInput,
  type ExplorerDisclosureLevel,
  type OnchainConfirmationSpeed,
  type WalletReceiveMethod,
  type WalletSpendPolicy
} from "@openagentsinc/wallet"
import { renderTerminalQrLines } from "../tui/modals/walletQr.ts"
import {
  WalletRuntimeService,
  getPsionicWalletRuntime,
  makeWalletRuntimeServiceFromRuntime,
  type PsionicWalletRuntime,
  type WalletRuntimeServiceShape
} from "../wallet/walletRuntime.ts"

export { WalletRuntimeService, type WalletRuntimeServiceShape }

class WalletCliParseError extends Data.TaggedError("WalletCliParseError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toWalletCliParseError = (err: unknown): WalletCliParseError =>
  err instanceof WalletCliParseError
    ? err
    : new WalletCliParseError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

export interface WalletCliDependencies {
  readonly getRuntime?: (() => PsionicWalletRuntime) | undefined
  readonly stdout?: ((chunk: string) => void) | undefined
  readonly stderr?: ((chunk: string) => void) | undefined
  readonly isTty?: boolean | undefined
}

const HELP_TEXT = [
  "Usage: psionic-code wallet <subcommand> [options]",
  "",
  "Subcommands:",
  "  status   [--sync] [--json]                                Show wallet balance, custody, and spend policy",
  "  create   [--force] [--json]                               Create a new 12-word self-custodial Spark wallet",
  "  import   <words...> [--force] [--json]                    Import an existing 12/24-word BIP39 mnemonic",
  "  receive  [--method lightning|spark|onchain] [--amount N]  Generate invoice/address with terminal QR",
  "           [--memo TEXT] [--qr|--no-qr] [--json]",
  "  send     <dest> [--amount N] [--speed fast|medium|slow]   Quote or send Bitcoin/Lightning/Spark payment",
  "           [--memo TEXT] [--privacy full|pseudonymous|redacted|aggregate] [--dry-run] [--yes] [--json]",
  "  history  [--limit N] [--json]                             List recent wallet payments",
  "  deposits [--claim] [--json]                               List or claim pending on-chain deposits",
  "  policy   [--auto-approve N] [--max-single N]              Inspect or update agent spend policy",
  "           [--daily-limit N] [--allow-onchain true|false]",
  "           [--explorer-disclosure full|pseudonymous|redacted|aggregate] [--json]",
  ""
].join("\n")

interface ParsedWalletCli {
  readonly sub: string
  readonly positionals: ReadonlyArray<string>
  readonly flags: Readonly<Record<string, string | boolean>>
}

function parseWalletCliArgs(argv: ReadonlyArray<string>): ParsedWalletCli {
  const positionals: Array<string> = []
  const flags: Record<string, string | boolean> = {}
  const valueFlags = new Set([
    "method",
    "amount",
    "amount-sats",
    "memo",
    "description",
    "speed",
    "confirmation-speed",
    "limit",
    "auto-approve",
    "max-single",
    "daily-limit",
    "allow-onchain",
    "privacy",
    "explorer-disclosure"
  ])
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!
    if (tok === "--") {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (tok === "-h" || tok === "--help") {
      flags["help"] = true
      continue
    }
    if (tok.startsWith("--no-")) {
      flags[tok.slice(5)] = false
      continue
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=")
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1)
      } else {
        const key = tok.slice(2)
        if (valueFlags.has(key) && argv[i + 1] !== undefined) {
          flags[key] = argv[++i]!
        } else {
          flags[key] = true
        }
      }
      continue
    }
    positionals.push(tok)
  }
  const sub = (positionals[0] ?? "status").toLowerCase()
  return {
    sub,
    positionals: positionals.slice(1),
    flags
  }
}

function parseNonNegInt(raw: string | boolean | undefined, flagName: string): number | undefined {
  if (raw === undefined || typeof raw === "boolean") return undefined
  const n = Number(raw.replace(/[,\s_]/g, ""))
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(`Invalid --${flagName}: expected non-negative integer sats.`)
  }
  return n
}

function parseBoolFlag(raw: string | boolean | undefined, flagName: string): boolean | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === "boolean") return raw
  const lower = raw.trim().toLowerCase()
  if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true
  if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false
  throw new Error(`Invalid --${flagName}: expected true or false.`)
}

function parseReceiveMethod(raw: string | boolean | undefined): WalletReceiveMethod {
  if (raw === undefined || typeof raw === "boolean") return "lightning"
  const norm = raw.trim().toLowerCase()
  if (norm === "lightning" || norm === "bolt11" || norm === "ln") return "lightning"
  if (norm === "spark" || norm === "spark_address") return "spark"
  if (norm === "onchain" || norm === "btc" || norm === "bitcoin") return "onchain"
  throw new Error(`Invalid --method '${raw}': expected lightning, spark, or onchain.`)
}

function parseConfirmationSpeed(
  raw: string | boolean | undefined
): OnchainConfirmationSpeed | undefined {
  if (raw === undefined || typeof raw === "boolean") return undefined
  const norm = raw.trim().toLowerCase()
  if (norm === "fast" || norm === "medium" || norm === "slow") return norm
  throw new Error(`Invalid --speed '${raw}': expected fast, medium, or slow.`)
}

function parseCliExplorerDisclosure(
  raw: string | boolean | undefined,
  flagName: string
): ExplorerDisclosureLevel | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === "boolean") {
    throw new Error(
      `Invalid --${flagName}: expected full, pseudonymous, redacted, or aggregate.`
    )
  }
  try {
    return parseExplorerDisclosureInput(raw)
  } catch (err) {
    throw new Error(
      `Invalid --${flagName}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

function checkCliSendPolicyPreFlight(
  policy: WalletSpendPolicy,
  spentLast24hSats: number,
  destination: string,
  amountSats: number | undefined
): string | null {
  const isOnchain = classifyWalletDestination(destination) === "bitcoin_onchain"
  if (isOnchain && !policy.allowOnchainWithdraw) {
    return "On-chain Bitcoin withdrawals are disabled by wallet spend policy. Enable `allowOnchainWithdraw` in /wallet → Policy or via `psionic-code wallet policy --allow-onchain true`."
  }
  if (amountSats !== undefined) {
    const requested = Math.floor(amountSats)
    if (requested > policy.maxSingleSendSats) {
      return `Requested ${requested.toLocaleString("en-US")} sats exceeds single-send limit of ${policy.maxSingleSendSats.toLocaleString("en-US")} sats. Update limits in /wallet → Policy or via \`psionic-code wallet policy --max-single <sats>\`.`
    }
    if (spentLast24hSats + requested > policy.dailySpendLimitSats) {
      const remaining = Math.max(0, policy.dailySpendLimitSats - spentLast24hSats)
      return `Requested ${requested.toLocaleString("en-US")} sats would exceed the 24h spend limit (${spentLast24hSats.toLocaleString("en-US")} / ${policy.dailySpendLimitSats.toLocaleString("en-US")} sats used; ${remaining.toLocaleString("en-US")} sats remaining).`
    }
  }
  return null
}

export const runWalletCliEffect = (
  argv: ReadonlyArray<string>,
  deps: WalletCliDependencies = {}
): Effect.Effect<number> =>
  Effect.gen(function* () {
    const out = deps.stdout ?? ((chunk: string) => process.stdout.write(chunk))
    const err = deps.stderr ?? ((chunk: string) => process.stderr.write(chunk))
    const parsed = parseWalletCliArgs(argv)
    const asJson = parsed.flags["json"] === true

    if (parsed.flags["help"] === true || parsed.sub === "help") {
      out(HELP_TEXT)
      return 0
    }

    const svcOpt = yield* Effect.serviceOption(WalletRuntimeService)
    const svc =
      deps.getRuntime === undefined && Option.isSome(svcOpt)
        ? svcOpt.value
        : makeWalletRuntimeServiceFromRuntime((deps.getRuntime ?? getPsionicWalletRuntime)())

    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        if (parsed.sub === "status" || parsed.sub === "balance") {
          const current = yield* svc.getSnapshot()
          const doSync = parsed.flags["sync"] !== false && current.initialized
          const snapshot = doSync ? yield* svc.refresh() : current
          if (asJson) {
            out(`${JSON.stringify(snapshot, null, 2)}\n`)
            return 0
          }
          const pendingTag =
            typeof snapshot.pendingReceiveSats === "number" && snapshot.pendingReceiveSats > 0
              ? ` · pending +₿ ${formatSatsNumber(snapshot.pendingReceiveSats)} sats`
              : ""
          const lines = [
            `Bitcoin Wallet (Spark) · ₿ ${formatSatsNumber(snapshot.balanceSats)} sats (${formatSatsAsBtc(snapshot.balanceSats)})${pendingTag}`,
            `Status:        ${snapshot.initialized ? (snapshot.connected ? "Connected" : "Initialized") : "Not initialized"}`,
            `Network:       ${snapshot.network}`,
            `Custody:       ${snapshot.storageBackend ?? "not initialized"}`,
            ...(snapshot.sparkAddress ? [`Spark address: ${snapshot.sparkAddress}`] : []),
            ...(snapshot.npub ? [`Identity:      ${snapshot.npub}`] : []),
            `Agent policy:  auto <= ${formatSatsNumber(snapshot.policy.autoApproveMaxSats)} · per-tx <= ${formatSatsNumber(snapshot.policy.maxSingleSendSats)} · daily ${formatSatsNumber(snapshot.spentLast24hSats)}/${formatSatsNumber(snapshot.policy.dailySpendLimitSats)} sats · on-chain ${snapshot.policy.allowOnchainWithdraw ? "allowed" : "disabled"} · explorer ${formatExplorerDisclosureShort(snapshot.policy.explorerDisclosure)}`
          ]
          out(`${lines.join("\n")}\n`)
          return 0
        }

        if (parsed.sub === "create" || parsed.sub === "init") {
          const created = yield* svc.createWallet()
          if (asJson) {
            const payload = created.newlyCreated
              ? created
              : { snapshot: created.snapshot, newlyCreated: created.newlyCreated }
            out(`${JSON.stringify(payload, null, 2)}\n`)
            return 0
          }
          if (!created.newlyCreated) {
            out(
              [
                `Spark wallet already initialized (${created.snapshot.network} · ${created.snapshot.storageBackend ?? "file"}).`,
                `Identity (npub): ${created.snapshot.npub ?? "—"}`
              ].join("\n") + "\n"
            )
            return 0
          }
          out(
            [
              `Created Spark wallet (${created.snapshot.network} · ${created.snapshot.storageBackend ?? "file"}).`,
              `Identity (npub): ${created.snapshot.npub ?? "—"}`,
              `Recovery phrase (store offline & private):`,
              `  ${created.mnemonic}`
            ].join("\n") + "\n"
          )
          return 0
        }

        if (parsed.sub === "import") {
          const force = parsed.flags["force"] === true
          const mnemonic = parsed.positionals.join(" ").trim()
          if (!mnemonic) {
            err("Usage: psionic-code wallet import <12-or-24-word mnemonic> [--force]\n")
            return 2
          }
          const snapshot = yield* svc.importWallet(mnemonic, force)
          if (asJson) {
            out(`${JSON.stringify(snapshot, null, 2)}\n`)
            return 0
          }
          out(
            `Imported Spark wallet (${snapshot.network} · ${snapshot.storageBackend ?? "file"}) · ₿ ${formatSatsNumber(snapshot.balanceSats)} sats.\n`
          )
          return 0
        }

        if (parsed.sub === "receive" || parsed.sub === "recv" || parsed.sub === "invoice") {
          const method = yield* Effect.try({
            try: () => parseReceiveMethod(parsed.flags["method"]),
            catch: toWalletCliParseError
          })
          const amountSats = yield* Effect.try({
            try: () =>
              parseNonNegInt(parsed.flags["amount"] ?? parsed.flags["amount-sats"], "amount"),
            catch: toWalletCliParseError
          })
          const description =
            typeof parsed.flags["memo"] === "string"
              ? parsed.flags["memo"]
              : typeof parsed.flags["description"] === "string"
                ? parsed.flags["description"]
                : undefined
          const result = yield* svc.receive({ method, amountSats, description })
          if (asJson) {
            out(`${JSON.stringify(result, null, 2)}\n`)
            return 0
          }
          const showQr =
            parsed.flags["qr"] === true ||
            (parsed.flags["qr"] !== false && (deps.isTty ?? process.stdout.isTTY === true))
          const lines = [
            `Receive (${result.method}):`,
            result.paymentRequest,
            `Fee: ${formatSatsNumber(result.feeSats)} sats`
          ]
          if (showQr) {
            lines.push("", ...renderTerminalQrLines(result.paymentRequest, { quietZone: 1 }))
          }
          out(`${lines.join("\n")}\n`)
          return 0
        }

        if (parsed.sub === "send" || parsed.sub === "pay" || parsed.sub === "withdraw") {
          const destination = parsed.positionals[0]?.trim() ?? ""
          if (!destination) {
            err(
              "Usage: psionic-code wallet send <destination> [--amount <sats>] [--speed fast|medium|slow] [--memo <text>] [--privacy full|pseudonymous|redacted|aggregate] [--dry-run] [--yes]\n"
            )
            return 2
          }
          const amountSats = yield* Effect.try({
            try: () =>
              parseNonNegInt(parsed.flags["amount"] ?? parsed.flags["amount-sats"], "amount"),
            catch: toWalletCliParseError
          })
          const confirmationSpeed = yield* Effect.try({
            try: () =>
              parseConfirmationSpeed(parsed.flags["speed"] ?? parsed.flags["confirmation-speed"]),
            catch: toWalletCliParseError
          })
          const explorerPrivacy = yield* Effect.try({
            try: () => parseCliExplorerDisclosure(parsed.flags["privacy"], "privacy"),
            catch: toWalletCliParseError
          })
          const comment =
            typeof parsed.flags["memo"] === "string"
              ? parsed.flags["memo"]
              : typeof parsed.flags["description"] === "string"
                ? parsed.flags["description"]
                : undefined
          const dryRun = parsed.flags["dry-run"] === true
          const confirmed = parsed.flags["yes"] === true

          if (confirmed && !dryRun) {
            const snap = yield* svc.getSnapshot()
            const preFlightErr = checkCliSendPolicyPreFlight(
              snap.policy,
              snap.spentLast24hSats,
              destination,
              amountSats
            )
            if (preFlightErr !== null) {
              return yield* Effect.fail(new WalletCliParseError({ message: preFlightErr }))
            }
          }

          const quote = yield* svc.prepareSend({
            destination,
            amountSats,
            confirmationSpeed,
            comment,
            source: "cli"
          })

          if (dryRun || !confirmed) {
            if (asJson) {
              out(
                `${JSON.stringify({ status: dryRun ? "dry_run_quote" : "confirmation_required", quote }, null, 2)}\n`
              )
              return dryRun ? 0 : 2
            }
            const lines = [
              `Quote (${formatDestinationKindLabel(quote.destinationKind)}):`,
              `  Amount: ${formatSatsNumber(quote.amountSats)} sats`,
              `  Fee:    ${formatSatsNumber(quote.feeSats)} sats`,
              `  Total:  ${formatSatsNumber(quote.totalSats)} sats`,
              ...(quote.onchainFeeQuote
                ? [
                    `  Tiers:  slow ${formatSatsNumber(quote.onchainFeeQuote.slowSats)} · medium ${formatSatsNumber(quote.onchainFeeQuote.mediumSats)} · fast ${formatSatsNumber(quote.onchainFeeQuote.fastSats)} sats`
                  ]
                : []),
              ...(!quote.policyEvaluation.allowed
                ? [
                    `  Policy: DENIED — ${quote.policyEvaluation.reason ?? "blocked by wallet spend policy"}`
                  ]
                : []),
              dryRun
                ? "Dry run only — no funds sent."
                : "Re-run with --yes to broadcast this quote-pinned payment."
            ]
            out(`${lines.join("\n")}\n`)
            return dryRun ? 0 : 2
          }

          if (!quote.policyEvaluation.allowed) {
            return yield* Effect.fail(
              new WalletCliParseError({
                message:
                  quote.policyEvaluation.reason ??
                  "Payment exceeds configured wallet spend policy."
              })
            )
          }

          const receipt = yield* svc.send({
            destination,
            amountSats: amountSats ?? quote.amountSats,
            confirmationSpeed,
            comment,
            source: "cli",
            maxApprovedTotalSats: quote.totalSats,
            maxApprovedFeeSats: quote.feeSats,
            ...(explorerPrivacy !== undefined ? { explorerPrivacy } : {})
          })
          if (asJson) {
            out(`${JSON.stringify(receipt, null, 2)}\n`)
            return 0
          }
          out(
            `Sent ₿ ${formatSatsNumber(receipt.amountSats)} sats (fee ${formatSatsNumber(receipt.feeSats)} sats · ${receipt.status} · id ${receipt.paymentId}).\n`
          )
          return 0
        }

        if (parsed.sub === "history" || parsed.sub === "tx" || parsed.sub === "txs") {
          const parsedLimit = yield* Effect.try({
            try: () => parseNonNegInt(parsed.flags["limit"], "limit"),
            catch: toWalletCliParseError
          })
          const limit = Math.max(1, Math.min(100, parsedLimit ?? 20))
          const payments = yield* svc.listPayments(limit)
          if (asJson) {
            out(`${JSON.stringify(payments, null, 2)}\n`)
            return 0
          }
          if (payments.length === 0) {
            out("No wallet transactions recorded yet.\n")
            return 0
          }
          const lines = payments.map((p) => {
            const dir = p.direction === "receive" ? "IN " : "OUT"
            const ts =
              p.timestamp > 0
                ? new Date(p.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ")
                : "—"
            return `${dir}  ${formatSatsNumber(p.amountSats).padStart(10)} sats  (fee ${p.feeSats})  [${p.method}]  ${p.status}  ${ts}  ${p.id}`
          })
          out(`${lines.join("\n")}\n`)
          return 0
        }

        if (parsed.sub === "deposits" || parsed.sub === "claim") {
          const shouldClaim = parsed.sub === "claim" || parsed.flags["claim"] === true
          if (shouldClaim) {
            const summary = yield* svc.claimDeposits()
            if (asJson) {
              out(`${JSON.stringify(summary, null, 2)}\n`)
              return 0
            }
            out(
              `Claimed ${summary.claimed.length} deposit(s) (+${formatSatsNumber(summary.claimedSats)} sats)${summary.failed.length > 0 ? `, ${summary.failed.length} failed` : ""}.\n`
            )
            return 0
          }
          const deposits = yield* svc.listUnclaimedDeposits()
          if (asJson) {
            out(`${JSON.stringify(deposits, null, 2)}\n`)
            return 0
          }
          if (deposits.length === 0) {
            out("No unclaimed on-chain deposits.\n")
            return 0
          }
          const lines = deposits.map(
            (d) =>
              `${d.txid}:${d.vout}  ${formatSatsNumber(d.amountSats)} sats${d.claimError ? `  (${d.claimError})` : ""}`
          )
          out(`${lines.join("\n")}\n`)
          return 0
        }

        if (parsed.sub === "policy" || parsed.sub === "limits") {
          const patch = yield* Effect.try({
            try: () => {
              const p: Partial<WalletSpendPolicy> = {}
              const autoApprove = parseNonNegInt(parsed.flags["auto-approve"], "auto-approve")
              const maxSingle = parseNonNegInt(parsed.flags["max-single"], "max-single")
              const dailyLimit = parseNonNegInt(parsed.flags["daily-limit"], "daily-limit")
              const allowOnchain = parseBoolFlag(parsed.flags["allow-onchain"], "allow-onchain")
              const explorerDisclosure = parseCliExplorerDisclosure(
                parsed.flags["explorer-disclosure"],
                "explorer-disclosure"
              )
              if (autoApprove !== undefined)
                (p as { autoApproveMaxSats?: number }).autoApproveMaxSats = autoApprove
              if (maxSingle !== undefined)
                (p as { maxSingleSendSats?: number }).maxSingleSendSats = maxSingle
              if (dailyLimit !== undefined)
                (p as { dailySpendLimitSats?: number }).dailySpendLimitSats = dailyLimit
              if (allowOnchain !== undefined)
                (p as { allowOnchainWithdraw?: boolean }).allowOnchainWithdraw = allowOnchain
              if (explorerDisclosure !== undefined)
                (p as { explorerDisclosure?: ExplorerDisclosureLevel }).explorerDisclosure =
                  explorerDisclosure
              return p
            },
            catch: toWalletCliParseError
          })
          const hasPatch = Object.keys(patch).length > 0
          const policy = hasPatch
            ? yield* svc.updatePolicy(patch)
            : (yield* svc.getSnapshot()).policy
          const snap = yield* svc.getSnapshot()
          if (asJson) {
            out(
              `${JSON.stringify({ policy, spentLast24hSats: snap.spentLast24hSats, remainingDailySats: snap.remainingDailySats }, null, 2)}\n`
            )
            return 0
          }
          out(
            [
              `Agent Spend Policy${hasPatch ? " (updated)" : ""}:`,
              `  Auto-approve:         <= ${formatSatsNumber(policy.autoApproveMaxSats)} sats`,
              `  Per-send cap:         <= ${formatSatsNumber(policy.maxSingleSendSats)} sats`,
              `  Daily spend cap:      <= ${formatSatsNumber(policy.dailySpendLimitSats)} sats (${formatSatsNumber(snap.spentLast24hSats)} spent / ${formatSatsNumber(snap.remainingDailySats)} remaining)`,
              `  On-chain withdraw:    ${policy.allowOnchainWithdraw ? "allowed" : "disabled"}`,
              `  Explorer disclosure:  ${formatExplorerDisclosureDisplay(policy.explorerDisclosure)}`
            ].join("\n") + "\n"
          )
          return 0
        }

        err(`Unknown wallet subcommand '${parsed.sub}'. Run 'psionic-code wallet --help'.\n`)
        return 2
      })
    )

    if (outcome._tag === "Failure") {
      const message = outcome.failure.message
      if (asJson) {
        out(`${JSON.stringify({ ok: false, error: message })}\n`)
      } else {
        err(`wallet ${parsed.sub} failed: ${message}\n`)
      }
      return 1
    }
    return outcome.success
  })

export async function runWalletCli(
  argv: ReadonlyArray<string>,
  deps: WalletCliDependencies = {}
): Promise<number> {
  return runWalletCliWithRuntime(argv, deps)
}

async function runWalletCliWithRuntime(
  argv: ReadonlyArray<string>,
  deps: WalletCliDependencies = {}
): Promise<number> {
  const out = deps.stdout ?? ((chunk: string) => process.stdout.write(chunk))
  const err = deps.stderr ?? ((chunk: string) => process.stderr.write(chunk))
  const parsed = parseWalletCliArgs(argv)
  const asJson = parsed.flags["json"] === true

  if (parsed.flags["help"] === true || parsed.sub === "help") {
    out(HELP_TEXT)
    return 0
  }

  const rt = (deps.getRuntime ?? getPsionicWalletRuntime)()

  try {
    if (parsed.sub === "status" || parsed.sub === "balance") {
      const doSync = parsed.flags["sync"] !== false && rt.getSnapshot().initialized
      const snapshot = doSync ? await rt.refresh() : rt.getSnapshot()
      if (asJson) {
        out(`${JSON.stringify(snapshot, null, 2)}\n`)
        return 0
      }
      const lines = [
        `Bitcoin Wallet (Spark) · ₿ ${formatSatsNumber(snapshot.balanceSats)} sats (${formatSatsAsBtc(snapshot.balanceSats)})`,
        `Status:        ${snapshot.initialized ? (snapshot.connected ? "Connected" : "Initialized") : "Not initialized"}`,
        `Network:       ${snapshot.network}`,
        `Custody:       ${snapshot.storageBackend ?? "not initialized"}`,
        ...(snapshot.sparkAddress ? [`Spark address: ${snapshot.sparkAddress}`] : []),
        ...(snapshot.npub ? [`Identity:      ${snapshot.npub}`] : []),
        `Agent policy:  auto <= ${formatSatsNumber(snapshot.policy.autoApproveMaxSats)} · per-tx <= ${formatSatsNumber(snapshot.policy.maxSingleSendSats)} · daily ${formatSatsNumber(snapshot.spentLast24hSats)}/${formatSatsNumber(snapshot.policy.dailySpendLimitSats)} sats · on-chain ${snapshot.policy.allowOnchainWithdraw ? "allowed" : "disabled"}`
      ]
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.sub === "create" || parsed.sub === "init") {
      const created = await rt.createWallet()
      if (asJson) {
        const payload = created.newlyCreated
          ? created
          : { snapshot: created.snapshot, newlyCreated: created.newlyCreated }
        out(`${JSON.stringify(payload, null, 2)}\n`)
        return 0
      }
      if (!created.newlyCreated) {
        out(
          [
            `Spark wallet already initialized (${created.snapshot.network} · ${created.snapshot.storageBackend ?? "file"}).`,
            `Identity (npub): ${created.snapshot.npub ?? "—"}`
          ].join("\n") + "\n"
        )
        return 0
      }
      out(
        [
          `Created Spark wallet (${created.snapshot.network} · ${created.snapshot.storageBackend ?? "file"}).`,
          `Identity (npub): ${created.snapshot.npub ?? "—"}`,
          `Recovery phrase (store offline & private):`,
          `  ${created.mnemonic}`
        ].join("\n") + "\n"
      )
      return 0
    }

    if (parsed.sub === "import") {
      const force = parsed.flags["force"] === true
      const mnemonic = parsed.positionals.join(" ").trim()
      if (!mnemonic) {
        err("Usage: psionic-code wallet import <12-or-24-word mnemonic> [--force]\n")
        return 2
      }
      const snapshot = await rt.importWallet(mnemonic, force)
      if (asJson) {
        out(`${JSON.stringify(snapshot, null, 2)}\n`)
        return 0
      }
      out(
        `Imported Spark wallet (${snapshot.network} · ${snapshot.storageBackend ?? "file"}) · ₿ ${formatSatsNumber(snapshot.balanceSats)} sats.\n`
      )
      return 0
    }

    if (parsed.sub === "receive" || parsed.sub === "recv" || parsed.sub === "invoice") {
      const method = parseReceiveMethod(parsed.flags["method"])
      const amountSats = parseNonNegInt(
        parsed.flags["amount"] ?? parsed.flags["amount-sats"],
        "amount"
      )
      const description =
        typeof parsed.flags["memo"] === "string"
          ? parsed.flags["memo"]
          : typeof parsed.flags["description"] === "string"
            ? parsed.flags["description"]
            : undefined
      const result = await rt.receive({ method, amountSats, description })
      if (asJson) {
        out(`${JSON.stringify(result, null, 2)}\n`)
        return 0
      }
      const showQr =
        parsed.flags["qr"] === true ||
        (parsed.flags["qr"] !== false && (deps.isTty ?? process.stdout.isTTY === true))
      const lines = [
        `Receive (${result.method}):`,
        result.paymentRequest,
        `Fee: ${formatSatsNumber(result.feeSats)} sats`
      ]
      if (showQr) {
        lines.push("", ...renderTerminalQrLines(result.paymentRequest, { quietZone: 1 }))
      }
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.sub === "send" || parsed.sub === "pay" || parsed.sub === "withdraw") {
      const destination = parsed.positionals[0]?.trim() ?? ""
      if (!destination) {
        err(
          "Usage: psionic-code wallet send <destination> [--amount <sats>] [--speed fast|medium|slow] [--memo <text>] [--privacy full|pseudonymous|redacted|aggregate] [--dry-run] [--yes]\n"
        )
        return 2
      }
      const amountSats = parseNonNegInt(
        parsed.flags["amount"] ?? parsed.flags["amount-sats"],
        "amount"
      )
      const confirmationSpeed = parseConfirmationSpeed(
        parsed.flags["speed"] ?? parsed.flags["confirmation-speed"]
      )
      const explorerPrivacy = parseCliExplorerDisclosure(parsed.flags["privacy"], "privacy")
      const comment =
        typeof parsed.flags["memo"] === "string"
          ? parsed.flags["memo"]
          : typeof parsed.flags["description"] === "string"
            ? parsed.flags["description"]
            : undefined
      const dryRun = parsed.flags["dry-run"] === true
      const confirmed = parsed.flags["yes"] === true

      if (confirmed && !dryRun) {
        const snap = rt.getSnapshot()
        const preFlightErr = checkCliSendPolicyPreFlight(
          snap.policy,
          snap.spentLast24hSats,
          destination,
          amountSats
        )
        if (preFlightErr !== null) {
          throw new Error(preFlightErr)
        }
      }

      const quote = await rt.prepareSend({
        destination,
        amountSats,
        confirmationSpeed,
        comment,
        source: "cli"
      })

      if (dryRun || !confirmed) {
        if (asJson) {
          out(
            `${JSON.stringify({ status: dryRun ? "dry_run_quote" : "confirmation_required", quote }, null, 2)}\n`
          )
          return dryRun ? 0 : 2
        }
        const lines = [
          `Quote (${formatDestinationKindLabel(quote.destinationKind)}):`,
          `  Amount: ${formatSatsNumber(quote.amountSats)} sats`,
          `  Fee:    ${formatSatsNumber(quote.feeSats)} sats`,
          `  Total:  ${formatSatsNumber(quote.totalSats)} sats`,
          ...(quote.onchainFeeQuote
            ? [
                `  Tiers:  slow ${formatSatsNumber(quote.onchainFeeQuote.slowSats)} · medium ${formatSatsNumber(quote.onchainFeeQuote.mediumSats)} · fast ${formatSatsNumber(quote.onchainFeeQuote.fastSats)} sats`
              ]
            : []),
          ...(!quote.policyEvaluation.allowed
            ? [
                `  Policy: DENIED — ${quote.policyEvaluation.reason ?? "blocked by wallet spend policy"}`
              ]
            : []),
          dryRun
            ? "Dry run only — no funds sent."
            : "Re-run with --yes to broadcast this quote-pinned payment."
        ]
        out(`${lines.join("\n")}\n`)
        return dryRun ? 0 : 2
      }

      if (!quote.policyEvaluation.allowed) {
        throw new Error(
          quote.policyEvaluation.reason ?? "Payment exceeds configured wallet spend policy."
        )
      }

      const receipt = await rt.send({
        destination,
        amountSats: amountSats ?? quote.amountSats,
        confirmationSpeed,
        comment,
        source: "cli",
        maxApprovedTotalSats: quote.totalSats,
        maxApprovedFeeSats: quote.feeSats,
        ...(explorerPrivacy !== undefined ? { explorerPrivacy } : {})
      })
      if (asJson) {
        out(`${JSON.stringify(receipt, null, 2)}\n`)
        return 0
      }
      out(
        `Sent ₿ ${formatSatsNumber(receipt.amountSats)} sats (fee ${formatSatsNumber(receipt.feeSats)} sats · ${receipt.status} · id ${receipt.paymentId}).\n`
      )
      return 0
    }

    if (parsed.sub === "history" || parsed.sub === "tx" || parsed.sub === "txs") {
      const limit = Math.max(1, Math.min(100, parseNonNegInt(parsed.flags["limit"], "limit") ?? 20))
      const payments = await rt.listPayments(limit)
      if (asJson) {
        out(`${JSON.stringify(payments, null, 2)}\n`)
        return 0
      }
      if (payments.length === 0) {
        out("No wallet transactions recorded yet.\n")
        return 0
      }
      const lines = payments.map((p) => {
        const dir = p.direction === "receive" ? "IN " : "OUT"
        const ts =
          p.timestamp > 0
            ? new Date(p.timestamp * 1000).toISOString().slice(0, 16).replace("T", " ")
            : "—"
        return `${dir}  ${formatSatsNumber(p.amountSats).padStart(10)} sats  (fee ${p.feeSats})  [${p.method}]  ${p.status}  ${ts}  ${p.id}`
      })
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.sub === "deposits" || parsed.sub === "claim") {
      const shouldClaim = parsed.sub === "claim" || parsed.flags["claim"] === true
      if (shouldClaim) {
        const summary = await rt.claimDeposits()
        if (asJson) {
          out(`${JSON.stringify(summary, null, 2)}\n`)
          return 0
        }
        out(
          `Claimed ${summary.claimed.length} deposit(s) (+${formatSatsNumber(summary.claimedSats)} sats)${summary.failed.length > 0 ? `, ${summary.failed.length} failed` : ""}.\n`
        )
        return 0
      }
      const deposits = await rt.listUnclaimedDeposits()
      if (asJson) {
        out(`${JSON.stringify(deposits, null, 2)}\n`)
        return 0
      }
      if (deposits.length === 0) {
        out("No unclaimed on-chain deposits.\n")
        return 0
      }
      const lines = deposits.map(
        (d) =>
          `${d.txid}:${d.vout}  ${formatSatsNumber(d.amountSats)} sats${d.claimError ? `  (${d.claimError})` : ""}`
      )
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (parsed.sub === "policy" || parsed.sub === "limits") {
      const patch: Partial<WalletSpendPolicy> = {}
      const autoApprove = parseNonNegInt(parsed.flags["auto-approve"], "auto-approve")
      const maxSingle = parseNonNegInt(parsed.flags["max-single"], "max-single")
      const dailyLimit = parseNonNegInt(parsed.flags["daily-limit"], "daily-limit")
      const allowOnchain = parseBoolFlag(parsed.flags["allow-onchain"], "allow-onchain")
      const explorerDisclosure = parseCliExplorerDisclosure(
        parsed.flags["explorer-disclosure"],
        "explorer-disclosure"
      )
      if (autoApprove !== undefined)
        (patch as { autoApproveMaxSats?: number }).autoApproveMaxSats = autoApprove
      if (maxSingle !== undefined)
        (patch as { maxSingleSendSats?: number }).maxSingleSendSats = maxSingle
      if (dailyLimit !== undefined)
        (patch as { dailySpendLimitSats?: number }).dailySpendLimitSats = dailyLimit
      if (allowOnchain !== undefined)
        (patch as { allowOnchainWithdraw?: boolean }).allowOnchainWithdraw = allowOnchain
      if (explorerDisclosure !== undefined)
        (patch as { explorerDisclosure?: ExplorerDisclosureLevel }).explorerDisclosure =
          explorerDisclosure

      const hasPatch = Object.keys(patch).length > 0
      const policy = hasPatch ? rt.updatePolicy(patch) : rt.getSnapshot().policy
      const snap = rt.getSnapshot()
      if (asJson) {
        out(
          `${JSON.stringify({ policy, spentLast24hSats: snap.spentLast24hSats, remainingDailySats: snap.remainingDailySats }, null, 2)}\n`
        )
        return 0
      }
      out(
        [
          `Agent Spend Policy${hasPatch ? " (updated)" : ""}:`,
          `  Auto-approve:         <= ${formatSatsNumber(policy.autoApproveMaxSats)} sats`,
          `  Per-send cap:         <= ${formatSatsNumber(policy.maxSingleSendSats)} sats`,
          `  Daily spend cap:      <= ${formatSatsNumber(policy.dailySpendLimitSats)} sats (${formatSatsNumber(snap.spentLast24hSats)} spent / ${formatSatsNumber(snap.remainingDailySats)} remaining)`,
          `  On-chain withdraw:    ${policy.allowOnchainWithdraw ? "allowed" : "disabled"}`,
          `  Explorer disclosure:  ${formatExplorerDisclosureDisplay(policy.explorerDisclosure)}`
        ].join("\n") + "\n"
      )
      return 0
    }

    err(`Unknown wallet subcommand '${parsed.sub}'. Run 'psionic-code wallet --help'.\n`)
    return 2
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (asJson) {
      out(`${JSON.stringify({ ok: false, error: message })}\n`)
    } else {
      err(`wallet ${parsed.sub} failed: ${message}\n`)
    }
    return 1
  }
}
