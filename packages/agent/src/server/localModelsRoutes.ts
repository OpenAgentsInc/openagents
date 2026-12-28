/**
 * Shared Daemon Local Models Control Plane (`/api/local-models/*`) (`#15121`, Epic `#15128`).
 *
 * Exposes all 16 `/api/local-models/*` endpoints + `/jobs/:jobId/{pause,resume,cancel}`
 * aliases, SSE job progress streaming (`"local_models.job"`), and the live
 * `SetupLocalModelsPort` bridge consumed by `/api/setup/*`.
 *
 * Pure Effect v4 (`0` interior `Effect.run*` escapes, `0` cloud/provider host literals).
 */
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import { HttpEffect, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  LocalHardwareSnapshot,
  LocalModelActivateRequest,
  LocalModelActivateResponse,
  LocalModelCatalogResponse,
  LocalModelDeleteResponse,
  LocalModelDownloadBrowsedRequest,
  LocalModelDownloadRequest,
  LocalModelEjectResponse,
  LocalModelJobActionRequest,
  LocalModelJobProgressEvent,
  LocalModelJobSnapshot,
  LocalModelJobsResponse,
  LocalModelQuickstartRequest,
  LocalModelSearchFilesResponse,
  LocalModelSearchResponse,
  LocalModelServerActionRequest,
  LocalModelSideloadRequest,
  LocalModelSideloadResponse,
  LocalModelsControlError,
  LocalModelsStatusResponse
} from "../protocol/localModelsSchemas.ts"
import {
  EMPTY_SETUP_LOCAL_STATUS,
  SetupLocalModelsPort,
  type SetupLocalModelsPortService,
  type SetupLocalRuntimeProbeResult,
  type SetupLocalStatus,
  type SetupReusableBlobEntry
} from "../protocol/setupAuthSchemas.ts"
import {
  LocalModelQuickstartEngine,
  makeLocalModelQuickstartEngine,
  type LocalModelQuickstartEngineShape,
  type MakeLocalModelQuickstartEngineOptions
} from "../sidecars/localModelQuickstartEngine.ts"
import {
  defaultPlanPackArtifacts,
  isLocalRuntimeStoppedByUserFence,
  resolveLocalRuntimeStopFencePath
} from "../sidecars/localModelQuickstartHelpers.ts"

export { isLocalRuntimeStoppedByUserFence, resolveLocalRuntimeStopFencePath }
import { probeHardware } from "../sidecars/hardware.ts"
import {
  estimateReusableBlobSavings,
  type ExtraModelCacheRootInput,
  type ReusableArtifactSpec
} from "../sidecars/modelCacheReuse.ts"
import { LOCAL_MODEL_PACKS } from "../sidecars/modelPacks.ts"
import {
  EventFeed,
  formatServerEventSseFrame,
  formatSubscriberOverflowSseFrame,
  makeEventFeedLayer,
  type EventFeedShape
} from "./eventFeed.ts"
import {
  authorizeSetupOrAuthRequestEffect,
  decodeOptionalJsonRequestEffect,
  scrubSetupWireMessage,
  setupJsonResponse,
  type SetupRouteGuardOptions
} from "./setupRoutes.ts"

export interface LiveSetupLocalModelsPortOptions {
  readonly homeDir?: string | undefined
  readonly modelsRootDir?: string | undefined
  readonly extraCacheRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined
}

