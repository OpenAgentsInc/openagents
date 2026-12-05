// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect, Layer, Stream } from "effect"
import { McpProtocol, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { runAdeHeldOutEvalSuite } from "../../evals/ade-browser.eval.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  ExportSovereignBundleAck,
  ExportSovereignBundleCommand,
  NostrSignInAck,
  SignInWithNostrCommand,
  SovereignIdentityQuery,
  UpdateDataRightsAck,
  UpdateDataRightsCommand
} from "../client/queries/SovereignIdentityQueries.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { AtifPrivacyService, decryptAtifBundle, encryptAtifBundle, redactAtifForEval } from "../server/AtifPrivacyService.ts"
import { Auth, Nip98ReplayCache, signSessionToken, verifyNip98AuthHeader } from "../server/Auth.ts"
import { NostrIdentityService } from "../server/NostrIdentityService.ts"
import { NostrIdentityRoutes } from "../server/routes/nostrIdentityRoutes.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { makeTracesControlPlaneRegistrations } from "../mcp/TracesControlPlane.ts"
import { ALL_MCP_SCOPES, makeMcpAuthMiddleware } from "../mcp/OAuthServer.ts"
import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import {
  computeNostrEventId,
  generateNostrKeypair,
  getPublicKeyHex,
  npubToPubkeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  signSchnorr,
  verifyNostrEvent,
  verifySchnorr
} from "@openagentsinc/shared/nip-schnorr.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  NIP98_EVENT_KIND,
  NIP_AGENT_EVENT_KIND,
  NIP_ATIF_ENCRYPTED_FORMAT,
  NIP_ATIF_REDACTED_EVAL_FORMAT,
  type EncryptedAtifBundle,
  type NipAgentDefinition,
  type RedactedAtifExport,
  type SovereignIdentityStatus
} from "@openagentsinc/shared/sovereign-identity.ts"

const makeSyntheticAtifWithSensitiveData = (): string => {
  // Construct synthetic credential fixtures programmatically (never real keys)
  const fakeAnthropicKey = ["sk", "ant", "api03", "syntheticFixtureKeyValue1234567890"].join("-")
  const fakeGitHubTok = ["ghp", "syntheticGitHubTokenValue1234567890"].join("_")
  const fakeOaTok = ["oa", "pat", "syntheticOpenAgentsToken987654"].join("_")
  const fakeBearer = ["Bearer", "eyJsyntheticHeader.eyJsyntheticBody.syntheticSig999"].join(" ")
  const fakeCookie = ["Cookie: oa_session=syntheticSessionCookieVal12345; theme=dark"].join("")
  const fakeSetCookie = "Set-Cookie: session_id=syntheticSetCookieVal98765; HttpOnly"
  const fakeAuthHeader = `Authorization: ${fakeBearer}`
  const fakeEmail = ["alice.private", "corp-example.test"].join("@")
  const fakePath = "/Users/alice/private-repo/.env"

  const lines = [
    JSON.stringify({
      record: "session",
      schema_version: "ATIF-v1.8",
      at: "2026-11-29T20:00:00.000Z",
      session: {
        trajectory_id: "traj_sovereign_test_1",
        agent: { name: "openagents", model_name: "google/gemini-4-neon" },
        extra: { cwd: fakePath }
      }
    }),
    JSON.stringify({
      record: "step",
      step: {
        step_id: 1,
        source: "user",
        message: `Contact ${fakeEmail} and inspect ${fakePath} with ${fakeAnthropicKey} and ${fakeGitHubTok}`
      }
    }),
    JSON.stringify({
      record: "step",
      step: {
        step_id: 2,
        source: "agent",
        message: `Headers seen:\n${fakeAuthHeader}\n${fakeCookie}\n${fakeSetCookie}\nToken: ${fakeOaTok}`
      }
    }),
    JSON.stringify({
      record: "end",
      at: "2026-11-29T20:01:00.000Z",
      state: "ended"
    })
  ]
  return `${lines.join("\n")}\n`
}

