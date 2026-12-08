import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Fiber, Layer, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatTemplateOverrideIndexService,
  EffectPubSubEmitter,
  HttpSidecarSupervisor,
  LocalSidecarRouterService,
  makeChatTemplateOverrideIndexLayer,
  makeLocalSidecarRouterLayer,
  makeModelProfileStoreLayer,
  makeOlmicroShadowSidecarLayer,
  makeSwarmTransferSupervisorLayer,
  ModelManifestError,
  ModelProfileStoreService,
  OlmicroShadowSidecarService,
  PsionicLocalModelManagerService,
  PsionicModelStore,
  PsionicModelStoreService,
  SidecarEarlyExitError,
  SidecarPortUnavailableError,
  SwarmTransferSupervisorService,
  findFreeLocalPortEffect,
  getVariantStatusEffect,
  isProcessAlive,
  makeHttpSidecarSupervisorEffect,
  makePsionicLocalModelManagerLayer,
  makePsionicModelStoreLayer
} from "../src/index.ts"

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

describe("Effect v4 Sidecar & Psionic Store Services (#14499)", () => {
  it("acquireScopedProcess terminates spawned sidecar child automatically on Scope close", async () => {
    const dir = makeTempDir("oa-sidecar-scoped-")
    const serverScript = path.join(dir, "mock-sidecar.mjs")
    fs.writeFileSync(
      serverScript,
      `
import http from "node:http";
const port = Number(process.argv[2]);
const srv = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
      "utf8"
    )

    const logFile = path.join(dir, "sidecar.log")
    const pidFile = path.join(dir, "sidecar.pid")
    let observedPid: number | null = null

    const program = Effect.scoped(
      Effect.gen(function* () {
        const sup = yield* makeHttpSidecarSupervisorEffect<{ readonly ok: true }>({
          name: "mock-scoped-sidecar",
          allowEphemeralPortFallback: true,
          healthPollMs: 50,
          bootTimeoutMs: 5000,
          stopTimeoutMs: 2000,
          pidFilePath: pidFile,
          parseHealth: (body) =>
            body && typeof body === "object" && (body as Record<string, unknown>)["ok"] === true
              ? { ok: true }
              : null
        })

        const port = yield* sup.findFreePortEffect(null)
        const booted = yield* sup.acquireScopedProcess({
          command: process.execPath,
          args: [serverScript, String(port)],
          port,
          logFilePath: logFile
        })

        observedPid = booted.pid
        expect(booted.pid).not.toBeNull()
        expect(isProcessAlive(booted.pid!)).toBe(true)
        expect(booted.health).toEqual({ ok: true })
        return booted.port
      })
    )

    const port = await Effect.runPromise(program)
    expect(port).toBeGreaterThan(0)
    expect(observedPid).not.toBeNull()
    expect(isProcessAlive(observedPid!)).toBe(false)
    expect(fs.existsSync(pidFile)).toBe(false)
  })

  it("produces catchTag-able SidecarEarlyExitError with log tail on fast failure", async () => {
    const dir = makeTempDir("oa-sidecar-fail-")
    const crashScript = path.join(dir, "crash.mjs")
    fs.writeFileSync(
      crashScript,
      `console.error("fatal: missing weights"); process.exit(42);\n`,
      "utf8"
    )
    const logFile = path.join(dir, "crash.log")

    const program = Effect.gen(function* () {
      const sup = yield* makeHttpSidecarSupervisorEffect<{ readonly ok: true }>({
        name: "crash-sidecar",
        allowEphemeralPortFallback: true,
        healthPollMs: 30,
        bootTimeoutMs: 3000,
        parseHealth: () => null
      })
      const port = yield* sup.findFreePortEffect(null)
      return yield* sup
        .spawnAndWaitForHealthEffect({
          command: process.execPath,
          args: [crashScript],
          port,
          logFilePath: logFile
        })
        .pipe(
          Effect.catchTag("SidecarEarlyExitError", (err) =>
            Effect.succeed({
              tag: err._tag,
              exitCode: err.exitCode,
              hasLog: err.logTail.some((l) => l.includes("missing weights"))
            })
          )
        )
    })

    const result = await Effect.runPromise(program)
    expect(result).toEqual({
      tag: "SidecarEarlyExitError",
      exitCode: 42,
      hasLog: true
    })
  })

  it("produces catchTag-able SidecarPortUnavailableError when range is exhausted", async () => {
    const sup = new HttpSidecarSupervisor({
      name: "exhausted-port-sidecar",
      parseHealth: () => null
    })
    expect(sup.name).toBe("exhausted-port-sidecar")

    const result = await Effect.runPromise(
      findFreeLocalPortEffect({
        preferredPort: null,
        rangeStart: 1,
        rangeEnd: 0,
        allowEphemeralFallback: false,
        label: "exhausted-port-sidecar"
      }).pipe(
        Effect.catchTag("SidecarPortUnavailableError", (err) =>
          Effect.succeed(err._tag)
        )
      )
    )
    expect(result).toBe("SidecarPortUnavailableError")
    expect(new SidecarPortUnavailableError({ sidecarName: "x", message: "m" })).toBeInstanceOf(
      Error
    )
    expect(
      new SidecarEarlyExitError({
        sidecarName: "x",
        exitCode: 1,
        exitSignal: null,
        logTail: [],
        message: "m"
      })
    ).toBeInstanceOf(Error)
  })

  it("provides scoped PsionicModelStoreService and PsionicLocalModelManagerService layers with PubSub streams", async () => {
    const dir = makeTempDir("oa-psionic-layer-")

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* PsionicModelStoreService
        const manager = yield* PsionicLocalModelManagerService

        expect(store).toBeInstanceOf(PsionicModelStore)
        expect(manager.getCatalog().length).toBeGreaterThan(0)
        expect(manager.getQwen4MtpStatus().id).toBe("qwen4-mtp-q4km")
        expect(manager.getQwen4MmprojStatus().id).toBe("qwen4-mmproj-bf16")

        // Verify PubSub progressStream mirrors EventEmitter progress events
        const collector = yield* Stream.take(store.progressStream, 1).pipe(
          Stream.runCollect,
          Effect.forkChild
        )
        yield* Effect.yieldNow
        store.emit("progress", {
          variantId: "inkling-2-mini",
          phase: "downloading",
          downloadedBytes: 100,
          totalBytes: 1000,
          bytesPerSec: 100,
          etaSeconds: 9,
          verifyPct: 0
        })
        const collected = yield* Fiber.join(collector)
        const events = Array.from(collected)
        expect(events).toHaveLength(1)
        expect(events[0]?.downloadedBytes).toBe(100)

        // Verify typed ModelManifestError via catchTag
        const missingTag = yield* getVariantStatusEffect(store, "non-existent-variant-id").pipe(
          Effect.catchTag("ModelManifestError", (err) => Effect.succeed(err._tag))
        )
        expect(missingTag).toBe("ModelManifestError")
        expect(new ModelManifestError({ message: "bad" })).toBeInstanceOf(Error)
        return true
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            makePsionicModelStoreLayer({ rootDir: dir }),
            makePsionicLocalModelManagerLayer({ store: { rootDir: dir } })
          )
        )
      )
    )

    expect(result).toBe(true)
  })

  it("replaces EventEmitter with EffectPubSubEmitter and composes remaining sidecar Effect services (#14517)", async () => {
    const dir = makeTempDir("oa-sidecar-wave2-")
    const store = new PsionicModelStore({ rootDir: dir })
    expect(store).toBeInstanceOf(EffectPubSubEmitter)

    const layer = Layer.mergeAll(
      makeOlmicroShadowSidecarLayer({ databasePath: ":memory:" }),
      makeLocalSidecarRouterLayer(),
      makeChatTemplateOverrideIndexLayer(),
      makeModelProfileStoreLayer({ filePath: path.join(dir, "profiles.json") }),
      makeSwarmTransferSupervisorLayer({
        binaryPath: null,
        getModelsRootDir: () => dir,
        getMaxDownloadBps: () => 0,
        getHfFirst: () => true,
        getHfToken: async () => null,
        onChange: () => {},
        onCompletedFile: () => {}
      })
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* OlmicroShadowSidecarService
        yield* LocalSidecarRouterService
        yield* ChatTemplateOverrideIndexService
        yield* ModelProfileStoreService
        const swarm = yield* SwarmTransferSupervisorService
        expect(swarm.getActiveSnapshots().rows).toEqual([])

        const f = yield* store
          .eventStream<{ readonly ok: boolean }>("custom-check")
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild)
        yield* Effect.yieldNow
        store.emit("custom-check", { ok: true })
        const collected = yield* Fiber.join(f)
        expect(collected).toEqual([{ ok: true }])
      }).pipe(Effect.provide(layer))
    )
  })
})
