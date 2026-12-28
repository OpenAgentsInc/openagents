/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `apps/web` `CreditLedgerService.makeMemory({ enforceBalance: true })`.
 *
 * Proves financial conservation & idempotency invariants across overlapping concurrent rounds
 * (`concurrency: 2`) of grants, deductions, duplicate idempotency-key replays, and GitHub
 * starter claims.
 */
import { Effect, Semaphore } from "effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  CreditLedgerService,
  type CreditLedgerServiceApi
} from "../../server/CreditLedgerService.ts"

const ACCOUNTS = ["acct_a", "acct_b"] as const
type AccountId = (typeof ACCOUNTS)[number]

export type CreditAction =
  | { readonly op: "grant"; readonly accountId: AccountId; readonly grantId: string; readonly amountMicros: number }
  | { readonly op: "deduct"; readonly accountId: AccountId; readonly amountMicros: number; readonly idempotencyKey: string }
  | { readonly op: "claimStarter"; readonly accountId: AccountId; readonly ghUser: string }

export interface CreditReply {
  readonly op: CreditAction["op"]
  readonly ok: boolean
  readonly deductedMicros?: number | undefined
  readonly alreadyDeducted?: boolean | undefined
}

export interface CreditSnapshot {
  readonly balances: Readonly<Record<AccountId, number>>
  readonly totalGranted: Readonly<Record<AccountId, number>>
  readonly totalDeducted: Readonly<Record<AccountId, number>>
  readonly starterClaimedByGh: Readonly<Record<string, number>>
  readonly duplicateDeductViolations: number
}

interface CreditRef {
  seq: number
  recentKeys: string[]
}

const NOW_MS = 1_750_000_000_000
const EXPIRES_MS = NOW_MS + 365 * 24 * 60 * 60 * 1000

class CreditLedgerHarness {
  readonly sched: EffectHostScheduler
  private readonly dropIdempotency: boolean
  private readonly ledger: CreditLedgerServiceApi
  private readonly grantedByAcct: Record<AccountId, number> = { acct_a: 0, acct_b: 0 }
  private readonly deductedByAcct: Record<AccountId, number> = { acct_a: 0, acct_b: 0 }
  private readonly seenDeductKeys = new Set<string>()
  private readonly starterClaimedByGh: Record<string, number> = {}
  private readonly latestBalances: Record<AccountId, number> = { acct_a: 0, acct_b: 0 }
  private readonly refreshSem = Semaphore.makeUnsafe(1)
  private duplicateDeductViolations = 0
  private bugKeySeq = 0

  constructor(seed: bigint, dropIdempotency: boolean) {
    this.dropIdempotency = dropIdempotency
    this.ledger = CreditLedgerService.makeMemory({ enforceBalance: true, maxStarterClaims: 5 })
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: NOW_MS
      }
    })
  }

  private refreshBalances() {
    const self = this
    return self.refreshSem.withPermits(1)(
      Effect.gen(function* () {
        for (const acct of ACCOUNTS) {
          const s = yield* self.ledger.getAccountSummary(acct, NOW_MS)
          self.latestBalances[acct] = s.balanceUsdMicros
        }
      })
    )
  }

  async act(action: CreditAction): Promise<CreditReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `credit:${action.op}`,
        Effect.gen(function* () {
          switch (action.op) {
            case "grant": {
              const res = yield* self.ledger.grantCredits!({
                accountId: action.accountId,
                grantId: action.grantId,
                amountMicros: action.amountMicros,
                expiresAtMs: EXPIRES_MS,
                reason: "tear_topup",
                nowMs: NOW_MS
              })
              if (res.ok && !res.alreadyGranted) {
                self.grantedByAcct[action.accountId] += action.amountMicros
              }
              yield* self.refreshBalances()
              return { op: "grant" as const, ok: res.ok }
            }

            case "deduct": {
              const effectiveKey = self.dropIdempotency
                ? `${action.idempotencyKey}_dup_${++self.bugKeySeq}`
                : action.idempotencyKey
              const res = yield* self.ledger.deduct({
                accountId: action.accountId,
                amountMicros: action.amountMicros,
                reason: "tear_turn",
                idempotencyKey: effectiveKey,
                nowMs: NOW_MS
              })
              const composite = `${action.accountId}:${action.idempotencyKey}`
              if (res.ok && res.deductedMicros > 0 && !res.alreadyDeducted) {
                if (self.seenDeductKeys.has(composite)) {
                  self.duplicateDeductViolations += 1
                } else {
                  self.seenDeductKeys.add(composite)
                }
                self.deductedByAcct[action.accountId] += res.deductedMicros
              }
              yield* self.refreshBalances()
              return {
                op: "deduct" as const,
                ok: res.ok,
                deductedMicros: res.deductedMicros,
                alreadyDeducted: res.alreadyDeducted
              }
            }

            case "claimStarter": {
              const res = yield* self.ledger.claimGitHubStarter({
                accountId: action.accountId,
                githubUserId: action.ghUser,
                githubLogin: `login_${action.ghUser}`,
                githubCreatedAtMs: NOW_MS - 365 * 24 * 60 * 60 * 1000,
                nowMs: NOW_MS
              })
              if (res.ok && !res.alreadyClaimedBySelf) {
                self.starterClaimedByGh[action.ghUser] =
                  (self.starterClaimedByGh[action.ghUser] ?? 0) + 1
                self.grantedByAcct[action.accountId] += res.status.starterGrant?.initialMicros ?? 0
              }
              yield* self.refreshBalances()
              return { op: "claimStarter" as const, ok: res.ok }
            }
          }
        })
      )
    )
  }

  observe(): CreditSnapshot {
    return {
      balances: { ...this.latestBalances },
      totalGranted: { ...this.grantedByAcct },
      totalDeducted: { ...this.deductedByAcct },
      starterClaimedByGh: { ...this.starterClaimedByGh },
      duplicateDeductViolations: this.duplicateDeductViolations
    }
  }
}

