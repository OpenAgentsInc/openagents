import * as os from "node:os"
import { Data, Effect, Schema } from "effect"

class DiagnosticsRouteError extends Data.TaggedError("DiagnosticsRouteError")<{
  readonly message: string
}> {}
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  computeResourcePressure,
  type ConnectionHealthEntry,
  type DiagnosticsSnapshot,
  isValidOtlpEndpoint,
  OtlpConfigUpdateRequest,
  type OtlpExportConfig,
  type OtlpProtocol,
  type RecentTraceSummary
} from "@openagentsinc/shared/diagnostics.ts"
import { Auth, AuthError } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { ManagedPolicy, ManagedPolicyError } from "../ManagedPolicy.ts"
import { SessionHub } from "../SessionHub.ts"
import { TraceArchiveStore } from "../TraceArchiveStore.ts"
import {
  declareRoute,
  DIAGNOSTICS_ROUTE_AUTH_SPECS,
  DIAGNOSTICS_ROUTE_SPECS
} from "./routeAuth.ts"

export { DIAGNOSTICS_ROUTE_SPECS }

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const mapDiagnosticsError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ManagedPolicyError) {
    return jsonResponse({ error: err.message, code: "policy_locked" }, 403)
  }
  return jsonResponse({ error: "Diagnostics request failed.", code: "internal_error" }, 500)
}

const initialOtlpConfigFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Omit<OtlpExportConfig, "lockedByPolicy"> => {
  const endpoint = (env["OTEL_EXPORTER_OTLP_ENDPOINT"] ?? "").trim()
  const rawProtocol = (env["OTEL_EXPORTER_OTLP_PROTOCOL"] ?? "").trim().toLowerCase()
  const protocol: OtlpProtocol =
    rawProtocol === "http/json" ? "http/json" : "http/protobuf"
  const serviceName =
    (env["OTEL_SERVICE_NAME"] ?? "").trim() || "openagents-control-plane"
  const rawRate = Number.parseFloat(env["OTEL_TRACES_SAMPLER_ARG"] ?? "1")
  const sampleRate = Number.isFinite(rawRate) ? Math.min(1, Math.max(0, rawRate)) : 1
  const hasAuthHeaders = (env["OTEL_EXPORTER_OTLP_HEADERS"] ?? "").trim().length > 0
  return {
    enabled: endpoint.length > 0 && (env["OTEL_SDK_DISABLED"] ?? "").trim().toLowerCase() !== "true",
    endpoint,
    protocol,
    serviceName,
    sampleRate,
    hasAuthHeaders
  }
}

