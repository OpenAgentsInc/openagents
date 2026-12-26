import { describe, expect, it } from "vitest"
import { probeDragoonHealth } from "@openagentsinc/agent/sidecars/dragoonStack.ts"
import * as ModelRetry from "@openagentsinc/agent/providers/modelRetry.ts"
import { openProviderStreamingResponse } from "@openagentsinc/agent/psionic-engine/providers/providerRetryTransport.ts"
import {
  isLocalPsionicHealthBodyContested,
  probeLocalPsionicPq4aContention
} from "../src/chat/localPsionic/probesAndHealthGenerate.ts"
import { computeSessionRetryOptions } from "../src/chat/sessionSubsystems.ts"
import { unloadIdleUnpinnedLocalPsionicSidecars } from "../src/runtime/localPsionicProcessControl.ts"
import {
  probeReusableLocalQwen4UrlFromLockError,
  suggestNextPromptWithPq4a
} from "../src/server/sessionDriver.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  OPENAGENTS_PQ4A_MODEL_ID,
  psionicCodeProviderRuntime,
  type ChatEndpoint
} from "../src/chat/provider.ts"

describe("Zeratul PQ4A contention fallback & Zealot/Dragoon loading", () => {
  it("detects local PQ4A contention across engine_busy, slots, queue, and draining", () => {
    expect(isLocalPsionicHealthBodyContested({ status: "ok", engine_busy: true }).contested).toBe(true)
    expect(isLocalPsionicHealthBodyContested({ status: "ok", sv_mu_held: true }).contested).toBe(true)
    expect(isLocalPsionicHealthBodyContested({ status: "ok", draining: true }).contested).toBe(true)
    expect(
      isLocalPsionicHealthBodyContested({ status: "ok", queued_requests: 1, max_slots: 1 }).contested
    ).toBe(true)
    expect(
      isLocalPsionicHealthBodyContested({ status: "ok", active_slots: 1, max_slots: 1 }).contested
    ).toBe(true)
    expect(
      isLocalPsionicHealthBodyContested({ status: "ok", in_flight_requests: 1, max_slots: 1 }).contested
    ).toBe(true)
    expect(
      isLocalPsionicHealthBodyContested({
        status: "ok",
        engine_busy: false,
        sv_mu_held: false,
        draining: false,
        active_slots: 0,
        max_slots: 1,
        queued_requests: 0,
        in_flight_requests: 0
      }).contested
    ).toBe(false)
  })

  it("refuses to reuse a lock-holding PQ4A benchmark server when contested, allowing Cloud PQ4A fallback", async () => {
    const busyFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: "ok",
          model_family: "qwen4",
          engine_busy: true,
          active_slots: 1,
          max_slots: 1,
          in_flight_requests: 1
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const idleFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: "ok",
          model_family: "qwen4",
          engine_busy: false,
          active_slots: 0,
          max_slots: 1,
          in_flight_requests: 0,
          max_ctx: 65536
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const errMsg = "Local Metal GPU busy: psionic-qwen4-serve (pid 9999) listening on :8093"
    expect(await probeReusableLocalQwen4UrlFromLockError(errMsg, busyFetch, "psionic/zeratul")).toBeUndefined()
    const reused = await probeReusableLocalQwen4UrlFromLockError(errMsg, idleFetch, "psionic/zeratul")
    expect(reused?.baseUrl).toBe("http://127.0.0.1:8093/v1")
    expect(reused?.executionStrategy).toBe("zeratul-crafted")

    const probeBusy = await probeLocalPsionicPq4aContention(8093, {
      fetchImpl: busyFetch,
      checkHeavyLock: false
    })
    expect(probeBusy.reachable).toBe(true)
    expect(probeBusy.contested).toBe(true)
  })

  it("attaches Cloud PQ4A fallback endpoint automatically in auto mode while honoring strict local mode", () => {
    const localZeratul: ChatEndpoint = {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "psionic/zeratul",
      executionStrategy: "zeratul-crafted"
    }
    const fakeCloudAuth = {
      origin: "https://openagents.com",
      label: "Test Account",
      email: "tester@openagents.com",
      accountId: "acct_test_1",
      authKind: "api-key" as const,
      accessToken: "oa_test_token"
    }

    const autoOpts = computeSessionRetryOptions({
      endpoint: localZeratul,
      mode: "auto",
      catalog: [],
      fallbackModel: undefined,
      fallbackEndpoints: undefined,
      retryOptionsOverride: undefined,
      onRetryCallback: undefined,
      cloudAuth: fakeCloudAuth
    })
    if (cloudCapabilities.cloudEnabled) {
      expect(autoOpts.fallbackEndpoints?.some((e) => e.model === OPENAGENTS_PQ4A_MODEL_ID)).toBe(true)
      expect(autoOpts.fallbackEndpoints?.[0]?.model).toBe(OPENAGENTS_PQ4A_MODEL_ID)
      expect(
        autoOpts.fallbackEndpoints?.find((e) => e.model === OPENAGENTS_PQ4A_MODEL_ID)
          ?.executionStrategy
      ).toBe("zeratul-crafted")
    } else {
      expect(
        autoOpts.fallbackEndpoints?.some((e) => e.model === OPENAGENTS_PQ4A_MODEL_ID) ?? false
      ).toBe(false)
    }

    const localOnlyOpts = computeSessionRetryOptions({
      endpoint: localZeratul,
      mode: "local",
      catalog: [],
      fallbackModel: undefined,
      fallbackEndpoints: undefined,
      retryOptionsOverride: undefined,
      onRetryCallback: undefined,
      cloudAuth: fakeCloudAuth
    })
    expect(
      localOnlyOpts.fallbackEndpoints?.some((e) => e.model === OPENAGENTS_PQ4A_MODEL_ID) ?? false
    ).toBe(false)
  })

  it.runIf(cloudCapabilities.cloudEnabled)(
    "fails over mid-session pre-flight from contested local PQ4A (:8093) straight to Cloud PQ4A",
    async () => {
    const localEp: ChatEndpoint = {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "psionic/zeratul",
      executionStrategy: "zeratul-crafted"
    }
    const cloudEp: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: OPENAGENTS_PQ4A_MODEL_ID,
      apiKey: "oa_test_token",
      executionStrategy: "zeratul-crafted"
    }

    const calledUrls: string[] = []
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      calledUrls.push(url)
      if (url === "http://127.0.0.1:8093/health") {
        return new Response(
          JSON.stringify({
            status: "ok",
            engine_busy: true,
            active_slots: 1,
            max_slots: 1
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/v1/chat/completions") {
        return new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const notices: string[] = []
    const gen = openProviderStreamingResponse({
      initialEndpoint: localEp,
      messages: [{ role: "user", content: "hello" }],
      tools: [],
      toolChoice: undefined,
      reasoningEffort: "auto",
      workspaceSnippets: undefined,
      signal: new AbortController().signal,
      fetchImpl: mockFetch,
      retryOptions: {
        fallbackEndpoints: [cloudEp],
        onRetry: (info) => notices.push(info.reason)
      },
      extraSpecOptions: {
        runtimeAdapter: psionicCodeProviderRuntime
      }
    })

    const emittedEvents: Array<{ readonly _tag: string }> = []
    let outcome
    for (;;) {
      const step = await gen.next()
      if (step.done) {
        outcome = step.value
        break
      }
      emittedEvents.push(step.value)
    }

    expect(calledUrls).toContain("http://127.0.0.1:8093/health")
    expect(calledUrls).not.toContain("http://127.0.0.1:8093/v1/chat/completions")
    expect(calledUrls).toContain("https://openagents.com/api/v1/chat/completions")
    expect(outcome?.completedEarly).toBe(false)
    if (outcome && !outcome.completedEarly) {
      expect(outcome.endpoint.model).toBe(OPENAGENTS_PQ4A_MODEL_ID)
      outcome.clearIdleTimer()
      outcome.clearTtftWatchdog()
    }
    expect(notices.some((n) => n.includes(OPENAGENTS_PQ4A_MODEL_ID))).toBe(true)
    expect(emittedEvents.some((e) => e._tag === "SystemOneNotice")).toBe(true)
  })

  it("classifies Bun ConnectionRefused / Unable to connect errors as retryable ECONNREFUSED", () => {
    const bunErr = Object.assign(
      new Error("Unable to connect. Is the computer able to access the url?"),
      { code: "ConnectionRefused" }
    )
    expect(ModelRetry.extractNetworkErrorCode(bunErr)).toBe("ECONNREFUSED")
    expect(ModelRetry.isRetryableNetworkError(bunErr)).toBe(true)
    const cause = ModelRetry.classifyNetworkRetryCause(bunErr)
    expect(cause.isRetryable).toBe(true)
    expect(cause.reason._tag).toBe("Network")
    if (cause.reason._tag === "Network") {
      expect(cause.reason.code).toBe("ECONNREFUSED")
      expect(cause.reason.delivery).toBe("not-sent")
    }
  })

  it("recognizes psionic-dragoon-serve on :8095 and protects it from heavy-sidecar idle unloading", async () => {
    const dragoonFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          status: "ok",
          service: "psionic-dragoon-serve",
          backend: "accelerate-blas",
          ffnWidth: 1408,
          rssMb: 410.5,
          models: {
            compact: { loaded: true, sha256: "b94eeae148ea04aa" },
            apply: { loaded: true, sha256: "9fdab54ebce41f55" }
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const health = await probeDragoonHealth("http://127.0.0.1:8095", dragoonFetch)
    expect(health.healthy).toBe(true)
    expect(health.isDragoon).toBe(true)
    expect(health.compactLoaded).toBe(true)
    expect(health.applyLoaded).toBe(true)

    const unloadRes = await unloadIdleUnpinnedLocalPsionicSidecars({
      ports: [8095],
      fetchImpl: dragoonFetch
    })
    expect(unloadRes.unloadedPorts).toEqual([])
    expect(unloadRes.skippedPinnedPorts).toEqual([8095])
  })

  it("generates a sanitized PQ4A follow-up suggestion on uncontested local :8093 and falls back cleanly when contested", async () => {
    const calledUrls: string[] = []
    const localIdleFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      calledUrls.push(url)
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            model_family: "qwen4",
            engine_busy: false,
            active_slots: 0,
            max_slots: 1,
            in_flight_requests: 0
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl_suggest_1",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: '<think>User just checked git status</think>\nNext prompt: "Run the desktop unit tests and push main"'
              },
              finish_reason: "stop"
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const localRes = await suggestNextPromptWithPq4a({
      lastUserPrompt: "Check git status",
      lastAssistantResponse: "Working tree is clean on main.",
      toolNames: ["bash"],
      fetchImpl: localIdleFetch
    })
    expect(localRes.ok).toBe(true)
    expect(localRes.model).toBe("psionic/zeratul")
    expect(localRes.suggestion).toBe("Run the desktop unit tests and push main")
    expect(calledUrls.some((u) => u.includes("127.0.0.1:8093/v1/chat/completions"))).toBe(true)

    // Duplicate of lastUserPrompt must be rejected
    const dupFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ status: "ok", engine_busy: false, active_slots: 0, max_slots: 1 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(
        JSON.stringify({
          choices: [{ index: 0, message: { role: "assistant", content: "Check git status" }, finish_reason: "stop" }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    const dupRes = await suggestNextPromptWithPq4a({
      lastUserPrompt: "Check git status",
      lastAssistantResponse: "Working tree is clean on main.",
      fetchImpl: dupFetch
    })
    expect(dupRes.ok).toBe(true)
    expect(dupRes.suggestion).toBeNull()

    // Contested local :8093 must NEVER send completions to local :8093
    const contestedUrls: string[] = []
    const contestedFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      contestedUrls.push(url)
      return new Response(
        JSON.stringify({ status: "ok", engine_busy: true, active_slots: 1, max_slots: 1 }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    const contestedLocalOnly = await suggestNextPromptWithPq4a({
      lastUserPrompt: "Check git status",
      lastAssistantResponse: "Working tree is clean on main.",
      mode: "local",
      fetchImpl: contestedFetch
    })
    expect(contestedLocalOnly.suggestion).toBeNull()
    expect(contestedUrls.some((u) => u.includes("/chat/completions"))).toBe(false)
  })
})
