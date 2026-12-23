import { execFileSync } from "node:child_process"
import fs from "node:fs"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import {
  AcmeDns01Signer,
  mintHostProofChallengeNonce,
  startBlindTlsEdgeService,
  verifyHostProofHeaders,
  type BlindTlsDnsProvider,
  type MintedPairingOffer
} from "@openagentsinc/agent/server/index.ts"
import { describe, expect, it } from "vitest"
import { formatSubcommandHelp, parseCliArgs } from "../src/cliArgs.ts"
import { runPairMode } from "../src/modes/pairMode.ts"

const IS_CLOUD_BUILD =
  typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && Boolean(__PSIONIC_FEATURE_CLOUD__)

function createSelfSignedLeafForCsr(csrPem: string, dnsNames: ReadonlyArray<string>): {
  readonly caCertPem: string
  readonly chainPem: string
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pair-remote-ca-"))
  try {
    const caKey = path.join(dir, "ca.key")
    const caCrt = path.join(dir, "ca.crt")
    const csrFile = path.join(dir, "req.csr")
    const extFile = path.join(dir, "ext.cnf")
    const leafFile = path.join(dir, "leaf.crt")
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
        caKey,
        "-out",
        caCrt,
        "-days",
        "7",
        "-nodes",
        "-subj",
        "/CN=Psionic Pair Test CA"
      ],
      { stdio: "ignore" }
    )
    fs.writeFileSync(csrFile, csrPem, "utf8")
    fs.writeFileSync(
      extFile,
      `subjectAltName=${dnsNames.map((d) => `DNS:${d}`).join(",")}\n`,
      "utf8"
    )
    execFileSync(
      "/usr/bin/openssl",
      [
        "x509",
        "-req",
        "-in",
        csrFile,
        "-CA",
        caCrt,
        "-CAkey",
        caKey,
        "-CAcreateserial",
        "-out",
        leafFile,
        "-days",
        "30",
        "-sha256",
        "-extfile",
        extFile
      ],
      { stdio: "ignore" }
    )
    const caCertPem = fs.readFileSync(caCrt, "utf8")
    const leafPem = fs.readFileSync(leafFile, "utf8")
    return { caCertPem, chainPem: `${leafPem.trim()}\n${caCertPem.trim()}\n` }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("psi pair --remote & --no-remote (#15035)", () => {
  it("gates --remote / --no-remote cleanly according to __PSIONIC_FEATURE_CLOUD__", () => {
    const pairHelp = formatSubcommandHelp(["pair"])
    if (IS_CLOUD_BUILD) {
      expect(pairHelp).toContain("--remote")
      const withRemote = parseCliArgs(["pair", "--remote", "--once"])
      expect(withRemote.mode).toBe("pair")
      expect(withRemote.pairRemote).toBe(true)

      const withNoRemote = parseCliArgs(["pair", "--no-remote", "--once"])
      expect(withNoRemote.mode).toBe("pair")
      expect(withNoRemote.pairRemote).toBe(false)
    } else {
      expect(pairHelp).not.toContain("--remote")
      const rejected = parseCliArgs(["pair", "--remote"])
      expect(rejected.mode).toBe("error")
    }
  })

  it("provisions 0600 tunnel.json, emits [lan, blind_tunnel] + hk=<spki>, and serves live E2E over blind TLS", async () => {
    if (!IS_CLOUD_BUILD) {
      let errOut = ""
      const code = await runPairMode({
        remote: true,
        once: true,
        writeStderr: (c) => {
          errOut += c
        },
        writeStdout: () => {}
      })
      expect(code).toBe(2)
      expect(errOut).toContain("local-only mode")
      return
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-pair-remote-"))
    const daemonDir = path.join(tmpDir, "daemon")
    const edgeDir = path.join(tmpDir, "edge")
    let latestCaPem = ""

    const noopDns: BlindTlsDnsProvider = {
      createTxtRecord: async () => "txt_1",
      deleteRecord: async () => {},
      upsertWildcardRouteARecord: async () => "a_1",
      listManagedRouteARecords: async () => []
    }
    const stubAcme = {
      async signCsrDer(opts: { csrDer: Buffer; dnsNames: ReadonlyArray<string> }) {
        const b64 = opts.csrDer
          .toString("base64")
          .replace(/(.{64})/g, "$1\n")
          .trim()
        const csrPem = `-----BEGIN CERTIFICATE REQUEST-----\n${b64}\n-----END CERTIFICATE REQUEST-----\n`
        const issued = createSelfSignedLeafForCsr(csrPem, opts.dnsNames)
        latestCaPem = issued.caCertPem
        return {
          certificatePem: issued.chainPem,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
        }
      }
    } as unknown as AcmeDns01Signer

    const edge = await startBlindTlsEdgeService({
      baseDomain: "pair.test.local",
      relayHmacSecret: "pair_edge_secret",
      acmeSigner: stubAcme,
      dnsProvider: noopDns,
      stateDir: edgeDir
    })

    const stopCtrl = new AbortController()
    let outBuf = ""
    let pairTask: Promise<number> | undefined

    try {
      const endpoint = {
        baseDomain: "pair.test.local",
        controlOrigin: `http://127.0.0.1:${edge.controlPort}`,
        bridgeHost: "127.0.0.1",
        bridgePort: edge.controlPort,
        bridgeTls: false
      }

      pairTask = runPairMode({
        cwd: tmpDir,
        homeDir: tmpDir,
        daemonDir,
        port: 0,
        remote: true,
        tunnelEndpoint: endpoint,
        json: true,
        stopSignal: stopCtrl.signal,
        writeStdout: (c) => {
          outBuf += c
        },
        writeStderr: () => {}
      })

      const deadline = Date.now() + 10_000
      while (!outBuf.includes("\n}\n") && Date.now() < deadline) {
        await new Promise<void>((r) => setTimeout(r, 40))
      }
      const offer = JSON.parse(outBuf) as MintedPairingOffer & { ok: boolean; gatewayPort: number }
      expect(offer.ok).toBe(true)
      expect(offer.hostPublicKeySpki.length).toBeGreaterThan(40)
      expect(new URL(offer.pairUri).searchParams.get("hk")).toBe(offer.hostPublicKeySpki)

      const tunnelCand = offer.candidateUrls.find((c) => c.kind === "blind_tunnel")
      expect(tunnelCand).toBeDefined()
      const tunnelHost = new URL(tunnelCand!.url).hostname
      expect(fs.statSync(path.join(daemonDir, "tunnel.json")).mode & 0o777).toBe(0o600)

      // Redeem pair code & verify X-Psionic-Host-Proof over the blind TLS tunnel!
      const httpsPostRedeem = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const postData = JSON.stringify({ code: offer.code, deviceName: "Test iPhone" })
        const req = https.request(
          {
            host: "127.0.0.1",
            port: edge.tlsPort,
            servername: tunnelHost,
            path: "/api/pair/redeem",
            method: "POST",
            ca: latestCaPem,
            headers: {
              Host: tunnelHost,
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(postData))
            }
          },
          (res) => {
            const chunks: Array<Buffer> = []
            res.on("data", (c: Buffer) => chunks.push(c))
            res.on("end", () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") })
            )
          }
        )
        req.on("error", reject)
        req.end(postData)
      })
      expect(httpsPostRedeem.status).toBe(200)
      const redeemed = JSON.parse(httpsPostRedeem.body) as {
        serverId: string
        sessionToken: string
        hostPublicKeySpki: string
      }
      expect(redeemed.hostPublicKeySpki).toBe(offer.hostPublicKeySpki)

      const challenge = mintHostProofChallengeNonce()
      const httpsHealth = await new Promise<{
        status: number
        body: string
        proof: string | undefined
      }>((resolve, reject) => {
        const req = https.request(
          {
            host: "127.0.0.1",
            port: edge.tlsPort,
            servername: tunnelHost,
            path: "/api/health",
            method: "GET",
            ca: latestCaPem,
            headers: {
              Host: tunnelHost,
              Authorization: `Bearer ${redeemed.sessionToken}`,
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
                proof:
                  typeof res.headers["x-psionic-host-proof"] === "string"
                    ? res.headers["x-psionic-host-proof"]
                    : undefined
              })
            )
          }
        )
        req.on("error", reject)
        req.end()
      })
      expect(httpsHealth.status).toBe(200)
      expect(
        verifyHostProofHeaders({
          routeIsRemote: true,
          pinnedHostKeySpki: offer.hostPublicKeySpki,
          expectedServerId: redeemed.serverId,
          actualServerId: JSON.parse(httpsHealth.body).id,
          expectedChallengeNonce: challenge,
          hostProofHeader: httpsHealth.proof
        })
      ).toBe(true)
    } finally {
      stopCtrl.abort()
      if (pairTask) await pairTask
      await edge.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