const creditHost = host<CreditLedgerHarness, CreditAction, CreditReply, CreditSnapshot>({
  open: (ctx) => new CreditLedgerHarness(ctx.seed, ctx.bug === "drop-idempotency-dedupe"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<CreditAction, CreditRef, { credit: typeof creditHost }>({
  id: "web-credit-ledger",
  description:
    "CreditLedgerService USD balance conservation, non-negativity, idempotency dedupe, and single-claim GitHub starter grants",
  bug: "drop-idempotency-dedupe",
  maxSteps: 14,
  concurrency: 2,
  hosts: { credit: creditHost },

  state: () => ({ seq: 1, recentKeys: [] }),

  choices(w): Choice<CreditAction>[] {
    const seq = w.state.seq
    const out: Choice<CreditAction>[] = [
      choice({ op: "grant", accountId: "acct_a", grantId: `g_${seq}`, amountMicros: 500_000 }, 4),
      choice({ op: "grant", accountId: "acct_b", grantId: `g_${seq}`, amountMicros: 300_000 }, 2),
      choice({ op: "deduct", accountId: "acct_a", amountMicros: 200_000, idempotencyKey: `ik_${seq}` }, 4),
      choice({ op: "deduct", accountId: "acct_b", amountMicros: 250_000, idempotencyKey: `ik_${seq}` }, 2),
      choice({ op: "claimStarter", accountId: "acct_a", ghUser: "gh_1" }, 2),
      choice({ op: "claimStarter", accountId: "acct_b", ghUser: "gh_1" }, 2)
    ]
    if (w.state.recentKeys.length > 0) {
      const replayKey = w.state.recentKeys[w.state.recentKeys.length - 1]!
      out.push(
        choice({ op: "deduct", accountId: "acct_a", amountMicros: 200_000, idempotencyKey: replayKey }, 5)
      )
    }
    return out
  },

  act(w, action) {
    w.state.seq += 1
    if (action.op === "deduct" && action.accountId === "acct_a") {
      w.state.recentKeys = [...w.state.recentKeys.slice(-2), action.idempotencyKey]
    }
    w.hosts.credit.send(action)
  },

  check(w) {
    const snap = w.snapshots.credit
    expect(snap.duplicateDeductViolations, "idempotent-deduct-at-most-once").toEqual(0)
    for (const acct of ACCOUNTS) {
      assert(
        snap.balances[acct] >= 0,
        `non-negative-balance-${acct}`,
        `account ${acct} balance went negative: ${snap.balances[acct]}`
      )
      expect(snap.balances[acct], `balance-conservation-${acct}`).toEqual(
        snap.totalGranted[acct] - snap.totalDeducted[acct]
      )
    }
    for (const [gh, count] of Object.entries(snap.starterClaimedByGh)) {
      assert(
        count <= 1,
        "single-github-starter-claim",
        `github user ${gh} claimed starter credits ${count} times`
      )
    }
  }
})