export const DiagnosticsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const hub = yield* SessionHub
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const traceStoreOpt = yield* Effect.serviceOption(TraceArchiveStore)
    const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
    const fallbackPolicy = ManagedPolicy.layerUnmanaged
    const policy =
      policyOpt._tag === "Some"
        ? policyOpt.value
        : yield* Effect.provide(ManagedPolicy, fallbackPolicy)

    let runtimeOtlp = initialOtlpConfigFromEnv(process.env)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const isOtlpLocked = (): boolean =>
      policy.isSettingLocked("telemetry.otlpEndpoint") ||
      policy.isSettingLocked("telemetry")

    return [
      declareRoute(DIAGNOSTICS_ROUTE_AUTH_SPECS.getDiagnostics, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const startedAt = Date.now()
          const health = yield* hub.health().pipe(
            Effect.catch(() =>
              Effect.succeed({
                ok: false,
                controlPlaneOk: false,
                storageMode: "memory" as const,
                backendMode: "local" as const,
                worker: { label: "unavailable" },
                activeSessions: 0,
                cachedRepos: [] as ReadonlyArray<string>
              })
            )
          )
          const healthLatencyMs = Math.max(0, Date.now() - startedAt)

          const convexStatus: ConnectionHealthEntry = {
            id: "convex",
            status:
              health.storageMode === "convex"
                ? health.controlPlaneOk
                  ? "healthy"
                  : "degraded"
                : "unconfigured",
            detail:
              health.storageMode === "convex"
                ? health.controlPlaneOk
                  ? "Convex real-time sync connected"
                  : "Convex control plane degraded"
                : "Running with in-memory development event store",
            latencyMs: health.storageMode === "convex" ? healthLatencyMs : null
          }

          const sandboxStatus: ConnectionHealthEntry = {
            id: "sandbox",
            status: health.ok ? "healthy" : health.controlPlaneOk ? "degraded" : "offline",
            detail: `${health.backendMode} · ${health.worker.label} (${health.activeSessions} active)`,
            latencyMs: healthLatencyMs
          }

          let desktopStatus: ConnectionHealthEntry = {
            id: "desktop",
            status: "unconfigured",
            detail: "No desktop workstations registered",
            latencyMs: null,
            onlineCount: 0,
            totalCount: 0
          }
          if (desktopHubOpt._tag === "Some") {
            const listedHosts = yield* desktopHubOpt.value
              .listHosts(principal.accountId)
              .pipe(
                Effect.map((res) => res.hosts),
                Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly online: boolean }>)
              )
            const onlineCount = listedHosts.filter((h) => h.online).length
            desktopStatus = {
              id: "desktop",
              status:
                listedHosts.length === 0
                  ? "unconfigured"
                  : onlineCount > 0
                    ? "healthy"
                    : "offline",
              detail:
                listedHosts.length === 0
                  ? "No desktop workstations paired"
                  : `${onlineCount} of ${listedHosts.length} online`,
              latencyMs: null,
              onlineCount,
              totalCount: listedHosts.length
            }
          }

          const recentTraces: Array<RecentTraceSummary> = []
          if (traceStoreOpt._tag === "Some") {
            const listed = yield* traceStoreOpt.value
              .listTraces(principal.accountId, { limit: 15 })
              .pipe(Effect.orElseSucceed(() => []))
            for (const item of listed) {
              recentTraces.push({
                traceId: item.id,
                source: item.sourceHarness,
                model: item.modelNames[0] ?? null,
                stepCount: item.stepCount,
                hasError: item.failedToolCallCount > 0 || item.state === "interrupted",
                createdAtMs: item.uploadedMs
              })
            }
          }

          const cpuCount = Math.max(1, os.cpus().length)
          const [loadAvg1m = 0, loadAvg5m = 0] = os.loadavg()
          const totalMemoryBytes = os.totalmem()
          const freeMemoryBytes = os.freemem()
          const pressure = computeResourcePressure({
            cpuCount,
            loadAvg1m,
            totalMemoryBytes,
            freeMemoryBytes
          })

          const snapshot: DiagnosticsSnapshot = {
            checkedAtMs: Date.now(),
            connections: [convexStatus, sandboxStatus, desktopStatus],
            recentTraces,
            resources: {
              cpuCount,
              loadAvg1m: Number(loadAvg1m.toFixed(2)),
              loadAvg5m: Number(loadAvg5m.toFixed(2)),
              loadPerCore: pressure.loadPerCore,
              totalMemoryBytes,
              freeMemoryBytes,
              usedMemoryPct: pressure.usedMemoryPct,
              processRssBytes: process.memoryUsage().rss,
              uptimeSeconds: Math.floor(process.uptime()),
              pressureLevel: pressure.pressureLevel,
              pressureReasons: [...pressure.pressureReasons]
            },
            otlp: {
              ...runtimeOtlp,
              lockedByPolicy: isOtlpLocked()
            },
            policy: policy.summary
          }

          return yield* jsonResponse(snapshot, 200)
        }).pipe(Effect.catch(mapDiagnosticsError))
      ),

      declareRoute(DIAGNOSTICS_ROUTE_AUTH_SPECS.updateOtlpConfig, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          yield* policy.assertSettingUnlocked("telemetry.otlpEndpoint")
          yield* policy.assertSettingUnlocked("telemetry")

          const raw = yield* req.json.pipe(
            Effect.catch(() => Effect.fail(new DiagnosticsRouteError({ message: "Invalid JSON body" })))
          )
          const parsed = yield* Schema.decodeUnknownEffect(OtlpConfigUpdateRequest)(raw).pipe(
            Effect.mapError(
              () => new DiagnosticsRouteError({ message: "Invalid OTLP configuration payload" })
            )
          )
          if (!isValidOtlpEndpoint(parsed.endpoint)) {
            return yield* jsonResponse(
              { error: "OTLP endpoint must be a valid http:// or https:// URL.", code: "invalid_endpoint" },
              400
            )
          }
          const sampleRate =
            parsed.sampleRate !== undefined && Number.isFinite(parsed.sampleRate)
              ? Math.min(1, Math.max(0, parsed.sampleRate))
              : runtimeOtlp.sampleRate
          runtimeOtlp = {
            ...runtimeOtlp,
            enabled: parsed.enabled,
            endpoint: parsed.endpoint.trim(),
            protocol: parsed.protocol,
            sampleRate
          }
          return yield* jsonResponse(
            {
              ok: true,
              otlp: {
                ...runtimeOtlp,
                lockedByPolicy: isOtlpLocked()
              }
            },
            200
          )
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError || err instanceof ManagedPolicyError) {
              return mapDiagnosticsError(err)
            }
            return jsonResponse(
              { error: err instanceof Error ? err.message : "Invalid OTLP configuration.", code: "invalid_input" },
              400
            )
          })
        )
      )
    ]
  })
)
