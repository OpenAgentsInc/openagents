/**
 * Issue #15035 — Blind TLS SNI Passthrough Edge (`AcmeDns01Signer` + `startBlindTlsEdgeService`),
 * Managed `0600` `tunnel.json` Renewal & Exponential Backoff, and Ed25519 `X-Psionic-Host-Proof`
 * Host Pinning Integration Tests.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import {
  AcmeDns01Signer,
  ServerProcess,
  computeReconnectBackoffMs,
  createHostProofHeaders,
  extractEd25519PublicKeyRaw32,
  extractRouteIdFromBridgeHost,
  generateTunnelKeyAndCsr,
  issueTunnelRouteCapability,
  loadOrCreateHostIdentitySync,
  loadPersistedRemoteTunnelSync,
  mintHostProofChallengeNonce,
  parseAndVerifyTunnelCsrPem,
  provisionOrReuseRemoteTunnel,
  startBlindTlsEdgeService,
  startManagedRemoteTunnel,
  verifyHostProofHeaders,
  verifyTunnelRouteCapability,
  type BlindTlsDnsProvider,
  type ManagedRouteDnsRecord
} from "../index.ts"

function signCsrPemWithLocalTestCa(options: {
  readonly csrPem: string
  readonly caKeyPem: string
  readonly caCertPem: string
  readonly days: number
  readonly dnsNames: ReadonlyArray<string>
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-acme-ca-sign-"))
  try {
    const csrPath = path.join(dir, "req.csr")
    const caKeyPath = path.join(dir, "ca.key")
    const caCertPath = path.join(dir, "ca.crt")
    const extPath = path.join(dir, "ext.cnf")
    const outPath = path.join(dir, "leaf.crt")
    fs.writeFileSync(csrPath, options.csrPem, "utf8")
    fs.writeFileSync(caKeyPath, options.caKeyPem, "utf8")
    fs.writeFileSync(caCertPath, options.caCertPem, "utf8")
    fs.writeFileSync(
      extPath,
      `subjectAltName=${options.dnsNames.map((n) => `DNS:${n}`).join(",")}\n`,
      "utf8"
    )
    execFileSync(
      "/usr/bin/openssl",
      [
        "x509",
        "-req",
        "-in",
        csrPath,
        "-CA",
        caCertPath,
        "-CAkey",
        caKeyPath,
        "-CAcreateserial",
        "-out",
        outPath,
        "-days",
        String(options.days),
        "-sha256",
        "-extfile",
        extPath
      ],
      { stdio: "ignore" }
    )
    const leafPem = fs.readFileSync(outPath, "utf8").trim()
    return `${leafPem}\n${options.caCertPem.trim()}\n`
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function createLocalTestCa(): { readonly caKeyPem: string; readonly caCertPem: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-test-rootca-"))
  try {
    const keyPath = path.join(dir, "ca.key")
    const certPath = path.join(dir, "ca.crt")
    execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-pkeyopt",
        "ec_param_enc:named_curve",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "30",
        "-nodes",
        "-subj",
        "/CN=Psionic Test ACME Root CA"
      ],
      { stdio: "ignore" }
    )
    return {
      caKeyPem: fs.readFileSync(keyPath, "utf8"),
      caCertPem: fs.readFileSync(certPath, "utf8")
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function startMockAcmeV2Server(options: {
  readonly caKeyPem: string
  readonly caCertPem: string
  readonly getTxtRecords: (fqdn: string) => ReadonlyArray<string>
  readonly certValidityDays?: () => number
}): Promise<{
  readonly directoryUrl: string
  readonly issuedOrderCount: () => number
  readonly close: () => Promise<void>
}> {
  let orderCounter = 0
  const orders = new Map<
    string,
    {
      status: "pending" | "ready" | "valid"
      identifiers: ReadonlyArray<{ type: string; value: string }>
      authzIds: ReadonlyArray<string>
      certificatePem?: string
    }
  >()
  const authzs = new Map<
    string,
    {
      status: "pending" | "valid" | "invalid"
      domain: string
      token: string
    }
  >()
  let accountThumbprint = ""
  let baseOrigin = ""

  const server = http.createServer((req, res) => {
    void (async () => {
      const nonce = crypto.randomBytes(12).toString("base64url")
      res.setHeader("Replay-Nonce", nonce)
      const url = new URL(req.url ?? "/", baseOrigin || "http://127.0.0.1")

      if (url.pathname === "/directory" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            newNonce: `${baseOrigin}/new-nonce`,
            newAccount: `${baseOrigin}/new-account`,
            newOrder: `${baseOrigin}/new-order`
          })
        )
        return
      }
      if (url.pathname === "/new-nonce" && req.method === "HEAD") {
        res.writeHead(200)
        res.end()
        return
      }

      const chunks: Array<Buffer> = []
      for await (const c of req) {
        chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer))
      }
      const jws = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        protected: string
        payload: string
        signature: string
      }
      const prot = JSON.parse(Buffer.from(jws.protected, "base64url").toString("utf8")) as {
        jwk?: { crv: string; kty: string; x: string; y: string }
      }
      const payload = jws.payload
        ? (JSON.parse(Buffer.from(jws.payload, "base64url").toString("utf8")) as Record<
            string,
            unknown
          >)
        : null

      if (url.pathname === "/new-account") {
        const jwk = prot.jwk!
        const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })
        accountThumbprint = crypto.createHash("sha256").update(canonical, "utf8").digest("base64url")
        res.writeHead(201, {
          "content-type": "application/json",
          location: `${baseOrigin}/acct/1`
        })
        res.end(JSON.stringify({ status: "valid" }))
        return
      }

      if (url.pathname === "/new-order") {
        const id = String(++orderCounter)
        const identifiers = payload?.["identifiers"] as ReadonlyArray<{
          type: string
          value: string
        }>
        const authzIds = identifiers.map((ident, idx) => {
          const aid = `${id}_${idx}`
          authzs.set(aid, {
            status: "pending",
            domain: ident.value,
            token: `tok_${aid}_${crypto.randomBytes(6).toString("hex")}`
          })
          return aid
        })
        orders.set(id, { status: "pending", identifiers, authzIds })
        res.writeHead(201, {
          "content-type": "application/json",
          location: `${baseOrigin}/order/${id}`
        })
        res.end(
          JSON.stringify({
            status: "pending",
            authorizations: authzIds.map((aid) => `${baseOrigin}/authz/${aid}`),
            finalize: `${baseOrigin}/finalize/${id}`
          })
        )
        return
      }

      if (url.pathname.startsWith("/authz/")) {
        const aid = url.pathname.slice("/authz/".length)
        const a = authzs.get(aid)!
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: a.status,
            identifier: { type: "dns", value: a.domain },
            challenges: [
              {
                type: "dns-01",
                status: a.status,
                url: `${baseOrigin}/chal/${aid}`,
                token: a.token
              }
            ]
          })
        )
        return
      }

      if (url.pathname.startsWith("/chal/")) {
        const aid = url.pathname.slice("/chal/".length)
        const a = authzs.get(aid)!
        const clean = a.domain.replace(/^\*\./, "").toLowerCase()
        const fqdn = `_acme-challenge.${clean}`
        const expectedDigest = crypto
          .createHash("sha256")
          .update(`${a.token}.${accountThumbprint}`, "utf8")
          .digest("base64url")
        const present = options.getTxtRecords(fqdn)
        a.status = present.includes(expectedDigest) ? "valid" : "invalid"
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ status: a.status }))
        return
      }

      if (url.pathname.startsWith("/finalize/")) {
        const oid = url.pathname.slice("/finalize/".length)
        const ord = orders.get(oid)!
        const csrDer = Buffer.from(String(payload?.["csr"] ?? ""), "base64url")
        const csrB64 = csrDer
          .toString("base64")
          .replace(/(.{64})/g, "$1\n")
          .trim()
        const csrPem = `-----BEGIN CERTIFICATE REQUEST-----\n${csrB64}\n-----END CERTIFICATE REQUEST-----\n`
        const days = options.certValidityDays?.() ?? 90
        ord.certificatePem = signCsrPemWithLocalTestCa({
          csrPem,
          caKeyPem: options.caKeyPem,
          caCertPem: options.caCertPem,
          days,
          dnsNames: ord.identifiers.map((i) => i.value)
        })
        ord.status = "valid"
        res.writeHead(200, {
          "content-type": "application/json",
          location: `${baseOrigin}/order/${oid}`
        })
        res.end(
          JSON.stringify({
            status: "valid",
            certificate: `${baseOrigin}/cert/${oid}`
          })
        )
        return
      }

      if (url.pathname.startsWith("/order/")) {
        const oid = url.pathname.slice("/order/".length)
        const ord = orders.get(oid)!
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: ord.status,
            ...(ord.certificatePem ? { certificate: `${baseOrigin}/cert/${oid}` } : {})
          })
        )
        return
      }

      if (url.pathname.startsWith("/cert/")) {
        const oid = url.pathname.slice("/cert/".length)
        const ord = orders.get(oid)!
        res.writeHead(200, { "content-type": "application/pem-certificate-chain" })
        res.end(ord.certificatePem ?? "")
        return
      }

      res.writeHead(404)
      res.end()
    })()
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  baseOrigin = `http://127.0.0.1:${port}`

  return {
    directoryUrl: `${baseOrigin}/directory`,
    issuedOrderCount: () => orderCounter,
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

describe("Issue #15035 — Blind TLS Edge, ACME DNS-01 CSR Signer & Host-Identity Proof", () => {
  it("verifies PKCS-10 CSR signatures and rejects SAN spoofing or forged signatures", () => {
    const valid = generateTunnelKeyAndCsr({
      tunnelId: "9f4b21c80e77a3d1",
      baseDomain: "edge.test.local"
    })
    const verified = parseAndVerifyTunnelCsrPem({
      csrPem: valid.csrPem,
      expectedTunnelId: "9f4b21c80e77a3d1",
      expectedBaseDomain: "edge.test.local"
    })
    expect(verified.dnsNames).toEqual([
      "*.9f4b21c80e77a3d1.edge.test.local",
      "9f4b21c80e77a3d1.edge.test.local"
    ])

    // Mismatched tunnelId rejected
    expect(() =>
      parseAndVerifyTunnelCsrPem({
        csrPem: valid.csrPem,
        expectedTunnelId: "0000000000000000",
        expectedBaseDomain: "edge.test.local"
      })
    ).toThrow(/CSR/)

    // Tampered signature byte inside CSR DER rejected
    const flippedDer = Buffer.from(valid.csrDer)
    flippedDer[flippedDer.byteLength - 5]! ^= 0xff
    const badPem = `-----BEGIN CERTIFICATE REQUEST-----\n${flippedDer.toString("base64")}\n-----END CERTIFICATE REQUEST-----\n`
    expect(() =>
      parseAndVerifyTunnelCsrPem({
        csrPem: badPem,
        expectedTunnelId: "9f4b21c80e77a3d1",
        expectedBaseDomain: "edge.test.local"
      })
    ).toThrow()

    // Route capability token verification & route extraction
    const cap = issueTunnelRouteCapability({
      relayHmacSecret: "edge_hmac_secret_1",
      tunnelId: "9f4b21c80e77a3d1"
    })
    expect(
      verifyTunnelRouteCapability({
        tokenOrHeader: `Bearer ${cap}`,
        relayHmacSecret: "edge_hmac_secret_1",
        expectedTunnelId: "9f4b21c80e77a3d1"
      })
    ).toBe(true)
    expect(
      verifyTunnelRouteCapability({
        tokenOrHeader: `Bearer ${cap}`,
        relayHmacSecret: "edge_hmac_secret_1",
        expectedTunnelId: "1111222233334444"
      })
    ).toBe(false)
    expect(
      extractRouteIdFromBridgeHost(
        "c3a0f71b82e4d905.9f4b21c80e77a3d1.edge.test.local",
        "edge.test.local"
      )
    ).toEqual({
      subId: "c3a0f71b82e4d905",
      routeId: "9f4b21c80e77a3d1"
    })
  })

  it("persists 0600 host-identity.json and emits/verifies Ed25519 X-Psionic-Host-Proof on GET /api/health", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-host-id-"))
    const scope = Effect.runSync(Scope.make())
    let server: Awaited<ReturnType<typeof ServerProcess.start>> extends Effect.Effect<infer A, any, any>
      ? A
      : never
    try {
      const id1 = loadOrCreateHostIdentitySync(tmpDir)
      const id2 = loadOrCreateHostIdentitySync(tmpDir)
      expect(id1.publicKeySpkiBase64Url).toBe(id2.publicKeySpkiBase64Url)
      expect(extractEd25519PublicKeyRaw32(id1.publicKeySpkiBase64Url)?.byteLength).toBe(32)
      const mode = fs.statSync(path.join(tmpDir, "host-identity.json")).mode & 0o777
      expect(mode).toBe(0o600)

      server = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: "owner_tok_15035",
          serviceFile: false,
          pairingStateDir: tmpDir
        }).pipe(Scope.provide(scope))
      )

      const challenge = mintHostProofChallengeNonce()
      const healthRes = await fetch(`${server.registration.url}/api/health`, {
        headers: {
          Authorization: "Bearer owner_tok_15035",
          "X-Psionic-Challenge": challenge
        }
      })
      expect(healthRes.status).toBe(200)
      const hostKeyHdr = healthRes.headers.get("x-psionic-host-key")
      const hostProofHdr = healthRes.headers.get("x-psionic-host-proof")
      expect(hostKeyHdr).toBe(id1.publicKeySpkiBase64Url)
      expect(hostProofHdr).toBeTruthy()
      const body = (await healthRes.json()) as { id: string }

      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: id1.publicKeySpkiBase64Url,
          expectedServerId: server.registration.id,
          actualServerId: body.id,
          expectedChallengeNonce: challenge,
          hostProofHeader: hostProofHdr ?? undefined
        })
      ).toBe(true)

      // Replay with different challenge nonce fails closed
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: id1.publicKeySpkiBase64Url,
          expectedServerId: server.registration.id,
          actualServerId: body.id,
          expectedChallengeNonce: mintHostProofChallengeNonce(),
          hostProofHeader: hostProofHdr ?? undefined
        })
      ).toBe(false)

      // Different pinned key (compromised ACME CA / rogue relay) fails closed
      const rogueId = loadOrCreateHostIdentitySync()
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: rogueId.publicKeySpkiBase64Url,
          expectedServerId: server.registration.id,
          actualServerId: body.id,
          expectedChallengeNonce: challenge,
          hostProofHeader: hostProofHdr ?? undefined
        })
      ).toBe(false)

      // Unpinned remote route fails closed
      const manualProof = createHostProofHeaders({
        identity: id1,
        serverId: server.registration.id,
        challengeHeader: challenge
      })
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: undefined,
          expectedServerId: server.registration.id,
          actualServerId: body.id,
          expectedChallengeNonce: challenge,
          hostProofHeader: manualProof["x-psionic-host-proof"]
        })
      ).toBe(false)

      // Pair offer embeds hk=<spkiBase64Url>
      const pairRes = await fetch(`${server.registration.url}/api/pair`, {
        method: "POST",
        headers: {
          Authorization: "Bearer owner_tok_15035",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ port: 49375 })
      })
      const offer = (await pairRes.json()) as { pairUri: string; hostPublicKeySpki: string }
      expect(offer.hostPublicKeySpki).toBe(id1.publicKeySpkiBase64Url)
      expect(new URL(offer.pairUri).searchParams.get("hk")).toBe(id1.publicKeySpkiBase64Url)
    } finally {
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("provisions via ACME DNS-01, enforces CT anti-hijack + stream/rate caps, renews pre-expiry, reconnects with backoff, and reaps idle DNS", async () => {
    expect(computeReconnectBackoffMs(0, { baseDelayMs: 200, jitterRatio: 0 })).toBe(200)
    expect(computeReconnectBackoffMs(3, { baseDelayMs: 200, jitterRatio: 0 })).toBe(1600)

    const testCa = createLocalTestCa()
    const txtRecords = new Map<string, Map<string, string>>()
    const aRecords = new Map<string, ManagedRouteDnsRecord & { fqdn: string; ipv4: string }>()
    let nextDnsId = 1

    const dnsProvider: BlindTlsDnsProvider = {
      async createTxtRecord(fqdn, value) {
        const id = `txt_${nextDnsId++}`
        const bucket = txtRecords.get(fqdn) ?? new Map<string, string>()
        bucket.set(id, value)
        txtRecords.set(fqdn, bucket)
        return id
      },
      async deleteRecord(recordId) {
        for (const [fqdn, bucket] of txtRecords.entries()) {
          bucket.delete(recordId)
          if (bucket.size === 0) txtRecords.delete(fqdn)
        }
        aRecords.delete(recordId)
      },
      async upsertWildcardRouteARecord(wildcardFqdn, ipv4, routeId) {
        for (const existing of aRecords.values()) {
          if (existing.fqdn === wildcardFqdn) return existing.id
        }
        const id = `a_${nextDnsId++}`
        aRecords.set(id, {
          id,
          name: wildcardFqdn,
          fqdn: wildcardFqdn,
          ipv4,
          routeId,
          modifiedAtMs: Date.now()
        })
        return id
      },
      async listManagedRouteARecords() {
        return [...aRecords.values()]
      }
    }

    let certValidityDays = 90
    const acmeServer = await startMockAcmeV2Server({
      caKeyPem: testCa.caKeyPem,
      caCertPem: testCa.caCertPem,
      getTxtRecords: (fqdn) => [...(txtRecords.get(fqdn)?.values() ?? [])],
      certValidityDays: () => certValidityDays
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-edge-e2e-"))
    const edgeDir = path.join(tmpRoot, "edge")
    const clientDir = path.join(tmpRoot, "client")
    const scope = Effect.runSync(Scope.make())

    const acmeSigner = new AcmeDns01Signer({
      directoryUrl: acmeServer.directoryUrl,
      dnsProvider,
      accountFilePath: path.join(edgeDir, "acme-account.json"),
      waitForTxtPropagation: async () => {},
      pollIntervalMs: 50
    })

    const edge = await startBlindTlsEdgeService({
      baseDomain: "edge.test.local",
      relayHmacSecret: "edge_test_hmac_secret",
      acmeSigner,
      dnsProvider,
      edgePublicIpv4: "203.0.113.42",
      stateDir: edgeDir,
      idleRouteDnsTtlMs: 5_000,
      maxStreamsPerRoute: 4,
      streamIdleTimeoutMs: 5_000
    })

    const localDaemon = await Effect.runPromise(
      ServerProcess.start({
        hostname: "127.0.0.1",
        port: 0,
        token: "local_daemon_secret",
        serviceFile: false,
        pairingStateDir: clientDir
      }).pipe(Scope.provide(scope))
    )

    try {
      const endpoint = {
        baseDomain: "edge.test.local",
        controlOrigin: `http://127.0.0.1:${edge.controlPort}`,
        bridgeHost: "127.0.0.1",
        bridgePort: edge.controlPort,
        bridgeTls: false
      }

      // 1. Provision fresh 0600 tunnel.json + verify _acme-challenge TXT records are cleaned up!
      const managed = await startManagedRemoteTunnel({
        stateDir: clientDir,
        localTargetPort: localDaemon.registration.port,
        endpoint,
        reconnectBaseDelayMs: 60,
        reconnectMaxDelayMs: 250
      })

      try {
        expect(acmeServer.issuedOrderCount()).toBe(1)
        expect(txtRecords.size).toBe(0)
        const stored = loadPersistedRemoteTunnelSync(clientDir)!
        expect(stored).toBeDefined()
        expect(fs.statSync(path.join(clientDir, "tunnel.json")).mode & 0o777).toBe(0o600)
        expect(aRecords.size).toBe(1)
        expect([...aRecords.values()][0]!.name).toBe(`*.${stored.routeId}.edge.test.local`)

        // Warm call reuses tunnel.json with 0 new ACME orders
        const warm = await provisionOrReuseRemoteTunnel({
          stateDir: clientDir,
          endpoint
        })
        expect(warm.provisionedFresh).toBe(false)
        expect(acmeServer.issuedOrderCount()).toBe(1)

        // CT-log attacker attempting to re-provision claimed routeId without relayToken gets 401!
        const rogueCsr = generateTunnelKeyAndCsr({
          tunnelId: stored.routeId,
          baseDomain: "edge.test.local"
        })
        const hijackRes = await fetch(`http://127.0.0.1:${edge.controlPort}/v1/tunnel/provision`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tunnelId: stored.routeId,
            csrPem: rogueCsr.csrPem
          })
        })
        expect(hijackRes.status).toBe(401)

        // Live end-to-end HTTPS request through raw blind TLS relay -> workstation TLS 1.3 -> ServerProcess!
        const challenge = mintHostProofChallengeNonce()
        const liveHealth = await new Promise<{
          status: number
          body: string
          hostProof: string | undefined
          hostKey: string | undefined
        }>((resolve, reject) => {
          const req = https.request(
            {
              host: "127.0.0.1",
              port: edge.tlsPort,
              servername: managed.routeHostname,
              path: "/api/health",
              method: "GET",
              ca: testCa.caCertPem,
              headers: {
                Host: "127.0.0.1",
                Authorization: "Bearer local_daemon_secret",
                "X-Psionic-Challenge": challenge
              }
            },
            (res) => {
              const chunks: Array<Buffer> = []
              res.on("data", (c: Buffer) => chunks.push(c))
              res.on("end", () =>
                resolve({
                  status: res.statusCode ?? 0,
                  body: Buffer.concat(chunks).toString("utf8"),
                  hostProof:
                    typeof res.headers["x-psionic-host-proof"] === "string"
                      ? res.headers["x-psionic-host-proof"]
                      : undefined,
                  hostKey:
                    typeof res.headers["x-psionic-host-key"] === "string"
                      ? res.headers["x-psionic-host-key"]
                      : undefined
                })
              )
            }
          )
          req.on("error", reject)
          req.end()
        })
        expect(liveHealth.status).toBe(200)
        expect(
          verifyHostProofHeaders({
            routeIsRemote: true,
            pinnedHostKeySpki: liveHealth.hostKey,
            expectedServerId: localDaemon.registration.id,
            actualServerId: JSON.parse(liveHealth.body).id,
            expectedChallengeNonce: challenge,
            hostProofHeader: liveHealth.hostProof
          })
        ).toBe(true)

        // Pre-expiry renewal keeps the exact same routeHostname while rotating key & cert!
        certValidityDays = 90
        const renewed = await provisionOrReuseRemoteTunnel({
          stateDir: clientDir,
          endpoint,
          renewalLeadMs: 95 * 24 * 60 * 60 * 1000
        })
        expect(renewed.provisionedFresh).toBe(true)
        expect(renewed.record.routeHostname).toBe(stored.routeHostname)
        expect(renewed.record.privateKeyPem).not.toBe(stored.privateKeyPem)
        expect(acmeServer.issuedOrderCount()).toBe(2)

        // Active route is NEVER reaped while connected
        expect(await edge.reapIdleDnsNow()).toBe(0)
        expect(aRecords.size).toBe(1)
      } finally {
        await managed.close()
      }
    } finally {
      await edge.close()
      await acmeServer.close()
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
