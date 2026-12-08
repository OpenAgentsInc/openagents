// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { DEFAULT_LOCAL_MODE_STATE, type ModeState } from "@openagentsinc/shared/mode.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import {
  EncryptionSecuritySection,
  resolveActiveEncryptionDisplay,
  resolveEncryptionTierFromMode
} from "../client/components/EncryptionSecuritySection.ts"
import { SettingsPage } from "../client/pages/SettingsPage.ts"
import { EMPTY_DIAGNOSTICS_SNAPSHOT } from "@openagentsinc/shared/diagnostics.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import {
  DiagnosticsQuery,
  UpdateOtlpConfigCommand
} from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"

const PRO_CLOUD_MODE_STATE: ModeState = {
  ...DEFAULT_LOCAL_MODE_STATE,
  track: "pro",
  egressPolicy: "pro_cloud",
  accountPlan: "pro",
  syncEnabled: true,
  usdBalanceMicros: 10_000_000,
  offlineForced: false
}

const STRICT_LOCAL_MODE_STATE: ModeState = {
  ...DEFAULT_LOCAL_MODE_STATE,
  track: "local",
  egressPolicy: "strict_local",
  accountPlan: "local",
  syncEnabled: false,
  usdBalanceMicros: 0,
  offlineForced: false
}