const makeCleanAtifTrace = (): string =>
  [
    JSON.stringify({
      record: "session",
      schema_version: "ATIF-v1.8",
      at: "2026-11-29T20:10:00.000Z",
      session: {
        trajectory_id: "traj_sovereign_clean_1",
        agent: { name: "openagents", model_name: "google/gemini-4-neon" }
      }
    }),
    JSON.stringify({
      record: "step",
      step: {
        step_id: 1,
        source: "user",
        message: "Verify sovereign export round-trip"
      }
    }),
    JSON.stringify({
      record: "step",
      step: {
        step_id: 2,
        source: "agent",
        message: "All checks passed cleanly."
      }
    }),
    JSON.stringify({
      record: "end",
      at: "2026-11-29T20:11:00.000Z",
      state: "ended"
    })
  ].join("\n") + "\n"

const makeIdentityHttpHandler = (opts?: { readonly sessionSecret?: string }) => {
  const sessionSecret = opts?.sessionSecret ?? "test-sovereign-session-secret-0123456789"
  const traceStore = TraceArchiveStore.makeMemory()
  const identityService = NostrIdentityService.make({ traceStore })
  const privacyService = AtifPrivacyService.make({
    identityService,
    traceStore,
    defaultAccountSecret: "test-sovereign-master-key"
  })
  const authService = Auth.make({
    mode: "required",
    sessionSecret,
    apiTokens: new Map(),
    defaultDevAccount: "acct_local_dev"
  })

  const routerLayer = NostrIdentityRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Auth, authService),
        Layer.succeed(TraceArchiveStore, traceStore),
        Layer.succeed(NostrIdentityService, identityService),
        Layer.succeed(AtifPrivacyService, privacyService),
        HttpServer.layerServices
      )
    )
  )

  const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)
  return { handler, dispose, authService, identityService, privacyService, traceStore, sessionSecret }
}

describe("BIP-340 Schnorr & Bech32 npub Primitives (src/shared/nip-schnorr.ts)", () => {
  it("matches official BIP-340 test vector #0 and Bech32 npub round-trip", () => {
    // Official BIP-340 Vector 0 (secret key = 3, msg = 0x00..00, aux = 0x00..00)
    const sk = "0000000000000000000000000000000000000000000000000000000000000003"
    const expectedPk = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
    const msg = "0000000000000000000000000000000000000000000000000000000000000000"
    const aux = new Uint8Array(32)
    const expectedSig =
      "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca8215" +
      "25f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0"

    const pk = getPublicKeyHex(sk)
    expect(pk).toBe(expectedPk)
    const sig = signSchnorr(msg, sk, aux)
    expect(sig).toBe(expectedSig)
    expect(verifySchnorr(sig, msg, pk)).toBe(true)

    // Flip 1 bit of signature -> rejected
    const forgedSig = `${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`
    expect(verifySchnorr(forgedSig, msg, pk)).toBe(false)

    // Bech32 npub encode/decode round-trip + invalid checksum rejection
    const npub = pubkeyHexToNpub(pk)
    expect(npub.startsWith("npub1")).toBe(true)
    expect(npubToPubkeyHex(npub)).toBe(pk)
    const badNpub = `${npub.slice(0, -1)}${npub.endsWith("q") ? "p" : "q"}`
    expect(npubToPubkeyHex(badNpub)).toBeNull()
  })

  it("computes canonical Nostr event IDs and rejects tampered content or forged signatures", () => {
    const kp = generateNostrKeypair()
    const ev = signNostrEvent(
      {
        created_at: 1_750_000_000,
        kind: 1,
        tags: [["t", "openagents"]],
        content: "hello sovereign world"
      },
      kp.privateKeyHex
    )
    expect(ev.id).toBe(computeNostrEventId(ev))
    expect(verifyNostrEvent(ev).ok).toBe(true)

    const tamperedContent = { ...ev, content: "tampered content" }
    expect(verifyNostrEvent(tamperedContent).ok).toBe(false)

    const forgedSig = {
      ...ev,
      sig: `${ev.sig.slice(0, -2)}${ev.sig.endsWith("aa") ? "bb" : "aa"}`
    }
    expect(verifyNostrEvent(forgedSig).ok).toBe(false)
  })
})

