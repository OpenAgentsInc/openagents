// Firm reason: 6 (Deterministic Effect v4 ManagedRuntime & Layer unit tests for Electron main without booting Electron #14507).
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it } from "vitest"
import { DesktopIpcError, serializeDesktopIpcError } from "./effectErrors.ts"
import {
  CoworkVmManagerService,
  DesktopArtifactStoreService,
  DesktopAuthManagerService,
  DesktopDictationControllerService,
  DesktopLocalKeyManagerService,
  DesktopLogger,
  DesktopLoggerService,
  DesktopMcpStoreService,
  DesktopWindowRegistryService,
  makeCoworkVmManagerLayer,
  makeDesktopArtifactStoreLayer,
  makeDesktopAuthManagerLayer,
  makeDesktopDictationControllerLayer,
  makeDesktopLocalKeyManagerLayer,
  makeDesktopLoggerLayer,
  makeDesktopMcpStoreLayer,
  makeDesktopWindowRegistryLayer,
  makeSqliteEncryptedOutboxStorageLayer,
  makeVsockGuestToolRouterLayer,
  SqliteEncryptedOutboxStorageService,
  VsockGuestToolRouterService
} from "./effectServices.ts"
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
})
