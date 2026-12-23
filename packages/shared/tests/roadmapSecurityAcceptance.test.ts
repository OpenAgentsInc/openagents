/**
 * Black-box security & cryptography acceptance suite for the Psionic Code / Mobile /
 * Cloud-Sync delivery (`#15034`–`#15050`):
 * - `#15050` `prepareScrubbedSessionShareFromAtif` fail-closed secret tripwires across
 *   credential classes + `AES-256-GCM` URL-fragment `#<key>` round-trip & tamper rejection
 *   + URL fragment stripping (`extractShareIdFromSelector`) & TTL bounds.
 * - `#15036` zero-DB sealed notify capability rotation (`SEAL_KEY` / `SEAL_KEY_PREVIOUS`),
 *   strict `400` plaintext rejection, `<= 2,600 B` 7-step deterministic truncation
 *   (`truncated: true` gating inline approval), and desktop focus / viewed-clear timing.
 */
import crypto from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  encodeMirrorBase64Url,
  formatUsdCreditsFromMicros,
  makeCanonicalOriginKey,
  mergeHybridWorkspaceInbox,
  openOa3eV3Json,
  sealOa3eV3Json,
  unwrapMirrorKeyWithKek,
  wrapMirrorKeyWithKek,
  type DecryptedMirroredSessionView,
  type LivePairedSessionInput
} from "../src/cloud-mirror.ts"
import {
  DESKTOP_FOCUS_SUPPRESS_MS,
  MAX_PUSH_PLAIN_UTF8_BYTES,
  VIEWED_AFTER_CLEAR_GRACE_MS,
  createFcmHttpV1Dispatcher,
  createStatelessNotifyRelayFromEnv,
  decryptPushPayloadV2,
  encryptPushPayloadV2,
  generateDevicePushKeyPair,
  handleStatelessNotifyRelayRequest,
  sealNotifyRouteCapability,
  shouldEmitViewedClearTombstone,
  shouldSendRemotePushNotification,
  signApnsProviderJwtEs256,
  signFcmServiceAccountAssertionRs256,
  truncatePushPayloadV2,
  unsealNotifyRouteCapability
} from "../src/node/notify-relay-node.ts"
import {
  MAX_SHARED_SESSION_BYTES,
  SHARED_SESSION_ENCRYPTION_ALGO,
  decodeBase64Url,
  decryptSharedSessionSnapshot,
  encodeBase64Url,
  encryptSharedSessionSnapshot,
  extractShareIdFromSelector,
  generateShareFragmentKey,
  parseShareTtlSeconds,
  prepareScrubbedSessionShareFromAtif
} from "../src/session-shares.ts"
import {
  captureProcessIdentity,
  doesProcessIdentityMatch,
  killVerifiedProcess,
  killVerifiedProcessGroup,
  parseLinuxProcStatIdentity,
  parsePosixPsIdentityLine,
  type ProcessIdentity
} from "../src/node/processIdentity.ts"
import { utf8ByteLength } from "../src/sha256.ts"

interface BuildAtifOptions {
  readonly userText?: string | undefined
  readonly reasoningText?: string | undefined
  readonly agentText?: string | undefined
  readonly toolArgs?: Record<string, unknown> | undefined
  readonly toolOutput?: string | undefined
}

const buildAtifTrajectoryJsonl = (opts: BuildAtifOptions = {}): string =>
  [
    JSON.stringify({
      type: "meta",
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" }
    }),
    JSON.stringify({
      type: "trajectory",
      session_id: "ses_accept_share_1",
      trajectory_id: "ses_accept_share_1",
      trajectory: {
        title: "Verify session share security",
        status: "completed",
        git_branch: "main",
        agent: { name: "psionic-code", version: "0.6.0" }
      }
    }),
    JSON.stringify({
      type: "step",
      trajectory_id: "ses_accept_share_1",
      step: {
        step_id: 1,
        source: "user",
        content: [{ type: "text", text: opts.userText ?? "Update timeout constant" }]
      }
    }),
    JSON.stringify({
      type: "step",
      trajectory_id: "ses_accept_share_1",
      step: {
        step_id: 2,
        source: "agent",
        model: { name: "pq4a" },
        content: [
          ...(opts.reasoningText
            ? [{ type: "reasoning", reasoning: { text: opts.reasoningText } }]
            : []),
          { type: "text", text: opts.agentText ?? "Updated src/retry.ts cleanly." }
        ],
        actions: [
          {
            action_id: "call_accept_1",
            name: "Edit",
            arguments: opts.toolArgs ?? {
              file_path: "src/retry.ts",
              old_string: "export const retries = 1\nexport const delayMs = 250",
              new_string: "export const retries = 3\nexport const delayMs = 500"
            },
            output: [{ type: "text", text: opts.toolOutput ?? "Applied edit to src/retry.ts" }]
          }
        ],
        metrics: { cost_usd: 0.0125 }
      }
    })
  ].join("\n") + "\n"

