#!/usr/bin/env node
/**
 * Cross-platform Breez Spark settlement bridge for Executor W4.3 & CLI (#14552).
 *
 * Replaces the retired macOS-only `spark-settle-helper.swift` with a Node/Effect
 * CLI backed by `@openagentsinc/wallet` (`wallet-policy.wasm` +
 * `@breeztech/breez-sdk-spark/nodejs`), running identically on macOS, Linux,
 * and Windows.
 *
 * Security invariants:
 * - Reads mnemonic strictly from `OA_SPARK_MNEMONIC` in memory via Effect
 *   `Config.Redacted` (or generates an ephemeral in-memory throwaway seed on
 *   non-mainnet networks when `--ephemeral` is passed). NEVER writes or logs
 *   mnemonics/preimages/raw invoices.
 * - Refuses `--ephemeral` on `bitcoin` mainnet.
 * - Refuses `pay` on `bitcoin` mainnet unless BOTH `--arm-mainnet` AND
 *   `OA_EXECUTOR_MAINNET_ARMED=1` are set.
 * - Routes every spend through Coax `#authority` (`wallet-policy.wasm`) and
 *   normalizes idempotency keys via RFC-4122 UUIDv5 (`normalizeSparkTransferId`).
 * - Emits strictly sanitized JSON (`settlement_commitment`, `real_bitcoin_moved`).
 */
import crypto from "node:crypto"
import os from "node:os"
import path from "node:path"
import { Effect, Layer, ManagedRuntime, Option, Redacted } from "effect"
import {
  computeSettlementCommitment,
  makeEnvSeedCustodyLayer,
  makeFakeSparkDriver,
  makeInMemoryWalletLedgerLayer,
  makeSparkDriverNodeLayer,
  makeWalletServiceLayer,
  NodePersistenceLayer,
  normalizeSparkTransferId,
  provideOptionalEnvConfig,
  sparkBridgeEnvConfig,
  WalletPolicy,
  WalletPolicyWasmLive,
  WalletService,
  type WalletNetwork
} from "../src/index.ts"

export interface BridgeCliResult {
  readonly exitCode: number
  readonly payload: Record<string, unknown>
}

function flagValue(args: ReadonlyArray<string>, name: string): string | undefined {
  const idx = args.indexOf(name)
  if (idx === -1 || idx + 1 >= args.length) return undefined
  return args[idx + 1]
}

function parseIntFlag(args: ReadonlyArray<string>, name: string, fallback: number): number {
  const raw = flagValue(args, name)
  if (raw === undefined) return fallback
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : fallback
}

function parseNetwork(raw: string): WalletNetwork | null {
  switch (raw.trim().toLowerCase()) {
    case "bitcoin":
    case "mainnet":
      return "bitcoin"
    case "regtest":
      return "regtest"
    case "signet":
      return "signet"
    case "testnet":
      return "testnet"
    default:
      return null
  }
}