export function createLiveSetupLocalModelsPort(
  engine: LocalModelQuickstartEngineShape,
  options: LiveSetupLocalModelsPortOptions = {}
): SetupLocalModelsPortService {
  const homeDir = options.homeDir ?? os.homedir()
  const modelsRootDir =
    options.modelsRootDir ?? path.join(homeDir, ".openagents", "models")

  const getSetupLocalSnapshot: SetupLocalModelsPortService["getSetupLocalSnapshot"] = (
    opts
  ) =>
    Effect.gen(function* () {
      const [hardware, catalog, status] = yield* Effect.all([
        engine.getHardware(opts),
        engine.getCatalog(),
        engine.getStatus()
      ])
      const recommendedPack =
        catalog.packs.find((p) => p.fit === "recommended") ??
        catalog.packs.find((p) => p.fit === "fits") ??
        null
      const installedPackIds = catalog.packs.filter((p) => p.installed).map((p) => p.id)
      return {
        hardwareTier: hardware.hardwareTier,
        deviceSummary: hardware.deviceSummary,
        recommendedPackId: recommendedPack?.id ?? null,
        recommendedPackName: recommendedPack?.displayName ?? null,
        recommendedDownloadBytes: recommendedPack?.downloadBytes ?? 0,
        reusableBlobSavedBytes: recommendedPack?.reusableBlobSavedBytes ?? 0,
        installedPackIds,
        zeratulStack: {
          s1ZealotReady: status.s1Zealot.ready,
          s15DragoonReady: status.s15Dragoon.ready,
          s2Loaded: status.s2Server.loadedModelId !== null,
          s2Contested: status.s2Server.contested,
          holderPid: status.s2Server.holderPid,
          holderCmd: status.s2Server.holderCmd
        }
      } satisfies SetupLocalStatus
    }).pipe(Effect.orElseSucceed(() => EMPTY_SETUP_LOCAL_STATUS))

  const probeLocalRuntimeHealth: SetupLocalModelsPortService["probeLocalRuntimeHealth"] = (
    opts
  ) =>
    Effect.gen(function* () {
      const [hardware, catalog, status] = yield* Effect.all([
        engine.getHardware(),
        engine.getCatalog(),
        engine.getStatus()
      ])
      const requestedModel = opts?.model?.trim() || null
      const genericZeratulTarget =
        !requestedModel ||
        requestedModel === "psionic/zeratul" ||
        requestedModel === "local-zeratul"
      const modelInstalled = genericZeratulTarget
        ? catalog.packs.some((p) => p.installed)
        : catalog.packs.some(
            (p) => p.installed && (p.id === requestedModel || `psionic/${p.id}` === requestedModel)
          )
      const baseFields = {
        model: requestedModel ?? "psionic/zeratul",
        binaryAvailable: hardware.binaryAvailable,
        modelInstalled,
        s1ZealotReady: status.s1Zealot.ready,
        s15DragoonReady: status.s15Dragoon.ready,
        s2Loaded: status.s2Server.loadedModelId !== null,
        s2Contested: status.s2Server.contested,
        holderPid: status.s2Server.holderPid,
        holderCmd: status.s2Server.holderCmd
      }

      if (status.s2Server.contested) {
        const holderDesc = status.s2Server.holderPid
          ? `PID ${status.s2Server.holderPid}${status.s2Server.holderCmd ? ` (${status.s2Server.holderCmd})` : ""}`
          : status.s2Server.holderCmd ?? "another process"
        return {
          ...baseFields,
          ok: false,
          code: "local_gpu_contested",
          message: "Local GPU memory or port is contested by another process.",
          detail: `Held by ${holderDesc}`
        } satisfies SetupLocalRuntimeProbeResult
      }

      if (!hardware.binaryAvailable) {
        return {
          ...baseFields,
          ok: false,
          code: "local_binary_missing",
          message: "Local Psionic serving binary is not installed.",
          detail: hardware.deviceSummary
        } satisfies SetupLocalRuntimeProbeResult
      }

      if (!modelInstalled) {
        return {
          ...baseFields,
          ok: false,
          code: "local_model_missing",
          message: "No local model weights are installed yet.",
          detail: hardware.deviceSummary
        } satisfies SetupLocalRuntimeProbeResult
      }

      if (status.stoppedByUser) {
        return {
          ...baseFields,
          ok: false,
          code: "local_server_unreachable",
          message: "Local model runtime was explicitly stopped.",
          detail: status.stopFencePath
        } satisfies SetupLocalRuntimeProbeResult
      }

      return {
        ...baseFields,
        ok: true,
        code: "ok",
        message: "Local 3-Tier Zeratul runtime is ready.",
        detail: hardware.deviceSummary
      } satisfies SetupLocalRuntimeProbeResult
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed({
          ok: false,
          code: "local_server_unreachable",
          model: opts?.model ?? null,
          message: scrubSetupWireMessage(err.message),
          detail: null,
          binaryAvailable: false,
          modelInstalled: false,
          s1ZealotReady: false,
          s15DragoonReady: false,
          s2Loaded: false,
          s2Contested: false,
          holderPid: null,
          holderCmd: null
        } satisfies SetupLocalRuntimeProbeResult)
      )
    )

  const getReusableBlobPreview: SetupLocalModelsPortService["getReusableBlobPreview"] = () =>
    Effect.promise(async () => {
      const report = await probeHardware({
        homeDir,
        diskProbePath: modelsRootDir,
        includeUmaHeadroom: false
      })
      const specs: Array<ReusableArtifactSpec> = []
      for (const pack of LOCAL_MODEL_PACKS) {
        for (const art of defaultPlanPackArtifacts(pack, report, modelsRootDir, false)) {
          specs.push({
            packId: pack.id,
            sha256: art.sha256,
            expectedBytes: art.expectedBytes,
            destPath: art.destPath
          })
        }
      }
      const savings = await estimateReusableBlobSavings({
        artifacts: specs,
        homeDir,
        extraRoots: options.extraCacheRoots
      })
      const byPack = new Map<string, { savedBytes: number; sourceKind: string }>()
      for (const m of savings.matches) {
        const prev = byPack.get(m.packId)
        byPack.set(m.packId, {
          savedBytes: (prev?.savedBytes ?? 0) + m.bytes,
          sourceKind: prev?.sourceKind ?? m.sourceKind
        })
      }
      const reusableBlobs: Array<SetupReusableBlobEntry> = [...byPack.entries()].map(
        ([packId, info]) => ({
          packId,
          savedBytes: info.savedBytes,
          sourceKind: info.sourceKind
        })
      )
      return {
        reusableBlobs,
        totalReusableBytes: savings.reusableBlobSavedBytes
      }
    })

  return {
    getSetupLocalSnapshot,
    probeLocalRuntimeHealth,
    getReusableBlobPreview
  }
}

