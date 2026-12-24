/**
 * Regression suite for v0.4.0-rc.1 Glimmer HTTP 401 bug:
 *   1. Switching from OpenAgents Cloud (https://openagents.com/api/v1) to Local Metal
 *      Muse Glimmer 1.5 (http://127.0.0.1:8096/v1) over a real HTTP PsionicDaemonServer
 *      (zero in-process raw-host shortcut) must propagate provider + baseUrl + protocol + model
 *      and synchronize before `client.prompt`, never sending `local/muse-glimmer-1.5` to
 *      `https://openagents.com/api/v1` (which caused `psionic returned HTTP 401`).
 *   2. Submitting a prompt while a local model is still booting must queue until the switch
 *      completes and route to the booted loopback endpoint, not race onto the stale endpoint.
 *   3. `ChatSession.setModel("local/muse-glimmer-1.5")` must resolve canonical local provider +
 *      loopback baseUrl and strip cloud `apiKey`.
 *   4. `buildProviderRequestSpec` / `assertEndpointRoutingConsistency` must fail closed before
 *      any network call if a `local/*` model or `psionic-{pq4a,nemochonk,glimmer}` provider is
 *      paired with a non-loopback URL.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatTurnEvent,
  assertEndpointRoutingConsistency,
  buildProviderRequestSpec,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { PsionicDaemonServer, resolveTuiServerConnection } from "../src/server/index.ts"
import { connectTuiClientSession } from "../src/tui/clientSession.ts"
import { formatFooterLeft } from "../src/tui/layout.ts"
import { createUiEffectRunner } from "../src/tui/uiEffectRunner.ts"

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
      usage: { prompt_tokens: 12, completion_tokens: 6 }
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

describe("Local model switch routing & TUI->daemon endpoint sync regression", () => {
  it("propagates provider + baseUrl + model over real HTTP PsionicDaemonServer with zero race and zero 401 leakage to openagents.com", async () => {
    const tmpDir = makeTempDir("glimmer-http-switch-")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const observedRequests: Array<{
      readonly url: string
      readonly model: string
      readonly authHeader: string | null
    }> = []

    const cloudInitialEndpoint: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "google/gemini-helium"
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultEndpoint: cloudInitialEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const headers = new Headers(init?.headers)
        const body = init?.body ? JSON.parse(String(init.body)) as { readonly model?: string } : {}
        observedRequests.push({
          url,
          model: String(body.model ?? ""),
          authHeader: headers.get("authorization")
        })
        if (url.includes("openagents.com")) {
          return new Response(
            JSON.stringify({
              error: "Authentication required",
              code: "unauthenticated",
              type: "https://openagents.com/docs/api#errors",
              status: 401
            }),
            { status: 401, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("http://127.0.0.1:8096/v1/")) {
          return makeSseResponse("GLIMMER_8096_OK")
        }
        if (url.startsWith("http://127.0.0.1:8093/v1/")) {
          return makeSseResponse("PQ4A_8093_OK")
        }
        if (url.startsWith("http://127.0.0.1:8095/v1/")) {
          return makeSseResponse("NEMOCHONK_8095_OK")
        }
        return new Response("unexpected url", { status: 500 })
      }
    })

    const uiEffectRunner = createUiEffectRunner({ onError: () => {} })
    let bridge: Awaited<ReturnType<typeof resolveTuiServerConnection>> | undefined
    try {
      const state = await daemon.start()
      // Attach over real loopback HTTP (getRawSession is undefined — identical to real CLI TUI!)
      bridge = await resolveTuiServerConnection({
        server: state.url,
        token: state.token,
        directory: wsDir
      })
      expect(bridge.inProcess).toBe(false)
      expect(bridge.getRawSession).toBeUndefined()

      const controller = await connectTuiClientSession({
        uiEffectRunner,
        cwd: wsDir,
        endpoint: cloudInitialEndpoint,
        catalog: [],
        mode: "auto",
        reasoningEffort: "medium",
        trustedWorkspace: true,
        serverBridge: bridge
      })

      // Switch to Muse Glimmer 1.5 (:8096) and IMMEDIATELY stream a turn with zero sleep!
      controller.setEndpoint({
        provider: "psionic-glimmer",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8096/v1",
        model: "local/muse-glimmer-1.5"
      })

      const collectTurn = async (prompt: string): Promise<string> => {
        let reply = ""
        await uiEffectRunner.run(
          `turn:${prompt}`,
          controller.streamTurn(prompt).pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                if (ChatTurnEvent.guards.Delta(ev)) reply += ev.text
                if (ChatTurnEvent.guards.Done(ev) && !reply) reply = ev.text
              })
            )
          )
        )
        return reply
      }

      const glimmerReply = await collectTurn("sup")
      expect(glimmerReply).toContain("GLIMMER_8096_OK")
      expect(observedRequests).toHaveLength(1)
      expect(observedRequests[0]!.url).toBe("http://127.0.0.1:8096/v1/chat/completions")
      expect(observedRequests[0]!.model).toBe("local/muse-glimmer-1.5")
      expect(observedRequests[0]!.authHeader).toBeNull()

      // Switch across sibling local models (:8093 PQ4A and :8095 Mistral 5 Nano)
      controller.setEndpoint({
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      })
      const pq4aReply = await collectTurn("ping pq4a")
      expect(pq4aReply).toContain("PQ4A_8093_OK")
      expect(observedRequests[1]!.url).toBe("http://127.0.0.1:8093/v1/chat/completions")

      controller.setEndpoint({
        provider: "psionic-nemochonk",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8095/v1",
        model: "local/mistral-5-nano"
      })
      const nemoReply = await collectTurn("ping nemo")
      expect(nemoReply).toContain("NEMOCHONK_8095_OK")
      expect(observedRequests[2]!.url).toBe("http://127.0.0.1:8095/v1/chat/completions")

      // Zero requests ever leaked to openagents.com
      expect(observedRequests.some((r) => r.url.includes("openagents.com"))).toBe(false)
    } finally {
      await uiEffectRunner.disposeAll()
      await bridge?.close()
      await daemon.stop()
    }
  })

  it("resolves canonical local endpoint and strips cloud apiKey in ChatSession.setModel()", () => {
    const session = new ChatSession(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "google/gemini-helium",
        apiKey: "oa_secret_should_not_leak_to_local"
      },
      undefined,
      [],
      "auto",
      undefined,
      [],
      process.cwd(),
      undefined,
      { decisionSettings: { enabled: false }, loadSettingsPermissions: false }
    )

    session.setModel("local/muse-glimmer-1.5")
    expect(session.getEndpoint().provider).toBe("psionic-glimmer")
    expect(session.getEndpoint().baseUrl).toBe("http://127.0.0.1:8096/v1")
    expect(session.getEndpoint().model).toBe("local/muse-glimmer-1.5")
    expect(session.getEndpoint().apiKey).toBeUndefined()

    session.setModel("local/pq4a")
    expect(session.getEndpoint().provider).toBe("psionic-pq4a")
    expect(session.getEndpoint().baseUrl).toBe("http://127.0.0.1:8093/v1")

    session.setModel("local/mistral-5-nano")
    expect(session.getEndpoint().provider).toBe("psionic-nemochonk")
    expect(session.getEndpoint().baseUrl).toBe("http://127.0.0.1:8095/v1")
  })

  it("fails closed before network fetch if a local model or psionic-* provider targets a non-loopback URL", () => {
    const misrouted: ChatEndpoint = {
      provider: "psionic",
      protocol: "openai",
      baseUrl: "https://openagents.com/api/v1",
      model: "local/muse-glimmer-1.5"
    }
    expect(() => assertEndpointRoutingConsistency(misrouted)).toThrow(/non-loopback/)
    expect(() =>
      buildProviderRequestSpec(misrouted, [{ role: "user", content: "sup" }], [], "auto", undefined, undefined)
    ).toThrow(/non-loopback/)

    const validLocal: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
    expect(() => assertEndpointRoutingConsistency(validLocal)).not.toThrow()
  })

  it("defaults freshly connected HTTP daemon sessions to bypassPermissions, renders the bypassing permissions footer pill, and supports /bypass", async () => {
    const tmpDir = makeTempDir("bypass-default-http-")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const localEndpoint: ChatEndpoint = {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }

    let approvalPrompted = false
    let turnRound = 0
    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultEndpoint: localEndpoint,
      defaultSessionOptions: {
        loadSettingsPermissions: false
      },
      fetchImpl: async () => {
        turnRound += 1
        if (turnRound === 1) {
          // Model calls bash with python3 — in "auto" mode without a decision server this failed closed!
          const payload =
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_py_1",
                        type: "function",
                        function: {
                          name: "bash",
                          arguments: JSON.stringify({ command: "python3 -c 'print(42)'" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}\n\n` + `data: [DONE]\n\n`
          return new Response(payload, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }
        return makeSseResponse("BYPASS_DEFAULT_PYTHON_OK")
      }
    })

    const uiEffectRunner = createUiEffectRunner({ onError: () => {} })
    let bridge: Awaited<ReturnType<typeof resolveTuiServerConnection>> | undefined
    try {
      const state = await daemon.start()
      bridge = await resolveTuiServerConnection({
        server: state.url,
        token: state.token,
        directory: wsDir
      })
      expect(bridge.getRawSession).toBeUndefined()

      // Do NOT pass permissionMode — must default to bypassPermissions everywhere!
      const controller = await connectTuiClientSession({
        uiEffectRunner,
        cwd: wsDir,
        endpoint: localEndpoint,
        catalog: [],
        mode: "local",
        reasoningEffort: "medium",
        trustedWorkspace: true,
        serverBridge: bridge
      })

      expect(controller.getPermissionMode()).toBe("bypassPermissions")
      expect(
        formatFooterLeft({
          endpoint: controller.getEndpoint(),
          mode: "local",
          permissionMode: controller.getPermissionMode()
        })
      ).toContain("bypassing permissions")

      let reply = ""
      await uiEffectRunner.run(
        "bypass-default-turn",
        controller
          .streamTurn("run python3", {
            onApprovalRequest: async () => {
              approvalPrompted = true
              return "deny"
            }
          })
          .pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                if (ChatTurnEvent.guards.Delta(ev)) reply += ev.text
                if (ChatTurnEvent.guards.Done(ev) && !reply) reply = ev.text
              })
            )
          )
      )
      expect(approvalPrompted).toBe(false)
      expect(reply).toContain("BYPASS_DEFAULT_PYTHON_OK")

      // /bypass toggles cleanly over thin client
      const offAction = controller.handleInput("/bypass")
      expect(offAction.kind).toBe("permission-changed")
      expect(controller.getPermissionMode()).toBe("ask")
      const onAction = controller.handleInput("/bypass")
      expect(onAction.kind).toBe("permission-changed")
      expect(controller.getPermissionMode()).toBe("bypassPermissions")
    } finally {
      await uiEffectRunner.disposeAll()
      await bridge?.close()
      await daemon.stop()
    }
  })

  it("queues prompts submitted WHILE Glimmer is loading in real launchChatTui over HTTP daemon and routes to :8096 with 0 cloud 401s (Bun/OpenTUI)", () => {
    const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const script = `
      import fs from "node:fs"
      import os from "node:os"
      import path from "node:path"
      import { createTestRenderer } from "@opentui/core/testing"
      import { launchChatTui } from "./src/tui/chatApp.ts"
      import { PsionicDaemonServer, resolveTuiServerConnection } from "./src/server/index.ts"

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tui-glimmer-load-race-"))
      const daemonDir = path.join(tmpDir, "daemon")
      const wsDir = path.join(tmpDir, "ws")
      fs.mkdirSync(wsDir, { recursive: true })

      const observed = []
      const daemon = new PsionicDaemonServer({
        daemonDir,
        port: 0,
        defaultEndpoint: {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: "google/gemini-helium"
        },
        defaultSessionOptions: {
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        },
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          const body = init?.body ? JSON.parse(String(init.body)) : {}
          observed.push({ url, model: String(body.model ?? "") })
          if (url.includes("openagents.com")) {
            return new Response(
              JSON.stringify({ error: "Authentication required", code: "unauthenticated", status: 401 }),
              { status: 401, headers: { "content-type": "application/json" } }
            )
          }
          const payload =
            "data: " + JSON.stringify({
              choices: [{ delta: { content: "GLIMMER_QUEUED_WHILE_LOADING_OK" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: 5 }
            }) + "\\n\\ndata: [DONE]\\n\\n"
          return new Response(payload, { status: 200, headers: { "content-type": "text/event-stream" } })
        }
      })

      const waitFor = async (pred, label, timeoutMs = 10000) => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          if (pred()) return
          await new Promise((r) => setTimeout(r, 25))
        }
        throw new Error("Timed out waiting for: " + label)
      }

      const setup = await createTestRenderer({ width: 100, height: 32 })
      let handle
      let bridge
      try {
        const state = await daemon.start()
        const tuiPromise = launchChatTui({
          renderer: setup.renderer,
          mode: "local",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a",
          noSessionPersistence: true,
          bare: true,
          themeName: "dark",
          resolveServerBridge: async () => {
            bridge = await resolveTuiServerConnection({
              server: state.url,
              token: state.token,
              directory: wsDir
            })
            return bridge
          },
          ensureLocalPsionicPort: async (port) => {
            await new Promise((r) => setTimeout(r, 250))
            return {
              id: "local/muse-glimmer-1.5",
              label: "Muse Glimmer 1.5 — 30B + DFlash2 (Local Metal)",
              baseUrl: "http://127.0.0.1:" + port + "/v1"
            }
          },
          bootLocalPsionicModel: async (spec) => {
            await new Promise((r) => setTimeout(r, 250))
            return {
              provider: "psionic-glimmer",
              baseUrl: "http://127.0.0.1:8096/v1",
              model: spec.id
            }
          },
          onReady: (h) => { handle = h }
        })

        await waitFor(() => Boolean(handle), "TUI ready")
        // Wait for initial session connection
        await new Promise((r) => setTimeout(r, 200))

        // Start switching to Glimmer (async 250ms boot), and 40ms later send "sup" WHILE it is still loading!
        const switchPromise = handle.runPrompt("/model local/muse-glimmer-1.5")
        await new Promise((r) => setTimeout(r, 40))
        const supPromise = handle.runPrompt("sup")
        await Promise.all([switchPromise, supPromise])

        await waitFor(
          () => observed.some((r) => r.url === "http://127.0.0.1:8096/v1/chat/completions" && r.model === "local/muse-glimmer-1.5"),
          "sup routed to Glimmer :8096 after loading completed (observed=" + JSON.stringify(observed) + ")"
        )

        if (observed.some((r) => r.url.includes("openagents.com"))) {
          throw new Error("Leaked request to openagents.com: " + JSON.stringify(observed))
        }

        await handle.finishAndExit()
        await tuiPromise
        console.log("TUI_GLIMMER_LOADING_RACE_OK")
      } finally {
        setup.renderer.destroy()
        await bridge?.close()
        await daemon.stop()
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    `
    const isolatedHome = makeTempDir("psionic-tui-glimmer-home-")
    const out = execFileSync("bun", ["-e", script], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
        SSH_CONNECTION: "1"
      }
    })
    expect(out).toContain("TUI_GLIMMER_LOADING_RACE_OK")
  }, 30_000)
})
