/**
 * HTTP routes for Multi-Provider Durable Workflows (`effect/workflow`) and
 * Checked-In Repo Config (`openagents.json`) inspection & approval gating.
 */
import { Effect, Option } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../Auth.ts"
import { ProjectWorkspaceStore, ProjectWorkspaceStoreError } from "../ProjectWorkspaceStore.ts"
import {
  WorkflowService,
  WorkflowServiceError,
  type UpsertDeclarativeWorkflowInput
} from "../workflows/WorkflowService.ts"
import {
  normalizeWebhookHeaders,
  type WorkflowWebhookRequest
} from "../workflows/WebhookSandbox.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_WORKFLOWS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:projectId/workflows",
  authScope: "authenticated",
  summary: "Get project workflows, runs, open human approval questions, and recent webhook deliveries"
}

const ROUTE_UPSERT_WORKFLOW: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows",
  authScope: "authenticated",
  summary: "Create or update a durable multi-step project workflow definition"
}

const ROUTE_DELETE_WORKFLOW: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/projects/:projectId/workflows/:workflowId",
  authScope: "authenticated",
  summary: "Delete a project workflow definition"
}

const ROUTE_START_RUN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/:workflowId/runs",
  authScope: "authenticated",
  summary: "Start a durable multi-step workflow run with optional idempotency key and payload"
}

const ROUTE_GET_RUN: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:projectId/workflows/runs/:runId",
  authScope: "authenticated",
  summary: "Get full run timeline, steps, and open questions for a workflow run"
}

const ROUTE_RESUME_RUN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/runs/:runId/resume",
  authScope: "authenticated",
  summary: "Resume a paused or interrupted durable workflow run"
}

const ROUTE_CANCEL_RUN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/runs/:runId/cancel",
  authScope: "authenticated",
  summary: "Cancel an active workflow run and release its concurrency pools"
}

const ROUTE_ANSWER_QUESTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/runs/:runId/questions/:stepName/answer",
  authScope: "authenticated",
  summary: "Answer an open human ask() approval gate and resume the waiting workflow run"
}

const ROUTE_WITHDRAW_QUESTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/runs/:runId/questions/:stepName/withdraw",
  authScope: "authenticated",
  summary: "Withdraw an open human ask() approval gate so ask() resolves to None"
}

const ROUTE_SEND_SIGNAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/runs/:runId/signal",
  authScope: "authenticated",
  summary: "Deliver or buffer a typed signal to a waiting workflow run or channel"
}

const ROUTE_LIST_KV: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:projectId/workflows/kv",
  authScope: "authenticated",
  summary: "List project-scoped durable workflow KV store entries"
}

const ROUTE_SET_KV: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:projectId/workflows/kv/:key",
  authScope: "authenticated",
  summary: "Set a project-scoped durable workflow KV entry"
}

const ROUTE_WEBHOOK_INGEST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/workflows/hooks/:projectId/:workflowId/:hookName",
  authScope: "public",
  summary: "Ingest generic HMAC-SHA256 webhook with deduplication, 60/min rate limit, and prompt-injection sandboxing"
}

const ROUTE_GITHUB_TRIGGER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/workflows/github-event",
  authScope: "authenticated",
  summary: "Dispatch a normalized GitHub PR or issue event into matching project workflows"
}

const ROUTE_INSPECT_REPO_CONFIG: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/repo-config/inspect",
  authScope: "authenticated",
  summary: "Validate openagents.json, resolve 4-tier settings hierarchy, and inspect script approval gates"
}

const ROUTE_APPROVE_REPO_SCRIPT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:projectId/repo-config/approvals",
  authScope: "authenticated",
  summary: "Grant explicit user approval for an untrusted openagents.json script digest on local hosts"
}

