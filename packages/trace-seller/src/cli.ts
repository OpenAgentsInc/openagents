#!/usr/bin/env node
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  TRACE_PURCHASE_TERMS_V1_MARKDOWN,
  TRACE_PURCHASE_TERMS_VERSION,
  type TraceAttribution,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { makeDataBrokerHttpClientLayer } from "./brokerClient.ts"
import { TraceSellerInputError } from "./errors.ts"
import { readTraceSellerConfig, resolveTraceSellerDir } from "./config.ts"
import { startTraceSellerMcpStdioServer } from "./mcpServer.ts"
import {
  makeTraceSellerOrchestratorLayer,
  TraceSellerOrchestrator,
  type TraceSellerOrchestratorShape
} from "./service.ts"
import { makeDiskSeedCustodyLayer } from "./wallet/custody.ts"
import {
  makeBreezSparkWalletLayer,
  makeSimulatedSparkHub,
  makeSimulatedSparkWalletLayer,
  type SimulatedSparkHub,
  type SparkWalletNetwork
} from "./wallet/sparkWallet.ts"

export interface LiveTraceSellerLayerOptions {
  readonly traceSellerDir?: string | undefined
  readonly sessionDirs?: ReadonlyArray<string> | undefined
  readonly psionicVersion?: string | undefined
  readonly brokerBaseUrl?: string | undefined
  readonly getAuthToken?: (() => Promise<string | undefined> | string | undefined) | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly simulatedHub?: SimulatedSparkHub | undefined
  readonly simulatedWalletId?: string | undefined
}

export const resolveDefaultOpenAgentsToken = async (): Promise<string | undefined> => {
  const envKey =
    process.env["OPENAGENTS_API_KEY"]?.trim() || process.env["OA_API_KEY"]?.trim()
  if (envKey) return envKey
  const candidates = [
    path.join(os.homedir(), ".openagents", "psionic-code", "auth.json"),
    path.join(os.homedir(), ".psionic", "auth.json"),
    path.join(os.homedir(), ".openagents", "auth.json")
  ]
  for (const p of candidates) {
    try {
      const raw = await fsp.readFile(p, "utf8")
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const tok =
        (typeof parsed["apiKey"] === "string" ? parsed["apiKey"] : undefined) ??
        (typeof parsed["accessToken"] === "string" ? parsed["accessToken"] : undefined) ??
        (typeof parsed["token"] === "string" ? parsed["token"] : undefined)
      if (tok && tok.trim().length > 0) return tok.trim()
    } catch (err) {
      if (err) continue
    }
  }
  return undefined
}

export const makeLiveTraceSellerLayer = async (options?: LiveTraceSellerLayerOptions) => {
  const dir = resolveTraceSellerDir(options?.traceSellerDir)
  const cfg = await readTraceSellerConfig(dir)
  const resolvedToken = options?.getAuthToken
    ? await options.getAuthToken()
    : await resolveDefaultOpenAgentsToken()
  const network: SparkWalletNetwork = cfg.network
  const psionicVersion =
    options?.psionicVersion ?? process.env["PSIONIC_CODE_VERSION"] ?? "0.5.0-alpha.0"

  const custodyLayer = makeDiskSeedCustodyLayer({ traceSellerDir: dir })
  const useSim =
    options?.simulatedHub !== undefined || process.env["OA_TRACE_SELLER_SIM_WALLET"] === "1"
  const walletLayer = useSim
    ? makeSimulatedSparkWalletLayer({
        hub: options?.simulatedHub ?? makeSimulatedSparkHub(),
        walletId: options?.simulatedWalletId ?? "seller-local",
        network
      })
    : makeBreezSparkWalletLayer({
        network,
        storageDir: path.join(dir, "spark", network)
      })

  const brokerLayer = makeDataBrokerHttpClientLayer({
    getBaseUrl: () => options?.brokerBaseUrl ?? cfg.brokerBaseUrl,
    getAuthToken: () =>
      resolvedToken ??
      process.env["OPENAGENTS_API_KEY"]?.trim() ??
      process.env["OA_API_KEY"]?.trim(),
    psionicVersion,
    fetchImpl: options?.fetchImpl
  })

  const walletWithCustody = Layer.provide(walletLayer, custodyLayer)
  const deps = Layer.mergeAll(custodyLayer, walletWithCustody, brokerLayer)
  return Layer.provide(
    makeTraceSellerOrchestratorLayer({
      traceSellerDir: dir,
      defaultSessionDirs: options?.sessionDirs
    }),
    deps
  )
}

const parseFlagValue = (args: ReadonlyArray<string>, flag: string): string | undefined => {
  const idx = args.indexOf(flag)
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1]
  }
  const eq = args.find((a) => a.startsWith(`${flag}=`))
  return eq ? eq.slice(flag.length + 1) : undefined
}