export const makeLocalModelsPortLayer = (
  options: LiveSetupLocalModelsPortOptions = {}
): Layer.Layer<SetupLocalModelsPort, never, LocalModelQuickstartEngine> =>
  Layer.effect(
    SetupLocalModelsPort,
    Effect.gen(function* () {
      const engine = yield* LocalModelQuickstartEngine
      return SetupLocalModelsPort.of(createLiveSetupLocalModelsPort(engine, options))
    })
  )

export interface MakeLocalModelsControlLayerOptions
  extends MakeLocalModelQuickstartEngineOptions {
  readonly onSetupUpdatedHook?: (() => Effect.Effect<void>) | undefined
}

export const makeLocalModelsControlLayer = (
  options: MakeLocalModelsControlLayerOptions = {}
): Layer.Layer<
  LocalModelQuickstartEngine | SetupLocalModelsPort,
  never,
  EventFeed
> => {
  const engineLayer = Layer.effect(
    LocalModelQuickstartEngine,
    Effect.gen(function* () {
      const feed = yield* EventFeed
      const onJobEvent = (event: LocalModelJobProgressEvent): Effect.Effect<void> => {
        const sanitized: LocalModelJobProgressEvent = {
          ...event,
          error: event.error ? scrubSetupWireMessage(event.error) : null,
          ...(event.message !== undefined ? { message: scrubSetupWireMessage(event.message) } : {})
        }
        const encoded = Schema.encodeSync(LocalModelJobProgressEvent)(sanitized) as Readonly<
          Record<string, unknown>
        >
        return Effect.gen(function* () {
          if (options.onJobEvent) {
            yield* options.onJobEvent(sanitized)
          }
          yield* feed.publish({
            type: "local_models.job",
            data: encoded
          })
        })
      }
      const onSetupUpdated = (): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (options.onSetupUpdated) {
            yield* options.onSetupUpdated()
          }
          if (options.onSetupUpdatedHook) {
            yield* options.onSetupUpdatedHook()
          } else {
            yield* feed.publish({
              type: "setup.updated",
              data: {
                configured: true,
                activeMode: "local",
                pinnedProvider: "local-zeratul",
                pinnedModel: "psionic/zeratul",
                firstRunSkipped: false
              }
            })
          }
        })
      return yield* makeLocalModelQuickstartEngine({
        ...options,
        onJobEvent,
        onSetupUpdated
      })
    })
  )
  const portLayer = makeLocalModelsPortLayer({
    homeDir: options.homeDir,
    modelsRootDir: options.modelsRootDir,
    extraCacheRoots: options.extraCacheRoots
  })
  return portLayer.pipe(Layer.provideMerge(engineLayer))
}

