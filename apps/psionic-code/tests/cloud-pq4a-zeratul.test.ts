import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import { saveStoredOpenAgentsAuth, type OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import {
  ChatTurnEvent,
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  OPENAGENTS_PQ4A_MODEL_ID,
  PSIONIC_ZERATUL_MODEL_ID,
  isCloudPq4aModelId,
  resolveChatSelection,
  resolveKnownCloudModel
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { PsionicDaemonServer, resolveTuiServerConnection } from "../src/server/index.ts"
import { connectTuiClientSession } from "../src/tui/clientSession.ts"
import { createUiEffectRunner } from "../src/tui/uiEffectRunner.ts"

const TEST_CLOUD_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_cloud_pq4a",
  email: "chris@openagents.com",
  label: "Chris",
  accessToken: "oa_at_test_cloud_pq4a",
  authKind: "workos",
  expiresAtMs: Date.now() + 3_600_000
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 42, completion_tokens: 6 }
    })}\n\n` + `data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "x-openagents-served-tier": "tee",
      "x-openagents-tee": "intel-tdx+nvidia-h100-cc"
    }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Cloud Confidential PQ4A (`openagents/pq4a-confidential`) + Zeratul & Mobile Pairing", () => {
  it("resolves openagents/pq4a-confidential and short aliases in resolveKnownCloudModel and isCloudPq4aModelId", () => {
    expect(resolveKnownCloudModel("openagents/pq4a-confidential")?.id).toBe(
      OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
    )
    expect(resolveKnownCloudModel("pq4a-confidential")?.id).toBe(
      OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
    )
    expect(resolveKnownCloudModel("confidential/pq4a")?.id).toBe(
      OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
    )
    expect(isCloudPq4aModelId("openagents/pq4a-confidential")).toBe(true)
    expect(isCloudPq4aModelId("pq4a-confidential")).toBe(true)
    expect(isCloudPq4aModelId("openagents/pq4a")).toBe(true)
    expect(isCloudPq4aModelId("local/pq4a")).toBe(false)
    expect(isCloudPq4aModelId("psionic/zeratul")).toBe(false)
  })

  it("maps --cloud + psionic/zeratul and --agent zeratul -m openagents/pq4a-confidential to Confidential Cloud PQ4A with zeratul-crafted strategy", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const homeDir = makeTempDir("oa-cloud-pq4a-sel-")
    saveStoredOpenAgentsAuth(TEST_CLOUD_AUTH, homeDir)

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
                label: "Confidential PQ4A (TEE)",
                aliases: ["pq4a-confidential"],
                context_length: 1_048_576
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("offline", { status: 503 })
    }

    const fromCloudZeratul = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        model: PSIONIC_ZERATUL_MODEL_ID,
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(fromCloudZeratul.endpoint.provider).toBe("openagents")
    expect(fromCloudZeratul.endpoint.baseUrl).toBe("https://openagents.com/api/v1")
    expect(fromCloudZeratul.endpoint.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
    expect(fromCloudZeratul.endpoint.executionStrategy).toBe("zeratul-crafted")

    const fromExplicitStrategy = await Effect.runPromise(
      resolveChatSelection({
        mode: "auto",
        model: "pq4a-confidential",
        executionStrategy: "zeratul-crafted",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(fromExplicitStrategy.endpoint.provider).toBe("openagents")
    expect(fromExplicitStrategy.endpoint.baseUrl).toBe("https://openagents.com/api/v1")
    expect(fromExplicitStrategy.endpoint.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
    expect(fromExplicitStrategy.endpoint.executionStrategy).toBe("zeratul-crafted")

    const fromFastCloudPq4a = await Effect.runPromise(
      resolveChatSelection({
        mode: "auto",
        model: "openagents/pq4a",
        executionStrategy: "zeratul-crafted",
        homeDir,
        env: {},
        fetchImpl: mockFetch
      })
    )
    expect(fromFastCloudPq4a.endpoint.provider).toBe("openagents")
    expect(fromFastCloudPq4a.endpoint.baseUrl).toBe("https://openagents.com/api/v1")
    expect(fromFastCloudPq4a.endpoint.model).toBe("openagents/pq4a")
    expect(fromFastCloudPq4a.endpoint.executionStrategy).toBe("zeratul-crafted")
  })

  it("defaults Zeratul daemon sessions to auto reasoningEffort even when preferences.json stores xhigh", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const homeDir = makeTempDir("oa-cloud-pq4a-effort-")
    const cwd = makeTempDir("oa-cloud-pq4a-effort-ws-")
    saveStoredOpenAgentsAuth(TEST_CLOUD_AUTH, homeDir)
    fs.mkdirSync(homeDir, { recursive: true })
    fs.writeFileSync(
      path.join(homeDir, "preferences.json"),
      JSON.stringify({ reasoningEffort: "xhigh" }),
      "utf8"
    )

    let observedEffort: unknown
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "openagents/pq4a", label: "PQ4A Cloud" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/v1/chat/completions") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        observedEffort = parsed["reasoning_effort"]
        return makeSseResponse("FAST_ZERATUL_OK")
      }
      return new Response("offline", { status: 503 })
    }

    const daemonDir = path.join(homeDir, "daemon-effort")
    fs.mkdirSync(daemonDir, { recursive: true })
    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: cwd,
      port: 0,
      mode: "auto",
      defaultSessionOptions: {
        bare: true,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: mockFetch
    })
    try {
      const state = await daemon.start()
      const createRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${state.token}`
        },
        body: JSON.stringify({
          sessionID: "ses_fast_effort",
          title: "Fast Zeratul",
          model: "openagents/pq4a",
          provider: "openagents",
          executionStrategy: "zeratul-crafted"
        })
      })
      expect(createRes.status).toBe(200)
      const meta = (await createRes.json()) as Record<string, unknown>
      expect(meta["reasoningEffort"]).toBe("auto")

      const promptRes = await fetch(`${state.url}/api/session/ses_fast_effort/prompt`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${state.token}`
        },
        body: JSON.stringify({ prompt: "U there?", wait: true })
      })
      expect(promptRes.status).toBe(200)
      // Conversational S1 triage routes effort="low", never stale "xhigh"!
      expect(observedEffort).not.toBe("xhigh")
    } finally {
      await daemon.stop().catch(() => undefined)
    }
  })

  it("executes crafted [GoalSpec] Zeratul turns over https://openagents.com/api/v1 on openagents/pq4a-confidential and toggles /agent zeratul <-> /agent pq4a without touching :8093", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const homeDir = makeTempDir("oa-cloud-pq4a-turn-")
    const cwd = makeTempDir("oa-cloud-pq4a-ws-")

    const observedBodies: Array<{
      readonly url: string
      readonly model: string
      readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
    }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes("127.0.0.1:8093")) {
        throw new Error("Must never touch local Metal :8093 when running on openagents/pq4a-confidential")
      }
      if (url === "https://openagents.com/api/v1/chat/completions") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          readonly model: string
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        observedBodies.push({ url, model: parsed.model, messages: parsed.messages })
        return makeSseResponse("CLOUD_ZERATUL_READY")
      }
      return new Response("offline", { status: 503 })
    }

    const session = new ChatSession(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
        apiKey: TEST_CLOUD_AUTH.accessToken,
        executionStrategy: "zeratul-crafted"
      },
      undefined,
      [],
      "cloud",
      TEST_CLOUD_AUTH,
      [],
      cwd,
      undefined,
      {
        homeDir,
        bare: true,
        permissionMode: "bypassPermissions",
        decisionSettings: { enabled: false }
      }
    )

    const events = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("Confirm Zeratul cloud status.", { fetchImpl: mockFetch }))
    )
    expect(Array.from(events).some((e) => ChatTurnEvent.guards.Done(e))).toBe(true)
    expect(observedBodies).toHaveLength(1)
    expect(observedBodies[0]!.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
    expect(observedBodies[0]!.messages[0]?.content).toContain("You are Zeratul")
    expect(observedBodies[0]!.messages[1]?.content).toContain("[GoalSpec]")

    // `/agent pq4a` switches strategy to kv-append while staying on openagents/pq4a-confidential
    const rawRes = session.handleInput("/agent pq4a")
    expect(rawRes.kind).toBe("output")
    expect(session.getEndpoint().model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
    expect(session.getEndpoint().executionStrategy).toBe("kv-append")

    // `/agent zeratul` switches back to zeratul-crafted on openagents/pq4a-confidential
    const zRes = session.handleInput("/agent zeratul")
    expect(zRes.kind).toBe("output")
    expect(session.getEndpoint().model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
    expect(session.getEndpoint().executionStrategy).toBe("zeratul-crafted")
  })

  it("routes iOS/mobile POST /api/session { model: 'psionic/zeratul' } on a cloud-pinned PsionicDaemonServer to openagents/pq4a-confidential with zeratul-crafted strategy", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const tmpDir = makeTempDir("oa-pair-cloud-pq4a-")
    const homeDir = path.join(tmpDir, "home")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })
    saveStoredOpenAgentsAuth(TEST_CLOUD_AUTH, homeDir)

    const observed: Array<{
      readonly url: string
      readonly model: string
      readonly sys: string
      readonly usr: string
    }> = []

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      mode: "cloud",
      defaultSessionOptions: {
        bare: true,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url === "https://openagents.com/api/v1/models") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
                  label: "Confidential PQ4A (TEE)",
                  aliases: ["pq4a-confidential"],
                  context_length: 1_048_576
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "https://openagents.com/api/v1/chat/completions") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            readonly model: string
            readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
          }
          observed.push({
            url,
            model: parsed.model,
            sys: parsed.messages[0]?.content ?? "",
            usr: parsed.messages[1]?.content ?? ""
          })
          return makeSseResponse("MOBILE_CLOUD_PQ4A_OK")
        }
        return new Response("offline", { status: 503 })
      }
    })

    const uiEffectRunner = createUiEffectRunner({ onError: () => {} })
    let bridge: Awaited<ReturnType<typeof resolveTuiServerConnection>> | undefined
    try {
      const state = await daemon.start()
      // Exact iOS PureGpuZeratulViewController payload: POST /api/session with model="psionic/zeratul"
      const createRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          sessionID: "ses_ios_zeratul_cloud",
          title: "iPhone Zeratul thread",
          permissionMode: "bypassPermissions",
          model: PSIONIC_ZERATUL_MODEL_ID
        })
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as {
        readonly id: string
        readonly model: string
        readonly provider: string
        readonly baseUrl: string
      }
      expect(created.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
      expect(created.provider).toBe("openagents")
      expect(created.baseUrl).toBe("https://openagents.com/api/v1")

      const promptRes = await fetch(`${state.url}/api/session/${created.id}/prompt`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          prompt: "Ping from iPhone Zeratul HUD",
          wait: true
        })
      })
      expect(promptRes.ok).toBe(true)
      expect(observed).toHaveLength(1)
      expect(observed[0]!.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
      expect(observed[0]!.sys).toContain("You are Zeratul")
      expect(observed[0]!.usr).toContain("[GoalSpec]")

      // Also verify HTTP TUI bridge propagates executionStrategy="zeratul-crafted" on configureSession
      bridge = await resolveTuiServerConnection({
        server: state.url,
        token: state.token,
        directory: wsDir
      })
      const tuiCtrl = await connectTuiClientSession({
        uiEffectRunner,
        cwd: wsDir,
        endpoint: {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
          executionStrategy: "zeratul-crafted"
        },
        catalog: [],
        mode: "cloud",
        reasoningEffort: "medium",
        trustedWorkspace: true,
        serverBridge: bridge
      })
      let tuiReply = ""
      await uiEffectRunner.run(
        "turn:tui",
        tuiCtrl.streamTurn("Ping from TUI client").pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ChatTurnEvent.guards.Delta(ev)) tuiReply += ev.text
              if (ChatTurnEvent.guards.Done(ev) && !tuiReply) tuiReply = ev.text
            })
          )
        )
      )
      expect(tuiReply).toContain("MOBILE_CLOUD_PQ4A_OK")
      expect(observed).toHaveLength(2)
      expect(observed[1]!.sys).toContain("You are Zeratul")
    } finally {
      await bridge?.close().catch(() => undefined)
      await daemon.stop().catch(() => undefined)
    }
  })

  it("falls back automatically to openagents/pq4a-confidential on an unpinned daemon when local PQ4A is unavailable, and hydrates cloud auth on POST /api/session/:id/config", async () => {
    if (!cloudCapabilities.cloudEnabled) return

    const tmpHome = makeTempDir("oa-cloud-pq4a-fb-")
    saveStoredOpenAgentsAuth(TEST_CLOUD_AUTH, tmpHome)
    const wsDir = path.join(tmpHome, "ws-fallback")
    const daemonDir = path.join(tmpHome, "daemon-fallback")
    fs.mkdirSync(wsDir, { recursive: true })
    fs.mkdirSync(daemonDir, { recursive: true })

    const observedAuths: Array<{ readonly model: string; readonly auth: string; readonly sys: string }> = []
    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultCwd: wsDir,
      homeDir: tmpHome,
      defaultSessionOptions: {
        bare: true,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url === "https://openagents.com/api/v1/models") {
          return new Response(
            JSON.stringify({
              object: "list",
              data: [
                {
                  id: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
                  label: "Confidential PQ4A (TEE)",
                  aliases: ["pq4a-confidential"],
                  context_length: 1_048_576
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "https://openagents.com/api/v1/chat/completions") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            readonly model: string
            readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
          }
          const hdrs = new Headers(init?.headers)
          observedAuths.push({
            model: parsed.model,
            auth: hdrs.get("authorization") ?? "",
            sys: parsed.messages[0]?.content ?? ""
          })
          return makeSseResponse("AUTO_FALLBACK_CLOUD_PQ4A_OK")
        }
        return new Response("offline", { status: 503 })
      }
    })

    try {
      const state = await daemon.start()
      // 1. Unpinned daemon (no --cloud) + missing local models -> auto-falls back to fast Cloud PQ4A (openagents/pq4a)!
      const autoRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          sessionID: "ses_auto_fb_1",
          title: "Auto fallback thread",
          model: PSIONIC_ZERATUL_MODEL_ID
        })
      })
      expect(autoRes.status).toBe(200)
      const autoCreated = (await autoRes.json()) as {
        readonly id: string
        readonly model: string
        readonly provider: string
        readonly baseUrl: string
      }
      expect(autoCreated.model).toBe(OPENAGENTS_PQ4A_MODEL_ID)
      expect(autoCreated.provider).toBe("openagents")
      expect(autoCreated.baseUrl).toBe("https://openagents.com/api/v1")

      // 2. Session created explicitly on local 127.0.0.1:8093/v1 (without cloudAuth hydrated) and then
      //    reconfigured via POST /api/session/:id/config { model: "openagents/pq4a-confidential" }
      const localRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          sessionID: "ses_local_then_cloud",
          title: "Local then cloud",
          model: PSIONIC_ZERATUL_MODEL_ID,
          baseUrl: "http://127.0.0.1:8093/v1"
        })
      })
      expect(localRes.status).toBe(200)

      const cfgRes = await fetch(`${state.url}/api/session/ses_local_then_cloud/config`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
          executionStrategy: "zeratul-crafted"
        })
      })
      expect(cfgRes.status).toBe(200)

      const promptRes = await fetch(`${state.url}/api/session/ses_local_then_cloud/prompt`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${state.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          prompt: "Verify hydrated cloud auth after /config",
          wait: true
        })
      })
      expect(promptRes.status).toBe(200)
      expect(observedAuths).toHaveLength(1)
      expect(observedAuths[0]!.model).toBe(OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)
      expect(observedAuths[0]!.auth).toBe("Bearer oa_at_test_cloud_pq4a")
      expect(observedAuths[0]!.sys).toContain("You are Zeratul")
    } finally {
      await daemon.stop().catch(() => undefined)
    }
  })

  it("fast-paths conversational Zeratul Cloud PQ4A turns (0 tools, 2K XLA bucket, prior-turn memory, 0 pre-turn S1 calls) and uses strictTools + 4K bucket on repo turns", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const tmpDir = makeTempDir("oa-subsec-zeratul-")
    const homeDir = path.join(tmpDir, "home")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })
    fs.writeFileSync(path.join(wsDir, "package.json"), JSON.stringify({ name: "demo", version: "1.2.3" }))
    saveStoredOpenAgentsAuth(TEST_CLOUD_AUTH, homeDir)

    const wirePayloads: Array<Record<string, unknown>> = []
    let preTurnDecisionCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [{ id: "openagents/pq4a", name: "PQ4A (Cloud TPU)", context_window: 65536 }]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (
        !url.includes("127.0.0.1:8094") &&
        (url.includes("/v1/decision") || url.includes("/systemone"))
      ) {
        preTurnDecisionCalls += 1
        return new Response("offline", { status: 503 })
      }
      if (url === "https://openagents.com/api/v1/chat/completions") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        wirePayloads.push(body)
        return makeSseResponse(wirePayloads.length === 1 ? "Yes — right here." : "Version is 1.2.3")
      }
      return new Response("offline", { status: 503 })
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      mode: "auto",
      defaultSessionOptions: {
        trustedWorkspace: true,
        decisionSettings: { enabled: true },
        loadSettingsPermissions: false
      },
      fetchImpl: mockFetch
    })

    try {
      const state = await daemon.start()
      const headers = {
        authorization: `Bearer ${state.token}`,
        "content-type": "application/json"
      }
      const createRes = await fetch(`${state.url}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionID: "ses_subsec",
          title: "Subsecond",
          model: "openagents/pq4a",
          provider: "openagents",
          executionStrategy: "zeratul-crafted"
        })
      })
      expect(createRes.status).toBe(200)

      // Turn 1: pure conversational ping -> 0 tools, max_tokens=2048, effort="low", preserve_thinking=true
      const r1 = await fetch(`${state.url}/api/session/ses_subsec/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "U there?????", wait: true })
      })
      expect(r1.status).toBe(200)
      expect(preTurnDecisionCalls).toBe(0)
      expect(wirePayloads).toHaveLength(1)
      expect(wirePayloads[0]!["tools"]).toBeUndefined()
      expect(wirePayloads[0]!["max_tokens"]).toBe(2048)
      expect(wirePayloads[0]!["reasoning_effort"]).toBe("low")
      expect(wirePayloads[0]!["preserve_thinking"]).toBe(true)

      // Turn 2: repo file inspection -> strictTools=true, max_tokens=4096, effort="medium", PriorSessionContext preserved
      const r2 = await fetch(`${state.url}/api/session/ses_subsec/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "Check package.json version", wait: true })
      })
      expect(r2.status).toBe(200)
      expect(wirePayloads).toHaveLength(2)
      const tools2 = wirePayloads[1]!["tools"] as ReadonlyArray<{ readonly function: { readonly strict?: boolean } }>
      expect(Array.isArray(tools2) && tools2.length > 0).toBe(true)
      expect(tools2.some((t) => t.function.strict === true)).toBe(true)
      expect(wirePayloads[1]!["max_tokens"]).toBe(4096)
      expect(wirePayloads[1]!["reasoning_effort"]).toBe("medium")
      const msgs2 = wirePayloads[1]!["messages"] as ReadonlyArray<{ readonly content: string }>
      expect(msgs2[1]?.content).toContain("PriorSessionContext:")
      expect(msgs2[1]?.content).toContain("Yes — right here.")
    } finally {
      await daemon.stop().catch(() => undefined)
    }
  })
})