// Assemble synthetic test credential strings at runtime so zero literal tokens sit in source.
const SYNTHETIC_SECRET_CASES: ReadonlyArray<{
  readonly label: string
  readonly placement: "user" | "reasoning" | "tool_args" | "tool_output"
  readonly makeSecret: () => string
}> = [
  {
    label: "openagents_pat_in_user_prompt",
    placement: "user",
    makeSecret: () => `${["oa", "pat"].join("_")}_${"A1b2C3d4E5f6G7h8I9j0K1"}`
  },
  {
    label: "openagents_agent_key_in_reasoning",
    placement: "reasoning",
    makeSecret: () => `${["oa", "agent"].join("_")}_${"Z9y8X7w6V5u4T3s2R1q0"}`
  },
  {
    label: "cloud_iam_access_key_in_tool_args",
    placement: "tool_args",
    makeSecret: () => `${"AK"}${"IA"}${"IOSFODNN7EXAMPLE"}`
  },
  {
    label: "git_host_pat_in_tool_output",
    placement: "tool_output",
    makeSecret: () => `${"gh"}${"p_"}${"9a8B7c6D5e4F3g2H1i0J9k8L7m6N5o"}`
  },
  {
    label: "nostr_secret_key_in_user_prompt",
    placement: "user",
    makeSecret: () => `${"nsec"}${"1"}${"qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2tvdw0s3jn54"}`
  },
  {
    label: "extended_private_key_in_tool_output",
    placement: "tool_output",
    makeSecret: () =>
      `${"xp"}${"rv"}${"9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi"}`
  },
  {
    label: "authorization_bearer_header_in_reasoning",
    placement: "reasoning",
    makeSecret: () => `${"Bear"}${"er"} ${"tok_live_9876543210abcdefghijklmnop"}`
  },
  {
    label: "env_secret_assignment_in_tool_args",
    placement: "tool_args",
    makeSecret: () => `${"SERVICE_SECRET"}${"_KEY"}=${"ultraSecretValue987654"}`
  },
  {
    label: "pem_private_key_block_in_tool_output",
    placement: "tool_output",
    makeSecret: () =>
      [
        `-----BEGIN ${"EC PRIVATE"} KEY-----`,
        "MHcCAQEEII9f3K8v7xR2mN4pQ6sT8uV0wX2yZ4aB6cD8eF0gH2iJoAoGCCqGSM49",
        `-----END ${"EC PRIVATE"} KEY-----`
      ].join("\n")
  }
]

