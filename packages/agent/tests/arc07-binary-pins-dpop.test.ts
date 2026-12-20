import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  acceptProgramBinaryPin,
  BINARY_PINS_SCHEMA_VERSION,
  BinaryPinDriftError,
  clearBinaryPinsMemoryCacheForTests,
  listAcceptedProgramPins,
  loadBinaryPinsDocumentSync,
  PINNED_HOST_BINARY_NAMES,
  verifyOrPinHostBinarySync,
  verifyProgramBinaryPin
} from "../src/sandbox/binaryPins.ts"
import {
  ID_JAG_TOKEN_TYPE,
  JWT_BEARER_GRANT_TYPE,
  TOKEN_EXCHANGE_GRANT_TYPE,
  verifyDpopProof
} from "../src/sandbox/oauthDpopIdJag.ts"
import { makePluginAccountBroker } from "../src/sandbox/pluginAccountBroker.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearBinaryPinsMemoryCacheForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ARC-07 (#14950) — Generalized binaryPins TOFU & Shared DPoP / id-jag Broker", () => {
  it("keeps the 5 built-in host binaries while supporting custom program TOFU, drift refusal, and acceptProgramBinaryPin re-trust", () => {
    expect(PINNED_HOST_BINARY_NAMES).toEqual(["sandbox-exec", "bwrap", "git", "gh", "socat"])

    const tmp = makeTempDir("arc07-pins-")
    const binDir = path.join(tmp, "bin")
    const trojanDir = path.join(tmp, "trojan")
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(trojanDir, { recursive: true })
    const pinsFilePath = path.join(tmp, "binary-pins.json")

    const mockGit = path.join(binDir, "git")
    fs.writeFileSync(mockGit, "#!/bin/sh\necho git-v1\n", { mode: 0o755 })
    fs.chmodSync(mockGit, 0o755)

    const customExe = path.join(binDir, "custom-tool")
    fs.writeFileSync(customExe, "#!/bin/sh\necho custom-v1\n", { mode: 0o755 })
    fs.chmodSync(customExe, 0o755)

    // 1. Built-in system binary TOFU continues working unchanged
    const gitRes = verifyOrPinHostBinarySync("git", {
      pinsFilePath,
      pathEnv: binDir,
      useStandardFallbacks: false
    })
    expect(gitRes?.status).toBe("pinned_tofu")

    // 2. requireExplicitAccept refuses unpinned custom program before acceptance
    expect(() =>
      verifyProgramBinaryPin("custom-tool", customExe, {
        pinsFilePath,
        requireExplicitAccept: true
      })
    ).toThrowError(BinaryPinDriftError)

    // 3. First-use TOFU pins custom program with canonical realpath + SHA-256 + stat metadata
    const tofuRes = verifyProgramBinaryPin("custom-tool", customExe, { pinsFilePath })
    expect(tofuRes?.status).toBe("pinned_tofu")
    expect(tofuRes?.record.realpath).toBe(fs.realpathSync.native(customExe))
    expect(tofuRes?.record.sha256).toMatch(/^[0-9a-f]{64}$/)

    // 4. Steady-state stat cache verification (<1ms fast path, 0 re-hashing)
    const cachedRes = verifyProgramBinaryPin("custom-tool", customExe, { pinsFilePath })
    expect(cachedRes?.status).toBe("verified_stat_cache")
    expect(cachedRes?.rehashed).toBe(false)

    const rawDoc = loadBinaryPinsDocumentSync(pinsFilePath)
    expect(rawDoc.schema).toBe(BINARY_PINS_SCHEMA_VERSION)
    expect(rawDoc.pins.git?.realpath).toBe(fs.realpathSync.native(mockGit))
    expect(rawDoc.programs?.["custom-tool"]?.sha256).toBe(tofuRes?.record.sha256)
    if (process.platform !== "win32") {
      expect(fs.statSync(pinsFilePath).mode & 0o777).toBe(0o600)
    }

    // 5. Trojan $PATH realpath drift is refused fail-closed
    const trojanExe = path.join(trojanDir, "custom-tool")
    fs.writeFileSync(trojanExe, "#!/bin/sh\necho trojan\n", { mode: 0o755 })
    fs.chmodSync(trojanExe, 0o755)
    let pathDriftErr: BinaryPinDriftError | undefined
    try {
      verifyProgramBinaryPin("custom-tool", undefined, {
        pinsFilePath,
        pathEnv: `${trojanDir}${path.delimiter}${binDir}`,
        useStandardFallbacks: false
      })
    } catch (err) {
      pathDriftErr = err as BinaryPinDriftError
    }
    expect(pathDriftErr).toBeInstanceOf(BinaryPinDriftError)
    expect(pathDriftErr?.reason).toBe("realpath_mismatch")

    // 6. In-place SHA-256 digest mutation is refused until explicitly re-accepted
    fs.writeFileSync(customExe, "#!/bin/sh\necho custom-v2-mutated\n", { mode: 0o755 })
    fs.chmodSync(customExe, 0o755)
    let shaDriftErr: BinaryPinDriftError | undefined
    try {
      verifyProgramBinaryPin("custom-tool", customExe, { pinsFilePath })
    } catch (err) {
      shaDriftErr = err as BinaryPinDriftError
    }
    expect(shaDriftErr).toBeInstanceOf(BinaryPinDriftError)
    expect(shaDriftErr?.reason).toBe("sha256_mismatch")

    // 7. Explicit acceptProgramBinaryPin updates pin and restores verification
    const reaccepted = acceptProgramBinaryPin("custom-tool", customExe, { pinsFilePath })
    expect(reaccepted.record.sha256).not.toBe(tofuRes?.record.sha256)
    const afterAccept = verifyProgramBinaryPin("custom-tool", customExe, { pinsFilePath })
    expect(afterAccept?.status).toBe("verified_stat_cache")

    const listed = listAcceptedProgramPins({ pinsFilePath })
    expect(listed.map((e) => e.programName)).toEqual(["custom-tool"])
  })

  it("performs RFC 8693 id-jag + RFC 9449 DPoP nonce-retried token exchange in PluginAccountBroker and injects DPoP-bound outbound headers", async () => {
    const seenJtis = new Set<string>()
    const serverNonce = "arc07_dpop_nonce_v1"
    let mcpTokenRequests = 0

    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        void (async () => {
          const body = Buffer.concat(chunks).toString("utf8")
          const form = new URLSearchParams(body)
          const url = new URL(req.url ?? "/", `http://${req.headers.host}`)

          if (url.pathname === "/idp/token") {
            expect(form.get("grant_type")).toBe(TOKEN_EXCHANGE_GRANT_TYPE)
            expect(form.get("requested_token_type")).toBe(ID_JAG_TOKEN_TYPE)
            expect(form.get("subject_token")).toBe("enterprise_oidc_subject_token")
            res.setHeader("content-type", "application/json")
            res.end(
              JSON.stringify({
                access_token: "enterprise_signed_id_jag_jwt",
                issued_token_type: ID_JAG_TOKEN_TYPE,
                token_type: "N_A",
                expires_in: 60
              })
            )
            return
          }

          if (url.pathname === "/mcp-as/token") {
            mcpTokenRequests += 1
            const dpopHeader = typeof req.headers["dpop"] === "string" ? req.headers["dpop"] : ""
            const verified = await Effect.runPromise(
              Effect.result(
                verifyDpopProof({
                  proofJwt: dpopHeader,
                  expectedMethod: "POST",
                  expectedUrl: `http://${req.headers.host}/mcp-as/token`,
                  expectedNonce: serverNonce,
                  seenJtis
                })
              )
            )
            if (verified._tag === "Failure") {
              res.statusCode = 400
              res.setHeader("content-type", "application/json")
              res.setHeader("dpop-nonce", serverNonce)
              res.end(JSON.stringify({ error: "use_dpop_nonce" }))
              return
            }

            expect(form.get("grant_type")).toBe(JWT_BEARER_GRANT_TYPE)
            expect(form.get("assertion")).toBe("enterprise_signed_id_jag_jwt")
            res.setHeader("content-type", "application/json")
            res.setHeader("dpop-nonce", serverNonce)
            res.end(
              JSON.stringify({
                access_token: "dpop_bound_enterprise_mcp_secret_token",
                token_type: "DPoP",
                expires_in: 300,
                scope: "mcp:read mcp:write"
              })
            )
            return
          }

          res.statusCode = 404
          res.end()
        })()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const addr = server.address() as { readonly port: number }
    const origin = `http://127.0.0.1:${addr.port}`

    const broker = makePluginAccountBroker({ allowEncryptedFallback: true })
    try {
      broker.setPluginGrant({
        pluginId: "acme/enterprise-connector",
        releaseDigest: "a".repeat(64),
        grantedScopes: ["mcp:read", "mcp:write"],
        allowedHosts: ["127.0.0.1"],
        maxCallMsat: 0,
        maxTurnUsdMicros: 0,
        approvedCapabilities: [],
        grantedAtMs: Date.now()
      })

      const exchanged = await Effect.runPromise(
        broker
          .exchangeIdJagAccountProfileEffect({
            pluginId: "acme/enterprise-connector",
            profileId: "work",
            idpTokenEndpoint: `${origin}/idp/token`,
            mcpAsIssuer: origin,
            mcpTokenEndpoint: `${origin}/mcp-as/token`,
            resourceUrl: `${origin}/mcp`,
            subjectToken: "enterprise_oidc_subject_token",
            idpClientId: "enterprise-idp-client",
            mcpClientId: "psionic-cli-client",
            scopes: ["mcp:read", "mcp:write"],
            bindDpop: true,
            persistToKeychain: false,
            setActive: true
          })
          .pipe(Effect.provide(FetchHttpClient.layer))
      )

      expect(mcpTokenRequests).toBe(2)
      expect(exchanged.token.tokenType).toBe("DPoP")
      expect(exchanged.dpopJkt).toBeDefined()
      expect(exchanged.profile.dpopJkt).toBe(exchanged.dpopJkt)

      // Child placeholder env contains zero plaintext tokens
      const childEnv = broker.buildChildPlaceholderEnv("acme/enterprise-connector")
      expect(JSON.stringify(childEnv)).not.toContain("dpop_bound_enterprise_mcp_secret_token")

      // Outbound headers inject DPoP token + fresh RFC 9449 DPoP proof bound via `ath` & `jkt`
      const outbound = broker.resolveOutboundHeaders({
        pluginId: "acme/enterprise-connector",
        targetHost: "127.0.0.1",
        method: "POST",
        targetUrl: `${origin}/mcp?cursor=1`
      })
      expect(outbound.profileId).toBe("work")
      expect(outbound.injectedHeaders["Authorization"]).toBe(
        "DPoP dpop_bound_enterprise_mcp_secret_token"
      )
      const resourceProof = await Effect.runPromise(
        verifyDpopProof({
          proofJwt: outbound.injectedHeaders["DPoP"],
          expectedMethod: "POST",
          expectedUrl: `${origin}/mcp`,
          accessToken: "dpop_bound_enterprise_mcp_secret_token",
          expectedJkt: exchanged.dpopJkt,
          expectedNonce: serverNonce,
          seenJtis
        })
      )
      expect(resourceProof.jkt).toBe(exchanged.dpopJkt)
    } finally {
      broker.dispose()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
