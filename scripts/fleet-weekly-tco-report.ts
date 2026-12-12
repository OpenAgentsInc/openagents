/**
 * Unified 4-Plane Weekly TCO & Standby Pylon Demand-Wakeup CLI Reporter
 * (`OO-22` / `IE-16 v2` — `openagents#14664`).
 *
 * Usage:
 *   node scripts/fleet-weekly-tco-report.ts [--telemetry-json path.json] [--metrics-config path.json]
 *     [--out-json /tmp/oa-r5-lane3/weekly-tco.json] [--out-md /tmp/oa-r5-lane3/weekly-tco.md]
 *   node scripts/fleet-weekly-tco-report.ts --simulate-wakeup [--port-base 19645]
 *     [--out-json /tmp/oa-r5-lane3/sim.json] [--out-md /tmp/oa-r5-lane3/sim.md]
 */
import fs from "node:fs"
import http from "node:http"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..")
const WEB_PARENT_URL = pathToFileURL(path.join(REPO_ROOT, "apps/web/package.json")).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      const resolved = nextResolve(specifier, context)
      if (resolved.url.endsWith(".json") && resolved.importAttributes?.type !== "json") {
        return {
          ...resolved,
          importAttributes: { ...resolved.importAttributes, type: "json" }
        }
      }
      return resolved
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file://") &&
        !/\.(?:[cm]?[jt]sx?|json|node)$/i.test(specifier)
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        for (const candidate of [
          `${specifier}.ts`,
          `${specifier}.mts`,
          `${specifier}/index.ts`
        ]) {
          const fullPath = path.resolve(parentDir, candidate)
          if (fs.existsSync(fullPath)) {
            return nextResolve(pathToFileURL(fullPath).href, context)
          }
        }
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("file:") && !specifier.startsWith("node:")) {
        try {
          return nextResolve(specifier, { ...context, parentURL: WEB_PARENT_URL })
        } catch {
          // Fall through to original resolution error
        }
      }
      throw err
    }
  }
})

interface CliArgs {
  readonly telemetryJson?: string | undefined
  readonly metricsConfig?: string | undefined
  readonly outJson?: string | undefined
  readonly outMd?: string | undefined
  readonly simulateWakeup: boolean
  readonly portBase: number
  readonly warmPylons: number
}

const parseCliArgs = (argv: ReadonlyArray<string>): CliArgs => {
  let telemetryJson: string | undefined
  let metricsConfig: string | undefined
  let outJson: string | undefined
  let outMd: string | undefined
  let simulateWakeup = false
  let portBase = 19645
  let warmPylons = 4

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === "--telemetry-json" && next) {
      telemetryJson = path.resolve(next)
      i += 1
    } else if (arg === "--metrics-config" && next) {
      metricsConfig = path.resolve(next)
      i += 1
    } else if (arg === "--out-json" && next) {
      outJson = path.resolve(next)
      i += 1
    } else if (arg === "--out-md" && next) {
      outMd = path.resolve(next)
      i += 1
    } else if (arg === "--simulate-wakeup") {
      simulateWakeup = true
    } else if (arg === "--port-base" && next) {
      const parsed = Number(next)
      if (Number.isInteger(parsed) && parsed >= 19641 && parsed <= 19647) {
        portBase = parsed
      }
      i += 1
    } else if (arg === "--warm-pylons" && next) {
      const parsed = Number(next)
      if (Number.isInteger(parsed) && parsed >= 0) {
        warmPylons = parsed
      }
      i += 1
    }
  }

  return {
    telemetryJson,
    metricsConfig,
    outJson,
    outMd,
    simulateWakeup,
    portBase,
    warmPylons
  }
}