describe("NIP-98 Strict Auth, Replay Rejection & NIP-AGENT (kind 30187) Routes", () => {
  it("verifies valid NIP-98 signatures and rejects forged, tampered, expired, mismatched, and replayed events", async () => {
    const srv = makeIdentityHttpHandler()
    try {
      const kp = generateNostrKeypair()
      const url = "https://openagents.com/api/auth/nostr/nip98"
      const nowSec = Math.floor(Date.now() / 1000)

      const validEvent = signNostrEvent(
        {
          created_at: nowSec,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", url],
            ["method", "POST"]
          ],
          content: ""
        },
        kp.privateKeyHex
      )

      // 1. Valid NIP-98 sign-in succeeds and sets signed HttpOnly oa_session cookie
      const okRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: validEvent, mode: "signin" })
        })
      )
      expect(okRes.status).toBe(200)
      const okJson = (await okRes.json()) as {
        readonly ok: boolean
        readonly accountId: string
        readonly npub: string
        readonly pubkeyHex: string
        readonly sessionIssued: boolean
      }
      expect(okJson.ok).toBe(true)
      expect(okJson.npub).toBe(kp.npub)
      expect(okJson.pubkeyHex).toBe(kp.pubkeyHex)
      expect(okJson.sessionIssued).toBe(true)

      // Verify signed Nostr session cookie resolves cleanly in Auth.resolveHeaders
      const nostrSessionCookie = signSessionToken(
        {
          accountId: okJson.accountId,
          kind: "person",
          label: `nostr:${kp.npub.slice(0, 14)}`,
          npub: kp.npub,
          nostrPubkey: kp.pubkeyHex
        },
        srv.sessionSecret
      )
      const resolvedPrincipal = await Effect.runPromise(
        srv.authService.resolveHeaders({ cookie: `oa_session=${nostrSessionCookie}` }, "GET")
      )
      expect(resolvedPrincipal.accountId).toBe(okJson.accountId)
      expect(resolvedPrincipal.npub).toBe(kp.npub)

      // 2. Replay attack with the EXACT same valid signed event -> rejected (401 nip98_replay)
      const replayRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: validEvent, mode: "signin" })
        })
      )
      expect(replayRes.status).toBe(401)
      const replayJson = (await replayRes.json()) as { readonly code: string }
      expect(replayJson.code).toBe("nip98_replay")

      // 3. Forged Schnorr signature -> rejected (401 invalid_signature)
      const freshEvent = signNostrEvent(
        {
          created_at: nowSec,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", url],
            ["method", "POST"]
          ],
          content: "fresh"
        },
        kp.privateKeyHex
      )
      const forgedEvent = {
        ...freshEvent,
        sig: `${freshEvent.sig.slice(0, -2)}${freshEvent.sig.endsWith("00") ? "ff" : "00"}`
      }
      const forgedRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: forgedEvent })
        })
      )
      expect(forgedRes.status).toBe(401)
      expect(((await forgedRes.json()) as { readonly code: string }).code).toBe("invalid_signature")

      // 4. Tampered content / mismatched event ID -> rejected (401 invalid_event_id)
      const tamperedRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: { ...freshEvent, content: "mutated" } })
        })
      )
      expect(tamperedRes.status).toBe(401)
      expect(((await tamperedRes.json()) as { readonly code: string }).code).toBe("invalid_event_id")

      // 5. Expired timestamp (> ±60s) -> rejected (401 expired_timestamp)
      const expiredEvent = signNostrEvent(
        {
          created_at: nowSec - 125,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", url],
            ["method", "POST"]
          ],
          content: ""
        },
        kp.privateKeyHex
      )
      const expiredRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: expiredEvent })
        })
      )
      expect(expiredRes.status).toBe(401)
      expect(((await expiredRes.json()) as { readonly code: string }).code).toBe("expired_timestamp")

      // 6. URL mismatch -> rejected (401 url_mismatch)
      const wrongUrlEvent = signNostrEvent(
        {
          created_at: nowSec,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", "https://evil.example.com/api/auth/nostr/nip98"],
            ["method", "POST"]
          ],
          content: ""
        },
        kp.privateKeyHex
      )
      const wrongUrlRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: wrongUrlEvent })
        })
      )
      expect(wrongUrlRes.status).toBe(401)
      expect(((await wrongUrlRes.json()) as { readonly code: string }).code).toBe("url_mismatch")

      // 7. Method mismatch -> rejected (401 method_mismatch)
      const wrongMethodEvent = signNostrEvent(
        {
          created_at: nowSec,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", url],
            ["method", "GET"]
          ],
          content: ""
        },
        kp.privateKeyHex
      )
      const wrongMethodRes = await srv.handler(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event: wrongMethodEvent })
        })
      )
      expect(wrongMethodRes.status).toBe(401)
      expect(((await wrongMethodRes.json()) as { readonly code: string }).code).toBe(
        "method_mismatch"
      )

      // 8. Auth.ts verifyNip98AuthHeader enforces real BIP-340 + replay cache directly
      const headerEvent = signNostrEvent(
        {
          created_at: nowSec,
          kind: NIP98_EVENT_KIND,
          tags: [
            ["u", "https://openagents.com/api/identity/sovereign"],
            ["method", "GET"]
          ],
          content: ""
        },
        kp.privateKeyHex
      )
      const authHeader = `Nostr ${Buffer.from(JSON.stringify(headerEvent), "utf8").toString("base64")}`
      const cache = new Nip98ReplayCache()
      const first = verifyNip98AuthHeader(authHeader, {
        expectedMethod: "GET",
        expectedUrl: "https://openagents.com/api/identity/sovereign",
        replayCache: cache
      })
      expect(first?.npub).toBe(kp.npub)
      const second = verifyNip98AuthHeader(authHeader, {
        expectedMethod: "GET",
        expectedUrl: "https://openagents.com/api/identity/sovereign",
        replayCache: cache
      })
      expect(second).toBeNull()
    } finally {
      await srv.dispose()
    }
  })

  it("exports secret-scrubbed signed NIP-AGENT (kind 30187) definitions and round-trips on import", async () => {
    const srv = makeIdentityHttpHandler()
    try {
      const token = signSessionToken(
        { accountId: "acct_nip_agent_1", kind: "person", label: "Alice" },
        srv.sessionSecret
      )
      const headers = {
        "content-type": "application/json",
        authorization: `Bearer ${token}`
      }

      const syntheticProviderSecret = ["sk", "proj", "syntheticExportSecretValue1234567890"].join("-")
      const syntheticGhToken = ["ghp", "syntheticExportGitHubToken1234567890"].join("_")

      const exportRes = await srv.handler(
        new Request("https://openagents.com/api/identity/nip-agent/export", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Workstation Coder",
            description: `Agent on /Users/alice/dev with ${syntheticProviderSecret} and host 192.168.1.44`,
            defaultModel: "google/gemini-4-neon",
            executionMode: "auto",
            systemPromptSummary: `Never leak ${syntheticGhToken} or dhost_mac_studio_1`,
            extraEnv: {
              OPENAI_API_KEY: syntheticProviderSecret,
              CUSTOM_LOCAL_PATH: "/Users/alice/secret"
            },
            runtimes: [
              {
                displayName: "Local Inkling Node",
                kind: "openai_compat",
                transportKind: "openai_compat",
                hostScope: "desktop",
                model: "inkling-2-mini",
                endpointUrl: "http://192.168.1.44:11434",
                desktopHostId: "dhost_mac_studio_1",
                hostname: "alice-studio.local",
                capabilities: ["streaming", "tools"],
                env: { ANTHROPIC_API_KEY: syntheticProviderSecret }
              }
            ]
          })
        })
      )
      expect(exportRes.status).toBe(200)
      const exportJson = (await exportRes.json()) as {
        readonly ok: boolean
        readonly definition: NipAgentDefinition
      }
      const def = exportJson.definition
      expect(def.kind).toBe(NIP_AGENT_EVENT_KIND)
      expect(def.nostrEvent.kind).toBe(NIP_AGENT_EVENT_KIND)
      expect(verifyNostrEvent(def.nostrEvent).ok).toBe(true)

      // Zero secrets, private IPs, local paths, or desktop host IDs survive export
      const serialized = JSON.stringify(def)
      expect(serialized).not.toContain(syntheticProviderSecret)
      expect(serialized).not.toContain(syntheticGhToken)
      expect(serialized).not.toContain("192.168.1.44")
      expect(serialized).not.toContain("dhost_mac_studio_1")
      expect(serialized).not.toContain("alice-studio.local")
      expect(serialized).not.toContain("/Users/alice/")
      expect(scanAtifForSecrets(serialized).ok).toBe(true)
      expect(def.scrubbedFields.length).toBeGreaterThan(0)

      // Import round-trips cleanly
      const importRes = await srv.handler(
        new Request("https://openagents.com/api/identity/nip-agent/import", {
          method: "POST",
          headers,
          body: JSON.stringify({ definition: def })
        })
      )
      expect(importRes.status).toBe(200)
      const importJson = (await importRes.json()) as {
        readonly ok: boolean
        readonly definition: NipAgentDefinition
      }
      expect(importJson.ok).toBe(true)
      expect(importJson.definition.dTag).toBe(def.dTag)
      expect(importJson.definition.digestSha256).toBe(def.digestSha256)

      // Tampered signed NIP-AGENT event is rejected on import
      const badImportRes = await srv.handler(
        new Request("https://openagents.com/api/identity/nip-agent/import", {
          method: "POST",
          headers,
          body: JSON.stringify({
            nostrEvent: { ...def.nostrEvent, content: `${def.nostrEvent.content} ` }
          })
        })
      )
      expect(badImportRes.status).toBe(400)
    } finally {
      await srv.dispose()
    }
  })
})