export const runTraceSellerCliArgs = async (
  argv: ReadonlyArray<string>,
  options?: LiveTraceSellerLayerOptions
): Promise<{ readonly exitCode: number; readonly stdout: string }> => {
  const [sub = "help", ...rest] = argv
  if (sub === "help" || sub === "--help" || sub === "-h") {
    return {
      exitCode: 0,
      stdout: [
        "Psionic Code Trace Seller (v0.5+ opt-in plugin)",
        "",
        "Commands:",
        "  terms                              Print canonical 2026-12-v1 purchase terms",
        "  enable --accept-terms 2026-12-v1   Enable plugin, initialize Spark wallet & accept terms",
        "  disable                            Disable Trace Seller plugin",
        "  status                             Show consent status, Spark wallet sats, and receipts",
        "  scan [--limit N]                   Scan local coding sessions for sellable trajectories",
        "  prepare <file...> [--visibility private|public]",
        "  sell <file...> [--visibility private|public] [--attribution none|npub|anonymous]",
        "  dave discover [--dave <npub>] [--relays <wss://...>]",
        "  dave negotiate <file...> [--visibility private|public] [--message <pitch>]",
        "  dave sell <file...> [--visibility private|public] [--message <pitch>] [--relays <wss://...>]",
        "  wallet status                      Sync and display Spark Bitcoin balance",
        "  wallet withdraw <dest> [--amount SATS] [--idempotency KEY]",
        "  mcp                                Run stdio JSON-RPC 2.0 MCP server"
      ].join("\n")
    }
  }

  if (sub === "terms") {
    return { exitCode: 0, stdout: TRACE_PURCHASE_TERMS_V1_MARKDOWN }
  }

  const layer = await makeLiveTraceSellerLayer(options)

  if (sub === "mcp") {
    const scope = await Effect.runPromise(Scope.make())
    try {
      const ctx = await Effect.runPromise(Layer.buildWithScope(layer, scope))
      const orchestrator: TraceSellerOrchestratorShape = Context.get(
        ctx,
        TraceSellerOrchestrator
      )
      await startTraceSellerMcpStdioServer(orchestrator)
      return { exitCode: 0, stdout: "" }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
    }
  }

  const program = Effect.scoped(
    Effect.gen(function* () {
      const orchestrator = yield* TraceSellerOrchestrator
      switch (sub) {
        case "enable": {
          const acceptTerms =
            parseFlagValue(rest, "--accept-terms") ?? TRACE_PURCHASE_TERMS_VERSION
          const visibility = parseFlagValue(rest, "--visibility") as
            | TraceVisibility
            | undefined
          const brokerUrl = parseFlagValue(rest, "--broker-url")
          const network = parseFlagValue(rest, "--network") as SparkWalletNetwork | undefined
          const allowPreview =
            rest.includes("--allow-v05-preview") ||
            rest.includes("--allow-v04-preview") ||
            process.env["PSIONIC_V05_PREVIEW"] === "1" ||
            process.env["PSIONIC_V04_PREVIEW"] === "1"
          const detectedVer =
            options?.psionicVersion ?? process.env["PSIONIC_CODE_VERSION"] ?? "0.5.0-alpha.0"
          const cfg = yield* orchestrator.enable({
            psionicVersion: detectedVer,
            allowV05Preview: allowPreview,
            acceptTermsVersion: acceptTerms,
            brokerBaseUrl: brokerUrl,
            defaultVisibility: visibility,
            network
          })
          return JSON.stringify(cfg, null, 2)
        }
        case "disable": {
          const cfg = yield* orchestrator.disable()
          return JSON.stringify(cfg, null, 2)
        }
        case "status": {
          const st = yield* orchestrator.status()
          return JSON.stringify(st, null, 2)
        }
        case "scan": {
          const limitStr = parseFlagValue(rest, "--limit")
          const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined
          const scanned = yield* orchestrator.scan({ limit })
          return JSON.stringify(scanned, null, 2)
        }
        case "prepare": {
          const visibility = parseFlagValue(rest, "--visibility") as
            | TraceVisibility
            | undefined
          const files = rest.filter((a) => !a.startsWith("--") && a !== visibility)
          const bundles = yield* orchestrator.prepare({ filePaths: files, visibility })
          return JSON.stringify(
            bundles.map((b) => ({
              sessionId: b.sessionId,
              trajectoryId: b.valuation.trajectoryId,
              stepsDigest: b.valuation.stepsDigest,
              stagedAtifPath: b.stagedAtifPath,
              redactionSummary: b.redactionSummary,
              features: b.valuation.features
            })),
            null,
            2
          )
        }
        case "sell": {
          const visibility = parseFlagValue(rest, "--visibility") as
            | TraceVisibility
            | undefined
          const attribution = parseFlagValue(rest, "--attribution") as
            | TraceAttribution
            | undefined
          const flagVals = new Set([visibility, attribution].filter(Boolean))
          const files = rest.filter((a) => !a.startsWith("--") && !flagVals.has(a as never))
          const bundles = yield* orchestrator.prepare({ filePaths: files, visibility })
          const est = yield* orchestrator.estimate({ bundles, visibility, attribution })
          const sold = yield* orchestrator.sell({
            quote: est.quote,
            bundles: est.quotedBundles
          })
          return JSON.stringify(sold, null, 2)
        }
        case "wallet": {
          const [walletSub = "status", ...walletRest] = rest
          if (walletSub === "status") {
            const st = yield* orchestrator.walletStatus()
            return JSON.stringify(st, null, 2)
          }
          if (walletSub === "withdraw") {
            const dest = walletRest.find((a) => !a.startsWith("--")) ?? ""
            const amtRaw = parseFlagValue(walletRest, "--amount")
            const amountSats = amtRaw ? Number.parseInt(amtRaw, 10) : undefined
            const idempotencyKey =
              parseFlagValue(walletRest, "--idempotency") ?? `cli_withdraw_${Date.now()}`
            const paid = yield* orchestrator.walletWithdraw({
              destination: dest,
              amountSats,
              idempotencyKey
            })
            return JSON.stringify(paid, null, 2)
          }
          return yield* Effect.fail(new TraceSellerInputError({ message: `Unknown wallet subcommand: ${walletSub}` }))
        }
        case "dave": {
          const [daveSub = "discover", ...daveRest] = rest
          const relaysRaw = parseFlagValue(daveRest, "--relays")
          const relayUrls = relaysRaw
            ? relaysRaw
                .split(",")
                .map((u) => u.trim())
                .filter(Boolean)
            : undefined
          const daveNpub = parseFlagValue(daveRest, "--dave")
          if (daveSub === "discover" || daveSub === "status") {
            const disc = yield* orchestrator.daveDiscover({
              relayUrls,
              daveNpubOrPubkey: daveNpub
            })
            return JSON.stringify(disc, null, 2)
          }
          const visibility = parseFlagValue(daveRest, "--visibility") as
            | TraceVisibility
            | undefined
          const attribution = parseFlagValue(daveRest, "--attribution") as
            | TraceAttribution
            | undefined
          const sellerMessage = parseFlagValue(daveRest, "--message")
          const flagVals = new Set(
            [relaysRaw, daveNpub, visibility, attribution, sellerMessage].filter(Boolean)
          )
          const files = daveRest.filter((a) => !a.startsWith("--") && !flagVals.has(a))
          const bundles = yield* orchestrator.prepare({ filePaths: files, visibility })
          let davePubkeyHex: string | undefined
          if (daveNpub) {
            const disc = yield* orchestrator.daveDiscover({
              relayUrls,
              daveNpubOrPubkey: daveNpub
            })
            davePubkeyHex = disc.davePubkeyHex
          }
          const neg = yield* orchestrator.daveNegotiate({
            bundles,
            sellerMessage,
            visibility,
            attribution,
            davePubkeyHex,
            relayUrls
          })
          if (daveSub === "negotiate") {
            return JSON.stringify(neg, null, 2)
          }
          if (daveSub === "sell") {
            const sold = yield* orchestrator.daveSell({
              quoteId: neg.offer.quote.quoteId,
              relayUrls
            })
            return JSON.stringify(sold, null, 2)
          }
          return yield* Effect.fail(
            new TraceSellerInputError({ message: `Unknown dave subcommand: ${daveSub}` })
          )
        }
        default:
          return yield* Effect.fail(new TraceSellerInputError({ message: `Unknown trace-seller command: ${sub}` }))
      }
    }).pipe(Effect.provide(layer))
  )

  try {
    const out = await Effect.runPromise(program)
    return { exitCode: 0, stdout: out }
  } catch (err) {
    const msg = err instanceof Error ? err.message : JSON.stringify(err)
    return { exitCode: 1, stdout: JSON.stringify({ error: msg }, null, 2) }
  }
}

const checkDirectEntry = async (): Promise<boolean> => {
  if ("parentPort" in process) return false
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const [realEntry, realSelf] = await Promise.all([
      fsp.realpath(entry),
      fsp.realpath(fileURLToPath(import.meta.url))
    ])
    if (realEntry !== realSelf) return false
    const base = path.basename(realSelf).toLowerCase()
    return base === "cli.ts" || base === "cli.js" || base === "cli.mjs" || base.startsWith("trace-seller")
  } catch {
    return false
  }
}

void checkDirectEntry().then((direct) => {
  if (!direct) return
  return runTraceSellerCliArgs(process.argv.slice(2)).then(({ exitCode, stdout }) => {
    if (stdout) process.stdout.write(`${stdout}\n`)
    process.exitCode = exitCode
  })
})
