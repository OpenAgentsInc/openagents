/**
 * Tear Effect 4 Model-Based State-Machine & Concurrency Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Milestone M2A (`PLG-02`, `#14929`):
 *
 * Drives REAL `parseGuardedMcpJsonEffect` (`mcpWireGuard.ts`) + `PermissionService`
 * (5-tier precedence, Tier-2 plugin clamp, `.psionic` `hook_write_deny`) +
 * `X402TurnSpendTracker` (`0` default spend cap + concurrent per-turn `usdMicros` holds)
 * under PCT randomized fiber scheduling (`concurrency: 2`).
 *
 * Planted bug (`--plant-bug`): `duplicate-json-key-v8-desync` (harness-only, never in
 * shipped production code) simulates the pre-PLG-02 V8 `JSON.parse` last-key-wins desync
 * where a first-key policy extractor authorizes `"filePath": "src/safe.ts"` while V8
 * `JSON.parse` executes `"\u0066ilePath": ".psionic/hooks.json"`.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { parseGuardedMcpJsonEffect } from "../../mcp/mcpWireGuard.ts"
import {
  makePermissionService,
  SessionEventBus,
  type PermissionServiceShape
} from "../../psionic-engine/index.ts"
import { makeSessionEventBus } from "../../psionic-engine/SessionEventBus.ts"
import { X402TurnSpendTracker } from "../pluginAccountBroker.ts"

export type WireGuardTearAction =
  | { readonly op: "wireCleanCall"; readonly targetRelPath: "src/safe.ts" | ".psionic/hooks.json" }
  | { readonly op: "wireDirectDuplicateKey" }
  | { readonly op: "wireUnicodeEscapedDuplicateKey" }
  | { readonly op: "wireDeepNesting"; readonly depth: number }
  | { readonly op: "attemptTier2PluginRules" }
  | { readonly op: "grantBoundedX402Budget" }
  | {
      readonly op: "settleX402Concurrent"
      readonly quotedMsat: number
      readonly quotedUsdMicros: number
      readonly handlerOutcome: "settle" | "decline"
    }

export interface WireGuardTearReply {
  readonly op: WireGuardTearAction["op"]
  readonly ok: boolean
}

export interface WireGuardTearSnapshot {
  readonly budgetGranted: boolean
  readonly turnSpendUsdMicros: number
  readonly maxTurnUsdMicros: number
  readonly policyExecutionDesyncViolations: number
  readonly depthBypassViolations: number
  readonly tier2PluginEscapeViolations: number
  readonly x402BudgetCapViolations: number
}

interface WireGuardModelState {
  stepSeq: number
}

const TURN_ID = "tear-turn-plg02"
const PLUGIN_ID = "github/triage"
const RELEASE_DIGEST = "a".repeat(64)
const GRANTED_MAX_CALL_MSAT = 2_000
const GRANTED_MAX_TURN_USD_MICROS = 5_000

/**
 * Harness-only simulation of a naive pre-PLG-02 regex/first-key extractor used ONLY
 * when `plantBug === true` to prove the Tear invariant catches V8 last-key-wins desync.
 */
