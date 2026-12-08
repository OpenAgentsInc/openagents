// Firm reason: 6 (Deterministic Effect v4 ManagedRuntime & Layer unit tests for Electron main without booting Electron #14507).
import { Duration, Effect, Fiber, Layer, ManagedRuntime, Option, Redacted, Ref, Schema } from "effect"
import { TestClock } from "effect/testing"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it } from "vitest"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { loadDesktopMainEnvConfig } from "./desktopEnvConfig.ts"
import {
  canonicalExistingDirectoryEffect,
  readDesktopStateJsonEffect,
  writeDesktopStateJsonEffect
} from "./state.ts"
import { DesktopIpcError, serializeDesktopIpcError } from "./effectErrors.ts"
import {
  AgentQSplitRouterService,
  ComputerUseGateService,
  CoworkVmManagerService,
  DesktopArtifactStoreService,
  DesktopAuthManagerService,
  DesktopDictationControllerService,
  DesktopHostSwarmSyncService,
  DesktopLocalKeyManagerService,
  DesktopLogger,
  DesktopLoggerService,
  DesktopMcpAppRegistryService,
  DesktopMcpStoreService,
  DesktopStoreService,
  DesktopWindowRegistryService,
  GamebuilderBridgeService,
  LocalProjectsStoreService,
  LocalTranscriptsStoreService,
  makeAgentQSplitRouterLayer,
  makeComputerUseGateLayer,
  makeCoworkVmManagerLayer,
  makeDesktopArtifactStoreLayer,
  makeDesktopAuthManagerLayer,
  makeDesktopDictationControllerLayer,
  makeDesktopHostSwarmSyncLayer,
  makeDesktopLocalKeyManagerLayer,
  makeDesktopLoggerLayer,
  makeDesktopMcpAppRegistryLayer,
  makeDesktopMcpStoreLayer,
  makeDesktopStoreLayer,
  makeDesktopWindowRegistryLayer,
  makeGamebuilderBridgeLayer,
  makeLocalProjectsStoreLayer,
  makeLocalTranscriptsStoreLayer,
  makeProInteractionResumeBridgeLayer,
  makeQwen4TelemetryHubLayer,
  makeSqliteEncryptedOutboxStorageLayer,
  makeVsockGuestToolRouterLayer,
  ProInteractionResumeBridgeService,
  Qwen4TelemetryHubService,
  SqliteEncryptedOutboxStorageService,
  VsockGuestToolRouterService
} from "./effectServices.ts"
import {
  pollUntilEffect,
  startEffectSmokePoller,
  waitForEventOnceEffect
} from "./smoke/smokeEffectHelpers.ts"
import { DEFAULT_DESKTOP_PREFS } from "./storage.ts"
import {
  createDesktopMainManagedRuntime,
  DesktopMainRuntimeService,
  runDesktopIpcEffect
} from "./mainRuntime.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import type { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import { CoworkVmImageMissingError } from "./vm/coworkVmManager.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Desktop Main Effect v4 ManagedRuntime & Services (#14507)", () => {
  it("composes all core main-process services in a ManagedRuntime without Electron and runs acquireRelease teardown on dispose()", async () => {
    const tmp = makeTempDir("oa-desktop-effect-")
    let supervisorDisposed = false
    const fakeSupervisor = {
      resolvePaths: () => ({ supported: true, backend: "metal", binaryPath: null, kernelPath: null }),
      getModelStatuses: () => [],
      getActiveDownloadProgress: () => null,
      dispose: async () => {
        supervisorDisposed = true
      }
    } as unknown as TranscribeLocalSupervisor
    const duplex = new PassThrough()
    const testKey = new Uint8Array(32).fill(7)

    const appLayer = Layer.mergeAll(
      makeDesktopLoggerLayer(":memory:"),
      makeDesktopWindowRegistryLayer(),
      makeDesktopLocalKeyManagerLayer({ testKey }),
      makeDesktopAuthManagerLayer({
        apiOrigin: "http://127.0.0.1:0",
        authFilePath: path.join(tmp, "auth.json")
      }),
      makeDesktopMcpStoreLayer({ dbPath: ":memory:", homeDir: tmp }),
      makeCoworkVmManagerLayer({ vmRootDir: path.join(tmp, "vm") }),
      makeVsockGuestToolRouterLayer({ stream: duplex, hostWorkspaceRoot: tmp }),
      makeDesktopArtifactStoreLayer(),
      makeDesktopDictationControllerLayer({
        supervisor: fakeSupervisor,
        configPath: path.join(tmp, "dictation.json")
      }),
      makeSqliteEncryptedOutboxStorageLayer({
        dbPath: ":memory:",
        localKey: testKey
      })
    )

    const rt = ManagedRuntime.make(appLayer)

    const refs = await rt.runPromise(
      Effect.gen(function* () {
        yield* Effect.logInfo("effect-logger-bridge-check")
        const logger = yield* DesktopLoggerService
        const windows = yield* DesktopWindowRegistryService
        const keyManager = yield* DesktopLocalKeyManagerService
        const auth = yield* DesktopAuthManagerService
        const mcpStore = yield* DesktopMcpStoreService
        const coworkVm = yield* CoworkVmManagerService
        const vsockRouter = yield* VsockGuestToolRouterService
        const artifactStore = yield* DesktopArtifactStoreService
        const dictation = yield* DesktopDictationControllerService
        const outbox = yield* SqliteEncryptedOutboxStorageService

        expect(logger.getRecentEntries().some((e) => e.message.includes("effect-logger-bridge-check"))).toBe(true)
        expect(windows.all()).toHaveLength(0)
        expect(keyManager.isDisposed()).toBe(false)
        expect(auth.isAuthenticated).toBe(false)
        expect(mcpStore.listServers()).toEqual([])
        expect(coworkVm.inspectReadiness().readyToBoot).toBe(false)
        expect(vsockRouter.invokedTools).toEqual([])
        expect(artifactStore.getRecord("missing")).toBeNull()
        expect(dictation.getStatus().config.modelId).toBe("cohere-transcribe-2-nano")
        expect(outbox.dbPath).toBe(":memory:")

        return { keyManager, mcpStore }
      })
    )

    await rt.dispose()
    expect(refs.keyManager.isDisposed()).toBe(true)
    expect(supervisorDisposed).toBe(true)
    duplex.destroy()
  })

  it("wires root createDesktopMainManagedRuntime lifecycle & uniform tagged IPC error serialization", async () => {
    const logger = new DesktopLogger(":memory:")
    let released = false

    const managed = createDesktopMainManagedRuntime({
      acquireRuntime: () => ({ logger }) as unknown as DesktopRuntime,
      releaseRuntime: async () => {
        released = true
      }
    })

    const okResult = await runDesktopIpcEffect(
      managed,
      "ping",
      Effect.gen(function* () {
        const rt = yield* DesktopMainRuntimeService
        yield* Effect.logInfo("ipc-ping-ok")
        return { ok: true, hasLogger: Boolean(rt.logger) }
      })
    )
    expect(okResult).toEqual({ ok: true, hasLogger: true })
    expect(logger.getRecentEntries().some((e) => e.message.includes("ipc-ping-ok"))).toBe(true)

    const errResult = await runDesktopIpcEffect(
      managed,
      "boom",
      Effect.fail(
        new DesktopIpcError({
          code: "invalid_arg",
          method: "boom",
          message: "Missing required argument"
        })
      )
    )
    expect(errResult).toEqual({
      ok: false,
      error: "Missing required argument",
      errorTag: "DesktopIpcError",
      errorCode: "invalid_arg"
    })

    await managed.dispose()
    expect(released).toBe(true)
  })

  it("models CoworkVmImageMissingError and DesktopIpcError as Schema.TaggedError", () => {
    const missing = CoworkVmImageMissingError.fromReadiness({
      supportedPlatform: true,
      platform: "darwin",
      arch: "arm64",
      vmRootDir: "/tmp/vm",
      kernelPath: "/tmp/vm/vmlinuz",
      initrdPath: "/tmp/vm/initramfs.img",
      compressedRootfsPath: "/tmp/vm/rootfs.img.zst",
      decompressedRootfsPath: "/tmp/vm/rootfs.img",
      hasKernel: false,
      hasRootfs: false,
      readyToBoot: false,
      missingArtifacts: ["vmlinuz", "rootfs.img"]
    })
    expect(missing._tag).toBe("CoworkVmImageMissingError")
    expect(missing).toBeInstanceOf(CoworkVmImageMissingError)
    const decodedMissing = Schema.decodeUnknownSync(CoworkVmImageMissingError)({
      _tag: "CoworkVmImageMissingError",
      vmRootDir: "/tmp/vm",
      missingArtifacts: ["vmlinuz"],
      message: "missing kernel"
    })
    expect(decodedMissing).toBeInstanceOf(CoworkVmImageMissingError)
    expect(decodedMissing.vmRootDir).toBe("/tmp/vm")

    const serialized = serializeDesktopIpcError(missing)
    expect(serialized.ok).toBe(false)
    expect(serialized.errorTag).toBe("CoworkVmImageMissingError")
  })

  it("composes all 10 Wave 2 extended desktop services and runs acquireRelease teardown cleanly (#14520)", async () => {
    const tmp = makeTempDir("oa-desktop-ext-")
    const testKey = new Uint8Array(32).fill(9)

    const extendedLayer = Layer.mergeAll(
      makeDesktopStoreLayer(":memory:"),
      makeLocalProjectsStoreLayer(":memory:", { localKey: testKey }),
      makeLocalTranscriptsStoreLayer(":memory:", { localKey: testKey }),
      makeComputerUseGateLayer(),
      makeDesktopMcpAppRegistryLayer(),
      makeProInteractionResumeBridgeLayer({
        getAuthSession: () => null,
        getActiveCwd: () => tmp,
        getActiveConversationId: () => null,
        injectPromptIntoSession: async () => false
      }),
      makeAgentQSplitRouterLayer({
        getPrefs: () => DEFAULT_DESKTOP_PREFS,
        getActiveCwd: () => tmp,
        stateDir: tmp
      }),
      makeDesktopHostSwarmSyncLayer({
        authManager: {
          isAuthenticated: false,
          getState: () => ({ authenticated: false, apiOrigin: "http://127.0.0.1:0", user: null, session: null }),
          getActiveAccessToken: async () => null
        } as unknown as Parameters<typeof makeDesktopHostSwarmSyncLayer>[0]["authManager"],
        getSnapshot: () => ({}) as ReturnType<Parameters<typeof makeDesktopHostSwarmSyncLayer>[0]["getSnapshot"]>,
        isLocalOnlyMode: () => true,
        getAppVersion: () => "0.1.0-test",
        enabled: false
      }),
      makeQwen4TelemetryHubLayer({
        getSelectedModel: () => "psionic/qwen4-35b-a3b",
        psionic: {} as Parameters<typeof makeQwen4TelemetryHubLayer>[0]["psionic"],
        qwen4Local: {} as Parameters<typeof makeQwen4TelemetryHubLayer>[0]["qwen4Local"],
        pushFrame: () => {}
      }),
      makeGamebuilderBridgeLayer({ worldsDir: path.join(tmp, "worlds") })
    )

    const rt = ManagedRuntime.make(extendedLayer)
    await rt.runPromise(
      Effect.gen(function*() {
        const store = yield* DesktopStoreService
        const projects = yield* LocalProjectsStoreService
        const transcripts = yield* LocalTranscriptsStoreService
        const computerUse = yield* ComputerUseGateService
        const mcpApps = yield* DesktopMcpAppRegistryService
        const proResume = yield* ProInteractionResumeBridgeService
        const splitRouter = yield* AgentQSplitRouterService
        const swarmSync = yield* DesktopHostSwarmSyncService
        const qwen4Hub = yield* Qwen4TelemetryHubService
        const gamebuilder = yield* GamebuilderBridgeService

        expect(store.getPrefs().selectedModel).toBeTruthy()
        expect(projects.listProjects()).toEqual([])
        expect(transcripts.listTranscripts()).toEqual([])
        expect(computerUse).toBeDefined()
        expect(mcpApps).toBeDefined()
        expect(proResume).toBeDefined()
        expect(splitRouter).toBeDefined()
        expect(swarmSync).toBeDefined()
        expect(qwen4Hub).toBeDefined()
        expect(gamebuilder).toBeDefined()
      })
    )
    await rt.dispose()
  })

  it("runs smoke Effect Schedule.spaced polling, waitForEventOnceEffect, and poller interruption cleanly (#14520)", async () => {
    const program = Effect.gen(function*() {
      const attempts = yield* Ref.make(0)
      const fiber = yield* Effect.forkChild(
        pollUntilEffect(
          Ref.updateAndGet(attempts, (n) => n + 1).pipe(
            Effect.map((n) => (n >= 3 ? Option.some(`hit-${n}`) : Option.none<string>()))
          ),
          { intervalMs: 50, timeoutMs: 1_000 }
        )
      )
      yield* TestClock.adjust(Duration.millis(50))
      yield* TestClock.adjust(Duration.millis(50))
      yield* TestClock.adjust(Duration.millis(50))
      const res = yield* Fiber.join(fiber)
      expect(Option.isSome(res)).toBe(true)
      expect(Option.getOrNull(res)).toBe("hit-3")
    }).pipe(Effect.provide(TestClock.layer()))
    await Effect.runPromise(program)

    const emitter = new EventEmitter()
    const waitPromise = Effect.runPromise(waitForEventOnceEffect(emitter, "ready", 500))
    emitter.emit("ready")
    expect(await waitPromise).toBe(true)

    let ticks = 0
    const poller = startEffectSmokePoller(
      Effect.sync(() => {
        ticks += 1
      }),
      10
    )
    await new Promise((r) => setTimeout(r, 35))
    await poller.stop()
    expect(ticks).toBeGreaterThanOrEqual(1)
  })

  it("loads DesktopMainEnvConfig with defaults and Config.Redacted secret masking (#14523)", () => {
    const def = loadDesktopMainEnvConfig({})
    expect(def.skipPsionic).toBe(false)
    expect(def.smokeExit).toBe(false)
    expect(Option.isNone(def.authToken)).toBe(true)

    const cfg = loadDesktopMainEnvConfig({
      OA_SKIP_PSIONIC: "1",
      OA_AUTH_TOKEN: "tok_secret_desktop_123",
      GEMINI_API_KEY: "AIza_secret_456"
    })
    expect(cfg.skipPsionic).toBe(true)
    expect(JSON.stringify(cfg)).not.toContain("tok_secret_desktop_123")
    expect(JSON.stringify(cfg)).not.toContain("AIza_secret_456")
    expect(Redacted.value(Option.getOrThrow(cfg.authToken))).toBe("tok_secret_desktop_123")
    expect(Redacted.value(Option.getOrThrow(cfg.geminiApiKey))).toBe("AIza_secret_456")
  })

  it("reads/writes DesktopCwdState and checks directories via in-memory FileSystem with zero disk I/O (#14524)", async () => {
    const mem = makeMemoryFileSystem({}, ["/virtual/repo"])
    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const dir = yield* canonicalExistingDirectoryEffect("/virtual/repo")
        const missing = yield* canonicalExistingDirectoryEffect("/virtual/missing")
        yield* writeDesktopStateJsonEffect("/virtual/config/cwd.json", {
          cwd: "/virtual/repo",
          recentCwds: ["/virtual/repo"]
        })
        const loaded = yield* readDesktopStateJsonEffect("/virtual/config/cwd.json")
        return { dir, missing, loaded }
      }).pipe(Effect.provide(mem.layer))
    )
    expect(Option.getOrUndefined(result.dir)).toBe("/virtual/repo")
    expect(Option.isNone(result.missing)).toBe(true)
    expect(Option.getOrUndefined(result.loaded)).toEqual({
      cwd: "/virtual/repo",
      recentCwds: ["/virtual/repo"]
    })
  })
})