export function mapLocalModelsErrorResponse(
  err: LocalModelsControlError,
  cors?: Readonly<Record<string, string>> | undefined
): HttpServerResponse.HttpServerResponse {
  const status = err.status >= 400 && err.status < 600 ? err.status : 500
  return setupJsonResponse(
    {
      _tag: "LocalModelsControlError",
      code: err.code,
      message: scrubSetupWireMessage(err.message)
    },
    status,
    cors
  )
}

export interface HandleLocalModelsRoutesOptions extends SetupRouteGuardOptions {
  readonly pathname?: string | undefined
  readonly heartbeatIntervalMs?: number | undefined
}

const SSE_JOB_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no"
}

const snapshotToProgressEvent = (snap: LocalModelJobSnapshot): LocalModelJobProgressEvent => ({
  jobId: snap.jobId,
  kind: snap.kind,
  stage: snap.stage,
  percent: snap.percent,
  downloadedBytes: snap.downloadedBytes,
  totalBytes: snap.totalBytes,
  reusedBytes: snap.reusedBytes,
  bytesPerSec: snap.bytesPerSec,
  etaSec: snap.etaSec,
  packId: snap.packId,
  error: snap.error ? scrubSetupWireMessage(snap.error) : null,
  ...(snap.message !== undefined ? { message: scrubSetupWireMessage(snap.message) } : {}),
  updatedAtMs: snap.updatedAtMs
})

/**
 * Dispatches all 16 `/api/local-models/*` endpoints + `/jobs/:jobId/{pause,resume,cancel}`
 * aliases. Returns `null` when `pathname` is outside `/api/local-models/*`.
 */
