/**
 * Phase-1 Mobile Direct Pairing, Stateless HMAC Tokens, Blind TLS SNI Tunnel
 * (`OT-14`/`OT-15`/`OT-18`/`OT-20`), Zero-DB Sealed Push Relay (`OPC-21`/`OPC-22`),
 * and Local Multi-Harness Session Catalog Property & Integration Tests.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  decryptPushPayloadV2,
  encryptPushPayloadV2,
  generateDevicePushKeyPair,
  handleStatelessNotifyRelayRequest,
  sealNotifyRouteCapability,
  shouldEmitViewedClearTombstone,
  shouldSendRemotePushNotification
} from "@openagentsinc/shared/notify-relay.ts"
import { renderQrUnicodeHalfBlocks } from "@openagentsinc/shared/qr-unicode.ts"
import {
  PriorityTunnelFrameQueue,
  ServerProcess,
  connectBlindTlsTunnelClient,
  encodeTunnelFrame,
  generateTunnelKeyAndCsr,
  issuePairedSessionToken,
  issueSessionFileTicket,
  mintCtPrivateRouteHex,
  sanitizePairingHostName,
  saveTunnelCredentialsAtomicSync,
  startBlindTlsRelay,
  verifyServerBearerToken,
  verifySessionFileTicket
} from "../index.ts"

function createSelfSignedCertPem(hostnames: ReadonlyArray<string>): {
  readonly privateKeyPem: string
  readonly certificatePem: string
} {
  // Generate ECDSA P-256 key + self-signed X.509v3 SAN cert via openssl for live TLS 1.3 handshake test
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-blind-tls-test-"))
  try {
    const keyPath = path.join(tmpDir, "key.pem")
    const certPath = path.join(tmpDir, "cert.pem")
    const san = hostnames.map((h) => `DNS:${h}`).join(",")
    const { execFileSync } = require("node:child_process") as typeof import("node:child_process")
    execFileSync("/usr/bin/openssl", [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "2",
      "-nodes",
      "-subj",
      `/CN=${hostnames[0]}`,
      "-addext",
      `subjectAltName=${san}`
    ], { stdio: "ignore" })
    return {
      privateKeyPem: fs.readFileSync(keyPath, "utf8"),
      certificatePem: fs.readFileSync(certPath, "utf8")
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

describe("Phase 1 Mobile Pairing, Blind TLS Tunnel, Sealed Push & Multi-Harness Catalog", () => {
  propTest(
    "stateless 400d HMAC session tokens verify, enforce expiry/revocation, and invalidate on secret rotation",
    property(
      gen.string({ minLength: 16, maxLength: 48 }).map((s) => Buffer.from(s, "utf8").toString("hex").slice(0, 48).padEnd(32, "a")),
      gen.int({ min: 100_000, max: 999_999_999 }).map((n) => n.toString(36)),
      gen.int({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
      (secret, rawDev, nowMs) => {
        const deviceId = `dev_${rawDev}`
        const issued = issuePairedSessionToken({ masterSecret: secret, deviceId, nowMs })
        const valid = verifyServerBearerToken({
          authorizationHeaderOrToken: `Bearer ${issued.token}`,
          masterSecret: secret,
          nowMs: nowMs + 1000
        })
        expect(valid).toEqual({
          ok: true,
          callerKind: "paired_remote",
          deviceId,
          expiresAtMs: issued.expiresAtMs
        })

        // Master secret authenticates as local_owner
        const owner = verifyServerBearerToken({
          authorizationHeaderOrToken: `Bearer ${secret}`,
          masterSecret: secret,
          nowMs
        })
        expect(owner).toEqual({ ok: true, callerKind: "local_owner" })

        // Rotating master secret invalidates all paired tokens immediately
        const rotated = verifyServerBearerToken({
          authorizationHeaderOrToken: `Bearer ${issued.token}`,
          masterSecret: `${secret}_rotated`,
          nowMs
        })
        expect(rotated.ok).toBe(false)

        // Device revocation blocks only that device
        const revoked = verifyServerBearerToken({
          authorizationHeaderOrToken: `Bearer ${issued.token}`,
          masterSecret: secret,
          nowMs,
          revokedDeviceIds: new Set([deviceId])
        })
        expect(revoked).toEqual({ ok: false, reason: "revoked" })

        // Expired after 400 days
        const expired = verifyServerBearerToken({
          authorizationHeaderOrToken: `Bearer ${issued.token}`,
          masterSecret: secret,
          nowMs: issued.expiresAtMs + 1000
        })
        expect(expired).toEqual({ ok: false, reason: "expired" })
      }
    )
  )

  it("enforces exact-path 1h media file tickets, Bidi sanitization, and QR rendering", () => {
    const clean = sanitizePairingHostName("Chris\u202EEvil\u2066Mac\u0007")
    expect(clean).toBe("ChrisEvilMac")

    const ticket = issueSessionFileTicket({
      masterSecret: "sec_123",
      sessionId: "ses_1",
      exactPath: "/repo/a.png",
      nowMs: 10_000
    })
    expect(
      verifySessionFileTicket({
        ticket: ticket.ticket,
        masterSecret: "sec_123",
        sessionId: "ses_1",
        exactPath: "/repo/a.png",
        nowMs: 20_000
      })
    ).toBe(true)
    expect(
      verifySessionFileTicket({
        ticket: ticket.ticket,
        masterSecret: "sec_123",
        sessionId: "ses_1",
        exactPath: "/repo/b.png",
        nowMs: 20_000
      })
    ).toBe(false)

    const qr = renderQrUnicodeHalfBlocks("psioniccode://pair?c=abc123&u=http://192.168.1.5:49375")
    expect(qr.split("\n").length).toBeGreaterThan(10)
  })

  it("validates PKCS-10 wildcard CSR, OT-15 atomic storage, OT-18 priority queue, and live Blind TLS SNI passthrough + OT-14 defense", async () => {
    const csrBundle = generateTunnelKeyAndCsr({
      tunnelId: "abcdef234567",
      baseDomain: "tunnel.local"
    })
    expect(csrBundle.csrPem).toContain("BEGIN CERTIFICATE REQUEST")
    expect(csrBundle.privateKeyPem).toContain("BEGIN PRIVATE KEY")

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ot15-"))
    try {
      expect(() =>
        saveTunnelCredentialsAtomicSync(tmpRoot, "../escape", {
          tunnelId: "abcdef234567",
          baseDomain: "tunnel.local",
          relayToken: "rly_test",
          privateKeyPem: csrBundle.privateKeyPem,
          certificatePem: "CERT"
        })
      ).toThrow(/Invalid tunnel profile/)

      const savedDir = saveTunnelCredentialsAtomicSync(tmpRoot, "default", {
        tunnelId: "abcdef234567",
        baseDomain: "tunnel.local",
        relayToken: "rly_test",
        privateKeyPem: csrBundle.privateKeyPem,
        certificatePem: "CERT"
      })
      const keyMode = fs.statSync(path.join(savedDir, "private-key.pem")).mode & 0o777
      expect(keyMode).toBe(0o600)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // OT-18: control frames dequeue ahead of data frames
    const pq = new PriorityTunnelFrameQueue()
    pq.enqueueData({ type: 0x02, connId: 1, payload: Buffer.from("bulk-data") })
    pq.enqueueControl({ type: 0x05, connId: 0, payload: Buffer.from("pong") })
    const first = pq.dequeueNext()!
    expect(first[0]).toBe(0x05)
    expect(encodeTunnelFrame({ type: 0x05, connId: 0, payload: Buffer.from("pong") })).toEqual(first)

    // Live End-to-End Blind TLS 1.3 Tunnel -> ServerProcess (`127.0.0.1`)
    const route = mintCtPrivateRouteHex()
    const routeHost = `${route}.abcdef234567.tunnel.local`
    const certPair = createSelfSignedCertPem([
      "abcdef234567.tunnel.local",
      "*.abcdef234567.tunnel.local"
    ])

    const scope = Effect.runSync(Scope.make())
    const server = await Effect.runPromise(
      ServerProcess.start({
        hostname: "127.0.0.1",
        port: 0,
        token: "master_secret_tunnel_test",
        serviceFile: false,
        webServe: {
          enabled: true,
          allowHosts: [routeHost]
        }
      }).pipe(Scope.provide(scope))
    )

    const relay = await startBlindTlsRelay({ relaySecret: "rly_secret" })
    const tunnelClient = await connectBlindTlsTunnelClient({
      bridgeHost: "127.0.0.1",
      bridgePort: relay.bridgePort,
      routeHostname: routeHost,
      localTargetPort: server.registration.port,
      privateKeyPem: certPair.privateKeyPem,
      certificatePem: certPair.certificatePem,
      relaySecret: "rly_secret"
    })

    try {
      const healthBody = await new Promise<{ status: number; body: string; setCookie?: string }>(
        (resolve, reject) => {
          const req = https.request(
            {
              host: "127.0.0.1",
              port: relay.tlsPort,
              servername: routeHost,
              path: "/api/health",
              method: "GET",
              ca: certPair.certificatePem,
              headers: {
                Host: routeHost,
                Authorization: "Bearer master_secret_tunnel_test"
              }
            },
            (res) => {
              const chunks: Array<Buffer> = []
              res.on("data", (c: Buffer) => chunks.push(c))
              res.on("end", () =>
                resolve({
                  status: res.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString("utf8")
                })
              )
            }
          )
          req.on("error", reject)
          req.end()
        }
      )
      expect(healthBody.status).toBe(200)
      expect(JSON.parse(healthBody.body).id).toBe(server.registration.id)

      // OT-20: blind tunnel has NO X-Forwarded-Proto header, yet Origin: https:// sets `; Secure`!
      const loginCookie = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
        const postBody = JSON.stringify({ token: "master_secret_tunnel_test" })
        const req = https.request(
          {
            host: "127.0.0.1",
            port: relay.tlsPort,
            servername: routeHost,
            path: "/auth/session",
            method: "POST",
            ca: certPair.certificatePem,
            headers: {
              Host: routeHost,
              Origin: `https://${routeHost}`,
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(postBody))
            }
          },
          (res) => {
            res.resume()
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                cookie: (res.headers["set-cookie"] ?? []).join("; ")
              })
            )
          }
        )
        req.on("error", reject)
        req.end(postBody)
      })
      expect(loginCookie.status).toBe(200)
      expect(loginCookie.cookie).toContain("Secure")
    } finally {
      await tunnelClient.close()
      await relay.close()
    }

    // Adversarial OT-14 test: relay tampers `Open.sni` -> client rejects post-handshake BEFORE connecting to 127.0.0.1!
    const evilRelay = await startBlindTlsRelay({
      tamperOpenSni: () => `admin.abcdef234567.tunnel.local`
    })
    const guardedClient = await connectBlindTlsTunnelClient({
      bridgeHost: "127.0.0.1",
      bridgePort: evilRelay.bridgePort,
      routeHostname: routeHost,
      localTargetPort: server.registration.port,
      privateKeyPem: certPair.privateKeyPem,
      certificatePem: certPair.certificatePem
    })
    try {
      await expect(
        new Promise<string>((resolve, reject) => {
          const req = https.request(
            {
              host: "127.0.0.1",
              port: evilRelay.tlsPort,
              servername: routeHost,
              path: "/api/health",
              method: "GET",
              ca: certPair.certificatePem,
              headers: {
                Host: routeHost,
                Authorization: "Bearer master_secret_tunnel_test"
              }
            },
            (res) => {
              const chunks: Array<Buffer> = []
              res.on("data", (c: Buffer) => chunks.push(c))
              res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
              res.on("error", reject)
            }
          )
          req.on("error", reject)
          req.end()
        })
      ).rejects.toThrow()
      expect(guardedClient.rejectedSniMismatchCount()).toBe(1)
    } finally {
      await guardedClient.close()
      await evilRelay.close()
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    }
  })

  it("runs zero-DB sealed push relay, key rotation, 2600B truncation guard, and local multi-harness catalog continuation", async () => {
    const keyOld = crypto.randomBytes(32)
    const keyNew = crypto.randomBytes(32)
    const pushKeys = generateDevicePushKeyPair()

    const sealedWithOld = sealNotifyRouteCapability({
      platform: "apns",
      deviceToken: "apns_device_hex_token_1234567890",
      apnsEnv: "sandbox",
      sealKey: keyOld,
      nowMs: 1_000_000
    })

    // Plaintext fields on /v2/notify/* are rejected with 400
    const badPlainRes = await handleStatelessNotifyRelayRequest(
      new Request(`http://127.0.0.1${sealedWithOld.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ v: 2, epk: "a", iv: "b", box: "c", title: "plaintext-leak" })
      }),
      { sealKey: keyNew, sealKeyPrevious: keyOld, now: () => 1_005_000 }
    )
    expect(badPlainRes.status).toBe(400)

    // Huge 8 KB diff truncates deterministically <= 2,600 B with `truncated: true`
    const encrypted = encryptPushPayloadV2({
      recipientPublicKeySpkiBase64Url: pushKeys.publicKeySpkiBase64Url,
      payload: {
        v: 2,
        kind: "approval",
        hostId: "srv_mac",
        hostName: "Mac Studio",
        sessionId: "ses_99",
        approvalId: "apr_1",
        title: "Refactor auth",
        toolName: "Bash",
        commandPreview: "git status && pnpm test",
        diffPreview: "+line\n".repeat(1600),
        createdAtMs: 1_005_000
      }
    })
    expect(encrypted.finalPayload.truncated).toBe(true)

    let deliveredClaimsToken = ""
    const notifyRes = await handleStatelessNotifyRelayRequest(
      new Request(`http://127.0.0.1${sealedWithOld.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(encrypted.envelope)
      }),
      {
        sealKey: keyNew,
        sealKeyPrevious: keyOld,
        now: () => 1_005_000,
        onDeliver: ({ claims, apnsAlert }) => {
          deliveredClaimsToken = claims.t
          expect(apnsAlert).toEqual({
            title: "Psionic Code",
            body: "New activity",
            mutableContent: 1
          })
        }
      }
    )
    expect(notifyRes.status).toBe(202)
    expect(deliveredClaimsToken).toBe("apns_device_hex_token_1234567890")

    const decrypted = decryptPushPayloadV2({
      recipientPrivateKeyPkcs8Base64Url: pushKeys.privateKeyPkcs8Base64Url,
      envelope: encrypted.envelope
    })
    expect(decrypted.approvalId).toBe("apr_1")
    expect(decrypted.truncated).toBe(true)

    expect(shouldSendRemotePushNotification({ lastDesktopInputAtMs: 10_000, nowMs: 25_000 })).toBe(false)
    expect(shouldSendRemotePushNotification({ lastDesktopInputAtMs: 10_000, nowMs: 45_000 })).toBe(true)
    expect(shouldEmitViewedClearTombstone({ turnIdleAtMs: 10_000, viewedStartedAtMs: 11_000, nowMs: 15_000 })).toBe(false)
    expect(shouldEmitViewedClearTombstone({ turnIdleAtMs: 10_000, viewedStartedAtMs: 11_000, nowMs: 16_500 })).toBe(true)

    // Multi-harness local catalog discovery + 1-tap continuation over PsionicApi
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-catalog-home-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const claudeDir = path.join(fakeHome, ".claude", "projects", "demo")
      const codexDir = path.join(fakeHome, ".codex", "sessions", "2026", "12", "22")
      fs.mkdirSync(claudeDir, { recursive: true })
      fs.mkdirSync(codexDir, { recursive: true })

      fs.writeFileSync(
        path.join(claudeDir, "session-claude.jsonl"),
        [
          JSON.stringify({
            type: "user",
            cwd: fakeHome,
            sessionId: "cl_1",
            timestamp: "2026-12-22T20:00:00Z",
            message: { role: "user", content: "Audit the pairing router" }
          }),
          JSON.stringify({
            type: "assistant",
            cwd: fakeHome,
            sessionId: "cl_1",
            timestamp: "2026-12-22T20:00:05Z",
            message: {
              role: "assistant",
              model: "ext-model",
              content: [{ type: "text", text: "Checked pairingAuth.ts — clean." }]
            }
          })
        ].join("\n") + "\n"
      )

      fs.writeFileSync(
        path.join(codexDir, "rollout-codex.jsonl"),
        JSON.stringify({
          messages: [
            { role: "user", content: "Fix ServerLink timeout" },
            { role: "assistant", content: "Updated race deadline to 3500ms." }
          ]
        })
      )

      const srv = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: "cat_token",
          serviceFile: false,
          defaultDirectory: fakeHome,
          externalCatalogRoots: [
            { harness: "claude-code", dir: path.join(fakeHome, ".claude", "projects") },
            { harness: "codex", dir: path.join(fakeHome, ".codex", "sessions") }
          ]
        }).pipe(Scope.provide(scope))
      )

      const listRes = await fetch(`${srv.registration.url}/api/catalog/session`, {
        headers: { authorization: "Bearer cat_token" }
      })
      expect(listRes.status).toBe(200)
      const listed = (await listRes.json()) as {
        sessions: ReadonlyArray<{ catalogId: string; harness: string; title: string }>
      }
      expect(listed.sessions.length).toBe(2)
      const harnesses = listed.sessions.map((s) => s.harness).sort()
      expect(harnesses).toEqual(["claude-code", "codex"])

      const targetId = listed.sessions[0]!.catalogId
      const contRes = await fetch(
        `${srv.registration.url}/api/catalog/session/${encodeURIComponent(targetId)}/continue`,
        {
          method: "POST",
          headers: {
            authorization: "Bearer cat_token",
            "content-type": "application/json"
          },
          body: JSON.stringify({})
        }
      )
      expect(contRes.status).toBe(200)
      const contJson = (await contRes.json()) as {
        ok: boolean
        session: { id: string }
        handoffContext: string
      }
      expect(contJson.ok).toBe(true)
      expect(contJson.handoffContext).toContain("<conversation_handoff")
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(fakeHome, { recursive: true, force: true })
    }
  })
})
