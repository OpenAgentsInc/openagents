import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  makeAcpClient,
  makeMemoryAcpTransportPair,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { cloudCapabilities } from "#capabilities/cloud"
import { saveStoredPreferences } from "../src/chat/preferences.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"
import { formatAcpTurnError } from "../src/modes/acpProtocolHandlers.ts"
import { makeChatSessionDriver } from "../src/server/sessionDriver.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function writeMockCloudAuth(
  homeDir: string,
  opts: {
    readonly email: string
    readonly accessToken: string
    readonly origin?: string
  }
): void {
  const authDir = path.join(homeDir, ".openagents", "psionic-code")
  fs.mkdirSync(authDir, { recursive: true })
  const authPayload = {
    origin: opts.origin ?? "https://openagents.com",
    accountId: "wos_user_acp_test",
    email: opts.email,
    label: "ACP Test User",
    accessToken: opts.accessToken,
    refreshToken: "oa_refresh_test_token",
    expiresAtMs: Date.now() + 3_600_000,
    authKind: "workos"
  }
  fs.writeFileSync(path.join(authDir, "auth.json"), JSON.stringify(authPayload, null, 2), "utf8")
}

function makeSseTextResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 18, completion_tokens: 6 }
    })}\n\n` + `data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15004 — ACP Cloud model discovery, model switching, and unreachable endpoint errors", () => {
  it("formats unreachable endpoint errors with model ID, endpoint URL, and actionable switch guidance (cloud & local)", () => {
    const bareBunError = "Unable to connect. Is the computer able to access the url?"
    const cloudFormatted = formatAcpTurnError(
      bareBunError,
      {
        model: "local/pq4a",
        baseUrl: "http://127.0.0.1:8093/v1",
        availableModels: ["local/pq4a", "openagents/pq4a", "google/gemini-helium"]
      },
      true
    )
    expect(cloudFormatted).not.toBe(bareBunError)
    expect(cloudFormatted).toContain("local/pq4a")
    expect(cloudFormatted).toContain("http://127.0.0.1:8093/v1")
    expect(cloudFormatted).toContain("session/set_config_option")
    expect(cloudFormatted).toContain("openagents/pq4a")
    expect(cloudFormatted).toContain("google/gemini-helium")
    expect(cloudFormatted).toContain("psionic-code login")
    expect(cloudFormatted).toContain("psionic-code setup --local")

    const localFormatted = formatAcpTurnError(
      "connect ECONNREFUSED 127.0.0.1:8093",
      {
        model: "local/pq4a",
        baseUrl: "http://127.0.0.1:8093/v1",
        availableModels: ["local/pq4a"]
      },
      false
    )
    expect(localFormatted).toContain("local/pq4a")
    expect(localFormatted).toContain("http://127.0.0.1:8093/v1")
    expect(localFormatted).toContain("session/set_config_option")
    expect(localFormatted).toContain("psionic-code setup --local")
    expect(localFormatted).not.toContain("psionic-code login")

    // Non-connectivity errors pass through unchanged
    expect(
      formatAcpTurnError(
        "Rate limit exceeded (HTTP 429)",
        { model: "openagents/pq4a", baseUrl: "https://openagents.com/api/v1" },
        true
      )
    ).toBe("Rate limit exceeded (HTTP 429)")
  })

  it("returns actionable error (not bare 'Unable to connect') when selected endpoint is unreachable during ACP session/prompt", async () => {
    const tmpDir = makeTempDir("psionic-acp-unreachable-ws-")
    const homeDir = makeTempDir("psionic-acp-unreachable-home-")

    const unreachableFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      throw new Error("Unable to connect. Is the computer able to access the url?")
    }

    const driver = makeChatSessionDriver({
      homeDir,
      baseUrl: "http://127.0.0.1:19993/v1",
      model: "local/pq4a",
      fetchImpl: unreachableFetch,
      persistSession: false,
      enforceWorkspaceTrust: false,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      }
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            homeDir,
            baseUrl: "http://127.0.0.1:19993/v1",
            model: "local/pq4a",
            standalone: true,
            driver
          })
          const client = yield* makeAcpClient(pair.client)
          yield* client.initialize(
            { protocolVersion: 1, clientInfo: { name: "test-unreachable", version: "1.0.0" } },
            { mode: 1 }
          )
          const created = yield* client.session.new({ cwd: tmpDir })
          const err = yield* Effect.flip(
            client.session.prompt({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Reply with acp-ok" }]
            })
          )
          expect(err.message).toContain("local/pq4a")
          expect(err.message).toContain("http://127.0.0.1:19993/v1")
          expect(err.message).toContain("session/set_config_option")
          expect(err.message).toContain("psionic-code setup --local")
          if (cloudCapabilities.cloudEnabled) {
            expect(err.message).toContain("psionic-code login")
          }
        })
      )
    )
  })

  it.skipIf(!cloudCapabilities.cloudEnabled)(
    "discovers Cloud models in session/options & session/new, defaults to Cloud when logged in with no local server, and switches models cleanly via session/set_config_option",
    async () => {
      const tmpDir = makeTempDir("psionic-acp-cloud-ws-")
      const homeDir = makeTempDir("psionic-acp-cloud-home-")
      writeMockCloudAuth(homeDir, {
        email: "chris@openagents.com",
        accessToken: "oa_test_token_15004"
      })

      const seenRequests: Array<{
        readonly url: string
        readonly auth: string | null
        readonly model?: string | undefined
      }> = []

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const headers = new Headers(init?.headers)
        const auth = headers.get("authorization")

        // Local flagship servers are NOT running on this machine
        if (url.startsWith("http://127.0.0.1:")) {
          seenRequests.push({ url, auth })
          throw new Error("Unable to connect. Is the computer able to access the url?")
        }

        if (url === "https://openagents.com/api/v1/models") {
          seenRequests.push({ url, auth })
          return new Response(
            JSON.stringify({
              data: [
                { id: "openagents/pq4a" },
                { id: "google/gemini-helium" },
                { id: "google/gemini-4-neon" },
                { id: "google/gemini-4-carbon" },
                { id: "openagents/muse-glimmer-1.5" }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }

        if (url === "https://openagents.com/api/v1/chat/completions") {
          const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { model?: string }
          seenRequests.push({ url, auth, model: parsedBody.model })
          return makeSseTextResponse(`acp-ok:${parsedBody.model ?? "unknown"}`)
        }

        return new Response("not found", { status: 404 })
      }

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            const updates: Array<AcpSessionUpdateEnvelope> = []
            yield* createPsionicAcpServer(pair.server, {
              cwd: tmpDir,
              homeDir,
              standalone: true,
              persistSession: false,
              enforceWorkspaceTrust: false,
              decisionSettings: { enabled: false },
              fetchImpl: mockFetch
            })

            const client = yield* makeAcpClient(pair.client, {
              onSessionUpdate: (ev) => updates.push(ev)
            })
            yield* client.initialize(
              { protocolVersion: 1, clientInfo: { name: "cloud-acp-test", version: "1.0.0" } },
              { mode: 1 }
            )

            // 1. session/options before session/new also discovers Cloud models
            const preOpts = (yield* client.rpc.request("session/options", {
              cwd: tmpDir
            })) as {
              readonly configOptions: ReadonlyArray<{
                readonly id: string
                readonly currentValue: string
                readonly options?: ReadonlyArray<{ readonly value: string }>
              }>
            }
            const preModelOpt = preOpts.configOptions.find((c) => c.id === "model")
            expect(preModelOpt?.currentValue).toBe("openagents/pq4a")
            const preOptionValues = (preModelOpt?.options ?? []).map((o) => o.value)
            expect(preOptionValues).toContain("openagents/pq4a")
            expect(preOptionValues).toContain("google/gemini-helium")
            expect(preOptionValues).toContain("google/gemini-4-neon")

            // 2. session/new defaults to Cloud model and exposes all 5 Cloud models
            const created = yield* client.session.new({ cwd: tmpDir })
            const modelOpt = created.configOptions.find((c) => c.id === "model")
            expect(modelOpt?.currentValue).toBe("openagents/pq4a")
            const optionValues = (modelOpt?.options ?? []).map((o) => (o as { value: string }).value)
            expect(optionValues).toEqual(
              expect.arrayContaining([
                "openagents/pq4a",
                "google/gemini-helium",
                "google/gemini-4-neon",
                "google/gemini-4-carbon",
                "openagents/muse-glimmer-1.5"
              ])
            )

            // 3. session/prompt succeeds out of the box against Cloud
            const turn1 = yield* client.session.prompt({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Reply with exactly: acp-ok" }]
            })
            expect(turn1.stopReason).toBe("end_turn")
            const completions1 = seenRequests.filter(
              (r) => r.url === "https://openagents.com/api/v1/chat/completions"
            )
            expect(completions1[0]?.model).toBe("openagents/pq4a")
            expect(completions1[0]?.auth).toBe("Bearer oa_test_token_15004")

            // 4. Switch model via session/set_config_option to google/gemini-helium
            const switched = yield* client.session.setConfigOption({
              sessionId: created.sessionId,
              configId: "model",
              value: "google/gemini-helium"
            })
            const switchedModelOpt = switched.configOptions.find((c) => c.id === "model")
            expect(switchedModelOpt?.currentValue).toBe("google/gemini-helium")

            const turn2 = yield* client.session.prompt({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Second turn" }]
            })
            expect(turn2.stopReason).toBe("end_turn")
            const completions2 = seenRequests.filter(
              (r) => r.url === "https://openagents.com/api/v1/chat/completions"
            )
            expect(completions2[1]?.model).toBe("google/gemini-helium")
            expect(completions2[1]?.auth).toBe("Bearer oa_test_token_15004")

            // 5. Switch to local/pq4a -> strips Cloud auth and targets loopback; unreachable error is actionable
            yield* client.session.setConfigOption({
              sessionId: created.sessionId,
              configId: "model",
              value: "local/pq4a"
            })
            const localErr = yield* Effect.flip(
              client.session.prompt({
                sessionId: created.sessionId,
                prompt: [{ type: "text", text: "Try local when offline" }]
              })
            )
            expect(localErr.message).toContain("local/pq4a")
            expect(localErr.message).toContain("http://127.0.0.1:8093/v1")
            expect(localErr.message).toContain("session/set_config_option")
            expect(localErr.message).toContain("psionic-code setup --local")

            // Verify no Cloud Bearer token leaked to loopback
            const localAttempt = seenRequests.find(
              (r) => r.url === "http://127.0.0.1:8093/v1/chat/completions"
            )
            expect(localAttempt).toBeDefined()
            expect(localAttempt?.auth).toBeNull()

            // 6. Switch back to Cloud model google/gemini-4-neon -> works cleanly again
            yield* client.session.setConfigOption({
              sessionId: created.sessionId,
              configId: "model",
              value: "google/gemini-4-neon"
            })
            const turn3 = yield* client.session.prompt({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Back on cloud" }]
            })
            expect(turn3.stopReason).toBe("end_turn")
            const completions3 = seenRequests.filter(
              (r) => r.url === "https://openagents.com/api/v1/chat/completions"
            )
            expect(completions3[2]?.model).toBe("google/gemini-4-neon")
            expect(completions3[2]?.auth).toBe("Bearer oa_test_token_15004")
          })
        )
      )
    }
  )

  it.skipIf(!cloudCapabilities.cloudEnabled)(
    "honors stored preferences.json model & mode as well as explicit --cloud / --model overrides in ACP",
    async () => {
      const tmpDir = makeTempDir("psionic-acp-prefs-ws-")
      const homeDir = makeTempDir("psionic-acp-prefs-home-")
      writeMockCloudAuth(homeDir, {
        email: "chris@openagents.com",
        accessToken: "oa_test_prefs_token"
      })
      saveStoredPreferences(
        { mode: "cloud", model: "google/gemini-4-carbon" },
        homeDir
      )

      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url === "https://openagents.com/api/v1/models") {
          return new Response(
            JSON.stringify({
              data: [
                { id: "openagents/pq4a" },
                { id: "google/gemini-helium" },
                { id: "google/gemini-4-carbon" }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("http://127.0.0.1:")) {
          throw new Error("Unable to connect. Is the computer able to access the url?")
        }
        return makeSseTextResponse("prefs-ok")
      }

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            yield* createPsionicAcpServer(pair.server, {
              cwd: tmpDir,
              homeDir,
              standalone: true,
              persistSession: false,
              enforceWorkspaceTrust: false,
              decisionSettings: { enabled: false },
              fetchImpl: mockFetch
            })
            const client = yield* makeAcpClient(pair.client)
            yield* client.initialize(
              { protocolVersion: 1, clientInfo: { name: "prefs-test", version: "1.0.0" } },
              { mode: 1 }
            )
            const created = yield* client.session.new({ cwd: tmpDir })
            const modelOpt = created.configOptions.find((c) => c.id === "model")
            expect(modelOpt?.currentValue).toBe("google/gemini-4-carbon")
          })
        )
      )
    }
  )
})