const buildPrometheusBody = (opts: {
  readonly activeSlots: number
  readonly maxSlots: number
  readonly queueDepth: number
  readonly inputTokens: number
  readonly g1CachedTokens: number
  readonly g2CachedTokens: number
  readonly outputTokens: number
  readonly ttftP99Ms: number
  readonly itlP99Ms: number
  readonly tpuTrainSteps?: number | undefined
}): string => {
  const lines = [
    `psionic_active_slots{backend="sim"} ${opts.activeSlots}`,
    `psionic_max_slots{backend="sim"} ${opts.maxSlots}`,
    `psionic_queue_depth{backend="sim"} ${opts.queueDepth}`,
    `psionic_input_tokens_total{backend="sim"} ${opts.inputTokens}`,
    `psionic_prefix_cache_tokens_total{backend="sim",tier="g1"} ${opts.g1CachedTokens}`,
    `psionic_prefix_cache_tokens_total{backend="sim",tier="g2"} ${opts.g2CachedTokens}`,
    `psionic_output_tokens_total{backend="sim"} ${opts.outputTokens}`,
    `psionic_ttft_ms_bucket{backend="sim",le="250"} 50`,
    `psionic_ttft_ms_bucket{backend="sim",le="500"} 90`,
    `psionic_ttft_ms_bucket{backend="sim",le="${opts.ttftP99Ms}"} 100`,
    `psionic_ttft_ms_bucket{backend="sim",le="+Inf"} 100`,
    `psionic_itl_ms_bucket{backend="sim",le="10"} 50`,
    `psionic_itl_ms_bucket{backend="sim",le="20"} 90`,
    `psionic_itl_ms_bucket{backend="sim",le="${opts.itlP99Ms}"} 100`,
    `psionic_itl_ms_bucket{backend="sim",le="+Inf"} 100`
  ]
  if (opts.tpuTrainSteps !== undefined) {
    lines.push(`psionic_tpu_train_steps_total{backend="sim"} ${opts.tpuTrainSteps}`)
  }
  return `${lines.join("\n")}\n`
}

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2))
  const { Effect } = await import("effect")
  const { TestClock } = await import("effect/testing")
  const {
    assertUsdOnlyWebPayload,
    formatWeeklyTcoMarkdown,
    makeFleetTcoWakeupController,
    verifyWakeupBeaconEvent
  } = await import("../apps/web/src/server/lib/fleetTcoWakeupController.ts")

  const defaultNodes = [
    {
      nodeId: "owner-m5-max-private",
      plane: "PLANE_0_OWNED" as const,
      hardwareSku: "owned-local",
      activeHours: 168,
      inputUncachedTokens: 18_000_000,
      inputCachedG1Tokens: 64_000_000,
      inputCachedG2Tokens: 12_000_000,
      outputTokens: 14_000_000,
      activeSlots: 2,
      maxSlots: 8,
      queueDepth: 0,
      ttftMs: { p50Ms: 90, p90Ms: 135, p95Ms: 175, p99Ms: 240 },
      itlMs: { p50Ms: 8, p90Ms: 11, p95Ms: 13, p99Ms: 16 }
    },
    {
      nodeId: "oa-conf-h100-us-1",
      plane: "PLANE_1_CLOUD_TEE" as const,
      hardwareSku: "h100-sxm-80gb-cc",
      activeHours: 168,
      inputUncachedTokens: 85_000_000,
      inputCachedG1Tokens: 280_000_000,
      inputCachedG2Tokens: 70_000_000,
      outputTokens: 68_000_000,
      activeSlots: 15,
      maxSlots: 32,
      queueDepth: 1,
      ttftMs: { p50Ms: 310, p90Ms: 740, p95Ms: 1120, p99Ms: 1710 },
      itlMs: { p50Ms: 11, p90Ms: 18, p95Ms: 24, p99Ms: 29 }
    },
    {
      nodeId: "oa-serve-us",
      plane: "PLANE_2_CLOUD_TPU" as const,
      hardwareSku: "tpu-v5litepod-8",
      activeHours: 168,
      v2TrainingOffsetMicros: 340_000_000,
      inputUncachedTokens: 210_000_000,
      inputCachedG1Tokens: 980_000_000,
      inputCachedG2Tokens: 260_000_000,
      outputTokens: 185_000_000,
      activeSlots: 74,
      maxSlots: 128,
      queueDepth: 2,
      ttftMs: { p50Ms: 130, p90Ms: 260, p95Ms: 380, p99Ms: 490 },
      itlMs: { p50Ms: 9, p90Ms: 14, p95Ms: 17, p99Ms: 21 }
    },
    {
      nodeId: "oa-serve-asia",
      plane: "PLANE_2_CLOUD_TPU" as const,
      hardwareSku: "tpu-v6e-8",
      activeHours: 168,
      v2TrainingOffsetMicros: 3_180_000_000,
      inputUncachedTokens: 115_000_000,
      inputCachedG1Tokens: 540_000_000,
      inputCachedG2Tokens: 180_000_000,
      outputTokens: 95_000_000,
      activeSlots: 32,
      maxSlots: 128,
      queueDepth: 0,
      ttftMs: { p50Ms: 115, p90Ms: 210, p95Ms: 310, p99Ms: 420 },
      itlMs: { p50Ms: 7, p90Ms: 11, p95Ms: 14, p99Ms: 17 },
      promotedCartridges: 4,
      cartridgeTrainingSpendMicros: 280_000_000
    },
    {
      nodeId: "pylon-swarm-pool",
      plane: "PLANE_3_PYLON_SWARM" as const,
      hardwareSku: "pylon-swarm-node",
      activeHours: 168,
      grossSpendMicros: 112_000_000,
      inputUncachedTokens: 55_000_000,
      inputCachedG1Tokens: 120_000_000,
      inputCachedG2Tokens: 30_000_000,
      outputTokens: 92_000_000,
      activeSlots: 18,
      maxSlots: 64,
      queueDepth: 0,
      ttftMs: { p50Ms: 220, p90Ms: 380, p95Ms: 460, p99Ms: 560 },
      itlMs: { p50Ms: 11, p90Ms: 17, p95Ms: 21, p99Ms: 27 },
      promotedCartridges: 2,
      cartridgeTrainingSpendMicros: 30_000_000
    }
  ]

  if (args.simulateWakeup) {
    const p0Body = { text: buildPrometheusBody({ activeSlots: 2, maxSlots: 8, queueDepth: 0, inputTokens: 15_000_000, g1CachedTokens: 50_000_000, g2CachedTokens: 10_000_000, outputTokens: 12_000_000, ttftP99Ms: 240, itlP99Ms: 16 }) }
    const p1Body = { text: buildPrometheusBody({ activeSlots: 24, maxSlots: 32, queueDepth: 2, inputTokens: 80_000_000, g1CachedTokens: 250_000_000, g2CachedTokens: 60_000_000, outputTokens: 65_000_000, ttftP99Ms: 1350, itlP99Ms: 28 }) }
    const p2Body = { text: buildPrometheusBody({ activeSlots: 96, maxSlots: 128, queueDepth: 3, inputTokens: 200_000_000, g1CachedTokens: 900_000_000, g2CachedTokens: 250_000_000, outputTokens: 170_000_000, ttftP99Ms: 580, itlP99Ms: 20, tpuTrainSteps: 318 }) }
    const p3Body = { text: buildPrometheusBody({ activeSlots: 14, maxSlots: 64, queueDepth: 0, inputTokens: 45_000_000, g1CachedTokens: 100_000_000, g2CachedTokens: 25_000_000, outputTokens: 85_000_000, ttftP99Ms: 520, itlP99Ms: 24 }) }

    const startServer = (port: number, ref: { text: string }) =>
      Effect.acquireRelease(
        Effect.callback<http.Server, Error>((resume) => {
          const srv = http.createServer((req, res) => {
            if (req.url === "/metrics") {
              res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" })
              res.end(ref.text)
              return
            }
            res.writeHead(404)
            res.end("not found")
          })
          srv.once("error", (err) => resume(Effect.fail(err)))
          srv.listen(port, "127.0.0.1", () => resume(Effect.succeed(srv)))
        }),
        (srv) =>
          Effect.callback<void>((resume) => {
            srv.close(() => resume(Effect.void))
          })
      )

    const program = Effect.scoped(
      Effect.gen(function*() {
        yield* startServer(args.portBase, p0Body)
        yield* startServer(args.portBase + 1, p1Body)
        yield* startServer(args.portBase + 2, p2Body)
        yield* startServer(args.portBase + 3, p3Body)

        const emittedEvents: Array<{ readonly id: string; readonly kind: number; readonly verified: boolean }> = []
        const controller = yield* makeFleetTcoWakeupController({
          modelMerkleRoot: "psionic-qwen4-v15-canonical-merkle-root",
          minAtLevel: 2,
          offeredUsdMicrosPer1M: 1_450_000,
          ttlSec: 300,
          prometheusEndpoints: [
            {
              nodeId: "owner-local-sim",
              plane: "PLANE_0_OWNED",
              metricsUrl: `http://127.0.0.1:${args.portBase}/metrics`,
              hardwareSku: "owned-local",
              activeHours: 168
            },
            {
              nodeId: "oa-conf-h100-sim",
              plane: "PLANE_1_CLOUD_TEE",
              metricsUrl: `http://127.0.0.1:${args.portBase + 1}/metrics`,
              hardwareSku: "h100-sxm-80gb-cc",
              activeHours: 168
            },
            {
              nodeId: "oa-serve-asia-sim",
              plane: "PLANE_2_CLOUD_TPU",
              metricsUrl: `http://127.0.0.1:${args.portBase + 2}/metrics`,
              hardwareSku: "tpu-v6e-8",
              activeHours: 168,
              v2TrainingOffsetMicrosPerStep: 10_000_000,
              promotedCartridges: 4,
              cartridgeTrainingSpendMicros: 280_000_000
            },
            {
              nodeId: "pylon-swarm-sim",
              plane: "PLANE_3_PYLON_SWARM",
              metricsUrl: `http://127.0.0.1:${args.portBase + 3}/metrics`,
              hardwareSku: "pylon-swarm-node",
              activeHours: 168,
              promotedCartridges: 2,
              cartridgeTrainingSpendMicros: 30_000_000
            }
          ],
          publishBeacon: (ev) =>
            Effect.sync(() => {
              emittedEvents.push({
                id: ev.id,
                kind: ev.kind,
                verified: verifyWakeupBeaconEvent(ev).ok
              })
            })
        })

        // Phase 1: 75% cloud utilization -> arms & emits signed kind: 31991 wakeup beacon
        // (24 + 96) / (32 + 128) = 120 / 160 = 7500 bps
        const step75 = yield* controller.evaluateCycle({
          weeklyCreditsBilledMicros: 5_200_000_000,
          verifiedWarmPylons: args.warmPylons
        })

        // Phase 2: 85% cloud utilization at +180s -> refreshes beacon, Standby Pylons absorb surge (0 Flex-Start)
        // (28 + 108) / 160 = 136 / 160 = 8500 bps
        yield* TestClock.adjust("180 seconds")
        p1Body.text = buildPrometheusBody({ activeSlots: 28, maxSlots: 32, queueDepth: 4, inputTokens: 82_000_000, g1CachedTokens: 255_000_000, g2CachedTokens: 61_000_000, outputTokens: 67_000_000, ttftP99Ms: 1480, itlP99Ms: 30 })
        p2Body.text = buildPrometheusBody({ activeSlots: 108, maxSlots: 128, queueDepth: 5, inputTokens: 205_000_000, g1CachedTokens: 915_000_000, g2CachedTokens: 255_000_000, outputTokens: 175_000_000, ttftP99Ms: 640, itlP99Ms: 22, tpuTrainSteps: 318 })
        const step85 = yield* controller.evaluateCycle({
          weeklyCreditsBilledMicros: 5_200_000_000,
          verifiedWarmPylons: args.warmPylons
        })

        // Phase 3: Cooldown to 50% cloud utilization at +240s -> disarms cleanly (<= 5500 bps)
        // (16 + 64) / 160 = 80 / 160 = 5000 bps
        yield* TestClock.adjust("60 seconds")
        p1Body.text = buildPrometheusBody({ activeSlots: 16, maxSlots: 32, queueDepth: 0, inputTokens: 83_000_000, g1CachedTokens: 260_000_000, g2CachedTokens: 62_000_000, outputTokens: 68_000_000, ttftP99Ms: 1120, itlP99Ms: 25 })
        p2Body.text = buildPrometheusBody({ activeSlots: 64, maxSlots: 128, queueDepth: 0, inputTokens: 208_000_000, g1CachedTokens: 930_000_000, g2CachedTokens: 260_000_000, outputTokens: 178_000_000, ttftP99Ms: 480, itlP99Ms: 19, tpuTrainSteps: 318 })
        const step50 = yield* controller.evaluateCycle({
          weeklyCreditsBilledMicros: 5_200_000_000,
          verifiedWarmPylons: args.warmPylons
        })

        const receipt = {
          mode: "simulated_4plane_wakeup_hysteresis" as const,
          currency: "USD" as const,
          portsUsed: [args.portBase, args.portBase + 1, args.portBase + 2, args.portBase + 3],
          emittedBeacons: emittedEvents,
          cycle: [
            {
              phase: "surge_75pct",
              cloudUtilBps: step75.report.totals.cloudUtilizationBps,
              wakeupAction: step75.wakeup.action,
              armed: step75.wakeup.armed,
              beaconEmitted: step75.wakeup.beaconEmitted,
              burstDecision: step75.burstCapacity.decision,
              flexStartTriggered: step75.burstCapacity.flexStartTriggered,
              recommendedTpuOverflowPct: step75.overflowControl.recommendedTpuOverflowPct
            },
            {
              phase: "peak_85pct",
              cloudUtilBps: step85.report.totals.cloudUtilizationBps,
              wakeupAction: step85.wakeup.action,
              armed: step85.wakeup.armed,
              beaconEmitted: step85.wakeup.beaconEmitted,
              burstDecision: step85.burstCapacity.decision,
              flexStartTriggered: step85.burstCapacity.flexStartTriggered,
              recommendedTpuOverflowPct: step85.overflowControl.recommendedTpuOverflowPct
            },
            {
              phase: "cooldown_50pct",
              cloudUtilBps: step50.report.totals.cloudUtilizationBps,
              wakeupAction: step50.wakeup.action,
              armed: step50.wakeup.armed,
              beaconEmitted: step50.wakeup.beaconEmitted,
              burstDecision: step50.burstCapacity.decision,
              flexStartTriggered: step50.burstCapacity.flexStartTriggered,
              recommendedTpuOverflowPct: step50.overflowControl.recommendedTpuOverflowPct
            }
          ],
          finalEvaluation: step50
        }

        const safeReceipt = yield* assertUsdOnlyWebPayload(receipt)
        const markdown = formatWeeklyTcoMarkdown(step50.report, step50)
        yield* assertUsdOnlyWebPayload(markdown)
        return { receipt: safeReceipt, markdown }
      })
    ).pipe(Effect.provide(TestClock.layer()))

    const { receipt, markdown } = await Effect.runPromise(program)
    if (args.outJson) {
      fs.mkdirSync(path.dirname(args.outJson), { recursive: true })
      fs.writeFileSync(args.outJson, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
    }
    if (args.outMd) {
      fs.mkdirSync(path.dirname(args.outMd), { recursive: true })
      fs.writeFileSync(args.outMd, markdown, "utf8")
    }
    process.stdout.write(markdown)
    return
  }

  // Standard report generation mode (live Prometheus endpoints or telemetry JSON or verified 4-plane baseline)
  const metricsEndpoints = args.metricsConfig
    ? JSON.parse(fs.readFileSync(args.metricsConfig, "utf8"))
    : []
  const telemetryInput = args.telemetryJson
    ? JSON.parse(fs.readFileSync(args.telemetryJson, "utf8"))
    : null

  const program = Effect.gen(function*() {
    const controller = yield* makeFleetTcoWakeupController({
      modelMerkleRoot:
        (process.env["OA_FLEET_MODEL_MERKLE_ROOT"] ?? "").trim() || "psionic-qwen4-v15-canonical",
      prometheusEndpoints: Array.isArray(metricsEndpoints) ? metricsEndpoints : []
    })
    const evaluation = yield* controller.evaluateCycle({
      nodes:
        Array.isArray(telemetryInput?.nodes)
          ? telemetryInput.nodes
          : Array.isArray(metricsEndpoints) && metricsEndpoints.length > 0
            ? []
            : defaultNodes,
      weeklyCreditsBilledMicros:
        typeof telemetryInput?.weeklyCreditsBilledMicros === "number"
          ? telemetryInput.weeklyCreditsBilledMicros
          : 5_200_000_000,
      verifiedWarmPylons: args.warmPylons
    })
    const safeEvaluation = yield* assertUsdOnlyWebPayload({
      currency: "USD" as const,
      ...evaluation
    })
    const markdown = formatWeeklyTcoMarkdown(evaluation.report, evaluation)
    yield* assertUsdOnlyWebPayload(markdown)
    return { evaluation: safeEvaluation, markdown }
  })

  const { evaluation, markdown } = await Effect.runPromise(program)
  if (args.outJson) {
    fs.mkdirSync(path.dirname(args.outJson), { recursive: true })
    fs.writeFileSync(args.outJson, `${JSON.stringify(evaluation, null, 2)}\n`, "utf8")
  }
  if (args.outMd) {
    fs.mkdirSync(path.dirname(args.outMd), { recursive: true })
    fs.writeFileSync(args.outMd, markdown, "utf8")
  }
  process.stdout.write(markdown)
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
    process.exitCode = 1
  })
}
