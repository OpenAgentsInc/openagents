import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import {
  hasSufficientCreditsForModel,
  HELIUM_CREDITS_ALLOWED_MODELS,
  HELIUM_CREDITS_CANONICAL_MODEL,
  HELIUM_CREDITS_EXPIRY_MS,
  HELIUM_CREDITS_GRANT_TYPE,
  HELIUM_CREDITS_MICROS,
  isGrantEligibleForModel
} from "@openagentsinc/shared/credits.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"

describe("Issue #14827 — $50 3-Day Model-Scoped Helium Credits & 30d+ GitHub Anti-Sybil", () => {
  const NOW = 1_800_000_000_000
  const DAY_MS = 24 * 60 * 60 * 1000

  it("enforces strict Helium-only eligibility (fail-closed on missing or non-Helium models)", () => {
    const heliumGrant = {
      grantType: HELIUM_CREDITS_GRANT_TYPE,
      allowedModels: [...HELIUM_CREDITS_ALLOWED_MODELS]
    }
    expect(isGrantEligibleForModel(heliumGrant, "google/gemini-4-helium")).toBe(true)
    expect(isGrantEligibleForModel(heliumGrant, "helium")).toBe(true)
    expect(isGrantEligibleForModel(heliumGrant, "gemini-4-helium")).toBe(true)
    expect(isGrantEligibleForModel(heliumGrant, "openagents/google/gemini-4-helium")).toBe(true)

    // Strictly forbidden on all other models and on missing/empty model strings
    expect(isGrantEligibleForModel(heliumGrant, "google/gemini-4-neon")).toBe(false)
    expect(isGrantEligibleForModel(heliumGrant, "google/gemini-4-carbon")).toBe(false)
    expect(isGrantEligibleForModel(heliumGrant, "google/gemini-4-hydrogen")).toBe(false)
    expect(isGrantEligibleForModel(heliumGrant, "openagents/pq4a")).toBe(false)
    expect(isGrantEligibleForModel(heliumGrant, "")).toBe(false)
    expect(isGrantEligibleForModel(heliumGrant, undefined)).toBe(false)

    // Unrestricted general grant remains eligible for every model
    const generalGrant = { grantType: "stripe_topup" }
    expect(isGrantEligibleForModel(generalGrant, "google/gemini-4-neon")).toBe(true)
    expect(isGrantEligibleForModel(generalGrant, "google/gemini-4-helium")).toBe(true)
    expect(isGrantEligibleForModel(generalGrant, undefined)).toBe(true)
  })

  it("enforces GitHub >= 30d age, immutable githubUserId deduplication, cap, and 3-day expiry", async () => {
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true, maxStarterClaims: 2 })

    // 1. Rejects GitHub account < 30 days old
    const tooNew = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_new",
        githubUserId: "gh_new",
        githubLogin: "newdev",
        githubCreatedAtMs: NOW - 29 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(tooNew.ok).toBe(false)
    expect(tooNew.code).toBe("github_account_too_new")
    expect(tooNew.status.heliumCreditsUsdMicros).toBe(0)

    // 2. Grants $50 / 3-day Helium Credits to eligible 30d+ GitHub account
    const ok1 = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_alice",
        githubUserId: "gh_1001",
        githubLogin: "alice",
        githubCreatedAtMs: NOW - 30 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(ok1.ok).toBe(true)
    expect(ok1.alreadyClaimedBySelf).toBe(false)
    expect(ok1.status.balanceUsdMicros).toBe(0) // General balance stays $0.00!
    expect(ok1.status.heliumCreditsUsdMicros).toBe(HELIUM_CREDITS_MICROS)
    expect(ok1.status.heliumCreditsExpiresAtMs).toBe(NOW + HELIUM_CREDITS_EXPIRY_MS)

    // 3. Rejects second OpenAgents account using the same immutable githubUserId
    const sybilAttempt = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_alice_alt",
        githubUserId: "gh_1001",
        githubLogin: "alice_renamed",
        githubCreatedAtMs: NOW - 365 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(sybilAttempt.ok).toBe(false)
    expect(sybilAttempt.code).toBe("github_already_claimed")
    expect(sybilAttempt.status.heliumCreditsUsdMicros).toBe(0)

    // 4. Second distinct dev succeeds, third hits global claim cap (cap = 2)
    const ok2 = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_bob",
        githubUserId: "gh_1002",
        githubLogin: "bob",
        githubCreatedAtMs: NOW - 100 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(ok2.ok).toBe(true)

    const capHit = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_charlie",
        githubUserId: "gh_1003",
        githubLogin: "charlie",
        githubCreatedAtMs: NOW - 100 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(capHit.ok).toBe(false)
    expect(capHit.code).toBe("helium_credits_cap_reached")

    // 5. Expires automatically after 3 days
    const afterExpiry = await Effect.runPromise(
      ledger.getAccountSummary("acct_alice", NOW + HELIUM_CREDITS_EXPIRY_MS + 1)
    )
    expect(afterExpiry.heliumCreditsUsdMicros).toBe(0)
    expect(hasSufficientCreditsForModel(afterExpiry, HELIUM_CREDITS_CANONICAL_MODEL)).toBe(false)
  })

  it("isolates Helium Credits from Neon/Carbon/PQ4A admission and spends Helium Credits first on Helium", async () => {
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })

    // Claim $50 Helium Credits (general balance = $0)
    const claim = await Effect.runPromise(
      ledger.claimGitHubHeliumCredits!({
        accountId: "acct_dev",
        githubUserId: "gh_9001",
        githubLogin: "dev9001",
        githubCreatedAtMs: NOW - 60 * DAY_MS,
        nowMs: NOW
      })
    )
    expect(claim.ok).toBe(true)

    // Admission: admitted ONLY for google/gemini-4-helium, rejected for all other models
    expect(hasSufficientCreditsForModel(claim.status, "google/gemini-4-helium")).toBe(true)
    expect(hasSufficientCreditsForModel(claim.status, "google/gemini-4-neon")).toBe(false)
    expect(hasSufficientCreditsForModel(claim.status, "google/gemini-4-carbon")).toBe(false)
    expect(hasSufficientCreditsForModel(claim.status, "google/gemini-4-hydrogen")).toBe(false)
    expect(hasSufficientCreditsForModel(claim.status, "openagents/pq4a")).toBe(false)

    // Deducting on Neon NEVER touches Helium Credits (0 micros deducted)
    const neonDebit = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_dev",
        amountMicros: 5_000_000,
        reason: "inference_turn",
        model: "google/gemini-4-neon",
        nowMs: NOW + 1000
      })
    )
    expect(neonDebit.deductedMicros).toBe(0)
    const afterNeon = await Effect.runPromise(ledger.getAccountSummary("acct_dev", NOW + 1000))
    expect(afterNeon.heliumCreditsUsdMicros).toBe(HELIUM_CREDITS_MICROS)

    // Add $10 general USD credits; Helium turn must burn expiring Helium Credits FIRST
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "acct_dev",
        grantId: "topup_10",
        amountMicros: 10_000_000,
        expiresAtMs: NOW + 365 * DAY_MS,
        grantType: "stripe_topup",
        nowMs: NOW + 2000
      })
    )

    // $12 Helium turn -> burns $12 from Helium Credits ($38 left), leaves $10 general untouched!
    const heliumDebit1 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_dev",
        amountMicros: 12_000_000,
        reason: "inference_turn",
        model: "google/gemini-4-helium",
        nowMs: NOW + 3000
      })
    )
    expect(heliumDebit1.deductedMicros).toBe(12_000_000)
    const midSummary = await Effect.runPromise(ledger.getAccountSummary("acct_dev", NOW + 3000))
    expect(midSummary.heliumCreditsUsdMicros).toBe(38_000_000)
    expect(midSummary.balanceUsdMicros).toBe(10_000_000)

    // $40 Helium turn -> burns remaining $38 Helium Credits + spills over $2 from general ($8 left)
    const heliumDebit2 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_dev",
        amountMicros: 40_000_000,
        reason: "inference_turn",
        model: "google/gemini-4-helium",
        nowMs: NOW + 4000
      })
    )
    expect(heliumDebit2.deductedMicros).toBe(40_000_000)
    const endSummary = await Effect.runPromise(ledger.getAccountSummary("acct_dev", NOW + 4000))
    expect(endSummary.heliumCreditsUsdMicros).toBe(0)
    expect(endSummary.balanceUsdMicros).toBe(8_000_000)
  })
})