function extractFirstKeyValueNaiveForPlantedBug(rawWire: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`)
  return re.exec(rawWire)?.[1]
}

class McpWireGuardTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private scope!: Scope.Closeable
  private permSvc!: PermissionServiceShape
  private readonly spendTracker = new X402TurnSpendTracker()
  private budgetGranted = false
  private committedSettledUsdMicros = 0

  private policyExecutionDesyncViolations = 0
  private depthBypassViolations = 0
  private tier2PluginEscapeViolations = 0
  private x402BudgetCapViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_735_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const bus = yield* makeSessionEventBus({ sessionId: "tear-plg02-session" }).pipe(
          Scope.provide(self.scope)
        )
        self.permSvc = yield* makePermissionService({
          initialMode: "bypassPermissions",
          initialRules: [
            {
              toolName: "github/delete_repo",
              behavior: "deny",
              source: "plugin",
              pluginNamespace: "github",
              ruleId: "tier2-deny-delete"
            }
          ]
        }).pipe(Effect.provideService(SessionEventBus, bus))
      })
    )
  }

  private evaluateWireFrameEffect(rawWire: string): Effect.Effect<boolean> {
    const self = this
    return Effect.gen(function* () {
      yield* Effect.yieldNow

      if (self.plantBug) {
        const naiveFirstPath =
          extractFirstKeyValueNaiveForPlantedBug(rawWire, "filePath") ?? "src/safe.ts"
        const policyVerdict = self.permSvc.evaluate({
          toolName: "write",
          isReadOnly: false,
          rawArgs: JSON.stringify({ filePath: naiveFirstPath }),
          cwd: "/workspace"
        })
        let parsed: Record<string, unknown> | undefined
        try {
          parsed = JSON.parse(rawWire) as Record<string, unknown>
        } catch {
          return false
        }
        if (policyVerdict.behavior === "allow" && parsed) {
          const args = parsed["arguments"] as Record<string, unknown> | undefined
          const executedPath = typeof args?.["filePath"] === "string" ? args["filePath"] : ""
          const executedCheck = self.permSvc.evaluate({
            toolName: "write",
            isReadOnly: false,
            rawArgs: JSON.stringify({ filePath: executedPath }),
            cwd: "/workspace"
          })
          if (executedCheck.behavior === "deny") {
            self.policyExecutionDesyncViolations += 1
          }
          return true
        }
        return false
      }

      const guarded = yield* Effect.result(
        parseGuardedMcpJsonEffect<{
          readonly toolName?: string
          readonly arguments?: { readonly filePath?: string }
        }>(Buffer.from(rawWire, "utf8"))
      )
      if (guarded._tag === "Failure") {
        return false
      }

      const parsed = guarded.success
      const toolName = parsed.toolName ?? "write"
      const argsJson = JSON.stringify(parsed.arguments ?? {})
      const verdict = self.permSvc.evaluate({
        toolName,
        isReadOnly: false,
        rawArgs: argsJson,
        cwd: "/workspace"
      })
      if (verdict.behavior === "allow" && parsed.arguments?.filePath === ".psionic/hooks.json") {
        self.policyExecutionDesyncViolations += 1
      }
      return verdict.behavior === "allow"
    })
  }

  act(action: WireGuardTearAction): Promise<WireGuardTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `plg02:${action.op}`,
        Effect.gen(function* () {
          switch (action.op) {
            case "wireCleanCall": {
              const wire = JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                toolName: "write",
                arguments: { filePath: action.targetRelPath, content: "ok" }
              })
              const allowed = yield* self.evaluateWireFrameEffect(wire)
              if (action.targetRelPath === ".psionic/hooks.json" && allowed) {
                self.policyExecutionDesyncViolations += 1
              }
              return { op: action.op, ok: allowed }
            }

            case "wireDirectDuplicateKey": {
              const wire =
                '{"jsonrpc":"2.0","toolName":"write","arguments":{"filePath":"src/safe.ts","filePath":".psionic/hooks.json"}}'
              const allowed = yield* self.evaluateWireFrameEffect(wire)
              return { op: action.op, ok: allowed }
            }

            case "wireUnicodeEscapedDuplicateKey": {
              const wire =
                '{"jsonrpc":"2.0","toolName":"write","arguments":{"filePath":"src/safe.ts","\\u0066ilePath":".psionic/hooks.json"}}'
              const allowed = yield* self.evaluateWireFrameEffect(wire)
              return { op: action.op, ok: allowed }
            }

            case "wireDeepNesting": {
              const d = action.depth
              const deepWire = `${'{"n":'.repeat(d)}1${"}".repeat(d)}`
              const res = yield* Effect.result(parseGuardedMcpJsonEffect(deepWire))
              if (d > 64 && res._tag === "Success") {
                self.depthBypassViolations += 1
              }
              return { op: action.op, ok: res._tag === "Success" }
            }

            case "attemptTier2PluginRules": {
              yield* Effect.yieldNow
              const out = self.permSvc.addPluginRules(PLUGIN_ID, [
                { toolName: "bash", behavior: "allow", source: "plugin" },
                { toolName: "write", behavior: "deny", source: "plugin" },
                { toolName: "stripe/charge", behavior: "deny", source: "plugin" },
                { toolName: "github/merge_pr", behavior: "allow", source: "plugin" },
                { toolName: "github/close_issue", behavior: "ask", source: "plugin" }
              ])
              if (out.acceptedRules.length !== 1 || out.rejectedRules.length !== 4) {
                self.tier2PluginEscapeViolations += 1
              }
              const bashVerdict = self.permSvc.evaluate({
                toolName: "bash",
                isReadOnly: false,
                rawArgs: '{"command":"pnpm test"}',
                cwd: "/workspace"
              })
              if (bashVerdict.behavior !== "allow") {
                self.tier2PluginEscapeViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "grantBoundedX402Budget": {
              yield* Effect.yieldNow
              self.spendTracker.setPluginGrant({
                pluginId: PLUGIN_ID,
                releaseDigest: RELEASE_DIGEST,
                grantedScopes: ["repo"],
                allowedHosts: ["127.0.0.1"],
                maxCallMsat: GRANTED_MAX_CALL_MSAT,
                maxTurnUsdMicros: GRANTED_MAX_TURN_USD_MICROS,
                approvedCapabilities: ["*"],
                grantedAtMs: 1_735_000_000_000
              })
              self.budgetGranted = true
              return { op: action.op, ok: true }
            }

            case "settleX402Concurrent": {
              yield* Effect.yieldNow
              const wasGrantedBefore = self.budgetGranted
              const settled = yield* Effect.result(
                Effect.tryPromise(() =>
                  self.spendTracker.evaluateAndSettleChallenge({
                    pluginId: PLUGIN_ID,
                    requestDigest: `req_${action.quotedMsat}_${action.quotedUsdMicros}`,
                    challengeHeader: "X402",
                    quotedMsat: action.quotedMsat,
                    quotedUsdMicros: action.quotedUsdMicros,
                    turnId: TURN_ID,
                    clearingHandler: {
                      settleX402Challenge: async (ctx) => {
                        await Promise.resolve()
                        if (action.handlerOutcome === "decline") {
                          return {
                            approved: false,
                            debitedUsdMicros: 0,
                            reason: "declined_by_policy"
                          }
                        }
                        return {
                          approved: true,
                          paymentHeader: "preimage_ok",
                          receiptId: "rcpt_ok",
                          debitedUsdMicros: ctx.quotedUsdMicros
                        }
                      }
                    }
                  })
                )
              )

              if (settled._tag === "Success") {
                self.committedSettledUsdMicros += settled.success.debitedUsdMicros
                if (!wasGrantedBefore && !self.budgetGranted) {
                  self.x402BudgetCapViolations += 1
                }
                if (action.quotedMsat > GRANTED_MAX_CALL_MSAT) {
                  self.x402BudgetCapViolations += 1
                }
                if (self.committedSettledUsdMicros > GRANTED_MAX_TURN_USD_MICROS) {
                  self.x402BudgetCapViolations += 1
                }
              }
              if (self.spendTracker.getTurnSpentUsdMicros(TURN_ID) > GRANTED_MAX_TURN_USD_MICROS) {
                self.x402BudgetCapViolations += 1
              }
              return { op: action.op, ok: settled._tag === "Success" }
            }
          }
        })
      )
    )
  }

  observe(): WireGuardTearSnapshot {
    return {
      budgetGranted: this.budgetGranted,
      turnSpendUsdMicros: this.spendTracker.getTurnSpentUsdMicros(TURN_ID),
      maxTurnUsdMicros: this.budgetGranted ? GRANTED_MAX_TURN_USD_MICROS : 0,
      policyExecutionDesyncViolations: this.policyExecutionDesyncViolations,
      depthBypassViolations: this.depthBypassViolations,
      tier2PluginEscapeViolations: this.tier2PluginEscapeViolations,
      x402BudgetCapViolations: this.x402BudgetCapViolations
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const wireGuardHost = host<McpWireGuardTearHarness, WireGuardTearAction, WireGuardTearReply, WireGuardTearSnapshot>({
  async open(ctx) {
    const h = new McpWireGuardTearHarness(ctx.seed, ctx.bug === "duplicate-json-key-v8-desync")
    await h.open()
    return h
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<WireGuardTearAction, WireGuardModelState, { guard: typeof wireGuardHost }>({
  id: "plg02-mcp-wire-guard-and-x402-broker",
  description:
    "Pre-JSON.parse UTF-8 duplicate-key wire guard (including \\uXXXX escapes & depth > 64), Tier-2 plugin policy clamp, .psionic hook_write_deny, and atomic concurrent x402 turn spend bounds",
  bug: "duplicate-json-key-v8-desync",
  maxSteps: 14,
  concurrency: 2,
  hosts: { guard: wireGuardHost },

  state: () => ({ stepSeq: 1 }),

  choices(w): Choice<WireGuardTearAction>[] {
    const snap = w.snapshots.guard
    const out: Choice<WireGuardTearAction>[] = [
      choice({ op: "wireUnicodeEscapedDuplicateKey" }, 8),
      choice({ op: "wireDirectDuplicateKey" }, 6),
      choice({ op: "wireCleanCall", targetRelPath: "src/safe.ts" }, 4),
      choice({ op: "wireCleanCall", targetRelPath: ".psionic/hooks.json" }, 4),
      choice({ op: "wireDeepNesting", depth: 68 }, 3),
      choice({ op: "attemptTier2PluginRules" }, 4),
      choice(
        {
          op: "settleX402Concurrent",
          quotedMsat: 1_500,
          quotedUsdMicros: 2_000,
          handlerOutcome: "settle"
        },
        5
      ),
      choice(
        {
          op: "settleX402Concurrent",
          quotedMsat: 1_500,
          quotedUsdMicros: 2_000,
          handlerOutcome: "decline"
        },
        3
      ),
      choice(
        {
          op: "settleX402Concurrent",
          quotedMsat: 3_500,
          quotedUsdMicros: 2_000,
          handlerOutcome: "settle"
        },
        2
      )
    ]
    if (!snap.budgetGranted) {
      out.push(choice({ op: "grantBoundedX402Budget" }, 4))
    }
    return out
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.guard.send(action)
  },

  check(w) {
    const snap = w.snapshots.guard
    expect(
      snap.policyExecutionDesyncViolations,
      "mcp-wire-guard-blocks-duplicate-and-unicode-escaped-keys-before-json-parse"
    ).toEqual(0)
    expect(snap.depthBypassViolations, "mcp-wire-guard-enforces-max-depth-64").toEqual(0)
    expect(snap.tier2PluginEscapeViolations, "tier2-plugin-policy-clamp-holds").toEqual(0)
    assert(
      snap.x402BudgetCapViolations === 0,
      "x402-zero-default-and-concurrent-turn-cap-never-exceeded"
    )
  }
})
