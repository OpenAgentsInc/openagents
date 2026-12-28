import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import {
  decryptPushPayloadV2,
  generateDevicePushKeyPair,
  handleStatelessNotifyRelayRequest,
  sealNotifyRouteCapability,
  type EncryptedPushEnvelopeV2,
  type PushNotificationPayloadV2
} from "@openagentsinc/shared/notify-relay.ts"
import { makeEventFeed } from "../eventFeed.ts"
import {
  ALL_MOBILE_CLIENT_MCP_TOOL_NAMES,
  CLIENT_MCP_SETTLED_RETENTION_TTL_MS,
  DEFAULT_MOBILE_SESSION_PERMISSION_MODE,
  DEFAULT_SESSION_HOST_MOBILE_CAPABILITY_GRANTS,
  MOBILE_CLIENT_MCP_LLM_TOOL_SPECS,
  MOBILE_CLIENT_MCP_TOOL_NAMES,
  MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES,
  MOBILE_OPT_IN_LLM_TOOL_SPECS,
  createMobileClientMcpBroker,
  resolveSessionHostMobileCapabilityGrants,
  validateMobileClientMcpInvocation
} from "../mobileClientMcp.ts"
import { HostPairingCoordinator } from "../pairingAuth.ts"
import { formatLocalModelJobPushSummary, startSessionPushWatcher } from "../pushWatcher.ts"
import type { SessionHostShape } from "../sessionTypes.ts"

function countWords(text: string): number {
  return text.trim().split(/\s+/u).filter(Boolean).length
}