export function runSparkBridgeCliEffect(
  argv: ReadonlyArray<string>,
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<BridgeCliResult> {
  return provideOptionalEnvConfig(
    Effect.gen(function* () {
      const verb = argv[0]
      if (!verb || !["status", "receive", "pay"].includes(verb)) {
        return {
          exitCode: 2,
          payload: {
            ok: false,
            real_bitcoin_moved: false,
            error:
              "usage: oa-spark-bridge <status|receive|pay> [--network regtest|signet|bitcoin] [--storage-dir DIR] [--ephemeral] [--kind spark|lightning|bitcoin] [--dest ADDR] [--amount-sats N] [--idempotency-key KEY] [--fee-cap-sats N] [--daily-remaining-sats N] [--arm-mainnet]"
          }
        } satisfies BridgeCliResult
      }

      const network = parseNetwork(flagValue(argv, "--network") ?? "regtest")
      if (!network) {
        return {
          exitCode: 2,
          payload: {
            ok: false,
            real_bitcoin_moved: false,
            error: "unsupported network (use regtest, signet, testnet, or bitcoin)"
          }
        } satisfies BridgeCliResult
      }

      const envCfg = yield* sparkBridgeEnvConfig.pipe(
        Effect.catch((err) =>
          Effect.logDebug("wallet.bridge.readEnvConfig fell back to defaults", err).pipe(
            Effect.as({
              useFakeDriver: false,
              mainnetArmed: false,
              mnemonic: Option.none<Redacted.Redacted<string>>(),
              apiKey: Option.none<Redacted.Redacted<string>>(),
              fakeBalanceSats: 50_000,
              fakeFeeSats: 0
            })
          )
        )
      )

      const ephemeral = argv.includes("--ephemeral")
      const armMainnet = argv.includes("--arm-mainnet")
      const useFakeDriver = envCfg.useFakeDriver

      if (network === "bitcoin" && ephemeral) {
        return {
          exitCode: 2,
          payload: {
            ok: false,
            real_bitcoin_moved: false,
            status: "ephemeral_refused_mainnet",
            network,
            error: "--ephemeral is strictly refused on bitcoin mainnet"
          }
        } satisfies BridgeCliResult
      }

      if (verb === "pay" && network === "bitcoin") {
        if (!armMainnet || !envCfg.mainnetArmed) {
          return {
            exitCode: 3,
            payload: {
              ok: false,
              real_bitcoin_moved: false,
              status: "held_for_owner",
              network,
              error:
                "mainnet auto-settlement is not armed (requires --arm-mainnet and OA_EXECUTOR_MAINNET_ARMED=1)"
            }
          } satisfies BridgeCliResult
        }
      }

      const hasSeed = Option.isSome(envCfg.mnemonic)
      if (!useFakeDriver && !hasSeed && !ephemeral) {
        return {
          exitCode: 3,
          payload: {
            ok: false,
            real_bitcoin_moved: false,
            status: "no_wallet_seed",
            network,
            error: "OA_SPARK_MNEMONIC is not set (or pass --ephemeral on regtest/signet)"
          }
        } satisfies BridgeCliResult
      }

      const storageDir =
        flagValue(argv, "--storage-dir") ??
        path.join(os.tmpdir(), `oa-spark-bridge-${network}-${crypto.randomUUID()}`)

      const custodyLayer = makeEnvSeedCustodyLayer({
        network,
        env,
        allowEphemeral: ephemeral
      })

      const driverLayer = useFakeDriver
        ? makeFakeSparkDriver({
            network,
            initialBalanceSats: envCfg.fakeBalanceSats,
            feeSats: envCfg.fakeFeeSats
          }).layer
        : makeSparkDriverNodeLayer({
            network,
            storageDir,
            apiKey: Option.isSome(envCfg.apiKey) ? Redacted.value(envCfg.apiKey.value) : undefined
          }).pipe(Layer.provide(custodyLayer))

      const baseLayer = Layer.mergeAll(
        WalletPolicyWasmLive,
        driverLayer,
        makeInMemoryWalletLedgerLayer()
      )
      const appLayer = makeWalletServiceLayer().pipe(Layer.provideMerge(baseLayer))

      const program = Effect.gen(function* () {
        const wallet = yield* WalletService
        const policy = yield* WalletPolicy

        if (verb === "status") {
          const st = yield* wallet.status()
          return {
            exitCode: 0,
            payload: {
              ok: true,
              network,
              status: st.observation.status,
              balance_sats: st.observation.balanceSats,
              ...(st.observation.sparkAddress ? { spark_address: st.observation.sparkAddress } : {})
            }
          } satisfies BridgeCliResult
        }

        if (verb === "receive") {
          const kindRaw = flagValue(argv, "--kind") ?? "spark"
          const kind =
            kindRaw === "lightning" || kindRaw === "bitcoin" ? kindRaw : ("spark" as const)
          const amt = flagValue(argv, "--amount-sats")
          const amountSats = amt !== undefined ? Number(amt) : undefined
          const inv = yield* wallet.receive({
            kind,
            ...(amountSats !== undefined && Number.isSafeInteger(amountSats) ? { amountSats } : {}),
            description: "OpenAgents Pylon"
          })
          return {
            exitCode: 0,
            payload: {
              ok: true,
              network,
              kind: inv.kind,
              payment_request: inv.paymentRequest,
              fee_sats: inv.feeSats
            }
          } satisfies BridgeCliResult
        }

        // verb === "pay"
        const dest = (flagValue(argv, "--dest") ?? "").trim()
        const amountSats = parseIntFlag(argv, "--amount-sats", -1)
        const feeCapSats = parseIntFlag(argv, "--fee-cap-sats", 500)
        const dailyRemainingSats = parseIntFlag(argv, "--daily-remaining-sats", 20_000)
        const rawIdem = flagValue(argv, "--idempotency-key") ?? crypto.randomUUID()
        const idempotencyUuid = normalizeSparkTransferId(rawIdem)

        if (dest.length === 0 || amountSats <= 0) {
          return {
            exitCode: 2,
            payload: {
              ok: false,
              real_bitcoin_moved: false,
              status: "bad_input",
              network,
              error: "pay requires --dest ADDR and positive --amount-sats N"
            }
          } satisfies BridgeCliResult
        }

        const settled = yield* wallet.pay({
          destination: dest,
          amountSats,
          feeCapSats,
          dailyLimitSats: dailyRemainingSats,
          idempotencyKey: idempotencyUuid,
          reason: "pylon-settle",
          approved: true,
          requireMainnetBolt11: network === "bitcoin"
        })

        const realMoved = !useFakeDriver && settled.status === "completed" && settled.amountSats > 0
        const hasId = (settled.paymentHash ?? settled.paymentId).length > 0
        const truthful = yield* policy.isReceiptTruthful(
          realMoved,
          realMoved ? settled.amountSats : 0,
          hasId
        )
        const commitment = computeSettlementCommitment(
          network,
          settled.paymentHash ?? settled.paymentId
        )

        return {
          exitCode: 0,
          payload: {
            ok: true,
            network,
            status: settled.status === "completed" ? "settled" : "pending",
            real_bitcoin_moved: truthful && realMoved,
            settled_sats: settled.amountSats,
            fee_sats: settled.feeSats,
            settled_at: settled.timestampSec,
            idempotency_uuid: settled.idempotencyUuid,
            settlement_commitment: commitment
          }
        } satisfies BridgeCliResult
      }).pipe(
        Effect.provide(appLayer),
        Effect.scoped,
        Effect.catch((err) =>
          Effect.succeed<BridgeCliResult>({
            exitCode: err._tag === "WalletPolicyRefusedError" ? 3 : 1,
            payload: {
              ok: false,
              real_bitcoin_moved: false,
              status:
                err._tag === "WalletOutcomeUnknownError"
                  ? "pending"
                  : err._tag === "WalletPolicyRefusedError"
                    ? "refused_by_policy"
                    : err._tag === "WalletSeedCustodyError"
                      ? "no_wallet_seed"
                      : "failed",
              network,
              error_tag: err._tag,
              error: err.message
            }
          })
        )
      )

      return yield* program
    }),
    env
  )
}

const bridgeCliRuntime = ManagedRuntime.make(NodePersistenceLayer)

export async function runSparkBridgeCli(
  argv: ReadonlyArray<string>,
  env?: Readonly<Record<string, string | undefined>>
): Promise<BridgeCliResult> {
  return bridgeCliRuntime.runPromise(runSparkBridgeCliEffect(argv, env))
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)

if (isMain) {
  runSparkBridgeCli(process.argv.slice(2))
    .then(async (res) => {
      process.stdout.write(`${JSON.stringify(res.payload)}\n`)
      await bridgeCliRuntime.dispose()
      process.exit(res.exitCode)
    })
    .catch(async (err: unknown) => {
      process.stdout.write(
        `${JSON.stringify({
          ok: false,
          real_bitcoin_moved: false,
          status: "fatal",
          error: err instanceof Error ? err.message : String(err)
        })}\n`
      )
      await bridgeCliRuntime.dispose()
      process.exit(1)
    })
}