describe("EncryptionSecuritySection & EncryptionTierBadge UI", () => {
  it("resolves fallback encryption tiers truthfully from ModeState", () => {
    expect(resolveEncryptionTierFromMode(STRICT_LOCAL_MODE_STATE)).toBe("e2ee_pq")
    expect(
      resolveEncryptionTierFromMode({ ...PRO_CLOUD_MODE_STATE, offlineForced: true })
    ).toBe("e2ee_pq")
    expect(resolveEncryptionTierFromMode(PRO_CLOUD_MODE_STATE)).toBe("pro_cloud_cmek")

    const cmekDisplay = resolveActiveEncryptionDisplay({
      status: {
        kmsProvider: "gcp_kms",
        cloudKmsConfigured: true,
        activeKeyEpoch: 4,
        teamCmkActive: true,
        teamCmkKeyId: "cmk_acme_01"
      },
      modeState: PRO_CLOUD_MODE_STATE
    })
    expect(cmekDisplay.tier).toBe("pro_cloud_cmek")
    expect(cmekDisplay.cmekEnabled).toBe(true)
    expect(cmekDisplay.cmekKeyId).toBe("cmk_acme_01")
    expect(cmekDisplay.custodySummary).toContain("GCP Cloud KMS (HSM)")
    expect(cmekDisplay.custodySummary).toContain("Epoch 4")
  })

  it.effect("renders truthfully for e2ee_pq tier (End-to-End Post-Quantum Encrypted)", () =>
    Effect.gen(function* () {
      const layer = TestHost.layer()
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
          signedIn: false,
          isDesktop: true,
          modeState: STRICT_LOCAL_MODE_STATE,
          disableAutoFetch: true
        })
        yield* TestClock.adjust("20 millis")

        yield* play.expect(Locator.testId("encryption-security-section")).toExist()
        yield* play.expect(Locator.testId("settings-encryption-tier-badge")).toHaveText("E2EE · PQ")
        yield* play
          .expect(Locator.testId("settings-encryption-tier-details"))
          .toHaveText("End-to-End Post-Quantum Encrypted")
        yield* play
          .expect(Locator.testId("settings-encryption-tier-details-card"))
          .toHaveText(/Zero server plaintext/)
        yield* play
          .expect(Locator.testId("encryption-custody-summary"))
          .toHaveText(/OA3E hybrid post-quantum/)
      }).pipe(Effect.provide(layer))
    })
  )

  it.effect(
    "renders truthfully for pro_cloud_cmek tier (Cloud-Processed KMS Encrypted at Rest + CMEK BYOK)",
    () =>
      Effect.gen(function* () {
        const layer = TestHost.layer()
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            modeState: PRO_CLOUD_MODE_STATE,
            initialStatus: {
              kmsProvider: "gcp_kms",
              cloudKmsConfigured: true,
              activeKeyEpoch: 3,
              teamCmkActive: true,
              teamCmkKeyId: "cmk_enterprise_9"
            },
            disableAutoFetch: true
          })
          yield* TestClock.adjust("20 millis")

          yield* play
            .expect(Locator.testId("settings-encryption-tier-badge"))
            .toHaveText(/Cloud · KMS/)
          yield* play
            .expect(Locator.testId("settings-encryption-tier-details"))
            .toHaveText(/Cloud-Processed \(KMS Encrypted at Rest\)/)
          yield* play
            .expect(Locator.testId("settings-encryption-tier-details-card"))
            .toHaveText(/· CMEK BYOK/)
          yield* play
            .expect(Locator.testId("encryption-custody-summary"))
            .toHaveText("GCP Cloud KMS (HSM) · CMEK BYOK (cmk_enterprise_9) · Epoch 3")
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "renders truthfully for pro_tee tier (Confidential Compute Hardware-Attested)",
    () =>
      Effect.gen(function* () {
        const layer = TestHost.layer()
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            modeState: PRO_CLOUD_MODE_STATE,
            initialStatus: {
              encryptionTier: "pro_tee",
              teeAttested: true,
              attestationLabel: "Intel TDX",
              activeKeyEpoch: 2
            },
            disableAutoFetch: true
          })
          yield* TestClock.adjust("20 millis")

          yield* play
            .expect(Locator.testId("settings-encryption-tier-badge"))
            .toHaveText(/Attested TEE/)
          yield* play
            .expect(Locator.testId("settings-encryption-tier-details"))
            .toHaveText(/Confidential Compute \(Hardware-Attested\)/)
          yield* play
            .expect(Locator.testId("settings-encryption-tier-details-card"))
            .toHaveText(/· Intel TDX/)
          yield* play
            .expect(Locator.testId("encryption-custody-summary"))
            .toHaveText("Intel TDX · PQ-attested session (Epoch 2)")
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "wires EncryptionSecuritySection into SettingsPage and fetches live GET /api/encryption/status with safe fallback",
    () =>
      Effect.gen(function* () {
        const originalFetch = globalThis.fetch
        const fetchedUrls: Array<string> = []
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input.toString()
          fetchedUrls.push(url)
          if (url.startsWith("/api/encryption/status")) {
            return new Response(
              JSON.stringify({
                kmsProvider: "gcp_kms",
                cloudKmsConfigured: true,
                activeKeyEpoch: 7,
                teamCmkActive: true,
                teamCmkKeyId: "cmk_live_team"
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" }
              }
            )
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          MobilePushQueriesSsr,
          ProviderAccountQueriesSsr,
          RuntimeQueriesSsr,
          BrowserSessionQueriesSsr,
          ConsumerAppsQueriesSsr,
          BriefingsQueriesSsr,
          SovereignIdentityQueriesSsr,
          DiagnosticsQuery.toLayer(() => Effect.succeed(EMPTY_DIAGNOSTICS_SNAPSHOT)),
          UpdateOtlpConfigCommand.layerNoop
        )

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(SettingsPage, {
              section: "general",
              executionMode: "auto",
              sessionId: "ses_enc_badge_test",
              userLabel: "Security Reviewer",
              userEmail: "sec@openagents.com",
              initials: "SR",
              signedIn: true,
              workosEnabled: true,
              githubConnected: false,
              githubNeedsReauth: false,
              balance: null,
              activeTeamId: "team_sec_1",
              modeState: PRO_CLOUD_MODE_STATE,
              isDesktop: false,
              authChecked: true
            })
            yield* TestClock.adjust("50 millis")

            expect(fetchedUrls.some((u) => u === "/api/encryption/status?teamId=team_sec_1")).toBe(
              true
            )
            yield* play.expect(Locator.testId("encryption-security-section")).toExist()
            yield* play
              .expect(Locator.testId("settings-encryption-tier-details"))
              .toHaveText(/Cloud-Processed \(KMS Encrypted at Rest\)/)
            yield* play
              .expect(Locator.testId("encryption-custody-summary"))
              .toHaveText("GCP Cloud KMS (HSM) · CMEK BYOK (cmk_live_team) · Epoch 7")
          }).pipe(Effect.provide(testLayer))
        } finally {
          globalThis.fetch = originalFetch
        }
      })
  )
})