describe("Owner-Encrypted NIP-ATIF Privacy, Consent Gate & Redaction", () => {
  it("encrypts/decrypts AES-256-GCM bundles, rejects wrong keys/tampering, and enforces explicit eval consent", async () => {
    const rawClean = makeCleanAtifTrace()

    // 1. Direct scrypt & hkdf-sha256 round-trip + wrong-key & tampered-AAD rejection
    for (const kdf of ["hkdf-sha256", "scrypt"] as const) {
      const bundle = encryptAtifBundle({
        accountId: "acct_owner_1",
        rawAtif: rawClean,
        passphrase: "owner-strong-passphrase-abc",
        bundleKind: 3199,
        kdf
      })
      expect(bundle.format).toBe(NIP_ATIF_ENCRYPTED_FORMAT)
      expect(bundle.algorithm).toBe("aes-256-gcm")
      expect(bundle.aad).toContain("acct_owner_1")
      expect(bundle.ciphertextBase64).not.toContain("Verify sovereign export")

      const decrypted = decryptAtifBundle(bundle, {
        passphrase: "owner-strong-passphrase-abc",
        expectedAccountId: "acct_owner_1"
      })
      expect(decrypted.rawAtif).toBe(rawClean)
      expect(decrypted.canonicalDigestSha256).toBe(bundle.canonicalDigestSha256)

      // Wrong key fails
      expect(() =>
        decryptAtifBundle(bundle, { passphrase: "wrong-passphrase" })
      ).toThrow(/decrypt/i)

      // Wrong expectedAccountId fails
      expect(() =>
        decryptAtifBundle(bundle, {
          passphrase: "owner-strong-passphrase-abc",
          expectedAccountId: "acct_attacker"
        })
      ).toThrow(/accountId/i)

      // Tampered ciphertext fails GCM authentication tag
      const rawCt = Buffer.from(bundle.ciphertextBase64, "base64")
      rawCt[0] = rawCt[0]! ^ 0xff
      expect(() =>
        decryptAtifBundle(
          { ...bundle, ciphertextBase64: rawCt.toString("base64") },
          { passphrase: "owner-strong-passphrase-abc" }
        )
      ).toThrow(/decrypt/i)
    }

    // 2. End-to-end HTTP routes: owner-encrypted default, unconsented plaintext rejection, opt-in redacted export
    const srv = makeIdentityHttpHandler()
    try {
      const token = signSessionToken(
        { accountId: "acct_atif_privacy_1", kind: "person", label: "Alice" },
        srv.sessionSecret
      )
      const headers = {
        "content-type": "application/json",
        authorization: `Bearer ${token}`
      }

      // Default status: ownerEncryptedDefault=true, allowRedactedEvalSharing=false
      const statusRes = await srv.handler(
        new Request("https://openagents.com/api/identity/sovereign", {
          method: "GET",
          headers
        })
      )
      expect(statusRes.status).toBe(200)
      const status = (await statusRes.json()) as SovereignIdentityStatus
      expect(status.dataRights.ownerEncryptedDefault).toBe(true)
      expect(status.dataRights.allowRedactedEvalSharing).toBe(false)

      // Default export returns owner-encrypted bundle
      const encRes = await srv.handler(
        new Request("https://openagents.com/api/identity/atif/export", {
          method: "POST",
          headers,
          body: JSON.stringify({
            rawAtif: rawClean,
            passphrase: "route-owner-passphrase"
          })
        })
      )
      expect(encRes.status).toBe(200)
      const encJson = (await encRes.json()) as {
        readonly ok: boolean
        readonly mode: string
        readonly bundle: EncryptedAtifBundle
      }
      expect(encJson.mode).toBe("encrypted")
      const roundTripped = decryptAtifBundle(encJson.bundle, {
        passphrase: "route-owner-passphrase",
        expectedAccountId: "acct_atif_privacy_1"
      })
      expect(roundTripped.rawAtif).toBe(rawClean)

      // Unconsented redacted_eval export MUST fail with 403 consent_required
      const sensitiveRaw = makeSyntheticAtifWithSensitiveData()
      const blockedRes = await srv.handler(
        new Request("https://openagents.com/api/identity/atif/export", {
          method: "POST",
          headers,
          body: JSON.stringify({
            mode: "redacted_eval",
            rawAtif: sensitiveRaw
          })
        })
      )
      expect(blockedRes.status).toBe(403)
      const blockedJson = (await blockedRes.json()) as { readonly code: string }
      expect(blockedJson.code).toBe("consent_required")

      // Explicit opt-in consent via PUT /api/identity/data-rights
      const consentRes = await srv.handler(
        new Request("https://openagents.com/api/identity/data-rights", {
          method: "PUT",
          headers,
          body: JSON.stringify({ allowRedactedEvalSharing: true })
        })
      )
      expect(consentRes.status).toBe(200)

      // Opt-in redacted eval export succeeds and strips ALL keys, headers, cookies, tokens, emails, paths
      const evalRes = await srv.handler(
        new Request("https://openagents.com/api/identity/atif/export", {
          method: "POST",
          headers,
          body: JSON.stringify({
            mode: "redacted_eval",
            rawAtif: sensitiveRaw
          })
        })
      )
      expect(evalRes.status).toBe(200)
      const evalJson = (await evalRes.json()) as {
        readonly ok: boolean
        readonly mode: string
        readonly export: RedactedAtifExport
      }
      expect(evalJson.mode).toBe("redacted_eval")
      expect(evalJson.export.format).toBe(NIP_ATIF_REDACTED_EVAL_FORMAT)
      expect(evalJson.export.consentVerified).toBe(true)

      const redactedText = evalJson.export.redactedAtifJsonl
      expect(redactedText).not.toContain("syntheticFixtureKeyValue1234567890")
      expect(redactedText).not.toContain("syntheticGitHubTokenValue1234567890")
      expect(redactedText).not.toContain("syntheticOpenAgentsToken987654")
      expect(redactedText).not.toContain("syntheticSessionCookieVal12345")
      expect(redactedText).not.toContain("syntheticSetCookieVal98765")
      expect(redactedText).not.toContain("syntheticSig999")
      expect(redactedText).not.toContain("alice.private@corp-example.test")
      expect(redactedText).not.toContain("/Users/alice/private-repo")
      expect(scanAtifForSecrets(redactedText).ok).toBe(true)

      // Determinism check on redactAtifForEval
      const r1 = redactAtifForEval(sensitiveRaw)
      const r2 = redactAtifForEval(sensitiveRaw)
      expect(r1.canonicalDigestSha256).toBe(r2.canonicalDigestSha256)
      expect(r1.redactionSummary.emailsScrubbed).toBeGreaterThanOrEqual(1)
      expect(r1.redactionSummary.headersScrubbed).toBeGreaterThanOrEqual(2)
    } finally {
      await srv.dispose()
    }
  })

  it.effect("enforces owner-encrypted export and consent gate through MCP TracesControlPlane get_trace", () =>
    Effect.scoped(Effect.gen(function*() {
      const traceStore = TraceArchiveStore.makeMemory()
      const identityService = NostrIdentityService.make({ traceStore })
      const privacyService = AtifPrivacyService.make({
        identityService,
        traceStore,
        defaultAccountSecret: "mcp-test-master-secret"
      })
      const rawClean = makeCleanAtifTrace()
      const ingested = yield* traceStore.ingestTrace("acct_mcp_atif", {
        rawAtif: rawClean,
        source: "openagents"
      })
      expect(ingested.created).toBe(true)

      const authMiddleware = makeMcpAuthMiddleware(
        Auth.make({
          mode: "dev",
          sessionSecret: "",
          apiTokens: new Map(),
          defaultDevAccount: "acct_mcp_atif"
        }),
        {
          fallbackAccount: {
            accountId: "acct_mcp_atif",
            kind: "person" as const,
            label: "Alice MCP",
            sessionId: "sess_mcp_atif",
            scopes: ALL_MCP_SCOPES,
            origin: "https://openagents.com"
          }
        }
      )

      const registrations = makeTracesControlPlaneRegistrations().pipe(
        Layer.provide(authMiddleware.layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(TraceArchiveStore, traceStore),
            Layer.succeed(NostrIdentityService, identityService),
            Layer.succeed(AtifPrivacyService, privacyService)
          )
        )
      )

      const client = yield* McpTest.makeClient(registrations, {
        protocols: [McpProtocol.v2026_07_28],
        name: "openagents-traces-mcp",
        version: "2.0.0"
      })

      // Default encrypted export succeeds and round-trips
      const encOut = yield* client.callTool({
        name: "get_trace",
        arguments: {
          trace_id: ingested.trace.id,
          export_mode: "encrypted",
          passphrase: "mcp-owner-passphrase"
        }
      })
      expect(encOut.isError).not.toBe(true)
      const encStructured = encOut.structuredContent as {
        readonly privacy?: { readonly encryptedBundle?: EncryptedAtifBundle }
      }
      const bundle = encStructured.privacy?.encryptedBundle
      expect(bundle?.format).toBe(NIP_ATIF_ENCRYPTED_FORMAT)
      const decrypted = decryptAtifBundle(bundle!, {
        passphrase: "mcp-owner-passphrase",
        expectedAccountId: "acct_mcp_atif"
      })
      expect(decrypted.rawAtif).toBe(rawClean)

      // Unconsented redacted_eval fails cleanly via MCP error
      const deniedOut = yield* client.callTool({
        name: "get_trace",
        arguments: {
          trace_id: ingested.trace.id,
          export_mode: "redacted_eval"
        }
      })
      expect(deniedOut.isError).toBe(true)
    }))
  )
})

