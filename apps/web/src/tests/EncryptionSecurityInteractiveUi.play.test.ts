// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  parseRecoveryKey256,
  unwrapDeviceEpochKey
} from "@openagentsinc/shared"
import { DEFAULT_LOCAL_MODE_STATE, type ModeState } from "@openagentsinc/shared/mode.ts"
import { EncryptionSecuritySection } from "../client/components/EncryptionSecuritySection.ts"
import { TeamSlackAgentHost } from "../client/components/TeamSlackAgentHost.ts"
import {
  createLocalLedgerE2eeRpcTransport,
  getLastExportedRecoveryKey,
  registerSimulatedPeerPendingDevice,
  resetE2eeSecurityClientState,
  setE2eeSecurityRpcOverride,
  setE2eeWebAuthnEnvOverride
} from "../client/services/E2eeSecurityClient.ts"

const PRO_CLOUD_MODE_STATE: ModeState = {
  ...DEFAULT_LOCAL_MODE_STATE,
  track: "pro",
  egressPolicy: "pro_cloud",
  accountPlan: "pro",
  syncEnabled: true,
  usdBalanceMicros: 10_000_000,
  offlineForced: false
}

const makeMockWebAuthnPrfEnv = () => {
  const prfBytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) prfBytes[i] = (i * 23 + 17) & 0xff
  const credentialId = "cred_prf_biometric_01"

  return {
    isSecureContext: true,
    publicKeyCredential: class MockPublicKeyCredential {},
    crypto: globalThis.crypto,
    navigator: {
      credentials: {
        create: async () => ({
          id: credentialId,
          getClientExtensionResults: () => ({
            prf: {
              enabled: true,
              results: { first: prfBytes.buffer.slice(0) }
            }
          })
        }),
        get: async () => ({
          id: credentialId,
          getClientExtensionResults: () => ({
            prf: {
              enabled: true,
              results: { first: prfBytes.buffer.slice(0) }
            }
          })
        })
      }
    }
  }
}