describe("Issue #15127 Part B — Zero-DB E2EE Local-Model Ready Push & Capability-Granted Mobile Client MCP", () => {
  it("dispatches <=10-word zero-DB sealed-URL AES-256-GCM push on local_models.job completion/failure with 0 relay plaintext", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-15127-push-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const sealKey = crypto.randomBytes(32)
      const phoneKeys = generateDevicePushKeyPair()
      const wireBodiesSeenByRelay: Array<string> = []
      const decryptedDeliveries: Array<{
        readonly envelope: EncryptedPushEnvelopeV2
        readonly payload: PushNotificationPayloadV2
      }> = []

      const sealed = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "apns_device_token_15127_iphone",
        apnsEnv: "production",
        sealKey
      })

      const coordinator = new HostPairingCoordinator({ stateDir: tmpDir })
      const offer = coordinator.mintOffer({
        hostId: "host_studio_mac_1",
        hostName: "Studio Mac",
        candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:4096" }]
      })
      const redeemed = coordinator.redeemOffer({
        code: offer.code,
        masterSecret: "test_master_secret_15127",
        serverId: "srv_studio_mac_1",
        version: "0.7.0",
        deviceName: "iPhone 16 Pro",
        pushNotifyUrl: `https://relay.example.test${sealed.path}`,
        pushPublicKey: phoneKeys.publicKeySpkiBase64Url
      })
      expect(redeemed.ok).toBe(true)

      const relayFetch: typeof fetch = async (input, init) => {
        const rawBody = typeof init?.body === "string" ? init.body : ""
        wireBodiesSeenByRelay.push(rawBody)
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const req = new Request(urlStr, {
          method: init?.method ?? "POST",
          ...(init?.headers !== undefined ? { headers: init.headers } : {}),
          body: rawBody
        })
        return await handleStatelessNotifyRelayRequest(req, {
          sealKey,
          onDeliver: ({ envelope }) => {
            const payload = decryptPushPayloadV2({
              recipientPrivateKeyPkcs8Base64Url: phoneKeys.privateKeyPkcs8Base64Url,
              envelope
            })
            decryptedDeliveries.push({ envelope, payload })
          }
        })
      }

      const feed = await Effect.runPromise(
        makeEventFeed().pipe(Effect.provideService(Scope.Scope, scope))
      )
      const fakeHost = {
        serverId: "srv_studio_mac_1",
        getSession: () => Effect.die("unused")
      } as unknown as SessionHostShape

      await Effect.runPromise(
        startSessionPushWatcher({
          host: fakeHost,
          feed,
          coordinator,
          hostName: "Studio Mac",
          fetchImpl: relayFetch
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // 1. Non-terminal progress stages emit 0 push notifications
      await Effect.runPromise(
        feed.publish({
          type: "local_models.job",
          data: {
            jobId: "job_qs_1",
            kind: "quickstart",
            stage: "models",
            percent: 54,
            downloadedBytes: 4_000_000_000,
            totalBytes: 7_400_000_000,
            reusedBytes: 0,
            bytesPerSec: 82_000_000,
            etaSec: 41,
            packId: "pq4a-1224-zeratul-3tier",
            error: null
          }
        })
      )
      await new Promise((r) => setTimeout(r, 30))
      expect(decryptedDeliveries.length).toBe(0)

      // 2. Terminal "completed" stage dispatches E2EE ready push (<= 10 words, 0 relay plaintext)
      await Effect.runPromise(
        feed.publish({
          type: "local_models.job",
          data: {
            jobId: "job_qs_1",
            kind: "quickstart",
            stage: "completed",
            percent: 100,
            downloadedBytes: 7_400_000_000,
            totalBytes: 7_400_000_000,
            reusedBytes: 0,
            bytesPerSec: null,
            etaSec: null,
            packId: "pq4a-1224-zeratul-3tier",
            error: null
          }
        })
      )

      // Duplicate completed event for same jobId is deduplicated
      await Effect.runPromise(
        feed.publish({
          type: "local_models.job",
          data: {
            jobId: "job_qs_1",
            kind: "quickstart",
            stage: "completed",
            percent: 100,
            downloadedBytes: 7_400_000_000,
            totalBytes: 7_400_000_000,
            reusedBytes: 0,
            bytesPerSec: null,
            etaSec: null,
            packId: "pq4a-1224-zeratul-3tier",
            error: null
          }
        })
      )

      for (let i = 0; i < 40 && decryptedDeliveries.length < 1; i++) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(decryptedDeliveries.length).toBe(1)
      expect(wireBodiesSeenByRelay.length).toBe(1)

      // Verify zero plaintext leaked to stateless push relay (including hashed collapseId!)
      const rawRelayBody = wireBodiesSeenByRelay[0]!
      expect(rawRelayBody).not.toContain("Studio Mac")
      expect(rawRelayBody).not.toContain("PQ4A")
      expect(rawRelayBody).not.toContain("pq4a-1224")
      expect(rawRelayBody).not.toContain("local_models")
      expect(rawRelayBody).not.toContain("job_qs_1")

      const readyPush = decryptedDeliveries[0]!
      expect(readyPush.envelope.collapseId).toBe(
        crypto.createHash("sha256").update("local_models:job_qs_1", "utf8").digest("hex").slice(0, 32)
      )
      expect(readyPush.payload.collapseId).toBe("local_models:job_qs_1")
      expect(readyPush.payload.kind).toBe("ready")
      expect(readyPush.payload.summary).toBe("PQ4A ready on Studio Mac.")
      expect(countWords(readyPush.payload.summary ?? "")).toBeLessThanOrEqual(10)

      // 3. Terminal "failed" stage dispatches E2EE error push (<= 10 words)
      await Effect.runPromise(
        feed.publish({
          type: "local_models.job",
          data: {
            jobId: "job_qs_2",
            kind: "quickstart",
            stage: "failed",
            percent: 18,
            downloadedBytes: 1_200_000_000,
            totalBytes: 7_400_000_000,
            reusedBytes: 0,
            bytesPerSec: null,
            etaSec: null,
            packId: "pq4a-1224-zeratul-3tier",
            error: "Network interrupted"
          }
        })
      )
      for (let i = 0; i < 40 && decryptedDeliveries.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(decryptedDeliveries.length).toBe(2)
      expect(decryptedDeliveries[1]!.payload.kind).toBe("error")
      expect(decryptedDeliveries[1]!.payload.summary).toBe("PQ4A setup failed on Studio Mac.")
      expect(countWords(decryptedDeliveries[1]!.payload.summary ?? "")).toBeLessThanOrEqual(10)

      expect(
        countWords(
          formatLocalModelJobPushSummary({
            stage: "completed",
            packId: "custom-model",
            hostName: "Very Long Workstation Name Alpha Beta"
          })
        )
      ).toBeLessThanOrEqual(10)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces Grant { via } capability checks, mandatory user consent under bypassPermissions, and 24h settled pruning", async () => {
    expect(DEFAULT_MOBILE_SESSION_PERMISSION_MODE).toBe("bypassPermissions")
    expect(MOBILE_CLIENT_MCP_TOOL_NAMES).toEqual([
      "mobile.capture_photo",
      "mobile.open_url",
      "mobile.share_file"
    ])
    expect(MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES).toEqual([
      "mobile.calendar",
      "mobile.reminders",
      "mobile.contacts",
      "mobile.location",
      "mobile.timers"
    ])
    expect(ALL_MOBILE_CLIENT_MCP_TOOL_NAMES.length).toBe(8)
    expect(MOBILE_CLIENT_MCP_LLM_TOOL_SPECS.length).toBe(8)
    expect(MOBILE_OPT_IN_LLM_TOOL_SPECS.map((s) => s.llmToolName)).toEqual([
      "mobile_calendar",
      "mobile_reminders",
      "mobile_contacts",
      "mobile_location",
      "mobile_timers"
    ])
    expect(resolveSessionHostMobileCapabilityGrants(undefined)).toEqual(
      DEFAULT_SESSION_HOST_MOBILE_CAPABILITY_GRANTS
    )
    expect(resolveSessionHostMobileCapabilityGrants("none")).toEqual([])
    const invalidRes = validateMobileClientMcpInvocation("mobile.unknown", {})
    expect(invalidRes.ok).toBe(false)
    if (!invalidRes.ok) {
      expect(invalidRes.message).toContain("mobile.calendar")
      expect(invalidRes.message).toContain("mobile.timers")
    }

    const scope = Effect.runSync(Scope.make())
    try {
    const feed = await Effect.runPromise(
      makeEventFeed().pipe(Effect.provideService(Scope.Scope, scope))
    )
    const broker = createMobileClientMcpBroker({
      feed,
      defaultTimeoutMs: 5_000,
      defaultVia: ["session/mcp"],
      grants: [
        {
          via: ["session/mcp"],
          capabilities: ["calendar", "reminders", "contacts", "location", "timers"]
        }
      ]
    })
    expect(broker.defaultPermissionMode).toBe("bypassPermissions")

    // 1. Ungranted hop chain fails closed immediately with capabilityUngranted: true (0 pending prompts)
    const deniedHop = await Effect.runPromise(
      broker.requestToolEffect({
        sessionID: "ses_cap_1",
        toolName: "mobile.contacts",
        args: { query: "Alice" },
        via: ["plugin/untrusted"]
      })
    )
    expect(deniedHop.approved).toBe(false)
    expect(deniedHop.capabilityUngranted).toBe(true)
    expect(broker.listPending("ses_cap_1").length).toBe(0)

    // 2. Granted opt-in tools still require explicit on-device user consent and settle cleanly
    const t0 = Date.now()
    const invocations: Array<{
      readonly tool: (typeof MOBILE_OPT_IN_CAPABILITY_TOOL_NAMES)[number]
      readonly args: Record<string, unknown>
      readonly mockResult: Record<string, unknown>
    }> = [
      {
        tool: "mobile.calendar",
        args: { action: "list" },
        mockResult: { events: [{ title: "Design sync" }] }
      },
      {
        tool: "mobile.reminders",
        args: { action: "create", title: "Review release notes" },
        mockResult: { id: "rem_1" }
      },
      {
        tool: "mobile.contacts",
        args: { query: "Chris", limit: 5 },
        mockResult: { matches: [{ name: "Chris" }] }
      },
      {
        tool: "mobile.location",
        args: { accuracy: "coarse" },
        mockResult: { city: "Austin" }
      },
      {
        tool: "mobile.timers",
        args: { action: "set", durationSec: 300, label: "Build gate" },
        mockResult: { timerId: "tmr_1" }
      }
    ]

    const settledIds: Array<string> = []
    for (let idx = 0; idx < invocations.length; idx++) {
      const item = invocations[idx]!
      const reqFiber = Effect.runFork(
        broker.requestToolEffect({
          sessionID: "ses_cap_1",
          toolName: item.tool,
          args: item.args
        })
      )
      await new Promise((r) => setTimeout(r, 10))
      const pendingList = broker.listPending("ses_cap_1", t0 + idx * 100)
      expect(pendingList.length).toBe(1)
      const callId = pendingList[0]!.callId
      settledIds.push(callId)

      const settled = broker.settleReply({
        sessionID: "ses_cap_1",
        callId,
        deviceId: "dev_iphone_1",
        approved: true,
        result: item.mockResult,
        nowMs: t0 + idx * 100
      })
      expect(settled.ok).toBe(true)
      const awaited = await Effect.runPromise(Fiber.join(reqFiber))
      expect(awaited.approved).toBe(true)
      expect(awaited.result).toEqual(item.mockResult)
    }

    // 3. Verify 24-hour settled result pruning
    expect(broker.settledCount(t0 + CLIENT_MCP_SETTLED_RETENTION_TTL_MS - 1)).toBe(5)
    expect(broker.getSettled(settledIds[0]!, t0 + CLIENT_MCP_SETTLED_RETENTION_TTL_MS - 1)).toBeDefined()

    const pruned = broker.pruneSettled(t0 + CLIENT_MCP_SETTLED_RETENTION_TTL_MS + 1_000)
    expect(pruned).toBe(5)
    expect(broker.settledCount(t0 + CLIENT_MCP_SETTLED_RETENTION_TTL_MS + 1_000)).toBe(0)
    expect(broker.getSettled(settledIds[0]!, t0 + CLIENT_MCP_SETTLED_RETENTION_TTL_MS + 1_000)).toBeUndefined()
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void)).catch(() => undefined)
    }
  })
})