export const handleLocalModelsRoutesEffect = (
  options: HandleLocalModelsRoutesOptions = {}
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | LocalModelQuickstartEngine | EventFeed
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const urlObj = new URL(req.url, "http://localhost")
    const pathname = options.pathname ?? urlObj.pathname

    if (pathname !== "/api/local-models" && !pathname.startsWith("/api/local-models/")) {
      return null
    }

    const engine = yield* LocalModelQuickstartEngine
    const feed = yield* EventFeed
    const cors = options.corsHeaders
    const heartbeatMs = Math.max(100, options.heartbeatIntervalMs ?? 15_000)

    const requireAuth = (allowPairedRemote: boolean) =>
      authorizeSetupOrAuthRequestEffect(req, options, { allowPairedRemote })

    const runEncoded = <A, I>(
      eff: Effect.Effect<A, LocalModelsControlError>,
      schema: Schema.Codec<A, I, never, never>
    ) =>
      Effect.result(eff).pipe(
        Effect.map((res) =>
          res._tag === "Failure"
            ? mapLocalModelsErrorResponse(res.failure, cors)
            : setupJsonResponse(Schema.encodeSync(schema)(res.success), 200, cors)
        )
      )

    if (pathname === "/api/local-models/hardware" && req.method === "GET") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      const forceRefresh =
        urlObj.searchParams.get("refresh") === "1" ||
        urlObj.searchParams.get("refresh") === "true"
      return yield* runEncoded(engine.getHardware({ forceRefresh }), LocalHardwareSnapshot)
    }

    if (pathname === "/api/local-models/catalog" && req.method === "GET") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      return yield* runEncoded(engine.getCatalog(), LocalModelCatalogResponse)
    }

    if (pathname === "/api/local-models/status" && req.method === "GET") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      return yield* runEncoded(engine.getStatus(), LocalModelsStatusResponse)
    }

    if (pathname === "/api/local-models/quickstart" && req.method === "POST") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelQuickstartRequest)
      if (!body.ok) {
        return setupJsonResponse(
          { _tag: "InvalidRequestError", code: "invalid_request", message: body.message },
          400,
          cors
        )
      }
      return yield* runEncoded(engine.startQuickstart(body.value), LocalModelJobSnapshot)
    }

    if (pathname === "/api/local-models/jobs" && req.method === "GET") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      const jobs = yield* engine.getJobs()
      return setupJsonResponse(Schema.encodeSync(LocalModelJobsResponse)(jobs), 200, cors)
    }

    if (pathname === "/api/local-models/jobs/stream" && req.method === "GET") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      const jobsNow = yield* engine.getJobs()
      const sseStream = Stream.unwrap(
        feed.subscribe(["local_models.job"]).pipe(
          Effect.map((sub) => {
            const initialFrames = jobsNow.activeJob
              ? Stream.make(
                  formatServerEventSseFrame({
                    id: `ev_${jobsNow.activeJob.updatedAtMs}_snapshot`,
                    type: "local_models.job",
                    createdAt: jobsNow.activeJob.updatedAtMs,
                    data: Schema.encodeSync(LocalModelJobProgressEvent)(
                      snapshotToProgressEvent(jobsNow.activeJob)
                    ) as Readonly<Record<string, unknown>>
                  })
                )
              : Stream.empty
            const liveFrames = sub.events.pipe(
              Stream.map(formatServerEventSseFrame),
              Stream.catchTag("SubscriberOverflowError", (err) =>
                Stream.make(formatSubscriberOverflowSseFrame(err))
              )
            )
            return initialFrames.pipe(Stream.concat(liveFrames))
          })
        )
      ).pipe(Stream.scoped)
      const heartbeat = Stream.tick(Duration.millis(heartbeatMs)).pipe(
        Stream.map(() => ": heartbeat\n\n")
      )
      return HttpServerResponse.stream(
        sseStream.pipe(
          Stream.merge(heartbeat, { haltStrategy: "left" }),
          Stream.encodeText
        ),
        {
          contentType: "text/event-stream",
          headers: { ...SSE_JOB_HEADERS, ...cors }
        }
      )
    }

    if (pathname === "/api/local-models/download" && req.method === "POST") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelDownloadRequest)
      if (!body.ok) {
        return setupJsonResponse(
          { _tag: "InvalidRequestError", code: "invalid_request", message: body.message },
          400,
          cors
        )
      }
      return yield* runEncoded(engine.startPackDownload(body.value), LocalModelJobSnapshot)
    }

    const jobAliasMatch = /^\/api\/local-models\/jobs\/([^/]+)\/(pause|resume|cancel)$/.exec(
      pathname
    )
    if (
      req.method === "POST" &&
      (pathname === "/api/local-models/download/pause" ||
        pathname === "/api/local-models/download/resume" ||
        pathname === "/api/local-models/download/cancel" ||
        jobAliasMatch !== null)
    ) {
      const action = jobAliasMatch
        ? (jobAliasMatch[2]! as "pause" | "resume" | "cancel")
        : (pathname.slice("/api/local-models/download/".length) as "pause" | "resume" | "cancel")
      const authz = yield* requireAuth(action === "pause" || action === "resume")
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelJobActionRequest)
      if (!body.ok) {
        return setupJsonResponse(
          { _tag: "InvalidRequestError", code: "invalid_request", message: body.message },
          400,
          cors
        )
      }
      const targetJobId = jobAliasMatch
        ? decodeURIComponent(jobAliasMatch[1]!)
        : body.value.jobId
      const op =
        action === "pause"
          ? engine.pauseJob(targetJobId)
          : action === "resume"
            ? engine.resumeJob(targetJobId)
            : engine.cancelJob(targetJobId)
      return yield* runEncoded(op, LocalModelJobSnapshot)
    }

    if (pathname === "/api/local-models/activate" && req.method === "POST") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelActivateRequest)
      if (!body.ok || !body.value.modelId.trim()) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.ok ? "modelId must be non-empty." : body.message
          },
          400,
          cors
        )
      }
      return yield* runEncoded(
        engine.activateModel(body.value.modelId.trim()),
        LocalModelActivateResponse
      )
    }

    if (pathname === "/api/local-models/eject" && req.method === "POST") {
      const authz = yield* requireAuth(true)
      if (!authz.ok) return authz.response
      return yield* runEncoded(engine.ejectModel(), LocalModelEjectResponse)
    }

    if (pathname === "/api/local-models/server" && req.method === "POST") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelServerActionRequest)
      if (!body.ok) {
        return setupJsonResponse(
          { _tag: "InvalidRequestError", code: "invalid_request", message: body.message },
          400,
          cors
        )
      }
      return yield* runEncoded(
        engine.serverAction(body.value.action),
        LocalModelsStatusResponse
      )
    }

    if (pathname === "/api/local-models/sideload" && req.method === "POST") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(req, LocalModelSideloadRequest)
      if (!body.ok || !body.value.filePath.trim()) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.ok ? "filePath must be non-empty." : body.message
          },
          400,
          cors
        )
      }
      return yield* runEncoded(engine.sideloadModel(body.value), LocalModelSideloadResponse)
    }

    if (pathname === "/api/local-models/search" && req.method === "GET") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const q = urlObj.searchParams.get("q") ?? ""
      return yield* runEncoded(engine.searchModels(q), LocalModelSearchResponse)
    }

    if (pathname === "/api/local-models/search/files" && req.method === "GET") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const repo = urlObj.searchParams.get("repo") ?? ""
      return yield* runEncoded(engine.searchRepoFiles(repo), LocalModelSearchFilesResponse)
    }

    if (pathname === "/api/local-models/download-browsed" && req.method === "POST") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const body = yield* decodeOptionalJsonRequestEffect(
        req,
        LocalModelDownloadBrowsedRequest
      )
      if (!body.ok || !body.value.repoId.trim() || !body.value.fileName.trim()) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.ok ? "repoId and fileName must be non-empty." : body.message
          },
          400,
          cors
        )
      }
      return yield* runEncoded(engine.downloadBrowsed(body.value), LocalModelJobSnapshot)
    }

    const deleteMatch = /^\/api\/local-models\/([^/]+)$/.exec(pathname)
    if (deleteMatch && req.method === "DELETE") {
      const authz = yield* requireAuth(false)
      if (!authz.ok) return authz.response
      const id = decodeURIComponent(deleteMatch[1]!)
      return yield* runEncoded(engine.deleteModel(id), LocalModelDeleteResponse)
    }

    return setupJsonResponse(
      {
        _tag: "NotFoundError",
        message: `Unknown local-models endpoint: ${req.method} ${pathname}`
      },
      404,
      cors
    )
  })

