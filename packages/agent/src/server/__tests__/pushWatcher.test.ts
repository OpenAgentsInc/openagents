import crypto from "node:crypto"
import http from "node:http"
import type net from "node:net"
import * as Effect from "effect/Effect"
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
import { InvalidRequestError } from "../../protocol/errors.ts"
import { ServerProcess } from "../serverProcess.ts"
import type { PsionicSessionDriver } from "../sessionTypes.ts"

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Condition did not become true within ${timeoutMs}ms`)
    }
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe("SessionHost pushWatcher & POST /api/pair/push E2E (#15036)", () => {
  it("rotates pushNotifyUrl via POST /api/pair/push, enforces <= 30s focus gate, and emits immediate + 5s viewed clear tombstones", async () => {
    const sealKey = crypto.randomBytes(32)
    const deviceKeys1 = generateDevicePushKeyPair()
    const deviceKeys2 = generateDevicePushKeyPair()

    const delivered: Array<{
      readonly deviceToken: string
      readonly envelope: EncryptedPushEnvelopeV2
      readonly payload: PushNotificationPayloadV2
      readonly apnsAlert: { readonly title: string; readonly body: string; readonly mutableContent: 1 } | null
    }> = []

    const relayServer = http.createServer((req, res) => {
      void (async () => {
        const chunks: Array<Buffer> = []
        for await (const c of req) {
          chunks.push(typeof c === "string" ? Buffer.from(c, "utf8") : (c as Buffer))
        }
        const webReq = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
          method: req.method ?? "GET",
          headers: { "content-type": req.headers["content-type"] ?? "application/json" },
          ...(chunks.length > 0 ? { body: new Uint8Array(Buffer.concat(chunks)) } : {})
        })
        const webRes = await handleStatelessNotifyRelayRequest(webReq, {
          sealKey,
          onDeliver: ({ claims, envelope, apnsAlert }) => {
            const priv =
              claims.t === "apns_token_rotated_v2"
                ? deviceKeys2.privateKeyPkcs8Base64Url
                : deviceKeys1.privateKeyPkcs8Base64Url
            const payload = decryptPushPayloadV2({
              recipientPrivateKeyPkcs8Base64Url: priv,
              envelope
            })
            delivered.push({
              deviceToken: claims.t,
              envelope,
              payload,
              apnsAlert
            })
          }
        })
        const outHeaders: Record<string, string> = {}
        webRes.headers.forEach((v, k) => {
          outHeaders[k] = v
        })
        res.writeHead(webRes.status, outHeaders)
        res.end(Buffer.from(await webRes.arrayBuffer()))
      })()
    })

    await new Promise<void>((resolve) => relayServer.listen(0, "127.0.0.1", () => resolve()))
    const relayPort = (relayServer.address() as net.AddressInfo).port
    const relayOrigin = `http://127.0.0.1:${relayPort}`

    let simulatedDesktopLastInputMs: number | undefined
    let blockOnApproval = false
    let approvalKind: "permission" | "question" = "permission"
    let hugeDiff = false
    let failTurn = false

    const testDriver: PsionicSessionDriver = {
      createSession: () =>
        Effect.succeed({
          getModel: () => "psionic-local",
          getProvider: () => "psionic",
          getBaseUrl: () => "http://127.0.0.1:18080/v1",
          getPermissionMode: () => "ask",
          runTurn: (ctx) =>
            Effect.gen(function* () {
              if (blockOnApproval) {
                const settled = yield* ctx.requestApproval({
                  approvalID: `apr_turn_${ctx.turnNumber}`,
                  toolName: approvalKind === "question" ? "ask_question" : "Bash",
                  summary:
                    approvalKind === "question"
                      ? "Which environment should we deploy?"
                      : "pnpm db:migrate",
                  rawArgs: JSON.stringify({
                    command: "pnpm db:migrate",
                    ...(hugeDiff ? { diff: "+line\n".repeat(900) } : {})
                  }),
                  kind: approvalKind
                })
                if (settled.decision === "deny") {
                  return { text: "Denied" }
                }
              }
              if (failTurn) {
                return yield* Effect.fail(new InvalidRequestError({ message: "Synthetic turn failure" }))
              }
              return { text: `Done turn ${ctx.turnNumber}` }
            })
        })
    }

    const scope = Effect.runSync(Scope.make())
    try {
      const srv = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: "owner_master_token",
          serviceFile: false,
          driver: testDriver,
          pushHostName: "Studio\u202EMac",
          pushViewedClearGraceMs: 120,
          getLastLocalActivityAtMs: () => simulatedDesktopLastInputMs
        }).pipe(Scope.provide(scope))
      )

      const seal1 = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "apns_token_initial_v1",
        sealKey
      })
      const seal2 = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "apns_token_rotated_v2",
        sealKey
      })

      // 1. Mint & redeem pairing offer with initial pushNotifyUrl + pushPublicKey
      const mintRes = await fetch(`${srv.registration.url}/api/pair`, {
        method: "POST",
        headers: {
          authorization: "Bearer owner_master_token",
          "content-type": "application/json"
        },
        body: JSON.stringify({ port: srv.registration.port })
      })
      expect(mintRes.status).toBe(200)
      const offer = (await mintRes.json()) as { code: string }

      const redeemRes = await fetch(`${srv.registration.url}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: offer.code,
          deviceName: "iPhone 17 Pro",
          pushNotifyUrl: `${relayOrigin}${seal1.path}`,
          pushPublicKey: deviceKeys1.publicKeySpkiBase64Url
        })
      })
      expect(redeemRes.status).toBe(200)
      const redeemed = (await redeemRes.json()) as { sessionToken: string; deviceId: string }

      // 2. Owner token is rejected on POST /api/pair/push (403); paired_remote rotates cleanly (200)
      const ownerPushRes = await fetch(`${srv.registration.url}/api/pair/push`, {
        method: "POST",
        headers: {
          authorization: "Bearer owner_master_token",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          pushNotifyUrl: `${relayOrigin}${seal2.path}`,
          pushPublicKey: deviceKeys2.publicKeySpkiBase64Url
        })
      })
      expect(ownerPushRes.status).toBe(403)

      // Reject SSRF LAN pushNotifyUrl with 400
      const ssrfPushRes = await fetch(`${srv.registration.url}/api/pair/push`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${redeemed.sessionToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          pushNotifyUrl: "https://192.168.1.1/v2/notify/evil",
          pushPublicKey: deviceKeys2.publicKeySpkiBase64Url
        })
      })
      expect(ssrfPushRes.status).toBe(400)

      const rotateRes = await fetch(`${srv.registration.url}/api/pair/push`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${redeemed.sessionToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          pushNotifyUrl: `${relayOrigin}${seal2.path}`,
          pushPublicKey: deviceKeys2.publicKeySpkiBase64Url
        })
      })
      expect(rotateRes.status).toBe(200)
      const rotateJson = (await rotateRes.json()) as { ok: boolean; deviceId: string }
      expect(rotateJson.ok).toBe(true)
      expect(rotateJson.deviceId).toBe(redeemed.deviceId)

      // Create session from mobile (paired_remote -> does NOT mark local desktop focus!)
      const createRes = await fetch(`${srv.registration.url}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${redeemed.sessionToken}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ title: "Push E2E Session" })
      })
      expect(createRes.status).toBe(200)
      const createdSession = (await createRes.json()) as { id: string }

      // 3. Desktop focus suppression: local input 5 seconds ago (<= 30,000 ms) suppresses push wakes!
      simulatedDesktopLastInputMs = Date.now() - 5_000
      blockOnApproval = false
      const suppressedPromptRes = await fetch(
        `${srv.registration.url}/api/session/${createdSession.id}/prompt`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${redeemed.sessionToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ prompt: "Run while at keyboard", wait: true })
        }
      )
      expect(suppressedPromptRes.status).toBe(200)
      await new Promise((r) => setTimeout(r, 80))
      expect(delivered).toHaveLength(0)

      // 4. Desktop idle (> 30,000 ms): high-priority approval wake + immediate silent clear when settled from TUI!
      simulatedDesktopLastInputMs = Date.now() - 45_000
      blockOnApproval = true
      approvalKind = "permission"
      hugeDiff = true

      const promptAprRes = await fetch(
        `${srv.registration.url}/api/session/${createdSession.id}/prompt`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${redeemed.sessionToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ prompt: "Run huge migration", wait: false })
        }
      )
      expect(promptAprRes.status).toBe(200)

      await waitUntil(() => delivered.length >= 1)
      const wakeMsg = delivered[0]!
      expect(wakeMsg.deviceToken).toBe("apns_token_rotated_v2")
      expect(wakeMsg.envelope.priority).toBe("high")
      expect(wakeMsg.envelope.collapseId).toBe(`${createdSession.id}:apr_turn_2`)
      expect(wakeMsg.payload.kind).toBe("approval")
      expect(wakeMsg.payload.truncated).toBe(true)
      expect(wakeMsg.payload.hostName).toBe("StudioMac")

      // Settle from local TUI (`source: "local-tui"`) -> immediately emits silent clear tombstone!
      const settleLocalRes = await fetch(
        `${srv.registration.url}/api/session/${createdSession.id}/approval/apr_turn_2`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${redeemed.sessionToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ decision: "allow", source: "local-tui" })
        }
      )
      expect(settleLocalRes.status).toBe(200)

      await waitUntil(
        () =>
          delivered.some(
            (d) =>
              d.payload.kind === "clear" &&
              d.envelope.collapseId === `${createdSession.id}:apr_turn_2`
          )
      )
      const clearApprovalMsg = delivered.find(
        (d) =>
          d.payload.kind === "clear" &&
          d.envelope.collapseId === `${createdSession.id}:apr_turn_2`
      )!
      expect(clearApprovalMsg.envelope.silent).toBe(true)
      expect(clearApprovalMsg.apnsAlert).toBeNull()

      // Wait for turn_complete wake on turn 2 (since no mobile SSE viewer is open yet!)
      await waitUntil(
        () =>
          delivered.some(
            (d) =>
              d.payload.kind === "ready" &&
              d.envelope.collapseId === `${createdSession.id}:turn_2`
          )
      )
      const readyMsg = delivered.find(
        (d) =>
          d.payload.kind === "ready" &&
          d.envelope.collapseId === `${createdSession.id}:turn_2`
      )!
      expect(readyMsg.envelope.priority).toBe("normal")

      // 5. Open mobile SSE viewer (`GET /api/session/:id/log?follow=true`):
      //    - Emits viewedAfter idle silent clear tombstone for `turn_2`!
      //    - Suppresses `turn_complete` wake while SSE viewer remains connected!
      const sseAbort = new AbortController()
      const sseRes = await fetch(
        `${srv.registration.url}/api/session/${createdSession.id}/log?follow=true`,
        {
          headers: { authorization: `Bearer ${redeemed.sessionToken}` },
          signal: sseAbort.signal
        }
      )
      expect(sseRes.status).toBe(200)

      await waitUntil(
        () =>
          delivered.some(
            (d) =>
              d.payload.kind === "clear" &&
              d.envelope.collapseId === `${createdSession.id}:turn_2`
          )
      )

      const countBeforeViewedTurn = delivered.length
      blockOnApproval = false
      const viewedTurnRes = await fetch(
        `${srv.registration.url}/api/session/${createdSession.id}/prompt`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${redeemed.sessionToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ prompt: "Turn while mobile SSE viewer is open", wait: true })
        }
      )
      expect(viewedTurnRes.status).toBe(200)
      await new Promise((r) => setTimeout(r, 80))
      expect(delivered.length).toBe(countBeforeViewedTurn)

      sseAbort.abort()
      await Effect.runPromise(srv.stop)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never)).catch(
        () => undefined
      )
      await new Promise<void>((resolve) => relayServer.close(() => resolve()))
    }
  })
})
