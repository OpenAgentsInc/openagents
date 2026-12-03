// Firm reason: 6 (Unit tests for local Psionic Ergo Metal 4 sidecar discovery, model selection predicates, and OpenCode provider routing).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS,
  DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
  ErgoLocalSupervisor,
  HttpSidecarSupervisor,
  PSIONIC_ERGO_LOCAL_MODEL_ID,
  PSIONIC_PROVIDER_ID,
  findFreeLocalPort,
  isPsionicErgoLocalModelId,
  isPsionicErgoModelId,
  normalizePsionicErgoRequestBody,
  parseModelRef,
  readOpenCodeFireworksApiKey,
  readOpenCodeGoogleApiKey
} from "@openagentsinc/agent"
import { createAuthModeCoordinator } from "../authModeCoordinator.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import type { DesktopWindowBus } from "../windows/windowBus.ts"
import {
  ERGO_LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList,
  isErgoLocalModelSelection,
  isErgoModelSelection,
  isLocalModelSelection,
  isTextOnlyModelSelection,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode
} from "../providers/byokDesktopHelpers.ts"
import { resolveErgoLocalPaths } from "./ergo-local.ts"

describe("Local Psionic Ergo E32 Maya-S (Metal 4 + DSpark)", () => {
  it("wires psionic/ergo-e32-maya-s into Desktop models, bypasses cloud auth without triggering Inkling prewarm, and routes parseModelRef cleanly", () => {
    expect(ERGO_LOCAL_MODEL_OPTION_ID).toBe("psionic/ergo-e32-maya-s")
    expect(isPsionicErgoLocalModelId("ergo-e32-maya-s")).toBe(true)
    expect(isPsionicErgoLocalModelId("psionic/ergo-e32-maya-s")).toBe(true)
    expect(isPsionicErgoModelId("psionic/ergo-e32-maya-s")).toBe(false)

    const ref = parseModelRef(ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ref.providerID).toBe(PSIONIC_PROVIDER_ID)
    expect(ref.id).toBe(PSIONIC_ERGO_LOCAL_MODEL_ID)

    expect(isErgoLocalModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(isErgoModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(isLocalModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(false)
    expect(isTextOnlyModelSelection(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(shouldBypassCloudAuthForSubmit(ERGO_LOCAL_MODEL_OPTION_ID)).toBe(true)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: ERGO_LOCAL_MODEL_OPTION_ID,
        hasInstalledLocalWeights: false
      })
    ).toBe(true)

    const modelsReady = buildDesktopModelsList(null, null, null, null, true)
    const ergoLocalReadyOpt = modelsReady.find((m) => m.id === ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ergoLocalReadyOpt).toBeDefined()
    expect(ergoLocalReadyOpt?.local).toBe(true)
    expect(ergoLocalReadyOpt?.ready).toBe(true)
    expect(ergoLocalReadyOpt?.contextLimit).toBe(DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS)
    expect(ergoLocalReadyOpt?.outputLimit).toBe(DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS)

    const modelsNotReady = buildDesktopModelsList(null, null, null, null, false)
    const ergoLocalMissingOpt = modelsNotReady.find((m) => m.id === ERGO_LOCAL_MODEL_OPTION_ID)
    expect(ergoLocalMissingOpt).toBeDefined()
    expect(ergoLocalMissingOpt?.ready).toBe(false)

    const normalized = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [{ role: "user", content: "hello" }],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(normalized["model"]).toBe("ergo-e32-maya-s")
    expect(normalized["stream_options"]).toEqual({ include_usage: true })
    expect(normalized["frequency_penalty"]).toBeUndefined()
    expect(normalized["presence_penalty"]).toBeUndefined()

    const bumped = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [{ role: "user", content: "hello" }],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID,
      { repeatSamplingBump: 2 }
    )
    expect(Number(bumped["frequency_penalty"])).toBeGreaterThan(0)
    expect(Number(bumped["presence_penalty"])).toBeGreaterThan(0)
    expect(Number(bumped["repetition_penalty"])).toBeGreaterThan(1)

    const postTool = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [
          { role: "user", content: "Read quant-recipe.coax" },
          {
            role: "assistant",
            reasoning_content: "I will read quant-recipe.coax.",
            tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: "{}" } }]
          },
          { role: "tool", tool_call_id: "call_1", content: "ER_PHASE2_BOUND_KL :: 0.20;" },
          { role: "user", content: "<system-reminder>\n<context_delta sections=\"memory\"></context_delta>\n</system-reminder>" }
        ],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(Number(postTool["presence_penalty"])).toBeGreaterThanOrEqual(0.65)
    expect(Number(postTool["frequency_penalty"])).toBeGreaterThanOrEqual(0.45)

    const turn2User = normalizePsionicErgoRequestBody(
      {
        model: "psionic/ergo-e32-maya-s",
        messages: [
          ...(postTool["messages"] as Array<unknown>),
          { role: "assistant", content: "ER_PHASE2_BOUND_KL is 0.20." },
          { role: "user", content: "Now report ER_PHASE2_BOUND_AGREEMENT." }
        ],
        stream: true
      },
      PSIONIC_ERGO_LOCAL_MODEL_ID
    )
    expect(turn2User["presence_penalty"]).toBeUndefined()
    expect(turn2User["frequency_penalty"]).toBeUndefined()
  })

  it("discovers staged psionic-ergo-metal + ergo-kernels.metal + QPack checkpoint directory on darwin-arm64", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ergo-local-test-"))
    try {
      const binDir = path.join(tmp, "resources", "psionic", "darwin-arm64")
      const modelDir = path.join(tmp, "home", ".openagents", "models", "ergo-e32-maya-s")
      fs.mkdirSync(binDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })
      fs.writeFileSync(path.join(binDir, "psionic-ergo-metal"), "#!/bin/sh\nexit 0\n")
      fs.writeFileSync(path.join(binDir, "ergo-kernels.metal"), "// metal kernels\n")
      fs.writeFileSync(path.join(modelDir, "shard-00.qpack"), "QPK1")
      fs.writeFileSync(path.join(modelDir, "qz_card.json"), "{\"promoted\":true}\n")
      fs.writeFileSync(path.join(modelDir, "dspark.qpack"), "DSPK")

      const resolved = resolveErgoLocalPaths({
        resourcesPath: path.join(tmp, "resources"),
        homeDir: path.join(tmp, "home"),
        platform: "darwin",
        arch: "arm64",
        env: {}
      })
      expect(resolved.supported).toBe(true)
      expect(resolved.installed).toBe(true)
      expect(resolved.dsparkPresent).toBe(true)
      expect(resolved.binaryPath).toBe(path.join(binDir, "psionic-ergo-metal"))
      expect(resolved.kernelsPath).toBe(path.join(binDir, "ergo-kernels.metal"))
      expect(resolved.modelDir).toBe(modelDir)

      const linuxResolved = resolveErgoLocalPaths({
        resourcesPath: path.join(tmp, "resources"),
        homeDir: path.join(tmp, "home"),
        platform: "linux",
        arch: "x64",
        env: {}
      })
      expect(linuxResolved.supported).toBe(false)
      expect(linuxResolved.installed).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("shares HttpSidecarSupervisor across ErgoLocalSupervisor (single-flight boot, /health poll, proc error guard, and SIGTERM teardown)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ergo-sup-test-"))
    try {
      const mockServerScript = path.join(tmp, "mock-ergo-server.mjs")
      const spawnLogPath = path.join(tmp, "spawns.log")
      fs.writeFileSync(
        mockServerScript,
        [
          'import fs from "node:fs";',
          'import http from "node:http";',
          "const args = process.argv.slice(2);",
          'const portIdx = args.indexOf("--port");',
          "const port = Number(args[portIdx + 1]);",
          `fs.appendFileSync(${JSON.stringify(spawnLogPath)}, String(process.pid) + "\\n");`,
          "const server = http.createServer((req, res) => {",
          '  if (req.url === "/health") {',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(JSON.stringify({ ok: true, model: "ergo-e32-maya-s" }));',
          "    return;",
          "  }",
          "  res.writeHead(404); res.end();",
          "});",
          'server.listen(port, "127.0.0.1");',
          'process.on("SIGTERM", () => { server.close(() => process.exit(0)); });'
        ].join("\n"),
        "utf8"
      )

      const freePort = await findFreeLocalPort()
      const supervisor = new ErgoLocalSupervisor({
        homeDir: tmp,
        defaultPort: freePort,
        healthPollMs: 30,
        bootTimeoutMs: 4_000,
        stopTimeoutMs: 1_500,
        env: {},
        spawnCommand: {
          command: process.execPath,
          prefixArgs: [mockServerScript]
        }
      })

      try {
        const [url1, url2] = await Promise.all([
          supervisor.ensureServerBaseUrl(),
          supervisor.ensureServerBaseUrl()
        ])
        expect(url1).toBe(`http://127.0.0.1:${freePort}/v1`)
        expect(url2).toBe(url1)
        const spawns = fs.readFileSync(spawnLogPath, "utf8").trim().split("\n")
        expect(spawns).toHaveLength(1)
      } finally {
        await supervisor.dispose()
      }

      // Verify missing binary surfaces clean proc.once("error") message instead of uncaught exception
      const badHttpSup = new HttpSidecarSupervisor({
        name: "missing-sidecar",
        parseHealth: () => ({ ok: true }),
        healthPollMs: 20,
        bootTimeoutMs: 1_000
      })
      await expect(
        badHttpSup.spawnAndWaitForHealth({
          command: path.join(tmp, "does-not-exist-binary"),
          args: [],
          port: freePort,
          logFilePath: path.join(tmp, "missing.log")
        })
      ).rejects.toThrow(/missing-sidecar failed during startup/)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("reads shared ~/.local/share/opencode/auth.json keys for Fireworks and Google and unifies AuthModeCoordinator local_only model fallback", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-opencode-auth-test-"))
    try {
      const authDir = path.join(tmp, "xdg", "opencode")
      fs.mkdirSync(authDir, { recursive: true })
      fs.writeFileSync(
        path.join(authDir, "auth.json"),
        JSON.stringify({
          fireworks: { key: "fw_test_shared_key" },
          google: { key: "goog_test_voice_key" }
        }),
        "utf8"
      )
      const env = { XDG_DATA_HOME: path.join(tmp, "xdg") }
      expect(readOpenCodeFireworksApiKey(env, tmp)).toBe("fw_test_shared_key")
      expect(readOpenCodeGoogleApiKey(env, tmp)).toBe("goog_test_voice_key")

      let currentPrefs: DesktopPrefs = {
        ...DEFAULT_DESKTOP_PREFS,
        selectedModel: "google/gemini-4-neon",
        localOnlyMode: false
      }
      const events: Array<Record<string, unknown>> = []
      const ideEvents: Array<Record<string, unknown>> = []
      let engineModel = currentPrefs.selectedModel

      const fakeBus = {
        primaryWindow: () => null,
        sendToAllRenderers: () => {},
        sendToFocusedRenderer: () => {},
        pushEventToWeb: (ev: Record<string, unknown>) => events.push(ev),
        pushIdeEventToWeb: (ev: Record<string, unknown>) => ideEvents.push(ev),
        pushRpcReplyToWeb: () => {},
        pushSubmitAckToWeb: () => {},
        focusWebInput: () => {},
        pushCwdStateToWeb: () => {},
        refreshGitStatusAndPush: async () => ({
          isGitRepo: false,
          cwd: tmp,
          branch: "",
          totalAdditions: 0,
          totalDeletions: 0,
          files: []
        }),
        attachWindowListeners: () => {}
      } satisfies DesktopWindowBus

      const fakeRt = {
        get prefs() {
          return currentPrefs
        },
        set prefs(next: DesktopPrefs) {
          currentPrefs = next
        },
        localOnlyMode: false,
        authVerified: false,
        authCheckInFlight: false,
        store: {
          savePrefs: (patch: Partial<DesktopPrefs>) => {
            currentPrefs = { ...currentPrefs, ...patch }
            return currentPrefs
          }
        },
        localModels: {
          hasAnyInstalledVariant: () => false,
          handlePrefsChanged: () => {},
          probeAndPrewarmIfConfigured: async () => {},
          prewarmIfConfigured: () => {},
          ensureProbed: async () => null
        },
        ergoLocal: {
          resolvePaths: () => ({
            supported: true,
            binaryPath: "/bin/ergo",
            kernelsPath: "/bin/k.metal",
            modelDir: "/models/ergo",
            installed: true,
            dsparkPresent: true
          })
        },
        engine: {
          setModel: (m: string) => {
            engineModel = m
          },
          start: async () => {},
          setAccessToken: () => {},
          hydrateJobsForConversation: async () => []
        },
        logger: {
          info: () => {},
          warn: () => {},
          error: () => {}
        }
      } as unknown as DesktopRuntime

      const coordinator = createAuthModeCoordinator({
        ensureRuntime: () => fakeRt,
        windowBus: fakeBus
      })

      const entered = coordinator.enterLocalOnlyMode()
      expect(entered.localOnlyMode).toBe(true)
      expect(entered.selectedModel).toBe(ERGO_LOCAL_MODEL_OPTION_ID)
      expect(engineModel).toBe(ERGO_LOCAL_MODEL_OPTION_ID)
      expect(events).toContainEqual({
        kind: "auth",
        state: "local_only",
        accountId: "",
        email: "",
        label: "Local Mode"
      })
      expect(ideEvents.some((e) => e["kind"] === "prefs")).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