export const makeLocalModelsHttpRoutesLayer = (
  options: HandleLocalModelsRoutesOptions = {}
) => {
  const dispatch = () =>
    handleLocalModelsRoutesEffect(options).pipe(
      Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
    )
  return HttpRouter.addAll([
    HttpRouter.route("GET", "/api/local-models/hardware", dispatch),
    HttpRouter.route("GET", "/api/local-models/catalog", dispatch),
    HttpRouter.route("GET", "/api/local-models/status", dispatch),
    HttpRouter.route("POST", "/api/local-models/quickstart", dispatch),
    HttpRouter.route("GET", "/api/local-models/jobs", dispatch),
    HttpRouter.route("GET", "/api/local-models/jobs/stream", dispatch),
    HttpRouter.route("POST", "/api/local-models/download", dispatch),
    HttpRouter.route("POST", "/api/local-models/download/pause", dispatch),
    HttpRouter.route("POST", "/api/local-models/download/resume", dispatch),
    HttpRouter.route("POST", "/api/local-models/download/cancel", dispatch),
    HttpRouter.route("POST", "/api/local-models/jobs/:jobId/pause", dispatch),
    HttpRouter.route("POST", "/api/local-models/jobs/:jobId/resume", dispatch),
    HttpRouter.route("POST", "/api/local-models/jobs/:jobId/cancel", dispatch),
    HttpRouter.route("POST", "/api/local-models/activate", dispatch),
    HttpRouter.route("POST", "/api/local-models/eject", dispatch),
    HttpRouter.route("POST", "/api/local-models/server", dispatch),
    HttpRouter.route("POST", "/api/local-models/sideload", dispatch),
    HttpRouter.route("GET", "/api/local-models/search", dispatch),
    HttpRouter.route("GET", "/api/local-models/search/files", dispatch),
    HttpRouter.route("POST", "/api/local-models/download-browsed", dispatch),
    HttpRouter.route("DELETE", "/api/local-models/:id", dispatch)
  ])
}

