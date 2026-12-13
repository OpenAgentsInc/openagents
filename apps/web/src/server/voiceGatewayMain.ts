/**
 * Stateful Cloud Run / GCE Voice Cluster Gateway Server Entrypoint (`oa-voice`, `OO-18`, `OO-19`).
 *
 * Mounts on a single Node HTTP server (`HOST=0.0.0.0`, `PORT=8080` default):
 *   - HTTP routes: `GET /health`, `GET /api/voice/cluster/health`,
 *     `POST /api/voice/cluster/turn`, `POST /api/voice/cluster/stream`,
 *     `POST /api/voice/cluster/transcribe-long`, `POST /api/voice/cluster/vlm/rewrite`
 *   - RFC 6455 full-duplex WebSocket `upgrade`: `/ws/voice` and `/api/voice/cluster/ws`
 *     with 15 ms codec micro-batching, incremental first-chunk TTS streaming (`< 150 ms` TTFB),
 *     active WS ceiling lock (`503` + `X-Psionic-Scale-Out: true`), and `< 10 ms` barge-in cancel.
 */
import http from "node:http"
import path from "node:path"
import { Readable } from "node:stream"
import { pathToFileURL } from "node:url"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Config, ConfigProvider, Deferred, Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { Auth } from "./Auth.ts"
import {
  attachVoiceClusterWebSocketUpgrade,
  DEFAULT_VOICE_WS_PATHS,
  normalizeVoiceGatewayWsUrl,
  readDefaultClusterTuplesFromConfig,
  selectAtomicVoiceTuple,
  VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
  VOICE_CLUSTER_TTS_MAX_BATCH,
  VoiceClusterError,
  type VoiceClusterConfig
} from "./lib/voiceClusterGateway.ts"
import { makeVlmScreenshotPrefixCache } from "./lib/vlmScreenshotPrefixCache.ts"
import { makeVoiceClusterRoutes } from "./routes/voiceClusterRoutes.ts"

export interface VoiceGatewayServerOptions extends Partial<VoiceClusterConfig> {
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly authLayer?: Layer.Layer<Auth> | undefined
}

export interface RunningVoiceGatewayServer {
  readonly host: string
  readonly port: number
  readonly httpUrl: string
  readonly wsUrl: string
  readonly legacyWsUrl: string
  readonly getActiveWsCount: () => Effect.Effect<number>
  readonly close: () => Effect.Effect<void>
}

const readBindAddressFromConfig = (): Effect.Effect<{
  readonly host: string
  readonly port: number
}> =>
  Effect.gen(function*() {
    const readOpt = (name: string, fallback: string) =>
      Effect.suspend(() =>
        Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
      ).pipe(Effect.orElseSucceed(() => fallback))

    const host = (yield* readOpt("HOST", "0.0.0.0")).trim() || "0.0.0.0"
    const portRaw = Number((yield* readOpt("PORT", "8080")).trim())
    const port =
      Number.isFinite(portRaw) && portRaw >= 0 && portRaw <= 65535 ? Math.trunc(portRaw) : 8080
    return { host, port }
  })

const forwardNodeRequestToWebHandler = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webHandler: (request: Request) => Promise<Response>,
  origin: string
): Promise<void> => {
  const method = (req.method ?? "GET").toUpperCase()
  const url = `${origin}${req.url ?? "/"}`
  const headers = new Headers()
  for (const [key, val] of Object.entries(req.headers)) {
    if (typeof val === "string") {
      headers.set(key, val)
    } else if (Array.isArray(val)) {
      headers.set(key, val.join(", "))
    }
  }
  const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS"
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    ...(hasBody
      ? {
          body: Readable.toWeb(req) as unknown as ReadableStream,
          duplex: "half" as const
        }
      : {})
  }
  const webResp = await webHandler(new Request(url, init))
  const outHeaders: Record<string, string> = {}
  webResp.headers.forEach((v, k) => {
    outHeaders[k] = v
  })
  res.writeHead(webResp.status, outHeaders)
  if (!webResp.body) {
    res.end()
    return
  }
  const reader = webResp.body.getReader()
  try {
    while (true) {
      const step = await reader.read()
      if (step.done) break
      if (step.value && step.value.byteLength > 0) {
        res.write(Buffer.from(step.value))
        if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === "function") {
          ;(res as unknown as { flushHeaders: () => void }).flushHeaders()
        }
      }
    }
    res.end()
  } finally {
    await reader.cancel().catch((err: unknown) => err)
  }
}

