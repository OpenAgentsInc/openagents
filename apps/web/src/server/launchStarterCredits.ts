/**
 * SIMPLEDEC14LAUNCH — Anti-Abuse $5.00 Starter Credit Policy.
 *
 * Rules:
 *   - Google or Apple login: verified third-party identity -> unlocks $5.00
 *     immediately, strictly once per third-party identity AND once per account.
 *   - Email-only (WorkOS 6-digit magic code) login: requires linking a verified
 *     third-party account (GitHub, Google, or Apple) before granting $5.00.
 *   - Already-claimed third-party identity: Convex `creditGrants` enforces
 *     globally unique `grantId` (`by_grantId`) across all accounts, returning
 *     `grant_id_conflict` without issuing a duplicate grant while still allowing
 *     clean API access.
 */
import { Effect } from "effect"
import {
  LAUNCH_V1_STARTER_EXPIRY_MS,
  LAUNCH_V1_STARTER_GRANT_TYPE,
  LAUNCH_V1_STARTER_MICROS,
  launchV1StarterGrantId,
  type LaunchV1StarterProvider
} from "@openagentsinc/shared/credits.ts"
import type { AuthPrincipal } from "./Auth.ts"
import type { CreditLedgerServiceApi } from "./CreditLedgerService.ts"

export type LaunchV1ClaimStatus =
  | "granted"
  | "already_granted_self"
  | "already_claimed_other"
  | "error"

export interface LaunchV1ClaimResult {
  readonly status: LaunchV1ClaimStatus
  readonly grantId: string
  readonly balanceUsdMicros: number
}

export interface LaunchV1CreditGateState {
  readonly launchStarterClaimed: boolean
  readonly thirdPartyLinked: boolean
  readonly needsThirdPartyLink: boolean
  readonly linkedProvider: LaunchV1StarterProvider | null
}

const isLaunchV1GrantEntry = (entry: {
  readonly kind: string
  readonly reason: string
  readonly grantId: string | null
}): boolean =>
  entry.kind === "grant" &&
  (entry.reason === LAUNCH_V1_STARTER_GRANT_TYPE ||
    (entry.grantId !== null && entry.grantId.startsWith(`${LAUNCH_V1_STARTER_GRANT_TYPE}:`)))

export const hasAccountReceivedLaunchV1Starter = (
  creditLedger: CreditLedgerServiceApi,
  accountId: string
): Effect.Effect<boolean> =>
  creditLedger.listLedgerEntries(accountId, { limit: 100 }).pipe(
    Effect.map((page) => page.entries.some(isLaunchV1GrantEntry)),
    Effect.orElseSucceed(() => false)
  )

export const claimLaunchV1StarterCredit = (input: {
  readonly creditLedger: CreditLedgerServiceApi
  readonly accountId: string
  readonly provider: LaunchV1StarterProvider
  readonly externalId: string
  readonly githubLogin?: string | undefined
  readonly nowMs?: number | undefined
}): Effect.Effect<LaunchV1ClaimResult> =>
  Effect.gen(function*() {
    const cleanAccount = input.accountId.trim()
    const cleanExt = input.externalId.trim()
    const grantId = launchV1StarterGrantId(input.provider, cleanExt || cleanAccount)
    if (cleanAccount.length === 0 || cleanExt.length === 0) {
      return { status: "error" as const, grantId, balanceUsdMicros: 0 }
    }

    const alreadySelf = yield* hasAccountReceivedLaunchV1Starter(input.creditLedger, cleanAccount)
    if (alreadySelf) {
      const summary = yield* input.creditLedger
        .getAccountSummary(cleanAccount, input.nowMs)
        .pipe(Effect.orElseSucceed(() => null))
      return {
        status: "already_granted_self" as const,
        grantId,
        balanceUsdMicros: summary?.balanceUsdMicros ?? 0
      }
    }

    const now = input.nowMs ?? Date.now()
    if (!input.creditLedger.grantCredits) {
      return { status: "error" as const, grantId, balanceUsdMicros: 0 }
    }
    const res = yield* input.creditLedger
      .grantCredits({
        accountId: cleanAccount,
        grantId,
        amountMicros: LAUNCH_V1_STARTER_MICROS,
        expiresAtMs: now + LAUNCH_V1_STARTER_EXPIRY_MS,
        grantType: LAUNCH_V1_STARTER_GRANT_TYPE,
        reason: LAUNCH_V1_STARTER_GRANT_TYPE,
        ...(input.provider === "github" ? { githubUserId: cleanExt } : {}),
        ...(input.githubLogin ? { githubLogin: input.githubLogin } : {}),
        nowMs: now
      })
      .pipe(
        Effect.catch(() =>
          Effect.succeed({
            ok: false,
            alreadyGranted: false,
            grantId,
            amountMicros: 0,
            expiresAtMs: now,
            code: "grant_failed",
            status: { balanceUsdMicros: 0 }
          })
        )
      )

    if (res.ok) {
      return {
        status: res.alreadyGranted ? ("already_granted_self" as const) : ("granted" as const),
        grantId: res.grantId,
        balanceUsdMicros: res.status.balanceUsdMicros
      }
    }
    if (res.code === "grant_id_conflict" || res.code === "github_already_claimed") {
      return {
        status: "already_claimed_other" as const,
        grantId: res.grantId,
        balanceUsdMicros: res.status.balanceUsdMicros
      }
    }
    return {
      status: "error" as const,
      grantId: res.grantId,
      balanceUsdMicros: res.status.balanceUsdMicros
    }
  })

export const resolveLaunchV1CreditGateState = (input: {
  readonly principal: AuthPrincipal | null
  readonly githubConnected: boolean
  readonly balanceUsdMicros: number
  readonly creditLedger: CreditLedgerServiceApi
}): Effect.Effect<LaunchV1CreditGateState> =>
  Effect.gen(function*() {
    const principal = input.principal
    if (principal === null || principal.authMethod === "dev_local") {
      return {
        launchStarterClaimed: false,
        thirdPartyLinked: true,
        needsThirdPartyLink: false,
        linkedProvider: null
      }
    }
    const launchStarterClaimed = yield* hasAccountReceivedLaunchV1Starter(
      input.creditLedger,
      principal.accountId
    )
    const oauthProvider: LaunchV1StarterProvider | null =
      principal.authProvider === "google" ||
      principal.authProvider === "apple" ||
      principal.authProvider === "github"
        ? principal.authProvider
        : input.githubConnected
          ? "github"
          : null

    const thirdPartyLinked =
      oauthProvider !== null || launchStarterClaimed || input.balanceUsdMicros > 0
    const isEmailOnly = principal.authProvider === "magic" && !thirdPartyLinked

    return {
      launchStarterClaimed,
      thirdPartyLinked,
      needsThirdPartyLink: isEmailOnly,
      linkedProvider: oauthProvider
    }
  })

export const appendQueryParam = (pathWithQuery: string, key: string, value: string): string => {
  try {
    const parsed = new URL(pathWithQuery, "http://localhost")
    parsed.searchParams.set(key, value)
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return pathWithQuery
  }
}