export interface StandaloneLocalModelsHandlerOptions
  extends MakeLocalModelsControlLayerOptions,
    HandleLocalModelsRoutesOptions {}

export interface StandaloneLocalModelsHandle {
  readonly handler: (request: Request) => Promise<Response>
  readonly feed: EventFeedShape
  readonly engine: LocalModelQuickstartEngineShape
  readonly setupPort: SetupLocalModelsPortService
}

export const makeStandaloneLocalModelsHandler = Effect.fn(
  "PsionicServer.LocalModels.makeStandaloneHandler"
)(function* (options: StandaloneLocalModelsHandlerOptions = {}) {
  const feedLayer = makeEventFeedLayer()
  const fullLayer = makeLocalModelsControlLayer(options).pipe(
    Layer.provideMerge(Layer.mergeAll(feedLayer, HttpServer.layerServices))
  )
  const ctx = yield* Layer.build(fullLayer)
  const feed = Context.get(ctx, EventFeed)
  const engine = Context.get(ctx, LocalModelQuickstartEngine)
  const setupPort = Context.get(ctx, SetupLocalModelsPort)

  const appEffect = Effect.gen(function* () {
    const res = yield* handleLocalModelsRoutesEffect(options)
    if (res !== null) return res
    return setupJsonResponse({ _tag: "NotFoundError", message: "Route not found" }, 404)
  }).pipe(Effect.interruptible)

  return {
    handler: appEffect.pipe(HttpEffect.toWebHandlerWith(ctx)),
    feed,
    engine,
    setupPort
  } satisfies StandaloneLocalModelsHandle
})

export {
  LocalModelQuickstartEngine,
  makeLocalModelQuickstartEngine,
  type LocalModelQuickstartEngineShape,
  type MakeLocalModelQuickstartEngineOptions
}