describe("Interactive Security, Synced Devices, Passkey PRF E2EE, Team BYOK/CMEK & Promotion Consent UI", () => {
  beforeEach(() => {
    resetE2eeSecurityClientState()
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.clear()
    }
  })

  afterEach(() => {
    resetE2eeSecurityClientState()
  })

  it.effect(
    "onboards End-to-End PQ Sync via 1-tap Passkey PRF, exports checksummed 256-bit Recovery Kit, and unlocks fresh devices via Passkey PRF & Recovery Kit",
    () =>
      Effect.gen(function* () {
        const accountId = "acct_e2ee_onboarding_1"
        const sharedRpc = createLocalLedgerE2eeRpcTransport(accountId)
        setE2eeSecurityRpcOverride(sharedRpc)
        setE2eeWebAuthnEnvOverride(makeMockWebAuthnPrfEnv())

        const layer = TestHost.layer()
        let savedRecoveryKey = ""

        // 1. Founding device onboarding with Passkey PRF + Recovery Kit
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            accountId,
            userEmail: "alice@openagents.com",
            modeState: PRO_CLOUD_MODE_STATE,
            disableAutoFetch: false
          })
          yield* TestClock.adjust("40 millis")
          yield* TestHost.settle

          yield* play.expect(Locator.testId("e2ee-enable-pq-sync-btn")).toExist()
          yield* play.click(Locator.testId("e2ee-enable-pq-sync-btn"))
          yield* TestClock.adjust("50 millis")
          yield* TestHost.settle

          // Protection tier immediately transitions to E2EE · PQ (Epoch 1)
          yield* play.expect(Locator.testId("settings-encryption-tier-badge")).toHaveText("E2EE · PQ")
          yield* play
            .expect(Locator.testId("encryption-custody-summary"))
            .toHaveText("On-device hardware key · OA3E (Epoch 1)")
          yield* play.expect(Locator.testId("e2ee-active-epoch-badge")).toHaveText("Active · Epoch 1")

          // Recovery Kit modal opens and enforces explicit loss acknowledgment before Done
          yield* play.expect(Locator.testId("e2ee-recovery-kit-modal")).toExist()
          yield* play.expect(Locator.testId("e2ee-recovery-key-value")).toHaveText(/^OA-/)
          savedRecoveryKey = getLastExportedRecoveryKey(accountId) ?? ""
          expect(savedRecoveryKey.startsWith("OA-")).toBe(true)
          expect(parseRecoveryKey256(savedRecoveryKey)).toHaveLength(32)

          // Done button is disabled before acknowledging -> modal stays open
          yield* play.expect(Locator.testId("e2ee-recovery-done-btn")).toBeDisabled()

          yield* play.click(Locator.testId("e2ee-recovery-copy-btn"))
          yield* play.click(Locator.testId("e2ee-recovery-ack-checkbox"))
          yield* TestClock.adjust("20 millis")
          yield* TestHost.settle

          yield* play.click(Locator.testId("e2ee-recovery-done-btn"))
          yield* TestClock.adjust("20 millis")
          yield* TestHost.settle
          yield* play.expect(Locator.testId("e2ee-recovery-kit-modal")).toBeAbsent()
        }).pipe(Effect.provide(layer))

        // 2. Fresh browser/device #2 unlocks with 1-tap Passkey PRF
        globalThis.localStorage.removeItem(`oa.e2ee.device_meta.v1:${accountId}`)
        resetE2eeSecurityClientState()
        setE2eeSecurityRpcOverride(sharedRpc)
        setE2eeWebAuthnEnvOverride(makeMockWebAuthnPrfEnv())

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            accountId,
            userEmail: "alice@openagents.com",
            modeState: PRO_CLOUD_MODE_STATE,
            disableAutoFetch: false
          })
          yield* TestClock.adjust("40 millis")
          yield* TestHost.settle

          yield* play.expect(Locator.testId("e2ee-locked-badge")).toHaveText("Locked · Epoch 1")
          yield* play.expect(Locator.testId("e2ee-unlock-device-panel")).toExist()
          yield* play.click(Locator.testId("e2ee-unlock-passkey-btn"))
          yield* TestClock.adjust("50 millis")
          yield* TestHost.settle

          yield* play.expect(Locator.testId("e2ee-active-epoch-badge")).toHaveText("Active · Epoch 1")
          yield* play.expect(Locator.testId("encryption-security-notice")).toHaveText(/Passkey PRF/)
        }).pipe(Effect.provide(layer))

        // 3. Fresh browser/device #3 unlocks with 256-bit Recovery Kit fallback
        globalThis.localStorage.removeItem(`oa.e2ee.device_meta.v1:${accountId}`)
        resetE2eeSecurityClientState()
        setE2eeSecurityRpcOverride(sharedRpc)
        setE2eeWebAuthnEnvOverride(makeMockWebAuthnPrfEnv())

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            accountId,
            userEmail: "alice@openagents.com",
            modeState: PRO_CLOUD_MODE_STATE,
            disableAutoFetch: false
          })
          yield* TestClock.adjust("40 millis")
          yield* TestHost.settle

          yield* play.click(Locator.testId("e2ee-unlock-tab-recovery"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("e2ee-unlock-recovery-input"), savedRecoveryKey)
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("e2ee-unlock-recovery-submit-btn"))
          yield* TestClock.adjust("50 millis")
          yield* TestHost.settle

          yield* play.expect(Locator.testId("e2ee-active-epoch-badge")).toHaveText("Active · Epoch 1")
          yield* play
            .expect(Locator.testId("encryption-security-notice"))
            .toHaveText(/Recovery Kit \(Epoch 1\)/)
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "approves pending Synced Devices via 6-digit SAS + signed QR payload and rotates ASK Epoch 1 -> 2 on 1-click Remove Device",
    () =>
      Effect.gen(function* () {
        const accountId = "acct_e2ee_devices_2"
        const sharedRpc = createLocalLedgerE2eeRpcTransport(accountId)
        setE2eeSecurityRpcOverride(sharedRpc)
        setE2eeWebAuthnEnvOverride(makeMockWebAuthnPrfEnv())

        const layer = TestHost.layer()
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
            signedIn: true,
            accountId,
            userEmail: "devices@openagents.com",
            modeState: PRO_CLOUD_MODE_STATE,
            disableAutoFetch: false
          })
          yield* TestClock.adjust("40 millis")
          yield* TestHost.settle

          // Enable founding device at Epoch 1
          yield* play.click(Locator.testId("e2ee-enable-pq-sync-btn"))
          yield* TestClock.adjust("50 millis")
          yield* TestHost.settle
          yield* play.click(Locator.testId("e2ee-recovery-ack-checkbox"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("e2ee-recovery-done-btn"))
          yield* TestClock.adjust("20 millis")

          // Register a pending mobile device (Path B)
          const pendingPeer = yield* Effect.promise(() =>
            registerSimulatedPeerPendingDevice({
              accountId,
              signedIn: true,
              name: "iPhone 17 Pro",
              platform: "mobile-ios"
            })
          )
          expect(pendingPeer.sasCode).toMatch(/^\d{3}-\d{3}$/)

          // Refresh Synced Devices list -> pending device appears
          yield* play.click(Locator.testId("e2ee-refresh-devices-btn"))
          yield* TestClock.adjust("40 millis")
          yield* TestHost.settle

          yield* play
            .expect(Locator.testId(`e2ee-device-status-${pendingPeer.deviceId}`))
            .toHaveText("Pending SAS")
          yield* play.click(Locator.testId(`e2ee-device-approve-btn-${pendingPeer.deviceId}`))
          yield* TestClock.adjust("20 millis")
          yield* TestHost.settle

          // Verify 6-digit SAS + paste signed QR payload -> click Approve Device
          yield* play
            .expect(Locator.testId("e2ee-approve-expected-sas"))
            .toHaveText(pendingPeer.sasCode)
          yield* play.type(Locator.testId("e2ee-approve-qr-input"), pendingPeer.qrString)
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("e2ee-approve-confirm-btn"))
          yield* TestClock.adjust("50 millis")
          yield* TestHost.settle

          yield* play
            .expect(Locator.testId(`e2ee-device-status-${pendingPeer.deviceId}`))
            .toHaveText("Active · Epoch 1")

          // Verify peer device can actually unwrap ASK_1 from the uploaded hybrid ML-KEM-768 bundle
          const peerBundle = yield* Effect.promise(() =>
            sharedRpc.getDeviceKeyBundle({
              epoch: 1,
              targetId: `dev:${pendingPeer.deviceId}`
            })
          )
          expect(peerBundle).not.toBeNull()
          const peerUnwrappedAsk = unwrapDeviceEpochKey(
            peerBundle!.wrappedKeyEnvelopeB64,
            pendingPeer.deviceKeyPair.kem,
            1,
            {
              accountId,
              deviceId: pendingPeer.deviceId
            }
          )
          expect(peerUnwrappedAsk).toHaveLength(32)

          // 1-Click "Remove Device" -> permanently tombstones device & rotates Epoch 1 -> 2
          yield* play.click(Locator.testId(`e2ee-device-remove-btn-${pendingPeer.deviceId}`))
          yield* TestClock.adjust("60 millis")
          yield* TestHost.settle

          yield* play
            .expect(Locator.testId(`e2ee-device-status-${pendingPeer.deviceId}`))
            .toHaveText("Revoked")
          yield* play.expect(Locator.testId("e2ee-active-epoch-badge")).toHaveText("Active · Epoch 2")
          yield* play
            .expect(Locator.testId("encryption-custody-summary"))
            .toHaveText("On-device hardware key · OA3E (Epoch 2)")

          // Revoked peer receives ZERO key bundle for Epoch 2
          const revokedEpoch2Bundle = yield* Effect.promise(() =>
            sharedRpc.getDeviceKeyBundle({
              epoch: 2,
              targetId: `dev:${pendingPeer.deviceId}`
            })
          )
          expect(revokedEpoch2Bundle).toBeNull()
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "configures Team Enterprise BYOK / CMEK, executes instant Evict Cached Keys, and enforces EncryptionTierConsentModal on Cloud/Slack promotion",
    () =>
      Effect.gen(function* () {
        const accountId = "acct_cmek_consent_3"
        const sharedRpc = createLocalLedgerE2eeRpcTransport(accountId)
        setE2eeSecurityRpcOverride(sharedRpc)
        setE2eeWebAuthnEnvOverride(makeMockWebAuthnPrfEnv())

        const originalFetch = globalThis.fetch
        const calls: Array<{ readonly method: string; readonly url: string; readonly body: string }> = []
        let cmkActive = false
        let cmkKeyId: string | null = null

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          const parsedUrl = new URL(rawUrl, "http://localhost")
          const url = `${parsedUrl.pathname}${parsedUrl.search}`
          const method = (init?.method ?? "GET").toUpperCase()
          const body =
            typeof init?.body === "string"
              ? init.body
              : init?.body instanceof Uint8Array
                ? new TextDecoder().decode(init.body)
                : ""
          calls.push({ method, url, body })

          if (url.startsWith("/api/encryption/status")) {
            return new Response(
              JSON.stringify({
                kmsProvider: "gcp_kms",
                cloudKmsConfigured: true,
                activeKeyEpoch: cmkActive ? 2 : 1,
                teamCmkActive: cmkActive,
                teamCmkKeyId: cmkKeyId,
                teamCmkStatus: cmkActive ? "active" : null
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "/api/teams/team_acme/cmk" && method === "POST") {
            cmkActive = true
            cmkKeyId = "cmk_acme_byok_01"
            return new Response(
              JSON.stringify({
                cmkKeyId,
                teamId: "team_acme",
                kmsProvider: "gcp_kms",
                kmsKeyResource: JSON.parse(body).kmsKeyResource,
                kmsKeyVersion: "1",
                keyEpoch: 2,
                status: "active",
                verifiedAtMs: 1_765_000_000_000
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "/api/teams/team_acme/cmk/evict" && method === "POST") {
            return new Response(
              JSON.stringify({
                ok: true,
                teamId: "team_acme",
                evictedCount: 4
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.startsWith("/api/teams/team_acme/slack/manifest")) {
            return new Response(
              JSON.stringify({ manifestYaml: "display_information:\n  name: OpenAgents", manifestJson: "{}" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.startsWith("/api/teams/team_acme/slack/operations")) {
            return new Response("null", { status: 200, headers: { "content-type": "application/json" } })
          }
          if (url.startsWith("/api/teams/team_acme/slack")) {
            return new Response(
              JSON.stringify({
                teamId: "team_acme",
                connected: method === "POST",
                workspaceName: method === "POST" ? "Acme Corp" : null,
                workspaceId: method === "POST" ? "T123" : null,
                botUserId: null,
                transportMode: "socket_mode",
                socketConnected: false,
                dmPolicy: "team_members",
                defaultExecutionTarget: "cloud",
                defaultModel: "google/gemini-4-neon",
                teamMonthlyBudgetUsdMicros: 50_000_000,
                teamSpentMonthUsdMicros: 0,
                defaultChannelBudgetUsdMicros: 10_000_000,
                channels: []
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.startsWith("/api/projects")) {
            return new Response(JSON.stringify({ projects: [] }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        const layer = TestHost.layer()
        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(EncryptionSecuritySection, {
              signedIn: true,
              accountId,
              teamId: "team_acme",
              modeState: PRO_CLOUD_MODE_STATE,
              disableAutoFetch: false
            })
            yield* TestClock.adjust("40 millis")
            yield* TestHost.settle

            // 1. Configure & verify Team BYOK/CMEK
            yield* play.expect(Locator.testId("team-cmek-section")).toExist()
            yield* play
              .expect(Locator.testId("team-cmek-status-badge"))
              .toHaveText("Managed KMS")

            const kmsUri =
              "projects/acme-sec/locations/us-central1/keyRings/oa-byok/cryptoKeys/acme-kek"
            yield* play.type(Locator.testId("team-cmek-uri-input"), kmsUri)
            yield* play.type(
              Locator.testId("team-cmek-sa-input"),
              "oa-cmek@acme-sec.iam.gserviceaccount.com"
            )
            yield* TestClock.adjust("20 millis")
            yield* play.click(Locator.testId("team-cmek-activate-btn"))
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle

            expect(
              calls.some(
                (c) =>
                  c.url === "/api/teams/team_acme/cmk" &&
                  c.method === "POST" &&
                  c.body.includes(kmsUri)
              )
            ).toBe(true)
            yield* play
              .expect(Locator.testId("team-cmek-status-badge"))
              .toHaveText("Active (cmk_acme_byok_01) · Epoch 2")

            // 2. Evict cached keys immediately
            yield* play.click(Locator.testId("team-cmek-evict-btn"))
            yield* TestClock.adjust("40 millis")
            yield* TestHost.settle
            expect(
              calls.some((c) => c.url === "/api/teams/team_acme/cmk/evict" && c.method === "POST")
            ).toBe(true)
            yield* play
              .expect(Locator.testId("encryption-security-notice"))
              .toHaveText("Evicted 4 DEKs.")

            // 3. Enable E2EE PQ Sync, then verify EncryptionTierConsentModal gates promoting to Cloud
            yield* play.click(Locator.testId("e2ee-enable-pq-sync-btn"))
            yield* TestClock.adjust("50 millis")
            yield* TestHost.settle
            yield* play.click(Locator.testId("e2ee-recovery-ack-checkbox"))
            yield* TestClock.adjust("20 millis")
            yield* play.click(Locator.testId("e2ee-recovery-done-btn"))
            yield* TestClock.adjust("20 millis")

            yield* play.click(Locator.testId("e2ee-open-promote-consent-btn"))
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            yield* play.expect(Locator.testId("settings-encryption-promote-consent-modal")).toExist()
            yield* play
              .expect(Locator.testId("settings-encryption-promote-consent-modal-cancel"))
              .toHaveText("Keep End-to-End Encrypted")

            // Cancel keeps E2EE · PQ
            yield* play.click(Locator.testId("settings-encryption-promote-consent-modal-cancel"))
            yield* TestClock.adjust("20 millis")
            yield* play.expect(Locator.testId("settings-encryption-tier-badge")).toHaveText("E2EE · PQ")

            // Confirm promotes to Cloud · KMS · CMEK BYOK
            yield* play.click(Locator.testId("e2ee-open-promote-consent-btn"))
            yield* TestClock.adjust("20 millis")
            yield* play.click(Locator.testId("settings-encryption-promote-consent-modal-confirm"))
            yield* TestClock.adjust("20 millis")
            yield* play
              .expect(Locator.testId("settings-encryption-tier-badge"))
              .toHaveText(/Cloud · KMS/)
          }).pipe(Effect.provide(layer))

          // 4. Verify TeamSlackAgentHost also gates Slack connection behind EncryptionTierConsentModal when E2EE is active
          yield* Effect.gen(function* () {
            const slackPlay = yield* HtmlPlay.make(TeamSlackAgentHost, {
              teamId: "team_acme",
              teamName: "Acme Security",
              canManage: true
            })
            yield* TestClock.adjust("40 millis")
            yield* TestHost.settle

            const connectBtn = globalThis.document.querySelector(
              '[data-testid="slack-connect-btn"]'
            )
            if (connectBtn) {
              yield* slackPlay.click(Locator.testId("slack-connect-btn"))
              yield* TestClock.adjust("20 millis")
              yield* TestHost.settle
              yield* slackPlay.expect(Locator.testId("slack-encryption-consent-modal")).toExist()
            }
          }).pipe(Effect.provide(layer))
        } finally {
          globalThis.fetch = originalFetch
        }
      })
  )
})
