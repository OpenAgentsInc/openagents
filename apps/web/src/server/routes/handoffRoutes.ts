/**
 * Portable 16k-Token Context Handoff, Cross-Runtime Switching & Parallel Multi-Runtime Launch Routes (#30, #47):
 * - `POST /api/sessions/:id/switch-provider`
 * - `POST /api/sessions/:id/switch-runtime`
 * - `POST /api/sessions/:id/handoff-target`
 * - `POST /api/sessions/multi-model-launch`
 */
import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  HandoffTargetRequest,
  MultiModelLaunchRequest,
  SwitchProviderRequest,
  SwitchRuntimeRequest
} from "@openagentsinc/shared/api.ts"
import type { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { makeConversationId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  defaultHarnessForProvider,
  formatShortModelName,
  MANAGED_PROVIDER_ACCOUNT_ID
} from "@openagentsinc/shared/provider-accounts.ts"
import { isProviderHarness, type ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import type { EffortLevel } from "@openagentsinc/shared/teams-projects.ts"
import { AgentRuntimeStore } from "../AgentRuntimeStore.ts"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import { ProjectCoordinator, ProjectCoordinatorError } from "../ProjectCoordinator.ts"
import { slugifyBranch } from "../ProjectWorkspaceStore.ts"
import { ProviderAccountService } from "../ProviderAccountService.ts"
import { RemoteRuntimeAdapter } from "../runtimes/RemoteRuntimeAdapter.ts"
import { EventStoreError, SessionEventStore } from "../SessionEventStore.ts"
import {
  SessionHub,
  SessionHubError,
  type RemotePrCheckoutRunner,
  type SessionContext
} from "../SessionHub.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SWITCH_PROVIDER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/switch-provider",
  authScope: "authenticated",
  summary:
    "Switch active thread provider/model/harness mid-thread with a budgeted 16k-token portable context handoff"
}

const ROUTE_SWITCH_RUNTIME: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/switch-runtime",
  authScope: "authenticated",
  summary:
    "Switch active thread between connected ACP, remote, or native runtimes with 16k-token portable handoff and automatic remote PR branch checkout"
}

const ROUTE_HANDOFF_TARGET: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/:id/handoff-target",
  authScope: "authenticated",
  summary:
    "Hand off an active thread between Cloud Sandbox and a connected Desktop workstation preserving git branch, dirty diff patch, and portable 16k-token context"
}

const ROUTE_MULTI_MODEL_LAUNCH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/sessions/multi-model-launch",
  authScope: "authenticated",
  summary:
    "Launch N parallel threads on isolated git branches across multiple selected models, providers, or heterogeneous connected runtimes from one prompt"
}

export const HANDOFF_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SWITCH_PROVIDER,
  ROUTE_SWITCH_RUNTIME,
  ROUTE_HANDOFF_TARGET,
  ROUTE_MULTI_MODEL_LAUNCH
]

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const
const MAX_MULTI_MODEL_TARGETS = 6

const toLowercaseHeaders = (
  headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : undefined
  }
  return out
}

const jsonResponse = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE_HEADERS })

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  if (err instanceof SessionHubError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  if (err instanceof ProjectCoordinatorError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  if (err instanceof EventStoreError) {
    return Effect.succeed(jsonResponse({ error: err.message }, err.status))
  }
  return Effect.logError(`handoff_routes.unhandled_error err=${String(err)}`).pipe(
    Effect.andThen(Effect.succeed(jsonResponse({ error: "Request failed" }, 500)))
  )
}

const resolveSessionContext = (
  principal: AuthPrincipal,
  req: HttpServerRequest.HttpServerRequest
): SessionContext => {
  const headers = toLowercaseHeaders(req.headers)
  const host = headers["x-forwarded-host"] || headers["host"] || ""
  const proto = headers["x-forwarded-proto"] || (host.includes("localhost") || host.includes("127.0.0.1") ? "http" : "https")
  const origin = host.length > 0 ? `${proto}://${host}` : undefined
  return {
    accountId: principal.accountId,
    accountKind: principal.kind,
    label: principal.label,
    ...(principal.email !== undefined ? { email: principal.email } : {}),
    ...(principal.workosUserId !== undefined ? { workosUserId: principal.workosUserId } : {}),
    ...(principal.organizationId !== undefined ? { organizationId: principal.organizationId } : {}),
    ...(origin !== undefined ? { callbackUrl: `${origin}/api/internal/sandbox-events` } : {})
  }
}

const decodeBody = <A>(
  req: HttpServerRequest.HttpServerRequest,
  schema: Schema.Top & { readonly Type: A }
): Effect.Effect<A, SessionHubError> =>
  req.json.pipe(
    Effect.mapError(() => new SessionHubError("Invalid JSON request body", 400)),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema as unknown as Schema.Codec<A>)(raw).pipe(
        Effect.mapError((e) => new SessionHubError(`Invalid request body: ${String(e)}`, 400))
      )
    )
  )