export const WORKFLOW_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_WORKFLOWS,
  ROUTE_UPSERT_WORKFLOW,
  ROUTE_DELETE_WORKFLOW,
  ROUTE_START_RUN,
  ROUTE_GET_RUN,
  ROUTE_RESUME_RUN,
  ROUTE_CANCEL_RUN,
  ROUTE_ANSWER_QUESTION,
  ROUTE_WITHDRAW_QUESTION,
  ROUTE_SEND_SIGNAL,
  ROUTE_LIST_KV,
  ROUTE_SET_KV,
  ROUTE_WEBHOOK_INGEST,
  ROUTE_GITHUB_TRIGGER,
  ROUTE_INSPECT_REPO_CONFIG,
  ROUTE_APPROVE_REPO_SCRIPT
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, WorkflowServiceError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(new WorkflowServiceError("Expected a JSON object body.", 400, "invalid_input"))
    ),
    Effect.catch(() =>
      Effect.fail(new WorkflowServiceError("Invalid JSON request body.", 400, "invalid_input"))
    )
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ProjectWorkspaceStoreError) {
    return jsonResponse({ error: err.message, code: "project_access_error" }, err.status)
  }
  if (err instanceof WorkflowServiceError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal workflows error.", code: "internal_error" }, 500)
}

export const WorkflowRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const workflows = yield* WorkflowService
    const workspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const authorizeProject = (accountId: string, projectId: string) =>
      Effect.gen(function*() {
        const clean = projectId.trim()
        if (clean.length === 0 || clean.length > 128) {
          return yield* Effect.fail(
            new WorkflowServiceError("Invalid project id.", 400, "invalid_project")
          )
        }
        if (Option.isSome(workspaceStoreOpt)) {
          const ws = yield* workspaceStoreOpt.value.getWorkspace(accountId, clean)
          if (ws === null) {
            return yield* Effect.fail(
              new WorkflowServiceError("Project not found or access denied.", 404, "not_found")
            )
          }
        }
        return clean
      })

    return [
      declareRoute(ROUTE_LIST_WORKFLOWS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const snapshot = yield* workflows.getProjectSnapshot(projectId)
          return yield* jsonResponse(snapshot, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPSERT_WORKFLOW, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const body = yield* readJsonObject(req)
          const saved = yield* workflows.upsertDeclarativeWorkflow(
            principal.accountId,
            projectId,
            body as unknown as UpsertDeclarativeWorkflowInput
          )
          return yield* jsonResponse({ ok: true, workflow: saved }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DELETE_WORKFLOW, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const workflowId = (params["workflowId"] ?? "").trim()
          const deleted = yield* workflows.deleteWorkflow(projectId, workflowId)
          return yield* jsonResponse({ ok: true, deleted }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_START_RUN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const workflowId = (params["workflowId"] ?? "").trim()
          const body = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          const payload =
            body["payload"] &&
            typeof body["payload"] === "object" &&
            !Array.isArray(body["payload"])
              ? (body["payload"] as Record<string, unknown>)
              : {}
          const idempotencyKey =
            typeof body["idempotencyKey"] === "string"
              ? body["idempotencyKey"]
              : undefined
          const title = typeof body["title"] === "string" ? body["title"] : undefined
          const run = yield* workflows.startRun({
            projectId,
            accountId: principal.accountId,
            workflowId,
            payload,
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
            ...(title !== undefined ? { title } : {})
          })
          return yield* jsonResponse({ ok: true, run }, 202)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_GET_RUN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const run = yield* workflows.getRun(runId)
          if (!run || run.projectId !== projectId) {
            return yield* jsonResponse({ error: "Workflow run not found." }, 404)
          }
          return yield* jsonResponse({ run }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_RESUME_RUN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const existing = yield* workflows.getRun(runId)
          if (!existing || existing.projectId !== projectId) {
            return yield* jsonResponse({ error: "Workflow run not found." }, 404)
          }
          const run = yield* workflows.resumeRun(runId)
          return yield* jsonResponse({ ok: true, run }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_CANCEL_RUN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const existing = yield* workflows.getRun(runId)
          if (!existing || existing.projectId !== projectId) {
            return yield* jsonResponse({ error: "Workflow run not found." }, 404)
          }
          const body = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          const reason = typeof body["reason"] === "string" ? body["reason"] : undefined
          const run = yield* workflows.cancelRun(runId, reason)
          return yield* jsonResponse({ ok: true, run }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_ANSWER_QUESTION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const stepName = decodeURIComponent((params["stepName"] ?? "").trim())
          const existing = yield* workflows.getRun(runId)
          if (!existing || existing.projectId !== projectId) {
            return yield* jsonResponse({ error: "Workflow run not found." }, 404)
          }
          const body = yield* readJsonObject(req)
          const choice = typeof body["choice"] === "string" ? body["choice"].trim() : ""
          if (choice.length === 0) {
            return yield* Effect.fail(
              new WorkflowServiceError("Missing choice value.", 400, "invalid_choice")
            )
          }
          const reason = typeof body["reason"] === "string" ? body["reason"] : undefined
          const run = yield* workflows.answerQuestion(runId, stepName, {
            choice,
            ...(reason !== undefined ? { reason } : {}),
            answeredBy: principal.label || principal.email || principal.accountId
          })
          return yield* jsonResponse({ ok: true, run }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_WITHDRAW_QUESTION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const stepName = decodeURIComponent((params["stepName"] ?? "").trim())
          const existing = yield* workflows.getRun(runId)
          if (!existing || existing.projectId !== projectId) {
            return yield* jsonResponse({ error: "Workflow run not found." }, 404)
          }
          const body = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          const reason = typeof body["reason"] === "string" ? body["reason"] : undefined
          const run = yield* workflows.withdrawQuestion(runId, stepName, {
            by: principal.label || principal.email || principal.accountId,
            ...(reason !== undefined ? { reason } : {})
          })
          return yield* jsonResponse({ ok: true, run }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SEND_SIGNAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const runId = (params["runId"] ?? "").trim()
          const body = yield* readJsonObject(req)
          const waitName = typeof body["wait"] === "string" ? body["wait"].trim() : ""
          const channel = typeof body["channel"] === "string" ? body["channel"].trim() : ""
          const workflowName =
            typeof body["workflow"] === "string" ? body["workflow"].trim() : ""
          const value = body["value"]
          if (waitName.length > 0) {
            const outcome = yield* workflows.sendSignal(
              projectId,
              { runId, wait: waitName },
              value
            )
            return yield* jsonResponse({ ok: true, outcome }, 200)
          }
          if (channel.length > 0 && workflowName.length > 0) {
            const outcome = yield* workflows.sendSignal(
              projectId,
              { workflow: workflowName, channel },
              value
            )
            return yield* jsonResponse({ ok: true, outcome }, 200)
          }
          return yield* Effect.fail(
            new WorkflowServiceError(
              'Provide either "wait" or ("workflow" and "channel").',
              400,
              "invalid_signal_address"
            )
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LIST_KV, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const url = new URL(req.url, "http://localhost")
          const prefix = url.searchParams.get("prefix") ?? undefined
          const entries = yield* workflows.listKv(projectId, prefix)
          return yield* jsonResponse({ entries }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SET_KV, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const key = decodeURIComponent((params["key"] ?? "").trim())
          if (key.length === 0) {
            return yield* Effect.fail(
              new WorkflowServiceError("KV key cannot be empty.", 400, "invalid_key")
            )
          }
          const body = yield* readJsonObject(req)
          const valueJson =
            typeof body["valueJson"] === "string"
              ? body["valueJson"]
              : JSON.stringify(body["value"] ?? null)
          yield* workflows.setKv(projectId, key, valueJson)
          return yield* jsonResponse({ ok: true, key }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_WEBHOOK_INGEST, (req) =>
        Effect.gen(function*() {
          const params = yield* HttpRouter.params
          const projectId = (params["projectId"] ?? "").trim()
          const workflowId = (params["workflowId"] ?? "").trim()
          const hookName = decodeURIComponent((params["hookName"] ?? "").trim())
          const bodyText = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
          const url = new URL(req.url, "http://localhost")
          const webhookReq: WorkflowWebhookRequest = {
            method: req.method,
            path: url.pathname,
            query: url.search.startsWith("?") ? url.search.slice(1) : url.search,
            headers: normalizeWebhookHeaders(
              req.headers as unknown as Record<string, string | ReadonlyArray<string> | undefined>
            ),
            bodyText
          }
          const result = yield* workflows.handleWebhook({
            projectId,
            workflowId,
            hookName,
            request: webhookReq
          })
          return yield* jsonResponse(
            {
              ok: result.status >= 200 && result.status < 300,
              deliveryStatus: result.deliveryStatus,
              deliveryId: result.deliveryId,
              runId: result.runId,
              ...(result.error !== undefined ? { error: result.error } : {})
            },
            result.status
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_GITHUB_TRIGGER, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const body = yield* readJsonObject(req)
          const eventName =
            typeof body["eventName"] === "string" ? body["eventName"].trim() : ""
          if (eventName.length === 0) {
            return yield* Effect.fail(
              new WorkflowServiceError("Missing GitHub eventName.", 400, "invalid_input")
            )
          }
          const deliveryId =
            typeof body["deliveryId"] === "string" ? body["deliveryId"] : undefined
          const runs = yield* workflows.dispatchGitHubEvent({
            projectId,
            accountId: principal.accountId,
            eventName,
            payload: body["payload"],
            ...(deliveryId !== undefined ? { deliveryId } : {})
          })
          return yield* jsonResponse({ ok: true, runs }, 202)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_INSPECT_REPO_CONFIG, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const body = yield* readJsonObject(req)
          const repoId =
            typeof body["repoId"] === "string" && body["repoId"].trim().length > 0
              ? body["repoId"].trim()
              : projectId
          const executionHost = body["executionHost"] === "cloud" ? "cloud" : "local"
          const rawConfig =
            typeof body["rawConfig"] === "string" ||
            (body["rawConfig"] !== null && typeof body["rawConfig"] === "object")
              ? (body["rawConfig"] as string)
              : null
          const inspection = yield* workflows.inspectRepoConfig({
            projectId,
            repoId,
            rawConfig,
            executionHost,
            projectOverride:
              body["projectOverride"] && typeof body["projectOverride"] === "object"
                ? (body["projectOverride"] as Record<string, unknown>)
                : undefined,
            environmentOverride:
              body["environmentOverride"] && typeof body["environmentOverride"] === "object"
                ? (body["environmentOverride"] as Record<string, unknown>)
                : undefined
          })
          return yield* jsonResponse(inspection, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_APPROVE_REPO_SCRIPT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = yield* authorizeProject(
            principal.accountId,
            params["projectId"] ?? ""
          )
          const body = yield* readJsonObject(req)
          const repoId =
            typeof body["repoId"] === "string" && body["repoId"].trim().length > 0
              ? body["repoId"].trim()
              : projectId
          const scriptKey =
            typeof body["scriptKey"] === "string" ? body["scriptKey"].trim() : ""
          const rawConfig = body["rawConfig"]
          if (
            scriptKey.length === 0 ||
            (typeof rawConfig !== "string" &&
              (rawConfig === null || typeof rawConfig !== "object"))
          ) {
            return yield* Effect.fail(
              new WorkflowServiceError(
                'Both "scriptKey" and "rawConfig" are required.',
                400,
                "invalid_input"
              )
            )
          }
          const approval = yield* workflows.approveRepoScript({
            projectId,
            repoId,
            rawConfig: rawConfig as string,
            scriptKey,
            approvedBy: principal.label || principal.email || principal.accountId
          })
          return yield* jsonResponse({ ok: true, approval }, 201)
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