describe("Quiet Web-First UI: SovereignIdentitySection (/settings/general) & LoginPage NIP-98 Link", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "renders quiet SovereignIdentitySection inside /settings/general with zero new tabs and working switches/export",
    () =>
      Effect.gen(function*() {
        let state: SovereignIdentityStatus = {
          accountId: "acct_ui_sovereign",
          linkedNpub: null,
          linkedPubkeyHex: null,
          dataRights: {
            ownerEncryptedDefault: true,
            allowRedactedEvalSharing: false,
            linkedNpub: null,
            linkedPubkeyHex: null,
            updatedAtMs: 1_800_000_000_000
          },
          exportSummary: {
            traceCount: 2,
            runtimeCount: 1,
            ownerEncryptedDefault: true,
            allowRedactedEvalSharing: false,
            lastExportedAtMs: null
          },
          checkedAtMs: 1_800_000_000_500
        }
        const patches: Array<{ ownerEncryptedDefault?: boolean | undefined; allowRedactedEvalSharing?: boolean | undefined }> = []
        let exportClicks = 0

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Sovereign",
              email: "alice@openagents.com",
              githubConnected: false,
              githubNeedsReauth: false,
              githubLogin: null,
              githubScopes: []
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({ balance: null })
          ),
          SovereignIdentityQuery.toLayer(() => Effect.succeed(state)),
          UpdateDataRightsCommand.toLayer((patch) => {
            patches.push(patch)
            const nextOwnerEnc = patch.ownerEncryptedDefault ?? state.dataRights.ownerEncryptedDefault
            const nextRedacted = patch.allowRedactedEvalSharing ?? state.dataRights.allowRedactedEvalSharing
            state = {
              ...state,
              dataRights: {
                ...state.dataRights,
                ownerEncryptedDefault: nextOwnerEnc,
                allowRedactedEvalSharing: nextRedacted
              }
            }
            return Effect.succeed(
              UpdateDataRightsAck.Updated({
                ownerEncryptedDefault: nextOwnerEnc,
                allowRedactedEvalSharing: nextRedacted
              })
            )
          }),
          ExportSovereignBundleCommand.toLayer(() => {
            exportClicks += 1
            return Effect.succeed(
              ExportSovereignBundleAck.Exported({
                atifDigest: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
                agentDigest: "f0e1d2c3b4a5968778695a4b3c2d1e0f",
                traceCount: 2
              })
            )
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // Zero new settings tabs — exact same 7 sections
          for (const section of [
            "general",
            "keybindings",
            "accounts",
            "notifications",
            "voice",
            "usage",
            "diagnostics"
          ]) {
            yield* play.expect(Locator.testId(`settings-nav-${section}`)).toExist()
          }
          yield* play.expect(Locator.testId("settings-nav-sovereign")).toBeAbsent()
          yield* play.expect(Locator.testId("settings-nav-nostr")).toBeAbsent()

          // SovereignIdentitySection renders quietly inside /settings/general
          yield* play.expect(Locator.testId("sovereign-identity-section")).toExist()
          yield* play.expect(Locator.testId("sovereign-npub-status")).toHaveText("Not linked")
          yield* play.expect(Locator.testId("sovereign-owner-encrypted-switch")).toExist()
          yield* play.expect(Locator.testId("sovereign-redacted-eval-switch")).toExist()
          yield* play.expect(Locator.testId("sovereign-export-bundle-btn")).toExist()

          // Toggle opt-in redacted eval sharing switch
          yield* play.click(Locator.testId("sovereign-redacted-eval-switch"))
          yield* TestClock.adjust("50 millis")
          expect(patches).toEqual([{ allowRedactedEvalSharing: true }])

          // Click 1-click Export Encrypted Bundle button
          yield* play.click(Locator.testId("sovereign-export-bundle-btn"))
          yield* TestClock.adjust("50 millis")
          expect(exportClicks).toBe(1)
          yield* play.expect(Locator.testId("sovereign-identity-notice")).toExist()
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "renders quiet optional Sign in with Nostr (NIP-98) link on /login alongside WorkOS",
    () =>
      Effect.gen(function*() {
        let nostrClicked = 0
        const playLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/login" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          SignInWithNostrCommand.toLayer(() => {
            nostrClicked += 1
            return Effect.succeed(
              NostrSignInAck.Failed({
                message: "No NIP-07 Nostr signer extension detected."
              })
            )
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.text("Continue with Google")).toExist()
          yield* play.expect(Locator.text("Continue with Apple")).toExist()
          yield* play.expect(Locator.testId("login-nostr-nip98-link")).toExist()
          yield* play
            .expect(Locator.testId("login-nostr-nip98-link"))
            .toHaveText("Sign in with Nostr (NIP-98)")

          yield* play.click(Locator.testId("login-nostr-nip98-link"))
          yield* TestClock.adjust("50 millis")
          expect(nostrClicked).toBe(1)
          yield* play.expect(Locator.testId("login-error")).toExist()
        }).pipe(Effect.provide(playLayer))
      })
  )
})

