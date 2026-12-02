import { Effect, Option, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  AttachModelEndpointRequest,
  CreateAgentRuntimeRequest,
  ResolveRuntimeLaunchRequest,
  UpdateAgentRuntimeRequest
} from "@openagentsinc/shared/agent-runtimes.ts"
import { OffloadPolicyPatch } from "@openagentsinc/shared/hybrid-offload.ts"
import { UNMANAGED_POLICY_SUMMARY } from "@openagentsinc/shared/managed-policy.ts"
import { AcpRegistryService } from "../AcpRegistryService.ts"
import { AgentRuntimeError, AgentRuntimeStore } from "../AgentRuntimeStore.ts"
import { Auth, AuthError } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { HybridOffloadRouter } from "../HybridOffloadRouter.ts"
import { ManagedPolicy } from "../ManagedPolicy.ts"
import { runRuntimeHealthCheck } from "../RuntimeHealthProbe.ts"
import { SecretProviderRegistry } from "../secrets/SecretProvider.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_RUNTIMES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes",
  authScope: "authenticated",
  summary: "List unified AgentRuntime catalog (persisted runtimes, projected native accounts, and policy metadata)"
}

const ROUTE_LIST_REGISTRY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes/registry",
  authScope: "authenticated",
  summary: "Search and list the Official ACP Registry catalog and built-in local/remote runtime presets"
}

const ROUTE_GET_RUNTIME: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes/:id",
  authScope: "authenticated",
  summary: "Get a single persisted or projected native AgentRuntime record"
}

const ROUTE_CREATE_RUNTIME: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes",
  authScope: "authenticated",
  summary: "Register or install a new AgentRuntime (enforcing ManagedPolicy and ACP Registry validation)"
}

const ROUTE_UPDATE_RUNTIME: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/runtimes/:id",
  authScope: "authenticated",
  summary: "Update display name, transport configuration, or status of an existing AgentRuntime"
}

const ROUTE_DELETE_RUNTIME: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/runtimes/:id",
  authScope: "authenticated",
  summary: "Remove or disconnect a persisted AgentRuntime"
}

const ROUTE_RESOLVE_LAUNCH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/resolve-launch",
  authScope: "authenticated",
  summary: "Resolve platform launch command/args/env (with secrets redacted) for Sandbox or Desktop Host"
}

const ROUTE_HEALTH_CHECK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/health-check",
  authScope: "authenticated",
  summary: "Probe a registered AgentRuntime, persist its live health status, and return actionable diagnostics"
}

const ROUTE_GET_OFFLOAD_POLICY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes/offload-policy",
  authScope: "authenticated",
  summary: "Get account System-One hybrid frontier/local offload policy and discovered local open-weight models"
}

const ROUTE_PUT_OFFLOAD_POLICY: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/runtimes/offload-policy",
  authScope: "authenticated",
  summary: "Update account System-One hybrid frontier/local offload policy configuration"
}

const ROUTE_GET_OFFLOAD_SAVINGS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes/offload-savings",
  authScope: "authenticated",
  summary: "Get account System-One hybrid offload attribution and estimated token/dollar savings summary"
}

const ROUTE_ATTACH_MODEL_ENDPOINT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/attach-model-endpoint",
  authScope: "authenticated",
  summary: "Attach a Day-0 OpenAI-compatible model endpoint (OpenRouter, xAI, Fireworks, Together, Ollama, or custom HTTPS) with zero secret leakage"
}

const ROUTE_REGISTRY_WHATS_NEW: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/runtimes/registry/whats-new",
  authScope: "authenticated",
  summary: "Diff the live Official ACP Registry catalog against the last-seen/bundled snapshot"
}

export const DAY0_RUNTIME_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_ATTACH_MODEL_ENDPOINT,
  ROUTE_REGISTRY_WHATS_NEW
]

export const OFFLOAD_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_OFFLOAD_POLICY,
  ROUTE_PUT_OFFLOAD_POLICY,
  ROUTE_GET_OFFLOAD_SAVINGS
]

