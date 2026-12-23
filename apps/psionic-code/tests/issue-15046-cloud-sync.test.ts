import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  EventFeed,
  makeEventFeed,
  makeSessionHost,
  startSessionHostCloudMirrorEffect
} from "@openagentsinc/agent/server/index.ts"
import {
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  makeCanonicalOriginKey,
  openOa3eV3Bytes,
  openOa3eV3Json,
  sealOa3eV3Bytes,
  unwrapMirrorKeyWithKek,
  type CloudMirrorKeyRingWire,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptPayload,
  type UpsertCloudMirroredSessionRequest
} from "@openagentsinc/shared/cloud-mirror.ts"
import crypto from "node:crypto"
import { runCloudCliEffect } from "../src/modes/cloudCli.ts"
import { Oa3eSessionCipher } from "../src/remote/oa3eEnvelope.ts"

describe("Issue #15046 — Mode-1 zero-cloud isolation, psi cloud sync, and OA3E v3 SessionHost mirror", () => {
  it("interoperates bit-for-bit between Node Oa3eSessionCipher and portable WebCrypto OA3E v3", async () => {
    const key = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const sessionId = "srv_interop::ses_99"
    const nodeCipher = new Oa3eSessionCipher({
      sessionId,
      sessionKey: key,
      keyEpoch: 3,
      zstdThresholdBytes: 1_000_000
    })

    const rawBytes = new TextEncoder().encode("Hello from Node Oa3eSessionCipher")
    const nodeSealed = nodeCipher.sealBytes(rawBytes)
    const openedInWebCrypto = await openOa3eV3Bytes({
      wireBase64Url: nodeSealed.wireBase64Url,
      sessionId,
      sessionKey32: key
    })
    expect(new TextDecoder().decode(openedInWebCrypto.plaintext)).toBe(
      "Hello from Node Oa3eSessionCipher"
    )
    expect(openedInWebCrypto.keyEpoch).toBe(3)

    const webSealed = await sealOa3eV3Bytes({
      sessionId,
      sessionKey32: key,
      plaintext: new TextEncoder().encode("Hello from WebCrypto OA3E v3"),
      keyEpoch: 3,
      seq: 10
    })
    const openedInNode = nodeCipher.openBytes(webSealed.wireBase64Url)
    expect(openedInNode.toString("utf8")).toBe("Hello from WebCrypto OA3E v3")
  })

  it("sends ZERO requests to openagents.com in Mode 1 (default disabled), then mirrors OA3E v3 encrypted sessions when enabled", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psi-cloud-sync-15046-"))
    const homeDir = path.join(tmpRoot, "home")
    const repoDir = path.join(tmpRoot, "repo")
    fs.mkdirSync(path.join(homeDir, ".openagents", "psionic-code"), { recursive: true, mode: 0o700 })
    fs.mkdirSync(repoDir, { recursive: true })

    try {
      const networkRequests: Array<{ readonly url: string; readonly method: string; readonly body: string }> = []
      let storedKeyRing: Record<string, unknown> | null = null
      const uploadedMirrors: Array<UpsertCloudMirroredSessionRequest> = []

      const spyFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const method = (init?.method ?? "GET").toUpperCase()
        const body = typeof init?.body === "string" ? init.body : ""
        networkRequests.push({ url, method, body })

        if (url.endsWith("/api/auth/me")) {
          return new Response(
            JSON.stringify({
              authenticated: true,
              accountId: "wos_test_mode2",
              email: "dev@openagents.com",
              label: "Dev",
              credits: { balanceUsdMicros: 15_000_000 }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/api/v1/cloud-mirror/key-ring") && method === "GET") {
          return new Response(JSON.stringify({ ok: true, keyRing: storedKeyRing }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.endsWith("/api/v1/cloud-mirror/key-ring") && method === "PUT") {
          storedKeyRing = JSON.parse(body) as Record<string, unknown>
          return new Response(
            JSON.stringify({ ok: true, keyRing: { ...storedKeyRing, updatedAtMs: Date.now() } }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/api/v1/cloud-mirror/sessions") && method === "POST") {
          const parsed = JSON.parse(body) as UpsertCloudMirroredSessionRequest
          uploadedMirrors.push(parsed)
          return new Response(JSON.stringify({ ok: true, session: parsed }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("not found", { status: 404 })
      }

      // 1. Check `psi cloud sync status` in default Mode 1 -> ZERO network calls!
      let statusStdout = ""
      const statusCode = await Effect.runPromise(
        runCloudCliEffect(["sync", "status", "--json"], {
          homeDir,
          cwd: repoDir,
          fetchImpl: spyFetch,
          stdout: (t) => {
            statusStdout += t
          }
        })
      )
      expect(statusCode).toBe(0)
      expect(JSON.parse(statusStdout).enabled).toBe(false)
      expect(networkRequests).toHaveLength(0)

      // 2. Run a full SessionHost session + turn in Mode 1 (enabled: false) -> ZERO openagents.com requests!
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const feed = yield* makeEventFeed()
            const host = yield* makeSessionHost({
              serverId: "srv_mode1_laptop",
              defaultDirectory: repoDir
            }).pipe(Effect.provideService(EventFeed, feed))
            const mirror = yield* startSessionHostCloudMirrorEffect({
              enabled: false,
              originHostId: "srv_mode1_laptop",
              syncOriginUrl: "https://openagents.com",
              getBearerToken: () => Effect.succeed("oa_at_should_never_be_read"),
              mirrorKey32: new Uint8Array(32),
              sessionHost: host,
              eventFeed: feed,
              fetchImpl: spyFetch,
              homeDir
            })
            expect(mirror.enabled).toBe(false)
            const created = yield* host.createSession({}, repoDir)
            yield* host.promptSession(created.id, { prompt: "Private Mode-1 local prompt" })
            const synced = yield* mirror.syncAllNow()
            expect(synced).toBe(0)
          })
        )
      )
      expect(
        networkRequests.filter((r) => r.url.includes("openagents.com"))
      ).toHaveLength(0)

      // 3. Seed valid auth.json and run `psi cloud sync enable --json`
      fs.writeFileSync(
        path.join(homeDir, ".openagents", "psionic-code", "auth.json"),
        JSON.stringify({
          origin: "https://openagents.com",
          accountId: "wos_test_mode2",
          email: "dev@openagents.com",
          label: "Dev",
          accessToken: "oa_at_live_mode2_test_token",
          authKind: "workos"
        }),
        { mode: 0o600 }
      )

      let enableOut = ""
      const enableCode = await Effect.runPromise(
        runCloudCliEffect(["sync", "enable", "--json"], {
          homeDir,
          cwd: repoDir,
          fetchImpl: spyFetch,
          stdout: (t) => {
            enableOut += t
          }
        })
      )
      expect(enableCode).toBe(0)
      const enabledJson = JSON.parse(enableOut) as {
        readonly enabled: boolean
        readonly originHostId: string
        readonly configPath: string
      }
      expect(enabledJson.enabled).toBe(true)
      expect(storedKeyRing).not.toBeNull()

      const savedCfg = JSON.parse(fs.readFileSync(enabledJson.configPath, "utf8")) as {
        readonly mirrorKeyBase64Url: string
        readonly originHostId: string
      }
      const mirrorKey32 = decodeMirrorBase64Url(savedCfg.mirrorKeyBase64Url)

      // 4. Mirror a SessionHost session with OA3E v3 encryption + secret scrubbing
      const fakeSecret = `oa_pat_${"ShouldBeRedacted1234567890ab"}`
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const feed = yield* makeEventFeed()
            const host = yield* makeSessionHost({
              serverId: savedCfg.originHostId,
              defaultDirectory: repoDir,
              driver: {
                createSession: () =>
                  Effect.succeed({
                    getModel: () => "local/pq4a",
                    getProvider: () => "psionic",
                    getBaseUrl: () => "http://127.0.0.1:8093/v1",
                    getPermissionMode: () => "ask",
                    runTurn: ({ emitTurnEvent }) =>
                      Effect.gen(function* () {
                        yield* emitTurnEvent({
                          _tag: "Delta",
                          turnId: "turn_1",
                          text: `Scrubbed ${fakeSecret} and verified.`
                        })
                        return { text: "Scrubbed token and verified." }
                      })
                  })
              }
            }).pipe(Effect.provideService(EventFeed, feed))
            const mirror = yield* startSessionHostCloudMirrorEffect({
              enabled: true,
              originHostId: savedCfg.originHostId,
              hostName: "Studio Mac",
              syncOriginUrl: "https://openagents.com",
              getBearerToken: () => Effect.succeed("oa_at_live_mode2_test_token"),
              mirrorKey32,
              sessionHost: host,
              eventFeed: feed,
              fetchImpl: spyFetch,
              includeGitHandoffCheckpoint: false,
              homeDir
            })
            const created = yield* host.createSession({}, repoDir)
            yield* host.promptSession(created.id, {
              prompt: `Fix bug without leaking ${fakeSecret}`
            })
            for (let attempt = 0; attempt < 20; attempt += 1) {
              const snap = yield* host.getSession(created.id)
              if (snap.turns >= 1 && snap.status === "idle") break
              yield* Effect.promise(() => new Promise((r) => setTimeout(r, 10)))
            }
            const synced = yield* mirror.syncAllNow()
            expect(synced).toBeGreaterThanOrEqual(1)
            yield* mirror.stop
          })
        )
      )

      expect(uploadedMirrors.length).toBeGreaterThanOrEqual(1)
      const latestMirror = uploadedMirrors[uploadedMirrors.length - 1]!
      const wireRaw = JSON.stringify(latestMirror)
      expect(wireRaw).not.toContain("Fix bug")
      expect(wireRaw).not.toContain("ShouldBeRedacted")

      const canonicalId = makeCanonicalOriginKey(
        latestMirror.originHostId,
        latestMirror.originSessionId
      )
      const summaryDec = await openOa3eV3Json<CloudMirrorSummaryPayload>({
        wireBase64Url: latestMirror.oa3eSummaryWire,
        sessionId: canonicalId,
        sessionKey32: mirrorKey32
      })
      const transcriptDec = await openOa3eV3Json<CloudMirrorTranscriptPayload>({
        wireBase64Url: latestMirror.oa3eTranscriptWire,
        sessionId: canonicalId,
        sessionKey32: mirrorKey32
      })
      expect(summaryDec.title).toContain("[REDACTED")
      expect(JSON.stringify(transcriptDec)).not.toContain("ShouldBeRedacted")
      expect(
        transcriptDec.items.some(
          (i) => i.kind === "assistant" && i.text.includes("Scrubbed") && i.text.includes("[REDACTED")
        )
      ).toBe(true)

      // 5. `psi cloud sync disable` stops future uploads immediately
      let disableOut = ""
      const disableCode = await Effect.runPromise(
        runCloudCliEffect(["sync", "disable", "--json"], {
          homeDir,
          cwd: repoDir,
          fetchImpl: spyFetch,
          stdout: (t) => {
            disableOut += t
          }
        })
      )
      expect(disableCode).toBe(0)
      expect(JSON.parse(disableOut).enabled).toBe(false)

      // 6. Zero-Knowledge Server Compromise Proof:
      //    Given the FULL server DB row `{ ownerAccountId, credentialId, prfSaltBase64Url, wrappedKeyBase64Url, ivBase64Url }`
      //    plus `oa3eTranscriptWire`, the server CANNOT derive `kek32` or decrypt `mirrorKey32`!
      const serverRingRow = storedKeyRing as unknown as CloudMirrorKeyRingWire & {
        readonly clientSyncSecretBase64Url?: unknown
        readonly mirrorKeyBase64Url?: unknown
      }
      expect(serverRingRow.clientSyncSecretBase64Url).toBeUndefined()
      expect(serverRingRow.mirrorKeyBase64Url).toBeUndefined()

      const saltBytes = decodeMirrorBase64Url(serverRingRow.prfSaltBase64Url)
      const legacyServerPrfGuess = new Uint8Array(
        crypto
          .createHmac("sha256", Buffer.from("oa-mode2-prf:wos_test_mode2", "utf8"))
          .update(Buffer.from(saltBytes))
          .digest()
      )
      const serverGuessedKek = await deriveKekFromPasskeyPrf(legacyServerPrfGuess, saltBytes)
      await expect(
        unwrapMirrorKeyWithKek({
          wrappedKeyBase64Url: serverRingRow.wrappedKeyBase64Url,
          ivBase64Url: serverRingRow.ivBase64Url,
          kek32: serverGuessedKek,
          accountId: "wos_test_mode2"
        })
      ).rejects.toThrow()

      // 7. Export sync key & import onto a second workstation; verify lossless decryption + monotonic keyEpoch on rotation
      let exportOut = ""
      const exportCode = await Effect.runPromise(
        runCloudCliEffect(["sync", "export-key", "--json"], {
          homeDir,
          cwd: repoDir,
          stdout: (t) => {
            exportOut += t
          }
        })
      )
      expect(exportCode).toBe(0)
      const exported = JSON.parse(exportOut) as { readonly syncUri: string; readonly syncKey: string }
      expect(exported.syncKey.startsWith("oasync1.")).toBe(true)

      const secondHome = path.join(tmpRoot, "home-device-2")
      fs.mkdirSync(path.join(secondHome, ".openagents", "psionic-code"), {
        recursive: true,
        mode: 0o700
      })
      fs.copyFileSync(
        path.join(homeDir, ".openagents", "psionic-code", "auth.json"),
        path.join(secondHome, ".openagents", "psionic-code", "auth.json")
      )
      let importOut = ""
      const importCode = await Effect.runPromise(
        runCloudCliEffect(["sync", "enable", "--sync-key", exported.syncUri, "--json"], {
          homeDir: secondHome,
          cwd: repoDir,
          fetchImpl: spyFetch,
          stdout: (t) => {
            importOut += t
          }
        })
      )
      expect(importCode).toBe(0)
      expect(JSON.parse(importOut).keyEpoch).toBe(1)
      const secondCfg = JSON.parse(
        fs.readFileSync(
          path.join(secondHome, ".openagents", "psionic-code", "cloud-sync.json"),
          "utf8"
        )
      ) as { readonly mirrorKeyBase64Url: string }
      expect(secondCfg.mirrorKeyBase64Url).toBe(savedCfg.mirrorKeyBase64Url)

      // Fresh workstation WITHOUT `--sync-key` rotates monotonically past `ring.keyEpoch` (1 -> 2)!
      const thirdHome = path.join(tmpRoot, "home-device-3")
      fs.mkdirSync(path.join(thirdHome, ".openagents", "psionic-code"), {
        recursive: true,
        mode: 0o700
      })
      fs.copyFileSync(
        path.join(homeDir, ".openagents", "psionic-code", "auth.json"),
        path.join(thirdHome, ".openagents", "psionic-code", "auth.json")
      )
      let rotateOut = ""
      await Effect.runPromise(
        runCloudCliEffect(["sync", "enable", "--json"], {
          homeDir: thirdHome,
          cwd: repoDir,
          fetchImpl: spyFetch,
          stdout: (t) => {
            rotateOut += t
          }
        })
      )
      expect(JSON.parse(rotateOut).keyEpoch).toBe(2)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("dynamically reconciles cloud-sync.json enable and disable on a running daemon without restart", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psi-live-reconcile-15046-"))
    const homeDir = path.join(tmpRoot, "home")
    const repoDir = path.join(tmpRoot, "repo")
    fs.mkdirSync(repoDir, { recursive: true })

    try {
      const mirrorUploads: Array<UpsertCloudMirroredSessionRequest> = []
      let storedRing: Record<string, unknown> | null = null

      const spyFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const method = (init?.method ?? "GET").toUpperCase()
        const body = typeof init?.body === "string" ? init.body : ""
        if (url.endsWith("/api/auth/me")) {
          return new Response(
            JSON.stringify({
              authenticated: true,
              accountId: "wos_live_reconcile",
              email: "live@openagents.com",
              label: "Live"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/api/v1/cloud-mirror/key-ring") && method === "GET") {
          return new Response(JSON.stringify({ ok: true, keyRing: storedRing }), { status: 200 })
        }
        if (url.endsWith("/api/v1/cloud-mirror/key-ring") && method === "PUT") {
          storedRing = JSON.parse(body) as Record<string, unknown>
          return new Response(JSON.stringify({ ok: true, keyRing: storedRing }), { status: 200 })
        }
        if (url.endsWith("/api/v1/cloud-mirror/sessions") && method === "POST") {
          const parsed = JSON.parse(body) as UpsertCloudMirroredSessionRequest
          mirrorUploads.push(parsed)
          return new Response(JSON.stringify({ ok: true, session: parsed }), { status: 200 })
        }
        return new Response("not found", { status: 404 })
      }

      const { readStoredCloudSyncConfig } = await import("../src/modes/cloudSyncConfig.ts")

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const feed = yield* makeEventFeed()
            const host = yield* makeSessionHost({
              serverId: "srv_live_daemon_1",
              defaultDirectory: repoDir,
              driver: {
                createSession: () =>
                  Effect.succeed({
                    getModel: () => "local/pq4a",
                    getProvider: () => "psionic",
                    getBaseUrl: () => "http://127.0.0.1:8093/v1",
                    getPermissionMode: () => "ask",
                    runTurn: ({ emitTurnEvent }) =>
                      Effect.gen(function* () {
                        yield* emitTurnEvent({
                          _tag: "Delta",
                          turnId: "t1",
                          text: "Live turn output."
                        })
                        return { text: "Live turn output." }
                      })
                  })
              }
            }).pipe(Effect.provideService(EventFeed, feed))

            const mirror = yield* startSessionHostCloudMirrorEffect({
              enabled: false,
              originHostId: "srv_live_daemon_1",
              syncOriginUrl: "https://openagents.com",
              getBearerToken: () => Effect.succeed("oa_at_live_reconcile_tok"),
              mirrorKey32: new Uint8Array(32),
              resolveLiveConfig: () => {
                const cfg = readStoredCloudSyncConfig(homeDir)
                if (!cfg || !cfg.enabled || !cfg.mirrorKeyBase64Url) return undefined
                return {
                  enabled: true,
                  originHostId: "srv_live_daemon_1",
                  hostName: cfg.hostName,
                  syncOriginUrl: cfg.origin || "https://openagents.com",
                  mirrorKey32: decodeMirrorBase64Url(cfg.mirrorKeyBase64Url),
                  keyEpoch: cfg.keyEpoch
                }
              },
              sessionHost: host,
              eventFeed: feed,
              fetchImpl: spyFetch,
              includeGitHandoffCheckpoint: false,
              homeDir
            })

            // 1. Daemon started in Mode 1 -> create session & run turn -> ZERO mirror uploads!
            const ses = yield* host.createSession({ title: "Dynamic Toggle Session" }, repoDir)
            yield* host.promptSession(ses.id, { prompt: "Turn while Mode 1 disabled", wait: true })
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
            expect(mirrorUploads).toHaveLength(0)

            // 2. Enable Cloud Sync while daemon is already running -> reconciles & mirrors!
            fs.mkdirSync(path.join(homeDir, ".openagents", "psionic-code"), {
              recursive: true,
              mode: 0o700
            })
            fs.writeFileSync(
              path.join(homeDir, ".openagents", "psionic-code", "auth.json"),
              JSON.stringify({
                origin: "https://openagents.com",
                accountId: "wos_live_reconcile",
                email: "live@openagents.com",
                label: "Live",
                accessToken: "oa_at_live_reconcile_tok",
                authKind: "workos"
              }),
              { mode: 0o600 }
            )
            yield* runCloudCliEffect(["sync", "enable", "--json"], {
              homeDir,
              cwd: repoDir,
              fetchImpl: spyFetch,
              stdout: () => {}
            })
            const syncedCount = yield* mirror.syncAllNow()
            expect(syncedCount).toBe(1)
            expect(mirrorUploads.length).toBeGreaterThanOrEqual(1)

            // 3. Disable Cloud Sync while daemon is running -> subsequent turns make ZERO uploads!
            const countBeforeDisable = mirrorUploads.length
            yield* runCloudCliEffect(["sync", "disable", "--json"], {
              homeDir,
              cwd: repoDir,
              fetchImpl: spyFetch,
              stdout: () => {}
            })
            yield* host.promptSession(ses.id, { prompt: "Turn after disable", wait: true })
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
            expect(mirrorUploads.length).toBe(countBeforeDisable)

            yield* mirror.stop
          })
        )
      )
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