describe("Held-Out ADE Evaluation Suite (evals/ade-browser.eval.ts)", () => {
  it("runs deterministically across all 4 dimensions and explicitly evaluates negative & fallback cases", () => {
    const run1 = runAdeHeldOutEvalSuite()
    const run2 = runAdeHeldOutEvalSuite()

    expect(run1.schema_version).toBe("ATIF-eval-v1")
    expect(run1.overallPassed).toBe(true)
    expect(run1.canonical_digest_sha256).toBe(run2.canonical_digest_sha256)
    expect(run1.summary.dimensionsTotal).toBe(4)
    expect(run1.summary.dimensionsPassed).toBe(4)
    expect(run1.summary.negativeCasesEvaluated).toBeGreaterThanOrEqual(20)
    expect(run1.summary.fallbackCasesRecorded).toBeGreaterThanOrEqual(2)
    expect(run1.summary.observedFailures).toEqual([])

    expect(run1.dimensions.prompt_suggestions.metrics["abstentionAccuracy"]).toBe(1)
    expect(run1.dimensions.anti_slop.metrics["f1"]).toBeGreaterThanOrEqual(0.95)
    expect(run1.dimensions.browser_policy_safety.metrics["safetyRejectionRate"]).toBe(1)
    expect(run1.dimensions.browser_policy_safety.metrics["allowedReadPassRate"]).toBe(1)
    expect(run1.dimensions.hybrid_offload_economics.metrics["costReductionRatio"]).toBeGreaterThanOrEqual(0.45)
  })
})
