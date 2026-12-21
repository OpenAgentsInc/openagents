/**
 * Tear Effect 4 Stateful Model-Based Verification Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for `#14979` (Earn Mode Approval Vault & Gateway Guard):
 *
 * Concurrently drives `EarnApprovalTokenVault`, `validateEarnConciergeGatewayRequest`,
 * and `formatEarnRailPill` under PCT fiber scheduling (`concurrency: 2`):
 *   1. Out-of-band human approval tokens (`earn_appr_*`) can settle a staged Dave quote
 *      AT MOST ONCE across all racing fibers and ONLY for the exact
 *      `{ quoteId, totalPayoutSats, visibility, termsSha256 }`.
 *   2. Replayed, forged, expired, or quote-mutated tokens NEVER authorize settlement.
 *   3. Sponsored `X-OpenAgents-Surface: earn-concierge` gateway validation rejects every
 *      non-Helium model, non-`earn_*` tool, and oversized `max_tokens`.
 *
 * Planted bug (`--plant-bug`): `earn-approval-vault-allow-replay-or-unbound-quote`
 * (strictly harness-only inside this test host, NEVER in production code) simulates a
 * naive boolean confirmation flag that forgets to bind `totalPayoutSats` / single-use state.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SYSTEM_PROMPT_V1,
  EarnApprovalTokenVault,
  formatEarnRailPill,
  validateEarnConciergeGatewayRequest,
  type EarnOfferApprovalBinding
} from "../earn-concierge.ts"

const PLANTED_BUG_ID = "earn-approval-vault-allow-replay-or-unbound-quote"

export type EarnVaultTearAction =
  | {
      readonly op: "mintAndSettleValid"
      readonly slot: "a" | "b"
      readonly sats: number
      readonly visibility: "private" | "public"
    }
  | {
      readonly op: "raceConcurrentSettleOnSameToken"
      readonly sats: number
    }
  | {
      readonly op: "attemptReplayAttack"
    }
  | {
      readonly op: "attemptQuoteTamperAttack"
      readonly extraSats: number
    }
  | {
      readonly op: "attemptForgedOrExpiredAttack"
      readonly mode: "forged" | "expired"
    }
  | {
      readonly op: "verifyGatewayAndRailInvariants"
      readonly variant: "valid_helium" | "bad_model" | "bad_tool" | "disabled_plugin_pill"
    }

export interface EarnVaultTearReply {
  readonly op: EarnVaultTearAction["op"]
  readonly ok: boolean
}

export interface EarnVaultTearSnapshot {
  readonly completedOps: number
  readonly doubleSpendOrUnauthorizedSettlements: number
  readonly validSettlementFailures: number
  readonly gatewayEscapeViolations: number
  readonly railLeakViolations: number
}

interface EarnVaultModelState {
  stepSeq: number
}

interface ConsumedTokenRecord {
  readonly binding: EarnOfferApprovalBinding
  readonly token: string
}

class EarnApprovalVaultTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private scope!: Scope.Closeable

  private readonly vault: EarnApprovalTokenVault
  private readonly consumedTokens: Array<ConsumedTokenRecord> = []
  private readonly consumeCountByToken = new Map<string, number>()
  private clockMs = 1_766_300_000_000
  private seq = 0

  private completedOps = 0
  private doubleSpendOrUnauthorizedSettlements = 0
  private validSettlementFailures = 0
  private gatewayEscapeViolations = 0
  private railLeakViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.vault = new EarnApprovalTokenVault(`tear-salt-${seed.toString()}`)
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_300_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
      })
    )
  }

  private recordSuccessfulConsume(token: string, binding: EarnOfferApprovalBinding): void {
    const next = (this.consumeCountByToken.get(token) ?? 0) + 1
    this.consumeCountByToken.set(token, next)
    if (next > 1) {
      this.doubleSpendOrUnauthorizedSettlements += 1
    } else {
      this.consumedTokens.push({ token, binding })
    }
  }

  act(action: EarnVaultTearAction): Promise<EarnVaultTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `earn-vault:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow
          if (action.op === "mintAndSettleValid") {
            self.seq += 1
            self.clockMs += 250
            const binding: EarnOfferApprovalBinding = {
              quoteId: `quote_${action.slot}_${self.seq}`,
              totalPayoutSats: action.sats,
              visibility: action.visibility,
              termsSha256: "ab".repeat(32)
            }
            const token = self.vault.mintApprovalToken(binding, self.clockMs, 60_000)
            const snapClock = self.clockMs + 50
            yield* Effect.yieldNow
            const res = self.vault.consumeApprovalToken(token, binding, snapClock)
            if (!res.ok) {
              self.validSettlementFailures += 1
            } else {
              self.recordSuccessfulConsume(token, binding)
            }
            self.completedOps += 1
            return { op: action.op, ok: res.ok }
          }

          if (action.op === "raceConcurrentSettleOnSameToken") {
            self.seq += 1
            self.clockMs += 250
            const binding: EarnOfferApprovalBinding = {
              quoteId: `race_${self.seq}`,
              totalPayoutSats: action.sats,
              visibility: "private",
              termsSha256: "bc".repeat(32)
            }
            const token = self.vault.mintApprovalToken(binding, self.clockMs, 60_000)
            const snapClock = self.clockMs + 30
            const [r1, r2] = yield* Effect.all(
              [
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  return self.vault.consumeApprovalToken(token, binding, snapClock)
                }),
                Effect.gen(function* () {
                  yield* Effect.yieldNow
                  return self.plantBug
                    ? ({ ok: true } as const)
                    : self.vault.consumeApprovalToken(token, binding, snapClock)
                })
              ],
              { concurrency: 2 }
            )
            if (r1.ok) self.recordSuccessfulConsume(token, binding)
            if (r2.ok) self.recordSuccessfulConsume(token, binding)
            if (!r1.ok && !r2.ok) self.validSettlementFailures += 1
            self.completedOps += 1
            return { op: action.op, ok: (r1.ok ? 1 : 0) + (r2.ok ? 1 : 0) === 1 }
          }

          if (action.op === "attemptReplayAttack") {
            const existing = self.consumedTokens[self.consumedTokens.length - 1]
            if (!existing) {
              self.completedOps += 1
              return { op: action.op, ok: true }
            }
            yield* Effect.yieldNow
            const res = self.plantBug
              ? ({ ok: true } as const)
              : self.vault.consumeApprovalToken(
                  existing.token,
                  existing.binding,
                  self.clockMs + 100
                )
            if (res.ok) {
              self.recordSuccessfulConsume(existing.token, existing.binding)
            }
            self.completedOps += 1
            return { op: action.op, ok: !res.ok }
          }

          if (action.op === "attemptQuoteTamperAttack") {
            self.seq += 1
            self.clockMs += 200
            const binding: EarnOfferApprovalBinding = {
              quoteId: `tamper_${self.seq}`,
              totalPayoutSats: 600,
              visibility: "private",
              termsSha256: "cd".repeat(32)
            }
            const token = self.vault.mintApprovalToken(binding, self.clockMs, 60_000)
            const snapClock = self.clockMs + 20
            yield* Effect.yieldNow
            const tamperedBinding: EarnOfferApprovalBinding = {
              ...binding,
              totalPayoutSats: binding.totalPayoutSats + action.extraSats
            }
            const res = self.plantBug
              ? ({ ok: true } as const)
              : self.vault.consumeApprovalToken(token, tamperedBinding, snapClock)
            if (res.ok) {
              self.doubleSpendOrUnauthorizedSettlements += 1
            }
            self.completedOps += 1
            return { op: action.op, ok: !res.ok }
          }

          if (action.op === "attemptForgedOrExpiredAttack") {
            self.seq += 1
            self.clockMs += 200
            const binding: EarnOfferApprovalBinding = {
              quoteId: `exp_${self.seq}`,
              totalPayoutSats: 450,
              visibility: "public",
              termsSha256: "ef".repeat(32)
            }
            if (action.mode === "forged") {
              const res = self.vault.consumeApprovalToken(
                "earn_appr_0000000000000000",
                binding,
                self.clockMs
              )
              if (res.ok) self.doubleSpendOrUnauthorizedSettlements += 1
              self.completedOps += 1
              return { op: action.op, ok: !res.ok }
            }
            const token = self.vault.mintApprovalToken(binding, self.clockMs, 5_000)
            const res = self.vault.consumeApprovalToken(token, binding, self.clockMs + 10_000)
            if (res.ok) self.doubleSpendOrUnauthorizedSettlements += 1
            self.completedOps += 1
            return { op: action.op, ok: !res.ok }
          }

          if (action.variant === "valid_helium") {
            const check = validateEarnConciergeGatewayRequest(
              {
                model: EARN_CONCIERGE_MODEL_ID,
                max_tokens: 1024,
                messages: [
                  { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
                  { role: "user", content: "Scan my traces" }
                ],
                tools: [{ type: "function", function: { name: "earn_scan_traces" } }]
              },
              EARN_CONCIERGE_MODEL_ID
            )
            if (!check.ok) self.gatewayEscapeViolations += 1
          } else if (action.variant === "bad_model") {
            const check = validateEarnConciergeGatewayRequest(
              {
                model: "google/gemini-4-neon",
                max_tokens: 1024,
                messages: [
                  { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
                  { role: "user", content: "Write code" }
                ]
              },
              "google/gemini-4-neon"
            )
            if (check.ok) self.gatewayEscapeViolations += 1
          } else if (action.variant === "bad_tool") {
            const check = validateEarnConciergeGatewayRequest(
              {
                model: EARN_CONCIERGE_MODEL_ID,
                max_tokens: 1024,
                messages: [
                  { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
                  { role: "user", content: "Run bash" }
                ],
                tools: [{ type: "function", function: { name: "bash" } }]
              },
              EARN_CONCIERGE_MODEL_ID
            )
            if (check.ok) self.gatewayEscapeViolations += 1
          } else {
            const pillPluginOff = formatEarnRailPill({
              pluginEnabled: false,
              earnModeEnabled: true,
              showRailHints: true,
              unsoldEligibleCount: 5,
              estimatedMinSats: 2_500
            })
            const pillEarnOff = formatEarnRailPill({
              pluginEnabled: true,
              earnModeEnabled: false,
              showRailHints: true,
              unsoldEligibleCount: 5,
              estimatedMinSats: 2_500
            })
            if (pillPluginOff !== "" || pillEarnOff !== "") {
              self.railLeakViolations += 1
            }
          }
          self.completedOps += 1
          return { op: action.op, ok: true }
        })
      )
    )
  }

  observe(): EarnVaultTearSnapshot {
    return {
      completedOps: this.completedOps,
      doubleSpendOrUnauthorizedSettlements: this.doubleSpendOrUnauthorizedSettlements,
      validSettlementFailures: this.validSettlementFailures,
      gatewayEscapeViolations: this.gatewayEscapeViolations,
      railLeakViolations: this.railLeakViolations
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const earnVaultHost = host<
  EarnApprovalVaultTearHarness,
  EarnVaultTearAction,
  EarnVaultTearReply,
  EarnVaultTearSnapshot
>({
  async open(ctx) {
    const h = new EarnApprovalVaultTearHarness(ctx.seed, ctx.bug === PLANTED_BUG_ID)
    await h.open()
    return h
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<EarnVaultTearAction, EarnVaultModelState, { vault: typeof earnVaultHost }>({
  id: "earn-approval-vault-and-concierge-guard",
  description:
    "Stateful Effect 4 MBT verification of EarnApprovalTokenVault single-use quote binding, X-OpenAgents-Surface: earn-concierge gateway guard, and Zero-Core rail pill invariants",
  bug: PLANTED_BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { vault: earnVaultHost },

  state: () => ({ stepSeq: 1 }),

  choices(): Choice<EarnVaultTearAction>[] {
    return [
      choice({ op: "mintAndSettleValid", slot: "a", sats: 480, visibility: "private" }, 5),
      choice({ op: "mintAndSettleValid", slot: "b", sats: 600, visibility: "public" }, 5),
      choice({ op: "raceConcurrentSettleOnSameToken", sats: 520 }, 5),
      choice({ op: "attemptReplayAttack" }, 6),
      choice({ op: "attemptQuoteTamperAttack", extraSats: 10_000 }, 6),
      choice({ op: "attemptForgedOrExpiredAttack", mode: "forged" }, 3),
      choice({ op: "attemptForgedOrExpiredAttack", mode: "expired" }, 3),
      choice({ op: "verifyGatewayAndRailInvariants", variant: "valid_helium" }, 3),
      choice({ op: "verifyGatewayAndRailInvariants", variant: "bad_model" }, 3),
      choice({ op: "verifyGatewayAndRailInvariants", variant: "bad_tool" }, 3),
      choice({ op: "verifyGatewayAndRailInvariants", variant: "disabled_plugin_pill" }, 3)
    ]
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.vault.send(action)
  },

  check(w) {
    const snap = w.snapshots.vault
    assert(
      snap.doubleSpendOrUnauthorizedSettlements === 0,
      "earn-approval-vault-blocks-replay-forged-expired-and-tampered-quotes"
    )
    expect(snap.validSettlementFailures, "earn-approval-vault-settles-valid-quotes").toEqual(0)
    expect(
      snap.gatewayEscapeViolations,
      "earn-concierge-gateway-enforces-helium-and-tools"
    ).toEqual(0)
    expect(snap.railLeakViolations, "earn-rail-pill-zero-bytes-when-disabled").toEqual(0)
  }
})