export const startVoiceClusterGatewayServer = (
  opts?: VoiceGatewayServerOptions
): Effect.Effect<RunningVoiceGatewayServer, VoiceClusterError> =>
  Effect.gen(function*() {
    const envBind = yield* readBindAddressFromConfig()
    const envDefaults = yield* readDefaultClusterTuplesFromConfig()
    const vlmCache = opts?.vlmCache ?? (yield* makeVlmScreenshotPrefixCache())
    const host = opts?.host ?? envBind.host
    const requestedPort = opts?.port ?? envBind.port

    const gatewayHttpUrl = opts?.gatewayHttpUrl ?? envDefaults.gatewayHttpUrl
    const wsGatewayUrl =
      opts?.wsGatewayUrl ??
      normalizeVoiceGatewayWsUrl("", gatewayHttpUrl ?? "") ??
      envDefaults.wsGatewayUrl
    const ttsWsUrl = opts?.ttsWsUrl ?? envDefaults.ttsWsUrl
    const llmBearerToken = opts?.llmBearerToken ?? envDefaults.llmBearerToken

    const clusterCfg: VoiceClusterConfig = {
      primaryTuple:
        opts?.primaryTuple !== undefined ? opts.primaryTuple : envDefaults.primaryTuple,
      standbyTuple:
        opts?.standbyTuple !== undefined ? opts.standbyTuple : envDefaults.standbyTuple,
      wsCeiling: opts?.wsCeiling ?? envDefaults.wsCeiling,
      batchWaitMs: Math.min(
        VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
        Math.max(1, opts?.batchWaitMs ?? envDefaults.batchWaitMs)
      ),
      maxBatch: Math.min(
        VOICE_CLUSTER_TTS_MAX_BATCH,
        Math.max(1, opts?.maxBatch ?? envDefaults.maxBatch)
      ),
      ...(gatewayHttpUrl !== undefined ? { gatewayHttpUrl } : {}),
      ...(wsGatewayUrl !== undefined ? { wsGatewayUrl } : {}),
      ...(ttsWsUrl !== undefined ? { ttsWsUrl } : {}),
      ...(llmBearerToken !== undefined ? { llmBearerToken } : {}),
      fetchImpl: opts?.fetchImpl,
      vlmCache
    }

    const authLayer =
      opts?.authLayer ??
      Layer.effect(
        Auth,
        Effect.sync(() => Auth.make(Auth.resolveConfigFromEnv()))
      )

    const rootHealthRoute = HttpRouter.add(
      "GET",
      "/health",
      Effect.gen(function*() {
        const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
        return yield* HttpServerResponse.json(
          {
            ok: sel.tuple !== null,
            service: "oa-voice",
            selection: sel.selection,
            primaryVerdict: sel.primaryVerdict,
            zone: sel.tuple?.zone ?? null,
            wsPaths: DEFAULT_VOICE_WS_PATHS,
            wsCeiling: clusterCfg.wsCeiling,
            batchWaitMs: clusterCfg.batchWaitMs,
            maxBatch: clusterCfg.maxBatch
          },
          {
            status: sel.tuple !== null ? 200 : 503,
            headers: { "cache-control": "no-store" }
          }
        ).pipe(Effect.orDie)
      })
    )

    const appLayer = Layer.mergeAll(
      rootHealthRoute,
      makeVoiceClusterRoutes(clusterCfg),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)

    let boundOrigin = `http://127.0.0.1:${requestedPort || 8080}`
    const server = http.createServer((req, res) => {
      void forwardNodeRequestToWebHandler(req, res, handler, boundOrigin).catch((err: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" })
        }
        if (!res.writableEnded) {
          res.end(
            JSON.stringify({
              ok: false,
              code: "internal_error",
              error: err instanceof Error ? err.message : String(err)
            })
          )
        }
      })
    })

    const wsHandle = yield* attachVoiceClusterWebSocketUpgrade({
      server,
      clusterCfg,
      allowedPaths: DEFAULT_VOICE_WS_PATHS
    })

    const boundPort = yield* Effect.callback<number, VoiceClusterError>((resume) => {
      const onErr = (err: unknown) => {
        resume(
          Effect.fail(
            new VoiceClusterError({
              code: "invalid_payload",
              status: 500,
              message: `Failed to bind oa-voice gateway on ${host}:${requestedPort}: ${String(err)}`
            })
          )
        )
      }
      server.once("error", onErr)
      server.listen(requestedPort, host, () => {
        server.removeListener("error", onErr)
        const addr = server.address()
        const actualPort = typeof addr === "object" && addr !== null ? addr.port : requestedPort
        resume(Effect.succeed(actualPort))
      })
    })

    const clientHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host
    boundOrigin = `http://${clientHost}:${boundPort}`

    return {
      host,
      port: boundPort,
      httpUrl: boundOrigin,
      wsUrl: `ws://${clientHost}:${boundPort}/ws/voice`,
      legacyWsUrl: `ws://${clientHost}:${boundPort}/api/voice/cluster/ws`,
      getActiveWsCount: wsHandle.getActiveWsCount,
      close: () =>
        Effect.gen(function*() {
          yield* wsHandle.detach()
          yield* Effect.tryPromise({
            try: () => dispose(),
            catch: (err) => err
          }).pipe(Effect.ignore)
          yield* Effect.callback<void>((resume) => {
            server.close(() => {
              resume(Effect.void)
            })
          })
        })
    }
  })

const mainProgram = Effect.gen(function*() {
  const srv = yield* startVoiceClusterGatewayServer()
  const stopDeferred = yield* Deferred.make<void>()
  process.stdout.write(
    `[oa-voice] listening on ${srv.host}:${srv.port} (http=${srv.httpUrl}/health ws=${srv.wsUrl})\n`
  )
  const onSignal = () => {
    NodeRuntime.runMain(Deferred.succeed(stopDeferred, undefined).pipe(Effect.asVoid), {
      disableErrorReporting: true
    })
  }
  process.once("SIGINT", onSignal)
  process.once("SIGTERM", onSignal)
  yield* Deferred.await(stopDeferred).pipe(Effect.ensuring(srv.close()))
})

const isDirectEntrypoint =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectEntrypoint) {
  NodeRuntime.runMain(mainProgram)
}
