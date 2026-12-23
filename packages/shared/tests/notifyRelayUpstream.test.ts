import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import http2 from "node:http2"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  MAX_PUSH_PLAIN_UTF8_BYTES,
  truncatePushPayloadV2
} from "../src/notify-relay.ts"
import {
  createApnsHttp2Dispatcher,
  createStatelessNotifyRelayFromEnv,
  decryptPushPayloadV2,
  encryptPushPayloadV2,
  generateDevicePushKeyPair,
  handleStatelessNotifyRelayRequest,
  sealNotifyRouteCapability
} from "../src/node/notify-relay-node.ts"

function generateSelfSignedTlsCert(): { readonly keyPem: string; readonly certPem: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-apns-tls-"))
  try {
    const keyPath = path.join(dir, "key.pem")
    const certPath = path.join(dir, "cert.pem")
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:localhost"
      ],
      { stdio: "pipe" }
    )
    return {
      keyPem: fs.readFileSync(keyPath, "utf8"),
      certPem: fs.readFileSync(certPath, "utf8")
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("notify-relay RFC 7519 ES256 APNs HTTP/2, FCM HTTP v1, plaintext rejection & key rotation", () => {
  it("delivers wake & silent clear notifications over real TLS HTTP/2 APNs with verified ES256 JWT", async () => {
    const tls = generateSelfSignedTlsCert()
    const apnsKeyPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    const apnsPrivatePem = apnsKeyPair.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString()

    const capturedApnsRequests: Array<{
      readonly headers: http2.IncomingHttpHeaders
      readonly body: Record<string, unknown>
    }> = []

    const h2Server = http2.createSecureServer({
      key: tls.keyPem,
      cert: tls.certPem
    })

    h2Server.on("stream", (stream, headers) => {
      const chunks: Array<Buffer> = []
      stream.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
      })
      stream.on("end", () => {
        const pathHeader = String(headers[":path"] ?? "")
        if (pathHeader.endsWith("unregistered_dead_token")) {
          stream.respond({ ":status": 410, "content-type": "application/json" })
          stream.end(JSON.stringify({ reason: "Unregistered" }))
          return
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        capturedApnsRequests.push({ headers, body: parsed })
        stream.respond({ ":status": 200, "apns-id": "mock-apns-uuid-1" })
        stream.end()
      })
    })

    await new Promise<void>((resolve) => h2Server.listen(0, "127.0.0.1", () => resolve()))
    const h2Port = (h2Server.address() as net.AddressInfo).port
    const h2Origin = `https://127.0.0.1:${h2Port}`

    const sealKeyOld = crypto.randomBytes(32)
    const sealKeyNew = crypto.randomBytes(32)
    const apnsDispatcher = createApnsHttp2Dispatcher({
      keyId: "APNSKEY123",
      teamId: "HQWSG26L43",
      privateKeyPem: apnsPrivatePem,
      bundleId: "com.openagents.psioniccode",
      productionOrigin: h2Origin,
      sandboxOrigin: h2Origin,
      ca: tls.certPem
    })

    try {
      const devicePushKeys = generateDevicePushKeyPair()
      const preRotatedSeal = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        apnsEnv: "production",
        sealKey: sealKeyOld,
        nowMs: 1_700_000_000_000
      })

      // 1. High-priority approval wake using { ciphertext, ephemeralPublicKey, nonce, kind, collapseId, priority }
      const encWake = encryptPushPayloadV2({
        recipientPublicKeySpkiBase64Url: devicePushKeys.publicKeySpkiBase64Url,
        payload: {
          v: 2,
          kind: "approval",
          hostId: "srv_1",
          hostName: "Studio Mac",
          sessionId: "ses_1",
          approvalId: "apr_1",
          collapseId: "ses_1:apr_1",
          title: "Deploy relay",
          summary: "git push origin HEAD:main",
          toolName: "Bash",
          createdAtMs: 1_700_000_005_000
        },
        collapseId: "ses_1:apr_1",
        priority: "high",
        envelopeKind: "approval_required"
      })

      const wakeRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${preRotatedSeal.path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ciphertext: encWake.envelope.box,
            ephemeralPublicKey: encWake.envelope.epk,
            nonce: encWake.envelope.iv,
            kind: "approval_required",
            collapseId: "ses_1:apr_1",
            priority: "high"
          })
        }),
        {
          sealKey: sealKeyNew,
          sealKeyPrevious: sealKeyOld,
          apnsDispatcher,
          requireConfiguredUpstream: true,
          now: () => 1_700_000_005_000
        }
      )
      expect(wakeRes.status).toBe(202)
      expect(capturedApnsRequests).toHaveLength(1)

      const firstApns = capturedApnsRequests[0]!
      expect(firstApns.headers[":path"]).toBe(
        "/3/device/00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
      )
      expect(firstApns.headers["apns-topic"]).toBe("com.openagents.psioniccode")
      expect(firstApns.headers["apns-push-type"]).toBe("alert")
      expect(firstApns.headers["apns-priority"]).toBe("10")
      expect(firstApns.headers["apns-collapse-id"]).toBe("ses_1:apr_1")

      // Cryptographically verify the RFC 7519 ES256 provider JWT sent in Authorization header!
      const authHeader = String(firstApns.headers["authorization"] ?? "")
      expect(authHeader.startsWith("bearer ")).toBe(true)
      const jwt = authHeader.slice("bearer ".length)
      const [hB64, pB64, sigB64] = jwt.split(".") as [string, string, string]
      const jwtHeader = JSON.parse(Buffer.from(hB64, "base64url").toString("utf8")) as {
        alg: string
        kid: string
      }
      const jwtClaims = JSON.parse(Buffer.from(pB64, "base64url").toString("utf8")) as {
        iss: string
        iat: number
      }
      expect(jwtHeader).toEqual({ alg: "ES256", kid: "APNSKEY123" })
      expect(jwtClaims).toEqual({ iss: "HQWSG26L43", iat: 1_700_000_005 })
      const sigBytes = Buffer.from(sigB64, "base64url")
      expect(sigBytes.byteLength).toBe(64)
      const validJwtSig = crypto.verify(
        "sha256",
        Buffer.from(`${hB64}.${pB64}`, "utf8"),
        { key: apnsKeyPair.publicKey, dsaEncoding: "ieee-p1363" },
        sigBytes
      )
      expect(validJwtSig).toBe(true)

      // Verify device decrypts the relayed E2EE payload cleanly
      const relayedEnv = firstApns.body["psionic"] as { epk: string; iv: string; box: string }
      const decrypted = decryptPushPayloadV2({
        recipientPrivateKeyPkcs8Base64Url: devicePushKeys.privateKeyPkcs8Base64Url,
        envelope: relayedEnv
      })
      expect(decrypted.approvalId).toBe("apr_1")
      expect(decrypted.summary).toBe("git push origin HEAD:main")

      // 2. Silent clear tombstone (`content-available: 1`, `apns-push-type: background`, `apns-priority: 5`)
      const encClear = encryptPushPayloadV2({
        recipientPublicKeySpkiBase64Url: devicePushKeys.publicKeySpkiBase64Url,
        payload: {
          v: 2,
          kind: "clear",
          hostId: "srv_1",
          hostName: "Studio Mac",
          sessionId: "ses_1",
          approvalId: "apr_1",
          collapseId: "ses_1:apr_1",
          createdAtMs: 1_700_000_008_000
        },
        collapseId: "ses_1:apr_1",
        priority: "normal",
        envelopeKind: "clear"
      })
      const clearRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${preRotatedSeal.path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(encClear.envelope)
        }),
        {
          sealKey: sealKeyNew,
          sealKeyPrevious: sealKeyOld,
          apnsDispatcher,
          requireConfiguredUpstream: true,
          now: () => 1_700_000_008_000
        }
      )
      expect(clearRes.status).toBe(202)
      expect(capturedApnsRequests).toHaveLength(2)
      const secondApns = capturedApnsRequests[1]!
      expect(secondApns.headers["apns-push-type"]).toBe("background")
      expect(secondApns.headers["apns-priority"]).toBe("5")
      expect(secondApns.headers["apns-collapse-id"]).toBe("ses_1:apr_1")
      expect(secondApns.body["aps"]).toEqual({ "content-available": 1 })

      // 3. Dead APNs token returns 410 so workstation prunes stale notify URL
      const deadSeal = sealNotifyRouteCapability({
        platform: "apns",
        deviceToken: "unregistered_dead_token",
        sealKey: sealKeyNew,
        nowMs: 1_700_000_008_000
      })
      const deadRes = await handleStatelessNotifyRelayRequest(
        new Request(`http://127.0.0.1${deadSeal.path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(encWake.envelope)
        }),
        {
          sealKey: sealKeyNew,
          apnsDispatcher,
          requireConfiguredUpstream: true,
          now: () => 1_700_000_008_000
        }
      )
      expect(deadRes.status).toBe(410)
    } finally {
      await apnsDispatcher.close?.()
      await new Promise<void>((resolve) => h2Server.close(() => resolve()))
    }
  })

  it("delivers encrypted data messages over FCM HTTP v1 with cached RS256 OAuth2 assertion", async () => {
    const rsaKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
    const rsaPrivatePem = rsaKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()

    let oauthTokenCalls = 0
    const capturedFcmPayloads: Array<Record<string, unknown>> = []

    const fcmServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        if (req.url === "/token" && req.method === "POST") {
          oauthTokenCalls += 1
          const params = new URLSearchParams(raw)
          const assertion = params.get("assertion") ?? ""
          const [h, p, s] = assertion.split(".") as [string, string, string]
          const sigOk = crypto.verify(
            "RSA-SHA256",
            Buffer.from(`${h}.${p}`, "utf8"),
            rsaKeyPair.publicKey,
            Buffer.from(s, "base64url")
          )
          expect(sigOk).toBe(true)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ access_token: "fcm_oauth_tok_live", expires_in: 3600 }))
          return
        }
        if (req.url === "/v1/projects/oa-mobile-test/messages:send" && req.method === "POST") {
          expect(req.headers.authorization).toBe("Bearer fcm_oauth_tok_live")
          const parsed = JSON.parse(raw) as Record<string, unknown>
          capturedFcmPayloads.push(parsed)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ name: "projects/oa-mobile-test/messages/msg_1" }))
          return
        }
        res.writeHead(404)
        res.end()
      })
    })

    await new Promise<void>((resolve) => fcmServer.listen(0, "127.0.0.1", () => resolve()))
    const port = (fcmServer.address() as net.AddressInfo).port
    const base = `http://127.0.0.1:${port}`

    try {
      const sealKeyHex = crypto.randomBytes(32).toString("hex")
      const relay = createStatelessNotifyRelayFromEnv(
        {
          SEAL_KEY: sealKeyHex,
          OA_FCM_PROJECT_ID: "oa-mobile-test",
          OA_FCM_CLIENT_EMAIL: "fcm-test@oa-mobile-test.iam.gserviceaccount.com",
          OA_FCM_PRIVATE_KEY: rsaPrivatePem.replaceAll("\n", "\\n"),
          OA_FCM_TOKEN_URI: `${base}/token`,
          OA_FCM_API_ORIGIN: base
        },
        { now: () => 1_700_000_100_000 }
      )

      const sealRes = await relay.handle(
        new Request("http://127.0.0.1/v2/seal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ platform: "fcm", deviceToken: "fcm_registration_token_abc12345" })
        })
      )
      expect(sealRes.status).toBe(200)
      const { notifyPath } = (await sealRes.json()) as { notifyPath: string }

      const pushKeys = generateDevicePushKeyPair()
      const enc = encryptPushPayloadV2({
        recipientPublicKeySpkiBase64Url: pushKeys.publicKeySpkiBase64Url,
        payload: {
          v: 2,
          kind: "approval",
          hostId: "srv_2",
          hostName: "Linux Box",
          sessionId: "ses_9",
          approvalId: "apr_9",
          collapseId: "ses_9:apr_9",
          summary: "cargo test",
          createdAtMs: 1_700_000_100_000
        },
        collapseId: "ses_9:apr_9",
        priority: "high",
        envelopeKind: "approval_required"
      })

      // Send twice to confirm OAuth2 access token is cached across dispatches
      for (let i = 0; i < 2; i++) {
        const res = await relay.handle(
          new Request(`http://127.0.0.1${notifyPath}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(enc.envelope)
          })
        )
        expect(res.status).toBe(202)
      }
      expect(oauthTokenCalls).toBe(1)
      expect(capturedFcmPayloads).toHaveLength(2)

      const firstMsg = (capturedFcmPayloads[0]!["message"] ?? {}) as {
        token: string
        android: { priority: string; collapseKey: string }
        data: Record<string, string>
        notification?: unknown
      }
      expect(firstMsg.token).toBe("fcm_registration_token_abc12345")
      expect(firstMsg.android).toEqual({ priority: "high", collapseKey: "ses_9:apr_9" })
      expect(firstMsg.notification).toBeUndefined()
      expect(firstMsg.data["box"]).toBe(enc.envelope.box)

      // Unconfigured APNs platform fails closed with 503 (never faking delivered: true)
      const apnsSealRes = await relay.handle(
        new Request("http://127.0.0.1/v2/seal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ platform: "apns", deviceToken: "apns_unconfigured_token_12345" })
        })
      )
      const apnsSealed = (await apnsSealRes.json()) as { notifyPath: string }
      const unconfRes = await relay.handle(
        new Request(`http://127.0.0.1${apnsSealed.notifyPath}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(enc.envelope)
        })
      )
      expect(unconfRes.status).toBe(503)
      await relay.close()
    } finally {
      await new Promise<void>((resolve) => fcmServer.close(() => resolve()))
    }
  })

  it("truncates surrogate-pair emojis without lone surrogates and enforces <= 2,600 B even on oversized metadata", () => {
    const truncated = truncatePushPayloadV2({
      v: 2,
      kind: "approval",
      hostId: `srv_${"🚀".repeat(500)}`,
      hostName: `Mac_${"🚀".repeat(500)}\ud83d`,
      sessionId: `ses_${"x".repeat(4_000)}`,
      approvalId: `apr_${"y".repeat(4_000)}`,
      collapseId: `col_${"z".repeat(4_000)}`,
      title: `Title_${"🔥".repeat(500)}`,
      summary: `Summary_${"🚀".repeat(1_000)}`,
      toolName: `Tool_${"w".repeat(6_000)}`,
      commandPreview: `cmd_${"🚀".repeat(1_000)}`,
      diffPreview: `diff_${"🚀".repeat(2_000)}`,
      createdAtMs: 1_700_000_000_000
    })

    expect(truncated.truncated).toBe(true)
    const serialized = JSON.stringify(truncated)
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(MAX_PUSH_PLAIN_UTF8_BYTES)
    // Zero unpaired UTF-16 surrogates (which would crash Apple JSONSerialization)
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(truncated.hostName)).toBe(
      false
    )
    expect(/\\ud[89a-f][0-9a-f]{2}/i.test(serialized)).toBe(false)
  })
})