describe("Roadmap Black-Box Security & Crypto Acceptance (#15050, #15036)", () => {
  describe("#15050 prepareScrubbedSessionShareFromAtif fail-closed tripwires & redaction", () => {
    it.each(SYNTHETIC_SECRET_CASES)(
      "fails closed without allowRedacted and scrubs $label cleanly when allowRedacted=true",
      ({ placement, makeSecret }) => {
        const secret = makeSecret()
        // Raw secret portion that must never survive into scrubbed snapshot or canonical ATIF
        const probeToken = secret.includes("=") && !secret.includes("-----")
          ? secret.split("=")[1]!
          : secret.startsWith("Bearer ")
            ? secret.slice("Bearer ".length)
            : secret.split("\n")[0]!

        const rawAtifJsonl = buildAtifTrajectoryJsonl({
          userText: placement === "user" ? `Deploy with ${secret} now` : undefined,
          reasoningText: placement === "reasoning" ? `Inspecting ${secret} header` : undefined,
          toolArgs:
            placement === "tool_args"
              ? { command: `env ${secret} ./deploy.sh` }
              : undefined,
          toolOutput: placement === "tool_output" ? `Output leaked: ${secret}` : undefined
        })

        const blocked = prepareScrubbedSessionShareFromAtif({
          rawAtifJsonl,
          allowRedacted: false
        })
        expect(blocked.ok).toBe(false)
        if (!blocked.ok) {
          expect(blocked.code).toBe("secrets_detected")
          expect(blocked.redactionCount).toBeGreaterThanOrEqual(1)
        }

        const scrubbed = prepareScrubbedSessionShareFromAtif({
          rawAtifJsonl,
          allowRedacted: true
        })
        expect(scrubbed.ok).toBe(true)
        if (scrubbed.ok) {
          expect(scrubbed.redactionCount).toBeGreaterThanOrEqual(1)
          const serializedSnapshot = JSON.stringify(scrubbed.snapshot)
          expect(serializedSnapshot).not.toContain(probeToken)
          expect(scrubbed.snapshot.canonicalAtifJsonl).not.toContain(probeToken)
        }
      }
    )

    it("enforces preRedactionCount fail-closed gate, invalid ATIF rejection, and 8 MiB payload cap", () => {
      const cleanAtif = buildAtifTrajectoryJsonl()

      const preRedactedRefusal = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: cleanAtif,
        preRedactionCount: 2,
        allowRedacted: false
      })
      expect(preRedactedRefusal.ok).toBe(false)
      if (!preRedactedRefusal.ok) {
        expect(preRedactedRefusal.code).toBe("secrets_detected")
        expect(preRedactedRefusal.redactionCount).toBe(2)
      }

      const malformed = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: "{not-valid-jsonl\n"
      })
      expect(malformed.ok).toBe(false)
      if (!malformed.ok) {
        expect(malformed.code).toBe("invalid_atif")
      }

      const oversizedText = "x".repeat(MAX_SHARED_SESSION_BYTES + 4096)
      const oversized = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: buildAtifTrajectoryJsonl({ agentText: oversizedText })
      })
      expect(oversized.ok).toBe(false)
      if (!oversized.ok) {
        expect(oversized.code).toBe("payload_too_large")
      }
    })
  })

  describe("#15050 AES-256-GCM #<key> fragment E2EE round-trip & tamper rejection", () => {
    it("round-trips scrubbed snapshots with diff metadata and rejects every tamper vector", async () => {
      const prepared = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: buildAtifTrajectoryJsonl({
          reasoningText: "Updating retry backoff constants."
        })
      })
      expect(prepared.ok).toBe(true)
      if (!prepared.ok) return

      expect(SHARED_SESSION_ENCRYPTION_ALGO).toBe("AES-256-GCM")
      const encrypted = await encryptSharedSessionSnapshot(prepared.snapshot)
      expect(decodeBase64Url(encrypted.fragmentKey).byteLength).toBe(32)
      expect(decodeBase64Url(encrypted.ivBase64Url).byteLength).toBe(12)
      expect(encrypted.ciphertextBase64Url).not.toContain("Verify session share security")
      expect(encrypted.ciphertextBase64Url).not.toContain("src/retry.ts")

      const decrypted = await decryptSharedSessionSnapshot({
        ciphertextBase64Url: encrypted.ciphertextBase64Url,
        ivBase64Url: encrypted.ivBase64Url,
        fragmentKey: encrypted.fragmentKey
      })
      expect(decrypted).toEqual(prepared.snapshot)
      expect(decrypted.steps[1]?.reasoning).toBe("Updating retry backoff constants.")
      expect(decrypted.steps[1]?.costUsdMicros).toBe(12_500)
      expect(decrypted.steps[1]?.toolBlocks[0]?.diff).toMatchObject({
        filePath: "src/retry.ts",
        additions: 2,
        deletions: 2
      })

      const otherPrepared = prepareScrubbedSessionShareFromAtif({
        rawAtifJsonl: buildAtifTrajectoryJsonl({ userText: "Second distinct trace" })
      })
      expect(otherPrepared.ok).toBe(true)
      if (!otherPrepared.ok) return
      const otherEncrypted = await encryptSharedSessionSnapshot(otherPrepared.snapshot)

      const flipByteAt = (b64: string, indexFromStart: number): string => {
        const bytes = decodeBase64Url(b64)
        const idx = ((indexFromStart % bytes.length) + bytes.length) % bytes.length
        bytes[idx] = (bytes[idx]! ^ 0x80) & 0xff
        return encodeBase64Url(bytes)
      }

      const tamperCases: ReadonlyArray<{
        readonly name: string
        readonly ciphertextBase64Url: string
        readonly ivBase64Url: string
        readonly fragmentKey: string
      }> = [
        {
          name: "wrong 32-byte key",
          ciphertextBase64Url: encrypted.ciphertextBase64Url,
          ivBase64Url: encrypted.ivBase64Url,
          fragmentKey: generateShareFragmentKey().fragmentKey
        },
        {
          name: "bit-flipped ciphertext leading byte",
          ciphertextBase64Url: flipByteAt(encrypted.ciphertextBase64Url, 0),
          ivBase64Url: encrypted.ivBase64Url,
          fragmentKey: encrypted.fragmentKey
        },
        {
          name: "bit-flipped GCM auth tag trailing byte",
          ciphertextBase64Url: flipByteAt(encrypted.ciphertextBase64Url, -1),
          ivBase64Url: encrypted.ivBase64Url,
          fragmentKey: encrypted.fragmentKey
        },
        {
          name: "bit-flipped 12-byte IV",
          ciphertextBase64Url: encrypted.ciphertextBase64Url,
          ivBase64Url: flipByteAt(encrypted.ivBase64Url, 4),
          fragmentKey: encrypted.fragmentKey
        },
        {
          name: "swapped IV from another snapshot",
          ciphertextBase64Url: encrypted.ciphertextBase64Url,
          ivBase64Url: otherEncrypted.ivBase64Url,
          fragmentKey: encrypted.fragmentKey
        },
        {
          name: "invalid short fragment key (16 bytes)",
          ciphertextBase64Url: encrypted.ciphertextBase64Url,
          ivBase64Url: encrypted.ivBase64Url,
          fragmentKey: encodeBase64Url(new Uint8Array(16))
        },
        {
          name: "invalid short IV (8 bytes)",
          ciphertextBase64Url: encrypted.ciphertextBase64Url,
          ivBase64Url: encodeBase64Url(new Uint8Array(8)),
          fragmentKey: encrypted.fragmentKey
        },
        {
          name: "truncated ciphertext (< 17 bytes)",
          ciphertextBase64Url: encodeBase64Url(new Uint8Array(12)),
          ivBase64Url: encrypted.ivBase64Url,
          fragmentKey: encrypted.fragmentKey
        }
      ]

      for (const tc of tamperCases) {
        await expect(
          decryptSharedSessionSnapshot({
            ciphertextBase64Url: tc.ciphertextBase64Url,
            ivBase64Url: tc.ivBase64Url,
            fragmentKey: tc.fragmentKey
          }),
          `expected tamper rejection for: ${tc.name}`
        ).rejects.toThrow()
      }
    })

    it.each([
      {
        input: "shr_AbCdEfGhIjKlMnOp1234",
        expected: "shr_AbCdEfGhIjKlMnOp1234"
      },
      {
        input: "https://openagents.com/s/shr_AbCdEfGhIjKlMnOp1234#superSecretFragmentKey_012345",
        expected: "shr_AbCdEfGhIjKlMnOp1234"
      },
      {
        input: "https://staging.openagents.com/s/shr_AbCdEfGhIjKlMnOp1234/?ref=cli#fragKey",
        expected: "shr_AbCdEfGhIjKlMnOp1234"
      },
      {
        input: "https://openagents.com/s/shr_too_short#fragKey",
        expected: null
      },
      {
        input: "#onlyFragment",
        expected: null
      }
    ])("extractShareIdFromSelector($input) -> $expected", ({ input, expected }) => {
      const extracted = extractShareIdFromSelector(input)
      expect(extracted).toBe(expected)
      if (extracted !== null) {
        expect(extracted).not.toContain("#")
        expect(extracted).not.toContain("?")
      }
    })

    it.each([
      { raw: "60s", ok: true, seconds: 60 },
      { raw: "1m", ok: true, seconds: 60 },
      { raw: "24h", ok: true, seconds: 86_400 },
      { raw: "365d", ok: true, seconds: 365 * 86_400 },
      { raw: "59s", ok: false, seconds: 0 },
      { raw: "366d", ok: false, seconds: 0 },
      { raw: "0m", ok: false, seconds: 0 },
      { raw: "-5h", ok: false, seconds: 0 }
    ])("parseShareTtlSeconds($raw) boundary check -> ok=$ok", ({ raw, ok, seconds }) => {
      const res = parseShareTtlSeconds(raw)
      expect(res.ok).toBe(ok)
      if (res.ok) {
        expect(res.ttlSeconds).toBe(seconds)
      }
    })
  })

  describe("#15036 stateless zero-DB notify relay seal rotation, plaintext guard & 2,600 B truncation", () => {
    it("supports SEAL_KEY -> SEAL_KEY_PREVIOUS rotation, 410 expiry, and 400 plaintext key rejection", async () => {
      const oldSealKey = new Uint8Array(32).fill(0x11)
      const activeSealKey = new Uint8Array(32).fill(0x22)
      const wrongSealKey = new Uint8Array(32).fill(0x33)
      const nowMs = 1_760_000_000_000

      const sealedUnderOld = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "apns_device_token_hex_0123456789abcdef",
        apnsEnv: "production",
        sealKey: oldSealKey,
        nowMs,
        ttlMs: 60_000
      })

      // Unseals cleanly when oldSealKey is configured as sealKeyPrevious
      const rotatedOpen = unsealNotifyRouteCapability({
        tokenBlob: sealedUnderOld.tokenBlob,
        sealKey: activeSealKey,
        sealKeyPrevious: oldSealKey,
        nowMs: nowMs + 5_000
      })
      expect(rotatedOpen.ok).toBe(true)

      // Fails with invalid_seal against unrelated key
      const wrongOpen = unsealNotifyRouteCapability({
        tokenBlob: sealedUnderOld.tokenBlob,
        sealKey: wrongSealKey,
        nowMs: nowMs + 5_000
      })
      expect(wrongOpen).toEqual({ ok: false, reason: "invalid_seal" })

      // Fails with expired -> 410 Gone after TTL
      const deviceKeys = generateDevicePushKeyPair()
      const { envelope } = encryptPushPayloadV2({
        recipientPublicKeySpkiBase64Url: deviceKeys.publicKeySpkiBase64Url,
        payload: {
          v: 2,
          kind: "approval",
          hostId: "srv_1",
          hostName: "Workstation",
          sessionId: "ses_1",
          approvalId: "appr_1",
          toolName: "bash",
          commandPreview: "pnpm test",
          createdAtMs: nowMs
        }
      })

      const expiredRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${sealedUnderOld.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(envelope)
        }),
        {
          sealKey: activeSealKey,
          sealKeyPrevious: oldSealKey,
          now: () => nowMs + 60_001
        }
      )
      expect(expiredRes.status).toBe(410)

      // Rejects ANY unexpected plaintext field on `/v2/notify/<sealed>` with strict 400
      for (const leakedField of ["title", "body", "sessionId", "commandPreview", "deviceToken"]) {
        const leakRes = await handleStatelessNotifyRelayRequest(
          new Request(`http://127.0.0.1${sealedUnderOld.path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...envelope, [leakedField]: "plaintext-leak" })
          }),
          {
            sealKey: activeSealKey,
            sealKeyPrevious: oldSealKey,
            now: () => nowMs + 1_000
          }
        )
        expect(leakRes.status).toBe(400)
      }

      // Delivers valid encrypted envelope under SEAL_KEY_PREVIOUS and decrypts end-to-end
      const deliveries: Array<{ silent: boolean | undefined; hasAlert: boolean }> = []
      const okRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${sealedUnderOld.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(envelope)
        }),
        {
          sealKey: activeSealKey,
          sealKeyPrevious: oldSealKey,
          now: () => nowMs + 1_000,
          onDeliver: ({ envelope: env, apnsAlert }) => {
            deliveries.push({ silent: env.silent, hasAlert: apnsAlert !== null })
          }
        }
      )
      expect(okRes.status).toBe(202)
      expect(deliveries).toEqual([{ silent: undefined, hasAlert: true }])

      const openedPayload = decryptPushPayloadV2({
        recipientPrivateKeyPkcs8Base64Url: deviceKeys.privateKeyPkcs8Base64Url,
        envelope
      })
      expect(openedPayload.truncated).toBe(false)
      expect(openedPayload.approvalId).toBe("appr_1")
    })

    it("enforces <= 2,600 B truncation with truncated=true, 30s focus suppression, and 5s viewed clear tombstones", () => {
      const hugeCommand = `pnpm test --filter ${"pkg-segment-".repeat(260)}`
      const hugeDiff = `+${"added line content ".repeat(180)}\n-${"removed line ".repeat(180)}`
      const truncatedPayload = truncatePushPayloadV2({
        v: 2,
        kind: "approval",
        hostId: "srv_heavy",
        hostName: "Studio Workstation Hostname With Extra Characters",
        sessionId: "ses_heavy_1",
        approvalId: "appr_heavy_1",
        title: "Approve long command execution in workspace",
        summary: "Summary text ".repeat(60),
        toolName: "bash",
        commandPreview: hugeCommand,
        diffPreview: hugeDiff,
        createdAtMs: 1_760_000_000_000
      })

      expect(utf8ByteLength(JSON.stringify(truncatedPayload))).toBeLessThanOrEqual(
        MAX_PUSH_PLAIN_UTF8_BYTES
      )
      expect(truncatedPayload.truncated).toBe(true)

      // Focus suppression boundary (`<= 30,000 ms` suppressed, `> 30,000 ms` allowed)
      const baseNow = 1_000_000
      expect(
        shouldSendRemotePushNotification({
          lastDesktopInputAtMs: baseNow - DESKTOP_FOCUS_SUPPRESS_MS,
          nowMs: baseNow
        })
      ).toBe(false)
      expect(
        shouldSendRemotePushNotification({
          lastDesktopInputAtMs: baseNow - DESKTOP_FOCUS_SUPPRESS_MS - 1,
          nowMs: baseNow
        })
      ).toBe(true)

      // Viewed-after clear tombstone boundary (`>= 5,000 ms` after turnIdleAtMs)
      expect(
        shouldEmitViewedClearTombstone({
          turnIdleAtMs: 50_000,
          viewedStartedAtMs: 51_000,
          nowMs: 51_000 + VIEWED_AFTER_CLEAR_GRACE_MS - 1
        })
      ).toBe(false)
      expect(
        shouldEmitViewedClearTombstone({
          turnIdleAtMs: 50_000,
          viewedStartedAtMs: 51_000,
          nowMs: 51_000 + VIEWED_AFTER_CLEAR_GRACE_MS
        })
      ).toBe(true)
    })

    it("enforces createStatelessNotifyRelayFromEnv fail-closed 503 upstream check, RFC 7519 ES256/RS256 signing, and FCM v1 410 propagation", async () => {
      // Missing SEAL_KEY fails closed immediately
      expect(() => createStatelessNotifyRelayFromEnv({})).toThrow(/SEAL_KEY/)

      const sealKeyHex = "44".repeat(32)
      const unconfiguredRelay = createStatelessNotifyRelayFromEnv({ SEAL_KEY: sealKeyHex })
      try {
        const healthRes = await unconfiguredRelay.handle(new Request("http://127.0.0.1/healthz"))
        expect(healthRes.status).toBe(200)
        expect(await healthRes.json()).toMatchObject({
          ok: true,
          service: "oa-notify-relay",
          storage: "none",
          apnsConfigured: false,
          fcmConfigured: false
        })

        // Unexpected field on `/v2/seal` rejected with 400
        const badSealRes = await unconfiguredRelay.handle(
          new Request("http://127.0.0.1/v2/seal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              platform: "apns",
              deviceToken: "0123456789abcdef0123456789abcdef",
              leakedAccountId: "acct_123"
            })
          })
        )
        expect(badSealRes.status).toBe(400)

        const sealRes = await unconfiguredRelay.handle(
          new Request("http://127.0.0.1/v2/seal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              platform: "apns",
              deviceToken: "0123456789abcdef0123456789abcdef",
              apnsEnv: "sandbox"
            })
          })
        )
        expect(sealRes.status).toBe(200)
        const { notifyPath } = (await sealRes.json()) as { notifyPath: string }

        const deviceKeys = generateDevicePushKeyPair()
        const { envelope } = encryptPushPayloadV2({
          recipientPublicKeySpkiBase64Url: deviceKeys.publicKeySpkiBase64Url,
          payload: {
            v: 2,
            kind: "ready",
            hostId: "srv_prod_check",
            hostName: "Host",
            sessionId: "ses_1",
            createdAtMs: 1_760_000_000_000
          }
        })

        // Without APNs/FCM upstream credentials, production relay fails closed with 503 (never faking 202)
        const unconfiguredDeliver = await unconfiguredRelay.handle(
          new Request(`http://127.0.0.1${notifyPath}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(envelope)
          })
        )
        expect(unconfiguredDeliver.status).toBe(503)
        expect(await unconfiguredDeliver.json()).toMatchObject({
          ok: false,
          delivered: false,
          error: "upstream_push_unconfigured",
          platform: "apns"
        })
      } finally {
        await unconfiguredRelay.close()
      }

      // Verify RFC 7519 ES256 APNs JWT signature & claims
      const ecKeyPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      const apnsPrivPem = ecKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
      const apnsJwt = await signApnsProviderJwtEs256({
        keyId: "KID1234567",
        teamId: "TEAM123456",
        privateKeyPem: apnsPrivPem,
        issuedAtSec: 1_760_000_123
      })
      const [apnsH, apnsP, apnsS] = apnsJwt.split(".") as [string, string, string]
      expect(JSON.parse(Buffer.from(apnsH, "base64url").toString("utf8"))).toEqual({
        alg: "ES256",
        kid: "KID1234567"
      })
      expect(JSON.parse(Buffer.from(apnsP, "base64url").toString("utf8"))).toEqual({
        iss: "TEAM123456",
        iat: 1_760_000_123
      })
      expect(
        crypto.verify(
          "sha256",
          Buffer.from(`${apnsH}.${apnsP}`, "utf8"),
          { key: ecKeyPair.publicKey, dsaEncoding: "ieee-p1363" },
          Buffer.from(apnsS, "base64url")
        )
      ).toBe(true)

      // Verify RS256 FCM assertion + FCM HTTP v1 dispatcher (202 delivery & 410 UNREGISTERED mapping)
      const rsaKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
      const fcmPrivPem = rsaKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
      const fcmAssertion = await signFcmServiceAccountAssertionRs256({
        clientEmail: "relay@test-project.iam.gserviceaccount.com",
        privateKeyPem: fcmPrivPem,
        tokenUri: "https://oauth2.local/token",
        issuedAtSec: 1_760_000_200
      })
      const [fcmH, fcmP, fcmS] = fcmAssertion.split(".") as [string, string, string]
      expect(
        crypto.verify(
          "RSA-SHA256",
          Buffer.from(`${fcmH}.${fcmP}`, "utf8"),
          rsaKeyPair.publicKey,
          Buffer.from(fcmS, "base64url")
        )
      ).toBe(true)

      let nextFcmStatus = 200
      const sentFcmBodies: Array<Record<string, unknown>> = []
      const fcmDispatcher = createFcmHttpV1Dispatcher({
        projectId: "oa-notify-test",
        clientEmail: "relay@test-project.iam.gserviceaccount.com",
        privateKeyPem: fcmPrivPem,
        tokenUri: "https://oauth2.local/token",
        apiOrigin: "https://fcm.local",
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url === "https://oauth2.local/token") {
            return Response.json({ access_token: "ya29.mock_fcm_token", expires_in: 3600 })
          }
          sentFcmBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
          if (nextFcmStatus === 404) {
            return Response.json(
              { error: { status: "UNREGISTERED", message: "Requested entity was not found." } },
              { status: 404 }
            )
          }
          return Response.json({ name: "projects/oa-notify-test/messages/msg_1" }, { status: 200 })
        }
      })

      const fcmSealKey = new Uint8Array(32).fill(0x55)
      const fcmSealed = sealNotifyRouteCapability({
        platform: "fcm",
        deviceToken: "fcm_registration_token_abcdef123456",
        sealKey: fcmSealKey,
        nowMs: 1_760_000_000_000
      })
      const devKeys = generateDevicePushKeyPair()
      const clearEnv = encryptPushPayloadV2({
        recipientPublicKeySpkiBase64Url: devKeys.publicKeySpkiBase64Url,
        payload: {
          v: 2,
          kind: "clear",
          hostId: "srv_1",
          hostName: "Host",
          sessionId: "ses_1",
          collapseId: "ses_1:appr_9",
          createdAtMs: 1_760_000_000_000
        },
        collapseId: "ses_1:appr_9",
        priority: "normal",
        envelopeKind: "clear"
      })

      const fcmOkRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${fcmSealed.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(clearEnv.envelope)
        }),
        { sealKey: fcmSealKey, fcmDispatcher, now: () => 1_760_000_001_000 }
      )
      expect(fcmOkRes.status).toBe(202)
      const firstFcmMsg = (sentFcmBodies[0]?.["message"] ?? {}) as {
        android?: { priority?: string; collapseKey?: string }
        data?: Record<string, string>
      }
      expect(firstFcmMsg.android).toEqual({
        priority: "normal",
        collapseKey: "ses_1:appr_9"
      })
      expect(firstFcmMsg.data?.["silent"]).toBe("true")

      nextFcmStatus = 404
      const fcmGoneRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${fcmSealed.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(clearEnv.envelope)
        }),
        { sealKey: fcmSealKey, fcmDispatcher, now: () => 1_760_000_002_000 }
      )
      expect(fcmGoneRes.status).toBe(410)
    })
  })

  describe("#15044 (pid, pgid, startTimeToken) process-identity verification & PID-reuse guards", () => {
    it("parses Linux/POSIX start-time identities, blocks signaling on PID/PGID reuse, and protects self/init PIDs", () => {
      // Linux `/proc/<pid>/stat` with spaces and `)` inside `(comm)`
      const statLine =
        "4242 (worker ( helper )) S 1000 4242 4242 0 -1 4194304 120 0 0 0 10 5 0 0 20 0 1 0 987654321 1048576 256"
      const parsedLinux = parseLinuxProcStatIdentity(statLine, 4242, 1_760_000_000_000)
      expect(parsedLinux).toEqual({
        pid: 4242,
        pgid: 4242,
        startTimeToken: "linux-ticks:987654321",
        startTimeTicks: "987654321",
        capturedAtMs: 1_760_000_000_000
      })

      // Zombie `Z` processes return undefined on both Linux and POSIX `ps`
      const zombieLinux =
        "4242 (worker) Z 1000 4242 4242 0 -1 4194304 0 0 0 0 0 0 0 0 20 0 1 0 987654321 0 0"
      expect(parseLinuxProcStatIdentity(zombieLinux, 4242, 1_760_000_000_000)).toBeUndefined()
      expect(
        parsePosixPsIdentityLine("4242 4242 Z+ Mon Dec 22 10:00:00 2026", 4242, 1_760_000_000_000)
      ).toBeUndefined()

      // High-resolution Darwin sub-second start-time mismatch within the same epoch second -> false!
      const recordedDarwin: ProcessIdentity = {
        pid: 5150,
        pgid: 5150,
        startTimeToken: "darwin-tv:1760000100:120000",
        startTimeSec: 1_760_000_100,
        capturedAtMs: 1_760_000_100_120
      }
      const reusedSameSecDarwin: ProcessIdentity = {
        pid: 5150,
        pgid: 5150,
        startTimeToken: "darwin-tv:1760000100:890000",
        startTimeSec: 1_760_000_100,
        capturedAtMs: 1_760_000_100_890
      }
      expect(doesProcessIdentityMatch(recordedDarwin, reusedSameSecDarwin)).toBe(false)

      const deliveredSignals: Array<{ targetPid: number; signal: NodeJS.Signals | number }> = []
      let simulatedLive: ProcessIdentity | undefined = recordedDarwin

      // 1. Matching `(pid, startTimeToken)` -> delivers signal cleanly
      const okProc = killVerifiedProcess(recordedDarwin, "SIGTERM", {
        selfPid: 9999,
        selfPpid: 9998,
        probeIdentity: () => simulatedLive,
        kill: (targetPid, signal) => {
          deliveredSignals.push({ targetPid, signal })
        }
      })
      expect(okProc.sent).toBe(true)
      expect(okProc.reason).toBe("verified")
      expect(deliveredSignals).toEqual([{ targetPid: 5150, signal: "SIGTERM" }])

      // 2. Reused PID (`startTimeToken` changed) -> blocks BOTH process and `-pgid` group SIGKILL!
      deliveredSignals.length = 0
      simulatedLive = reusedSameSecDarwin
      const reusedProc = killVerifiedProcess(recordedDarwin, "SIGKILL", {
        selfPid: 9999,
        selfPpid: 9998,
        probeIdentity: () => simulatedLive,
        kill: (targetPid, signal) => {
          deliveredSignals.push({ targetPid, signal })
        }
      })
      expect(reusedProc.sent).toBe(false)
      expect(reusedProc.reason).toBe("pid_reused")

      const reusedGroup = killVerifiedProcessGroup(recordedDarwin, "SIGKILL", {
        platform: "darwin",
        selfPid: 9999,
        selfPpid: 9998,
        probeIdentity: () => simulatedLive,
        kill: (targetPid, signal) => {
          deliveredSignals.push({ targetPid, signal })
        }
      })
      expect(reusedGroup.sent).toBe(false)
      expect(reusedGroup.reason).toBe("pid_reused")
      expect(deliveredSignals).toHaveLength(0)

      // 3. Leader exited, PGID reused by newer processes (`memberStartSec > maxMemberStartSec`) -> blocked!
      simulatedLive = undefined
      const reusedOrphanGroup = killVerifiedProcessGroup(recordedDarwin, "SIGKILL", {
        platform: "darwin",
        selfPid: 9999,
        selfPpid: 9998,
        maxMemberStartSec: 1_760_000_105,
        probeIdentity: () => undefined,
        listGroupMemberStartSecs: () => [1_760_000_250],
        kill: (targetPid, signal) => {
          if (signal !== 0) {
            deliveredSignals.push({ targetPid, signal })
          }
        }
      })
      expect(reusedOrphanGroup.sent).toBe(false)
      expect(reusedOrphanGroup.reason).toBe("pid_reused")
      expect(deliveredSignals).toHaveLength(0)

      // 4. Protects init (`1`), `selfPid`, and `selfPpid`
      for (const protectedPid of [1, 9999, 9998]) {
        const res = killVerifiedProcess(
          { ...recordedDarwin, pid: protectedPid, pgid: protectedPid },
          "SIGKILL",
          {
            selfPid: 9999,
            selfPpid: 9998,
            probeIdentity: () => ({ ...recordedDarwin, pid: protectedPid, pgid: protectedPid }),
            kill: (targetPid, signal) => {
              deliveredSignals.push({ targetPid, signal })
            }
          }
        )
        expect(res.sent).toBe(false)
        expect(res.reason).toBe("invalid_pid")
      }
      expect(deliveredSignals).toHaveLength(0)

      // 5. Real host kernel probe on current test runner process
      const selfIdentity = captureProcessIdentity(process.pid)
      expect(selfIdentity?.pid).toBe(process.pid)
      expect(selfIdentity?.startTimeToken.length).toBeGreaterThan(4)
    })
  })

  describe("#15046 OA3E v3 envelopes, Passkey PRF key-ring & (originHostId, originSessionId) deduplication", () => {
    it("wraps/unwraps mirror keys via Passkey PRF HKDF, round-trips OA3E v3 JSON, and rejects AAD/header/tag tampering", async () => {
      // Short PRF assertion (< 16 bytes) fails closed
      await expect(
        deriveKekFromPasskeyPrf(new Uint8Array(8), new Uint8Array(16))
      ).rejects.toThrow()

      const prfOutput = crypto.randomBytes(32)
      const salt = crypto.randomBytes(16)
      const kek32 = await deriveKekFromPasskeyPrf(prfOutput, salt)
      expect(kek32.byteLength).toBe(32)

      const mirrorKey32 = crypto.randomBytes(32)
      const wrapped = await wrapMirrorKeyWithKek({
        mirrorKey32,
        kek32,
        accountId: "acct_mode2_owner"
      })
      const unwrapped = await unwrapMirrorKeyWithKek({
        wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
        ivBase64Url: wrapped.ivBase64Url,
        kek32,
        accountId: "acct_mode2_owner"
      })
      expect(Buffer.from(unwrapped)).toEqual(Buffer.from(mirrorKey32))

      // Wrong accountId AAD or wrong KEK fails closed
      await expect(
        unwrapMirrorKeyWithKek({
          wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
          ivBase64Url: wrapped.ivBase64Url,
          kek32,
          accountId: "acct_wrong_tenant"
        })
      ).rejects.toThrow()
      await expect(
        unwrapMirrorKeyWithKek({
          wrappedKeyBase64Url: wrapped.wrappedKeyBase64Url,
          ivBase64Url: wrapped.ivBase64Url,
          kek32: crypto.randomBytes(32),
          accountId: "acct_mode2_owner"
        })
      ).rejects.toThrow()

      const canonicalId = makeCanonicalOriginKey("srv_workstation_1", "ses_alpha_9")
      const sealed = await sealOa3eV3Json({
        sessionId: canonicalId,
        sessionKey32: unwrapped,
        keyEpoch: 3,
        seq: 17,
        value: {
          title: "Hybrid E2EE Thread",
          items: [{ id: "u_1", kind: "user", text: "Check build health", createdAt: "2026-12-23T06:00:00Z" }]
        }
      })
      expect(sealed.wireBase64Url).not.toContain("Hybrid E2EE Thread")

      const rawWire = decodeMirrorBase64Url(sealed.wireBase64Url)
      expect(Buffer.from(rawWire.subarray(0, 4)).toString("ascii")).toBe("OA3E")
      expect(rawWire[4]).toBe(3)

      const opened = await openOa3eV3Json<{ title: string; items: Array<{ text: string }> }>({
        wireBase64Url: sealed.wireBase64Url,
        sessionId: canonicalId,
        sessionKey32: unwrapped
      })
      expect(opened.title).toBe("Hybrid E2EE Thread")
      expect(opened.items[0]?.text).toBe("Check build health")

      // Rejects wrong sessionId AAD, header seq mutation (AAD-bound), and authTag bit-flip
      await expect(
        openOa3eV3Json({
          wireBase64Url: sealed.wireBase64Url,
          sessionId: makeCanonicalOriginKey("srv_workstation_1", "ses_other"),
          sessionKey32: unwrapped
        })
      ).rejects.toThrow()

      const mutatedHeader = new Uint8Array(rawWire)
      mutatedHeader[15] = (mutatedHeader[15]! ^ 0x01) & 0xff // flip seq LSB in 16-byte header
      await expect(
        openOa3eV3Json({
          wireBase64Url: encodeMirrorBase64Url(mutatedHeader),
          sessionId: canonicalId,
          sessionKey32: unwrapped
        })
      ).rejects.toThrow()

      const mutatedTag = new Uint8Array(rawWire)
      mutatedTag[30] = (mutatedTag[30]! ^ 0x80) & 0xff // flip byte inside 16-byte GCM tag
      await expect(
        openOa3eV3Json({
          wireBase64Url: encodeMirrorBase64Url(mutatedTag),
          sessionId: canonicalId,
          sessionKey32: unwrapped
        })
      ).rejects.toThrow()
    })

    it("deduplicates (originHostId, originSessionId) across online vs lid-closed offline hosts and formats USD credits", () => {
      const liveRow: LivePairedSessionInput = {
        hostId: "srv_laptop_1",
        hostName: "Studio Laptop",
        sessionId: "ses_shared_100",
        title: "Live Refactor",
        status: "running",
        model: "pq4a",
        cwd: "~/work/app",
        updatedAt: "2026-12-23T07:00:00Z",
        turns: 4,
        latestSeq: 22,
        pendingApprovalCount: 1
      }

      const mirrorRow: DecryptedMirroredSessionView = {
        originHostId: "srv_laptop_1",
        originSessionId: "ses_shared_100",
        hostName: "Studio Laptop",
        platform: "darwin",
        harness: "psionic-code",
        title: "Live Refactor",
        cwd: "~/work/app",
        gitBranch: "main",
        model: "pq4a",
        status: "running",
        turns: 4,
        latestSeq: 21,
        updatedAt: "2026-12-23T06:59:55Z",
        updatedAtMs: Date.parse("2026-12-23T06:59:55Z"),
        items: []
      }

      // 1. Paired laptop ONLINE (`connected`) -> direct ServerLink row wins, 0 duplicate mirror row!
      const onlineMerged = mergeHybridWorkspaceInbox({
        pairedHosts: [
          {
            hostId: "srv_laptop_1",
            displayName: "Studio Laptop",
            reachability: "connected",
            activeRouteKind: "lan"
          }
        ],
        liveSessions: [liveRow],
        mirroredSessions: [mirrorRow],
        cloudSandboxSessions: [
          {
            conversationId: "conv_cloud_sbx_1",
            title: "Cloud Continuation",
            status: "idle",
            model: "pq4a",
            cwd: "/workspace",
            updatedAt: "2026-12-23T07:01:00Z",
            turns: 2,
            originHostId: "srv_laptop_1",
            originSessionId: "ses_older_99"
          }
        ]
      })
      expect(onlineMerged).toHaveLength(2)
      const onlineLaptopRow = onlineMerged.find((r) => r.originSessionId === "ses_shared_100")!
      expect(onlineLaptopRow.sourceKind).toBe("paired_host")
      expect(onlineLaptopRow.controlMode).toBe("native_live")
      expect(onlineLaptopRow.routeTarget).toBe("server_link_direct")
      expect(onlineLaptopRow.canContinueInCloud).toBe(false)

      // 2. Paired laptop OFFLINE (`offline` / lid closed) -> decrypted Cloud Mirror takes over cleanly!
      const offlineMerged = mergeHybridWorkspaceInbox({
        pairedHosts: [
          {
            hostId: "srv_laptop_1",
            displayName: "Studio Laptop",
            reachability: "offline"
          }
        ],
        liveSessions: [liveRow],
        mirroredSessions: [mirrorRow]
      })
      expect(offlineMerged).toHaveLength(1)
      expect(offlineMerged[0]).toMatchObject({
        sourceKind: "cloud_mirror",
        controlMode: "cached_offline",
        routeTarget: "continue_in_cloud_required",
        canContinueInCloud: true,
        status: "idle"
      })

      expect(formatUsdCreditsFromMicros(12_500_000)).toBe("$12.50")
      expect(formatUsdCreditsFromMicros(-500)).toBe("$0.00")
    })
  })
})