const toEffortLevel = (raw: string | undefined): EffortLevel | undefined =>
  raw === "low" || raw === "medium" || raw === "high" || raw === "max"
    ? raw
    : undefined

const buildIsolatedBranchName = (
  baseBranch: string,
  modelId: string,
  index: number,
  used: Set<string>
): string => {
  const cleanBase = baseBranch.replace(/^\/+|\/+$/g, "") || "oa/compare"
  const modelSlug = slugifyBranch(formatShortModelName(modelId), `model-${index + 1}`).slice(0, 24)
  let candidate = `${cleanBase}-${modelSlug}`
  if (!used.has(candidate)) {
    used.add(candidate)
    return candidate
  }
  candidate = `${cleanBase}-${modelSlug}-${index + 1}`
  used.add(candidate)
  return candidate
}

const makePromptTitle = (prompt: string, modelLabel: string): string => {
  const flat = prompt.replace(/\s+/g, " ").trim()
  const base = flat.length <= 44 ? flat : `${flat.slice(0, 41).trimEnd()}…`
  return `${base || "Compare"} (${modelLabel})`
}

export const makeHandoffRoutes = (opts?: {
  readonly checkoutRemotePrBranch?: RemotePrCheckoutRunner | undefined
}) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const hub = yield* SessionHub
      const store = yield* SessionEventStore
      const coordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
      const providerAccountsOpt = yield* Effect.serviceOption(ProviderAccountService)
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const remoteRuntimeAdapterOpt = yield* Effect.serviceOption(RemoteRuntimeAdapter)

      const authenticate = (
        req: HttpServerRequest.HttpServerRequest
      ): Effect.Effect<AuthPrincipal, AuthError> =>
        auth.resolveHeaders(toLowercaseHeaders(req.headers), req.method)

      const authorizeSession = (
        principal: AuthPrincipal,
        rawId: string
      ): Effect.Effect<string, SessionHubError | EventStoreError> =>
        Effect.gen(function*() {
          const sid = rawId.trim()
          if (!/^[a-zA-Z0-9._-]{1,64}$/.test(sid)) {
            return yield* Effect.fail(new SessionHubError("Invalid session id", 400))
          }
          const conv = yield* store.getConversation(principal.accountId, sid)
          if (conv === null) {
            // Allow newly minted client session IDs on first handoff only if non-empty
            return sid
          }
          return sid
        })

      return [
        declareRoute(
          ROUTE_SWITCH_PROVIDER,
          Effect.gen(function*() {
            const req = yield* HttpServerRequest.HttpServerRequest
            const params = yield* HttpRouter.params
            const principal = yield* authenticate(req)
            const sessionId = yield* authorizeSession(principal, params["id"] ?? "")
            const body = yield* decodeBody(req, SwitchProviderRequest)
            const result = yield* hub.switchProvider(
              sessionId,
              body,
              resolveSessionContext(principal, req)
            )
            return jsonResponse(result, 200)
          }).pipe(Effect.catch(mapError))
        ),

        declareRoute(
          ROUTE_SWITCH_RUNTIME,
          Effect.gen(function*() {
            const req = yield* HttpServerRequest.HttpServerRequest
            const params = yield* HttpRouter.params
            const principal = yield* authenticate(req)
            const sessionId = yield* authorizeSession(principal, params["id"] ?? "")
            const body = yield* decodeBody(req, SwitchRuntimeRequest)
            const result = yield* hub.switchRuntime(
              sessionId,
              body,
              resolveSessionContext(principal, req),
              opts?.checkoutRemotePrBranch !== undefined
                ? { checkoutRemotePrBranch: opts.checkoutRemotePrBranch }
                : undefined
            )
            return jsonResponse(result, 200)
          }).pipe(Effect.catch(mapError))
        ),

        declareRoute(
          ROUTE_HANDOFF_TARGET,
          Effect.gen(function*() {
            const req = yield* HttpServerRequest.HttpServerRequest
            const params = yield* HttpRouter.params
            const principal = yield* authenticate(req)
            const sessionId = yield* authorizeSession(principal, params["id"] ?? "")
            const body = yield* decodeBody(req, HandoffTargetRequest)
            const result = yield* hub.handoffTarget(
              sessionId,
              body,
              resolveSessionContext(principal, req)
            )
            return jsonResponse(result, 200)
          }).pipe(Effect.catch(mapError))
        ),

        declareRoute(
          ROUTE_MULTI_MODEL_LAUNCH,
          Effect.gen(function*() {
            const req = yield* HttpServerRequest.HttpServerRequest
            const principal = yield* authenticate(req)
            const body = yield* decodeBody(req, MultiModelLaunchRequest)
            const prompt = body.prompt.trim()
            if (
              prompt.length === 0 &&
              (body.attachments?.length ?? 0) === 0 &&
              (body.fileAttachments?.length ?? 0) === 0 &&
              (body.contextChips?.length ?? 0) === 0
            ) {
              return jsonResponse({ error: "prompt must be non-empty" }, 400)
            }
            if (body.targets.length === 0) {
              return jsonResponse({ error: "At least one model target is required." }, 400)
            }
            if (body.targets.length > MAX_MULTI_MODEL_TARGETS) {
              return jsonResponse(
                { error: `At most ${MAX_MULTI_MODEL_TARGETS} parallel model targets are supported per launch.` },
                400
              )
            }

            const ctx = resolveSessionContext(principal, req)
            const baseBranch =
              body.baseBranch && body.baseBranch.trim().length > 0
                ? body.baseBranch.trim()
                : `oa/${slugifyBranch(body.title || prompt || "compare", "compare")}`
            const usedBranches = new Set<string>()
            const projectId =
              body.projectId && body.projectId.trim().length > 0 ? body.projectId.trim() : undefined

            // Pre-resolve provider accounts & connected runtimes once for accurate routing
            const accounts =
              providerAccountsOpt._tag === "Some"
                ? yield* providerAccountsOpt.value
                    .listAccounts(principal.accountId)
                    .pipe(Effect.orElseSucceed(() => []))
                : []
            const accountMap = new Map(accounts.map((a) => [a.providerAccountId, a]))

            const runtimes =
              runtimeStoreOpt._tag === "Some"
                ? yield* runtimeStoreOpt.value
                    .listRuntimes(principal.accountId, {
                      ...(body.teamId ? { teamId: body.teamId } : {}),
                      includeProjectedNative: true
                    })
                    .pipe(Effect.orElseSucceed(() => []))
                : []
            const runtimeMap = new Map(runtimes.map((r) => [r.runtimeId, r]))

            const outcomes = yield* Effect.forEach(
              body.targets.map((target, index) => ({ target, index })),
              ({ target, index }) =>
                Effect.gen(function*() {
                  const requestedRuntimeId = target.runtimeId?.trim() || undefined
                  const matchedRuntime = requestedRuntimeId
                    ? runtimeMap.get(requestedRuntimeId)
                    : undefined
                  const runtimeKind: AgentRuntimeKind | undefined =
                    target.runtimeKind ?? matchedRuntime?.kind
                  const runtimeLabel =
                    target.runtimeLabel?.trim() ||
                    matchedRuntime?.displayName ||
                    target.label?.trim() ||
                    undefined

                  const transportModel =
                    matchedRuntime &&
                    (matchedRuntime.transportConfig.kind === "remote_api" ||
                      matchedRuntime.transportConfig.kind === "remote_ws" ||
                      matchedRuntime.transportConfig.kind === "openai_compat" ||
                      matchedRuntime.transportConfig.kind === "a2a")
                      ? matchedRuntime.transportConfig.model
                      : undefined
                  const model =
                    target.model?.trim() ||
                    transportModel ||
                    matchedRuntime?.registryAgentId ||
                    requestedRuntimeId ||
                    ""
                  if (model.length === 0) {
                    return {
                      ok: false as const,
                      index,
                      model: "",
                      error: "Target model or runtimeId must be non-empty"
                    }
                  }
                  const providerAccountId =
                    target.providerAccountId?.trim() ||
                    matchedRuntime?.providerAccountId?.trim() ||
                    MANAGED_PROVIDER_ACCOUNT_ID
                  const acct = accountMap.get(providerAccountId)
                  const isAcpKind =
                    runtimeKind === "acp_registry" ||
                    runtimeKind === "acp_local" ||
                    runtimeKind === "acp_remote"
                  const harness: ProviderHarness =
                    target.harness ??
                    (isAcpKind
                      ? "acp"
                      : matchedRuntime?.transportConfig.kind === "native" &&
                          isProviderHarness(matchedRuntime.transportConfig.harness)
                        ? matchedRuntime.transportConfig.harness
                        : acct
                          ? defaultHarnessForProvider(acct.provider)
                          : "oa-worker")
                  const executionTarget: "cloud" | "desktop" =
                    target.executionTarget ??
                    (matchedRuntime?.hostScope === "desktop" || acct?.executionScope === "local_only"
                      ? "desktop"
                      : "cloud")
                  const desktopHostId =
                    executionTarget === "desktop"
                      ? (target.desktopHostId?.trim() ||
                        matchedRuntime?.desktopHostId ||
                        acct?.desktopHostId ||
                        undefined)
                      : undefined
                  const branchSlugSource = requestedRuntimeId ?? model
                  const branchName = buildIsolatedBranchName(
                    baseBranch,
                    branchSlugSource,
                    index,
                    usedBranches
                  )
                  const shortLabel =
                    target.label?.trim() ||
                    runtimeLabel ||
                    formatShortModelName(model)
                  const title = body.title?.trim()
                    ? `${body.title.trim()} (${shortLabel})`
                    : makePromptTitle(prompt, shortLabel)
                  const effort = target.effort ?? body.effort

                  if (projectId !== undefined && coordinatorOpt._tag === "Some") {
                    const spawned = yield* coordinatorOpt.value.spawnAndStartThread(
                      principal.accountId,
                      projectId,
                      {
                        title,
                        prompt: prompt || "Analyze the attached files and context.",
                        branchName,
                        executionTarget,
                        ...(desktopHostId ? { desktopHostId } : {}),
                        model,
                        ...(toEffortLevel(effort) !== undefined ? { effort: toEffortLevel(effort) } : {}),
                        providerAccountId,
                        ...(requestedRuntimeId !== undefined ? { runtimeId: requestedRuntimeId } : {}),
                        ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                        ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                        harness
                      },
                      ctx
                    )
                    return {
                      ok: true as const,
                      index,
                      sessionId: spawned.conversationId,
                      title: spawned.title,
                      branchName: spawned.branchName,
                      model: spawned.model,
                      providerAccountId: spawned.providerAccountId ?? providerAccountId,
                      ...(requestedRuntimeId !== undefined
                        ? { runtimeId: spawned.runtimeId ?? requestedRuntimeId }
                        : {}),
                      ...(runtimeKind !== undefined
                        ? { runtimeKind: spawned.runtimeKind ?? runtimeKind }
                        : {}),
                      ...(runtimeLabel !== undefined
                        ? { runtimeLabel: spawned.runtimeLabel ?? runtimeLabel }
                        : {}),
                      harness: spawned.harness ?? harness,
                      executionTarget: spawned.executionTarget,
                      ...(spawned.desktopHostId ? { desktopHostId: spawned.desktopHostId } : {}),
                      projectId
                    }
                  }

                  const sessionId = makeConversationId()
                  yield* store.createConversation(principal.accountId, {
                    id: sessionId,
                    title,
                    sourceDevice: "web",
                    ...(body.teamId ? { teamId: body.teamId } : {}),
                    ...(projectId ? { projectId } : {})
                  })
                  yield* store
                    .updateConversationMeta(principal.accountId, sessionId, {
                      executionTarget,
                      ...(desktopHostId ? { desktopHostId } : {}),
                      branchName
                    })
                    .pipe(Effect.ignore)

                  const isRemoteKind =
                    runtimeKind === "remote_api" ||
                    runtimeKind === "remote_ws" ||
                    runtimeKind === "openai_compat" ||
                    runtimeKind === "a2a"

                  if (
                    isRemoteKind &&
                    requestedRuntimeId !== undefined &&
                    matchedRuntime !== undefined &&
                    remoteRuntimeAdapterOpt._tag === "Some"
                  ) {
                    yield* remoteRuntimeAdapterOpt.value.startTurn({
                      accountId: principal.accountId,
                      runtimeId: requestedRuntimeId,
                      runtime: matchedRuntime,
                      conversationId: sessionId,
                      prompt,
                      title,
                      model
                    })
                  } else {
                    yield* hub.startTurn(
                      sessionId,
                      {
                        task: prompt,
                        model,
                        ...(effort ? { effort } : {}),
                        ...(body.mode ? { mode: body.mode } : {}),
                        ...(body.gated !== undefined ? { gated: body.gated } : {}),
                        ...(body.environmentId ? { environmentId: body.environmentId } : {}),
                        ...(body.teamId ? { teamId: body.teamId } : {}),
                        ...(projectId ? { projectId } : {}),
                        ...(body.repos ? { repos: body.repos } : {}),
                        ...(body.setupCommand ? { setupCommand: body.setupCommand } : {}),
                        ...(body.attachments && body.attachments.length > 0
                          ? { attachments: body.attachments }
                          : {}),
                        ...(body.fileAttachments && body.fileAttachments.length > 0
                          ? { fileAttachments: body.fileAttachments }
                          : {}),
                        ...(body.contextChips && body.contextChips.length > 0
                          ? { contextChips: body.contextChips }
                          : {}),
                        providerAccountId,
                        ...(requestedRuntimeId !== undefined
                          ? { runtimeId: requestedRuntimeId }
                          : {}),
                        ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                        ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                        harness,
                        executionTarget,
                        ...(desktopHostId ? { desktopHostId } : {}),
                        branchName
                      },
                      ctx
                    )
                  }

                  return {
                    ok: true as const,
                    index,
                    sessionId,
                    title,
                    branchName,
                    model,
                    providerAccountId,
                    ...(requestedRuntimeId !== undefined ? { runtimeId: requestedRuntimeId } : {}),
                    ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                    ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                    harness,
                    executionTarget,
                    ...(desktopHostId ? { desktopHostId } : {}),
                    ...(projectId ? { projectId } : {})
                  }
                }).pipe(
                  Effect.catch((err) =>
                    Effect.succeed({
                      ok: false as const,
                      index,
                      model: target.model ?? target.runtimeId ?? "",
                      error:
                        err instanceof SessionHubError ||
                        err instanceof ProjectCoordinatorError ||
                        err instanceof EventStoreError
                          ? err.message
                          : String(err)
                    })
                  )
                ),
              { concurrency: "unbounded" }
            )

            const launched = outcomes.filter(
              (o): o is Extract<(typeof outcomes)[number], { readonly ok: true }> => o.ok
            )
            const failed = outcomes.filter(
              (o): o is Extract<(typeof outcomes)[number], { readonly ok: false }> => !o.ok
            )

            if (launched.length === 0) {
              return jsonResponse(
                {
                  ok: false,
                  error: failed[0]?.error || "All parallel model launches failed.",
                  launched: [],
                  failed
                },
                502
              )
            }

            return jsonResponse(
              {
                ok: true,
                launched,
                failed
              },
              200
            )
          }).pipe(Effect.catch(mapError))
        )
      ]
    })
  )

export const HandoffRoutes = makeHandoffRoutes()
