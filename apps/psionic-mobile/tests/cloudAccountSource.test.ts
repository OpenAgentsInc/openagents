import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import {
  encodeMirrorBase64Url,
  makeCanonicalOriginKey,
  sealOa3eV3Json
} from "@openagentsinc/shared/cloud-mirror.ts"
import { PsionicMobileApp, setMobileCloudAccountSourceForTest } from "../src/App.ts"
import type { MobileCloudVaultRecord } from "../src/bridge.ts"
import { CloudAccountSource } from "../src/cloudSource.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")

afterEach(() => {
  setMobileCloudAccountSourceForTest(new CloudAccountSource())
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
})

describe("CloudAccountSource & Darklit v2 Mode-2 Cloud Sync (#15046)", () => {
  it("makes ZERO network requests to openagents.com when Mode-2 Cloud Sync is logged out", async () => {
    const networkUrls: Array<string> = []
    let storedVault: MobileCloudVaultRecord | null = null

    const source = new CloudAccountSource({
      fetchImpl: async (input) => {
        networkUrls.push(String(input))
        throw new Error("Unexpected network request in Mode 1")
      },
      invokeRpc: async (method, params) => {
        if (method === "auth.cloudVault") {
          if (params?.vaultAction === "set") storedVault = params.cloudVault ?? null
          if (params?.vaultAction === "clear") storedVault = null
          return { ok: true, cloudVault: storedVault }
        }
        return { ok: true }
      }
    })

    const account = await source.hydrateFromVault()
    expect(account.loggedIn).toBe(false)
    expect(account.usdCreditsFormatted).toBe("$0.00")

    const refreshed = await source.refreshCloudSessions()
    expect(refreshed.mirroredSessions).toEqual([])
    expect(refreshed.cloudSandboxSessions).toEqual([])
    expect(networkUrls).toHaveLength(0)
  })

  it("completes WorkOS PKCE login via auth.startOAuthPkce, persists Keychain vault, and formats USD credits", async () => {
    let storedVault: MobileCloudVaultRecord | null = null
    let capturedCodeVerifier = ""

    const source = new CloudAccountSource({
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url.endsWith("/api/auth/workos/config")) {
          return new Response(
            JSON.stringify({ enabled: true, client_id: "client_workos_test_123" }),
            { status: 200 }
          )
        }
        if (url.endsWith("/api/auth/workos/exchange")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            readonly code: string
            readonly code_verifier: string
          }
          expect(body.code).toBe("wos_auth_code_abc")
          capturedCodeVerifier = body.code_verifier
          return new Response(
            JSON.stringify({
              ok: true,
              access_token: "oa_at_pkce_mobile_1",
              refresh_token: "oa_rt_pkce_mobile_1",
              expires_in: 3600
            }),
            { status: 200 }
          )
        }
        if (url.endsWith("/api/auth/me")) {
          return new Response(
            JSON.stringify({
              authenticated: true,
              accountId: "wos_mobile_user_1",
              email: "mobile@openagents.com",
              label: "Mobile Dev",
              credits: { balanceUsdMicros: 14_250_000 }
            }),
            { status: 200 }
          )
        }
        if (url.endsWith("/api/v1/cloud-mirror/key-ring")) {
          return new Response(JSON.stringify({ ok: true, keyRing: null }), { status: 200 })
        }
        if (url.endsWith("/api/auth/revoke")) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        return new Response("not found", { status: 404 })
      },
      invokeRpc: async (method, params) => {
        if (method === "auth.startOAuthPkce") {
          const authUrl = new URL(params?.authorizeUrl ?? "")
          expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256")
          const state = authUrl.searchParams.get("state") ?? ""
          expect(state.startsWith("oa_mobile:psioniccode:")).toBe(true)
          return {
            ok: true,
            callbackUrl: `psioniccode://oauth-callback?state=${encodeURIComponent(state)}&code=wos_auth_code_abc`
          }
        }
        if (method === "auth.cloudVault") {
          if (params?.vaultAction === "set") storedVault = params.cloudVault ?? null
          if (params?.vaultAction === "clear") storedVault = null
          return { ok: true, cloudVault: storedVault }
        }
        return { ok: true }
      }
    })

    const loggedIn = await source.loginWithWorkosPkce()
    expect(loggedIn.loggedIn).toBe(true)
    expect(loggedIn.email).toBe("mobile@openagents.com")
    expect(loggedIn.usdCreditsFormatted).toBe("$14.25")
    expect(capturedCodeVerifier.length).toBeGreaterThanOrEqual(42)
    expect((storedVault as MobileCloudVaultRecord | null)?.accessToken).toBe("oa_at_pkce_mobile_1")

    const loggedOut = await source.logout()
    expect(loggedOut.loggedIn).toBe(false)
    expect(storedVault).toBeNull()
  })

  it("enforces Darklit v2 copy, USD-only currency, and zero hex literals in cloudSource.ts and cloudSyncUi.ts", () => {
    const uiSrc = fs.readFileSync(path.resolve(__dirname, "../src/cloudSyncUi.ts"), "utf8")
    const sourceSrc = fs.readFileSync(path.resolve(__dirname, "../src/cloudSource.ts"), "utf8")
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../src/App.ts"), "utf8")

    expect(uiSrc).toContain('"Log in"')
    expect(uiSrc).toContain('"Log out"')
    expect(uiSrc).toContain('"Continue in Cloud"')
    expect(uiSrc.toLowerCase()).not.toContain("sign in")
    expect(uiSrc.toLowerCase()).not.toContain("sats")
    expect(uiSrc.toLowerCase()).not.toContain("bitcoin")
    expect(uiSrc.toLowerCase()).not.toContain("lightning")
    expect(/#[0-9a-fA-F]{3,8}\b/.test(uiSrc)).toBe(false)
    expect(/#[0-9a-fA-F]{3,8}\b/.test(sourceSrc)).toBe(false)
    expect(/#[0-9a-fA-F]{3,8}\b/.test(appSrc)).toBe(false)
  })

  it("deduplicates online paired vs OA3E v3 mirrored sessions in PsionicMobileApp and runs lid-closed Continue in Cloud", async () => {
    const mirrorKey32 = new Uint8Array(32).fill(7)
    const mirrorKeyB64 = encodeMirrorBase64Url(mirrorKey32)
    let laptopOnline = true
    let continuedCalls = 0

    const laptopServer = http.createServer((req, res) => {
      if (!laptopOnline) {
        res.destroy()
        return
      }
      res.setHeader("content-type", "application/json")
      if (req.url === "/api/health") {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true, id: "srv_laptop_1" }))
        return
      }
      if (req.url === "/api/session") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: "ses_dedupe_1",
                title: "Refactor Cloud Mirror",
                status: "idle",
                model: "psionic/inkling-mini",
                cwd: "/Users/dev/openagents",
                updatedAt: "2026-12-23T11:00:00Z",
                turns: 2,
                latestSeq: 4,
                pendingApprovals: []
              }
            ]
          })
        )
        return
      }
      if (req.url?.startsWith("/api/catalog/session")) {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      res.writeHead(404)
      res.end("{}")
    })
    await new Promise<void>((resolve) => laptopServer.listen(0, "127.0.0.1", () => resolve()))
    const laptopPort = (laptopServer.address() as net.AddressInfo).port
    const laptopOrigin = `http://127.0.0.1:${laptopPort}`

    try {
      const canonicalKey = makeCanonicalOriginKey("srv_laptop_1", "ses_dedupe_1")
      const sealedSummary = await sealOa3eV3Json({
        sessionId: canonicalKey,
        seq: 4,
        sessionKey32: mirrorKey32,
        value: {
          schema: "oa.cloud_mirror.summary.v1",
          title: "Refactor Cloud Mirror",
          cwd: "/Users/dev/openagents",
          model: "psionic/inkling-mini",
          status: "idle",
          turns: 2,
          latestSeq: 4,
          updatedAt: "2026-12-23T11:00:00Z"
        }
      })
      const oa3eSummaryWire = sealedSummary.wireBase64Url
      const sealedTranscript = await sealOa3eV3Json({
        sessionId: canonicalKey,
        seq: 4,
        sessionKey32: mirrorKey32,
        value: {
          schema: "oa.cloud_mirror.transcript.v1",
          summary: {
            schema: "oa.cloud_mirror.summary.v1",
            title: "Refactor Cloud Mirror",
            cwd: "/Users/dev/openagents",
            model: "psionic/inkling-mini",
            status: "idle",
            turns: 2,
            latestSeq: 4,
            updatedAt: "2026-12-23T11:00:00Z"
          },
          items: [
            {
              id: "m_u_1",
              kind: "user",
              text: "Wire OA3E v3 Confect sync",
              createdAt: "2026-12-23T10:59:00Z"
            },
            {
              id: "m_a_1",
              kind: "assistant",
              text: "OA3E v3 envelope sealed and mirrored.",
              createdAt: "2026-12-23T11:00:00Z"
            }
          ]
        }
      })
      const oa3eTranscriptWire = sealedTranscript.wireBase64Url

      const vaultRecord: MobileCloudVaultRecord = {
        accountId: "wos_hybrid_1",
        email: "dev@openagents.com",
        label: "Dev",
        origin: "https://openagents.com",
        accessToken: "oa_at_hybrid_1",
        mirrorKeyBase64Url: mirrorKeyB64,
        keyEpoch: 1,
        balanceUsdMicros: 25_000_000
      }

      const customSource = new CloudAccountSource({
        invokeRpc: async (method) => {
          if (method === "auth.cloudVault") {
            return { ok: true, cloudVault: vaultRecord }
          }
          return { ok: true }
        },
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.endsWith("/api/auth/me")) {
            return new Response(
              JSON.stringify({
                authenticated: true,
                accountId: "wos_hybrid_1",
                email: "dev@openagents.com",
                label: "Dev",
                credits: { balanceUsdMicros: 25_000_000 }
              }),
              { status: 200 }
            )
          }
          if (url.includes("/api/v1/cloud-mirror/sessions?")) {
            return new Response(
              JSON.stringify({
                sessions: [
                  {
                    originHostId: "srv_laptop_1",
                    originSessionId: "ses_dedupe_1",
                    hostName: "Studio Mac",
                    platform: "darwin",
                    harness: "psionic-code",
                    keyEpoch: 1,
                    oa3eSummaryWire,
                    latestSeq: 4,
                    updatedAtMs: Date.parse("2026-12-23T11:00:00Z")
                  }
                ]
              }),
              { status: 200 }
            )
          }
          if (url.endsWith("/api/v1/cloud-mirror/sessions/srv_laptop_1/ses_dedupe_1")) {
            return new Response(
              JSON.stringify({
                session: {
                  originHostId: "srv_laptop_1",
                  originSessionId: "ses_dedupe_1",
                  hostName: "Studio Mac",
                  platform: "darwin",
                  harness: "psionic-code",
                  keyEpoch: 1,
                  oa3eSummaryWire,
                  oa3eTranscriptWire,
                  latestSeq: 4,
                  updatedAtMs: Date.parse("2026-12-23T11:00:00Z")
                }
              }),
              { status: 200 }
            )
          }
          if (url.includes("/api/v1/conversations?")) {
            return new Response(JSON.stringify({ conversations: [] }), { status: 200 })
          }
          if (url.endsWith("/api/v1/cloud-mirror/continue")) {
            continuedCalls += 1
            return new Response(
              JSON.stringify({
                ok: true,
                conversationId: "conv_cloud_sbx_1",
                sandboxImage: "oa-sandbox:trixie-coax",
                hydratedEvents: 2
              }),
              { status: 200 }
            )
          }
          return new Response("not found", { status: 404 })
        }
      })
      setMobileCloudAccountSourceForTest(customSource)

      const storageMap = new Map<string, string>([
        [
          "oa_mobile_dev_hosts",
          JSON.stringify([
            {
              hostId: "srv_laptop_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${laptopPort}`,
              platform: "darwin",
              version: "0.6.0",
              deviceId: "dev_1",
              token: "pss1.test",
              expiresAt: "2028-01-01T00:00:00Z",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: laptopOrigin,
              candidateUrls: [{ kind: "lan", url: laptopOrigin }]
            }
          ])
        ]
      ])
      Object.defineProperty(globalThis, "localStorage", {
        value: {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storageMap.set(k, v)
          },
          removeItem: (k: string) => {
            storageMap.delete(k)
          },
          clear: () => {
            storageMap.clear()
          }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))

          // 1. Online computer -> single live row, ZERO duplicate mirrored row!
          yield* play.expect(Locator.testId("open-live-ses_dedupe_1")).toHaveText(/Refactor Cloud Mirror/)
          yield* play.expect(Locator.testId("open-mirrored-ses_dedupe_1")).toBeAbsent()

          // 2. Hosts tab shows logged-in Cloud account with USD $25.00 credits and single solid button
          yield* play.click("Hosts")
          yield* play.expect(Locator.testId("pm-cloud-account-card")).toHaveText(/dev@openagents\.com/)
          yield* play.expect(Locator.testId("pm-cloud-account-card")).toHaveText(/\$25\.00/)
          yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Scan QR")

          // 3. Simulate closing laptop lid -> refresh Inbox -> decrypted mirrored row appears!
          laptopOnline = false
          yield* play.click("Inbox")
          yield* play.click(Locator.testId("refresh-inbox-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 60)))
          yield* play.expect(Locator.testId("open-live-ses_dedupe_1")).toBeAbsent()
          yield* play.expect(Locator.testId("open-mirrored-ses_dedupe_1")).toHaveText(/Sleeping/)

          // 4. Open mirrored session -> decrypted transcript + single solid "Continue in Cloud" button!
          yield* play.click(Locator.testId("open-mirrored-ses_dedupe_1"))
          yield* play.expect(Locator.testId("thread-scroll")).toHaveText(/OA3E v3 envelope sealed/)
          yield* play
            .expect(Locator.testId("pm-continue-in-cloud-button"))
            .toHaveText("Continue in Cloud")
          yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Continue in Cloud")

          // 5. Tap "Continue in Cloud" -> hydrates oa-sandbox:trixie-coax and transitions to Cloud sandbox!
          yield* play.click(Locator.testId("pm-continue-in-cloud-button"))
          yield* play.expect(Locator.testId("thread-pane")).toHaveText(/Cloud sandbox/)
          expect(continuedCalls).toBe(1)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((resolve) => laptopServer.close(() => resolve()))
    }
  })

  it("rejects cross-session ciphertext replay swaps in loadMirroredSessionDetail and imports client-only sync recovery codes", async () => {
    const mirrorKey32 = new Uint8Array(32)
    for (let i = 0; i < 32; i += 1) mirrorKey32[i] = (i * 7 + 3) & 0xff
    const clientSecret32 = new Uint8Array(32)
    for (let i = 0; i < 32; i += 1) clientSecret32[i] = (i * 13 + 9) & 0xff

    const otherKey = makeCanonicalOriginKey("srv_laptop_1", "ses_victim_other")
    const otherSealed = await sealOa3eV3Json({
      sessionId: otherKey,
      seq: 2,
      sessionKey32: mirrorKey32,
      value: {
        originHostId: "srv_laptop_1",
        originSessionId: "ses_victim_other",
        hostName: "Studio Mac",
        summary: {
          title: "Victim Thread",
          cwd: "~/secret",
          model: "openagents/pq4a",
          harness: "psionic-code",
          status: "idle",
          turns: 1,
          latestSeq: 2,
          updatedAt: "2026-12-23T11:00:00Z"
        },
        items: [{ id: "u1", kind: "user", text: "Secret prompt" }]
      }
    })

    let storedVault: MobileCloudVaultRecord | null = {
      accountId: "wos_replay_test",
      email: "sec@openagents.com",
      label: "Sec",
      origin: "https://openagents.com",
      accessToken: "oa_at_replay_1",
      mirrorKeyBase64Url: encodeMirrorBase64Url(mirrorKey32),
      keyEpoch: 1,
      balanceUsdMicros: 5_000_000
    }

    let serverMode: "mismatched_wire_ids" | "swapped_ciphertext" = "mismatched_wire_ids"
    const source = new CloudAccountSource({
      invokeRpc: async (method, params) => {
        if (method === "auth.cloudVault") {
          if (params?.vaultAction === "set") storedVault = params.cloudVault ?? null
          return { ok: true, cloudVault: storedVault }
        }
        return { ok: true }
      },
      fetchImpl: async () => {
        if (serverMode === "mismatched_wire_ids") {
          return new Response(
            JSON.stringify({
              session: {
                originHostId: "srv_laptop_1",
                originSessionId: "ses_victim_other",
                hostName: "Studio Mac",
                platform: "darwin",
                harness: "psionic-code",
                keyEpoch: 1,
                latestSeq: 2,
                updatedAtMs: Date.now(),
                oa3eSummaryWire: otherSealed.wireBase64Url,
                oa3eTranscriptWire: otherSealed.wireBase64Url
              }
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            session: {
              originHostId: "srv_laptop_1",
              originSessionId: "ses_requested_1",
              hostName: "Studio Mac",
              platform: "darwin",
              harness: "psionic-code",
              keyEpoch: 1,
              latestSeq: 2,
              updatedAtMs: Date.now(),
              oa3eSummaryWire: otherSealed.wireBase64Url,
              oa3eTranscriptWire: otherSealed.wireBase64Url
            }
          }),
          { status: 200 }
        )
      }
    })
    await source.hydrateFromVault()

    // 1. Server returns wire for ses_victim_other when ses_requested_1 was requested -> rejected BEFORE openOa3eV3Json
    await expect(
      source.loadMirroredSessionDetail("srv_laptop_1", "ses_requested_1")
    ).rejects.toThrow(/Cross-session replay rejected/)

    // 2. Server lies in outer JSON (`ses_requested_1`) while replaying `ses_victim_other` ciphertext -> AAD mismatch rejected
    serverMode = "swapped_ciphertext"
    await expect(
      source.loadMirroredSessionDetail("srv_laptop_1", "ses_requested_1")
    ).rejects.toThrow()

    // 3. Import client-only recovery code via QR URI updates hardware vault cleanly
    const { formatClientSyncRecoveryCode } = await import("@openagentsinc/shared/cloud-mirror.ts")
    const syncCode = formatClientSyncRecoveryCode({
      clientSecret32,
      mirrorKey32,
      keyEpoch: 4
    })
    const imported = await source.importSyncRecoveryCode(
      `psioniccode://sync-key?syncKey=${encodeURIComponent(syncCode)}`
    )
    expect(imported).toBe(true)
    expect(storedVault?.clientSyncSecretBase64Url).toBe(encodeMirrorBase64Url(clientSecret32))
    expect(storedVault?.keyEpoch).toBe(4)
  })
})