export const RUNTIME_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_RUNTIMES,
  ROUTE_LIST_REGISTRY,
  ROUTE_GET_RUNTIME,
  ROUTE_CREATE_RUNTIME,
  ROUTE_UPDATE_RUNTIME,
  ROUTE_DELETE_RUNTIME,
  ROUTE_RESOLVE_LAUNCH,
  ROUTE_HEALTH_CHECK
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], AgentRuntimeError> =>
  req.json.pipe(
    Effect.mapError(() => new AgentRuntimeError("Invalid JSON request body.", 400, "invalid_input")),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) =>
            new AgentRuntimeError(
              `Invalid runtime payload: ${String(err)}`,
              400,
              "invalid_input"
            )
        )
      )
    )
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof AgentRuntimeError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal agent runtimes error.", code: "internal_error" }, 500)
}

export const RuntimeRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const runtimeStore = yield* AgentRuntimeStore
    const acpRegistry = yield* AcpRegistryService
    const managedPolicyOpt = yield* Effect.serviceOption(ManagedPolicy)
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const secretRegistryOpt = yield* Effect.serviceOption(SecretProviderRegistry)
    const offloadRouterOpt = yield* Effect.serviceOption(HybridOffloadRouter)
    const offloadRouter = Option.isSome(offloadRouterOpt)
      ? offloadRouterOpt.value
      : HybridOffloadRouter.make({
          desktopHub: Option.getOrUndefined(desktopHubOpt),
          runtimeStore
        })

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const policySummary = () =>
      Option.isSome(managedPolicyOpt) ? managedPolicyOpt.value.summary : UNMANAGED_POLICY_SUMMARY

    return [
      declareRoute(ROUTE_LIST_RUNTIMES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const teamId = url.searchParams.get("teamId")?.trim() || undefined
          const runtimes = yield* runtimeStore.listRuntimes(principal.accountId, {
            ...(teamId !== undefined ? { teamId } : {})
          })
          const pol = policySummary()
          return yield* jsonResponse({
            runtimes,
            policy: {
              managed: pol.managed,
              allowedRuntimes: pol.allowedRuntimes ?? null,
              allowCustomLocalAcp: pol.allowCustomLocalAcp !== false
            },
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      // Declared BEFORE `/api/runtimes/:id` so `/registry/whats-new` & `/attach-model-endpoint` are never captured as `:id`.
      declareRoute(ROUTE_REGISTRY_WHATS_NEW, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const forceRefresh = url.searchParams.get("refresh") !== "0"
          const recordSeen = url.searchParams.get("recordSeen") !== "0"
          const result = yield* acpRegistry.checkWhatsNew({
            accountId: principal.accountId,
            forceRefresh,
            recordSeen
          })
          return yield* jsonResponse(result)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_ATTACH_MODEL_ENDPOINT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, AttachModelEndpointRequest)
          const attached = yield* runtimeStore.attachModelEndpoint(principal.accountId, body, {
            secretRegistry: Option.getOrUndefined(secretRegistryOpt),
            allowRawApiKey: true
          })
          return yield* jsonResponse(attached, 201)
        }).pipe(Effect.catch(mapError))
      ),

      // Declared BEFORE `/api/runtimes/:id` so `/registry` is never captured as `:id`.
      declareRoute(ROUTE_LIST_REGISTRY, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const query = url.searchParams.get("q")?.trim() ?? ""
          const forceRefresh = url.searchParams.get("refresh") === "1"
          const catalogResult = yield* acpRegistry.getCatalog({ forceRefresh })
          const agents =
            query.length > 0
              ? yield* acpRegistry.searchAgents(query)
              : catalogResult.catalog.agents
          const allPresets = acpRegistry.listPresets()
          const presets =
            query.length > 0
              ? allPresets.filter((p) => {
                  const lower = query.toLowerCase()
                  return (
                    p.id.toLowerCase().includes(lower) ||
                    p.name.toLowerCase().includes(lower) ||
                    p.description.toLowerCase().includes(lower)
                  )
                })
              : allPresets
          return yield* jsonResponse({
            version: catalogResult.catalog.version,
            source: catalogResult.source,
            fetchedAtMs: catalogResult.fetchedAtMs,
            agents,
            presets
          })
        }).pipe(Effect.catch(mapError))
      ),

      // Declared BEFORE `/api/runtimes/:id` so `/offload-policy` & `/offload-savings` are never captured as `:id`.
      declareRoute(ROUTE_GET_OFFLOAD_POLICY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const [policy, discoveredLocalModels] = yield* Effect.all([
            offloadRouter.getPolicy(principal.accountId),
            offloadRouter.listDiscoveredLocalModels(principal.accountId)
          ])
          return yield* jsonResponse({
            policy,
            discoveredLocalModels,
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_PUT_OFFLOAD_POLICY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const patch = yield* readJsonBody(req, OffloadPolicyPatch)
          const policy = yield* offloadRouter.updatePolicy(principal.accountId, patch)
          return yield* jsonResponse({
            ok: true,
            policy,
            updatedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_GET_OFFLOAD_SAVINGS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawLimit = Number(url.searchParams.get("limit") ?? "20")
          const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.floor(rawLimit)) : 20
          const [savings, policy, recentDecisions] = yield* Effect.all([
            offloadRouter.getOffloadSavingsSummary(principal.accountId),
            offloadRouter.getPolicy(principal.accountId),
            offloadRouter.listRecentDecisions(principal.accountId, limit)
          ])
          return yield* jsonResponse({
            savings,
            policy,
            recentDecisions
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_GET_RUNTIME, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = decodeURIComponent((params["id"] ?? "").trim())
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new AgentRuntimeError("Invalid runtime id.", 400, "invalid_input")
            )
          }
          const runtime = yield* runtimeStore.getRuntime(principal.accountId, id)
          if (!runtime) {
            return yield* Effect.fail(
              new AgentRuntimeError(`Agent runtime "${id}" not found.`, 404, "not_found")
            )
          }
          return yield* jsonResponse({ runtime })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_CREATE_RUNTIME, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, CreateAgentRuntimeRequest)
          const created = yield* runtimeStore.registerRuntime(principal.accountId, body)
          return yield* jsonResponse({ ok: true, runtime: created }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPDATE_RUNTIME, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = decodeURIComponent((params["id"] ?? "").trim())
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new AgentRuntimeError("Invalid runtime id.", 400, "invalid_input")
            )
          }
          const body = yield* readJsonBody(req, UpdateAgentRuntimeRequest)
          const updated = yield* runtimeStore.updateRuntime(principal.accountId, id, body)
          return yield* jsonResponse({ ok: true, runtime: updated })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DELETE_RUNTIME, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = decodeURIComponent((params["id"] ?? "").trim())
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new AgentRuntimeError("Invalid runtime id.", 400, "invalid_input")
            )
          }
          const result = yield* runtimeStore.removeRuntime(principal.accountId, id)
          return yield* jsonResponse({
            ok: true,
            runtimeId: id,
            removed: result.removed
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_RESOLVE_LAUNCH, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = decodeURIComponent((params["id"] ?? "").trim())
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new AgentRuntimeError("Invalid runtime id.", 400, "invalid_input")
            )
          }
          const body = yield* readJsonBody(req, ResolveRuntimeLaunchRequest).pipe(
            Effect.orElseSucceed(() => ({}))
          )
          const launch = yield* runtimeStore.resolveLaunchSpec(principal.accountId, id, body)
          return yield* jsonResponse({ ok: true, launch })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_HEALTH_CHECK, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = decodeURIComponent((params["id"] ?? "").trim())
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new AgentRuntimeError("Invalid runtime id.", 400, "invalid_input")
            )
          }
          const checked = yield* runRuntimeHealthCheck({
            accountId: principal.accountId,
            runtimeId: id,
            runtimeStore,
            desktopHub: Option.getOrUndefined(desktopHubOpt)
          })
          return yield* jsonResponse({
            ok: checked.result.ok,
            result: checked.result,
            runtime: checked.runtime
          })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
