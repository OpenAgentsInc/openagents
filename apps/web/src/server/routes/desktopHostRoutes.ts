/**
 * Connected Desktop Hosts (NIP-HOST + NIP-REACH + NIP-TERM) & Detached Resumable Exec HTTP routes.
 */
import * as fsPromises from "node:fs/promises"
import { createRequire } from "node:module"
import { CoalesceApp, CoalescePage } from "@openagentsinc/coalesce/server"
import { Effect, Layer, Option, Schema } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import {
  DEFAULT_HOSTED_ONBOARDING_PROPS,
  HostedOnboardingPropsSchema,
  renderHostedOnboardingCoalesceView
} from "../../client/components/HostedOnboardingSheet.ts"
import { CloudMirrorStore } from "../CloudMirrorStore.ts"
import { defaultDesktopPairingStore } from "../DesktopPairingStore.ts"
import {
  formatOffloadSavedUsd,
  HybridOffloadRouter
} from "../HybridOffloadRouter.ts"
import {
  DesktopHostControlRequest,
  ExecDesktopCommandRequest,
  HeartbeatDesktopHostRequest,
  IssueDesktopGrantRequest,
  isValidHostId,
  KillDesktopExecOpRequest,
  PollDesktopExecOpRequest,
  RegisterDesktopHostRequest,
  RevokeDesktopHostRequest,
  StartDesktopExecOpRequest,
  SubmitDesktopExecOpResultRequest,
  SubmitDesktopExecResultRequest,
  SubmitDesktopHostControlResultRequest
} from "@openagentsinc/shared/desktop-host.ts"
import { signSessionToken } from "../Auth.ts"
import { DesktopHostError } from "../DesktopHostHub.ts"
import { executeWithSideEffectOutbox } from "../SideEffectOutbox.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  resolveRequestOrigin,
  verifySandboxBridgeToken
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_HOSTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts",
  authScope: "authenticated",
  summary: "List connected desktop workstation hosts and control audit summary"
}

const ROUTE_CHAT_ENVIRONMENTS_V1: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/chat/environments/v1",
  authScope: "authenticated",
  summary: "Project connected desktop hosts into mobile/chat environment descriptors"
}

const ROUTE_MINT_DESKTOP_TOKEN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/token",
  authScope: "authenticated",
  summary: "Mint a 14-day workstation bridge token and bootstrap CLI command"
}

const ROUTE_PAIR_INIT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/init",
  authScope: "public",
  summary: "Initialize a short-lived 6-digit / QR desktop machine pairing session"
}

const ROUTE_PAIR_APPROVE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/approve",
  authScope: "authenticated",
  summary: "Approve a 6-digit desktop pairing code from an authenticated phone or browser"
}

const ROUTE_PAIR_CLAIM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/pair/claim",
  authScope: "public",
  summary: "Poll or claim an approved desktop pairing session with its single-use poll token"
}

const PairInitRequestBody = Schema.Struct({
  hostname: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
  localOrigin: Schema.optional(Schema.String),
  p2pEndpointId: Schema.optional(Schema.String)
})

const PairApproveRequestBody = Schema.Struct({
  code: Schema.String
})

const PairClaimRequestBody = Schema.Struct({
  pollToken: Schema.String
})

const ROUTE_REGISTER_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/register",
  authScope: "authenticated",
  summary: "Register or refresh a connected desktop workstation host"
}

const ROUTE_ISSUE_GRANT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/grants",
  authScope: "authenticated",
  summary: "Issue a capability grant for a connected desktop host"
}

const ROUTE_REVOKE_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/revoke",
  authScope: "authenticated",
  summary: "Revoke a connected desktop host and invalidate active grants"
}

const ROUTE_HEARTBEAT_HOST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/heartbeat",
  authScope: "authenticated",
  summary: "Record a desktop host heartbeat, telemetry snapshot, and pending control command"
}

const ROUTE_POLL_EXEC: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/poll",
  authScope: "authenticated",
  summary: "Long-poll pending remote command execution requests for a desktop host"
}

const ROUTE_SUBMIT_EXEC_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/results/:requestId",
  authScope: "authenticated",
  summary: "Submit stdout/stderr/exitCode completion result for a desktop exec request"
}

const ROUTE_EXEC_START: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/start",
  authScope: "authenticated",
  summary: "Start a detached resumable execution operation on a desktop host"
}

const ROUTE_EXEC_POLL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/poll",
  authScope: "authenticated",
  summary: "Poll incremental output chunks for a detached desktop execution operation"
}

const ROUTE_EXEC_KILL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec/kill",
  authScope: "authenticated",
  summary: "Terminate a detached execution operation on a desktop host"
}

const ROUTE_SUBMIT_EXEC_OP_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/exec-results/:requestId",
  authScope: "authenticated",
  summary: "Submit detached exec operation status/chunk result from desktop host daemon"
}

const ROUTE_DISPATCH_CONTROL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/control",
  authScope: "authenticated",
  summary: "Dispatch an audited remote control action to a desktop host"
}

const ROUTE_SUBMIT_CONTROL_RESULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/control-results/:commandId",
  authScope: "authenticated",
  summary: "Submit audited remote control action completion result from desktop host"
}

const ROUTE_LIST_CONTROL_AUDIT: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/control-audit",
  authScope: "authenticated",
  summary: "List audited remote control actions executed on a desktop host"
}

const ROUTE_INTERNAL_LIST_HOSTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/internal/desktop/hosts",
  authScope: "internal_secret",
  summary: "List connected desktop hosts for sandbox bridge or authenticated account"
}

const ROUTE_INTERNAL_EXEC: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/desktop/exec",
  authScope: "internal_secret",
  summary: "Execute a command on a connected desktop host with side-effect outbox protection"
}

const ROUTE_HOSTED_ONBOARDING_COALESCE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/onboarding",
  authScope: "public",
  summary: "Render the React-free CoalescePage HostedOnboardingSheet SSR and X-Coalesce JSON visit envelope"
}

const ROUTE_HOST_SETUP_STATUS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/setup/status",
  authScope: "authenticated",
  summary: "Proxy GET /api/setup/status to an authenticated paired desktop host daemon"
}

const ROUTE_HOST_LOCAL_MODELS_CATALOG: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/local-models/catalog",
  authScope: "authenticated",
  summary: "Proxy GET /api/local-models/catalog to an authenticated paired desktop host daemon"
}

const ROUTE_HOST_LOCAL_MODELS_STATUS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/local-models/status",
  authScope: "authenticated",
  summary: "Proxy GET /api/local-models/status to an authenticated paired desktop host daemon"
}

const ROUTE_HOST_LOCAL_MODELS_JOBS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/hosts/:id/local-models/jobs",
  authScope: "authenticated",
  summary: "Proxy GET /api/local-models/jobs to an authenticated paired desktop host daemon"
}

const ROUTE_HOST_LOCAL_MODELS_QUICKSTART: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/local-models/quickstart",
  authScope: "authenticated",
  summary: "Start 1-click Zeratul/PQ4A Quickstart remotely on an authenticated paired desktop host"
}

const ROUTE_HOST_LOCAL_MODELS_PAUSE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/local-models/jobs/:jobId/pause",
  authScope: "authenticated",
  summary: "Pause an active Quickstart or pack download job on a paired desktop host"
}

const ROUTE_HOST_LOCAL_MODELS_RESUME: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/local-models/jobs/:jobId/resume",
  authScope: "authenticated",
  summary: "Resume a paused Quickstart or pack download job on a paired desktop host"
}

const ROUTE_HOST_LOCAL_MODELS_EJECT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/hosts/:id/local-models/eject",
  authScope: "authenticated",
  summary: "Eject active S2 local model weights from VRAM on a paired desktop host"
}

const ROUTE_GET_OFFLOAD_SAVINGS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/offload-savings",
  authScope: "authenticated",
  summary: "Read live HybridOffloadRouter local-GPU USD credit savings summary"
}

const ROUTE_RECORD_OFFLOAD_SAVINGS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/desktop/offload-savings/record",
  authScope: "authenticated",
  summary: "Record a paired-host GPU turn offload and return updated Saved $X.XX USD summary"
}

const ROUTE_GET_MIRRORED_PREFERENCES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/desktop/preferences/mirror",
  authScope: "authenticated",
  summary: "Fetch opt-in CloudMirrorStore synced pinned model defaults and firstRunSkipped flag"
}

const ROUTE_PUT_MIRRORED_PREFERENCES: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/desktop/preferences/mirror",
  authScope: "authenticated",
  summary: "Persist opt-in CloudMirrorStore pinned defaults while rejecting raw BYOK credentials"
}

export const HostedOnboardingCoalescePage = CoalescePage.define({
  component: "HostedOnboardingSheet",
  theme: "psionic",
  title: "OpenAgents",
  propsSchema: HostedOnboardingPropsSchema,
  render: renderHostedOnboardingCoalesceView
})

const desktopRouteRequire = createRequire(import.meta.url)
let cachedHostedOnboardingSsrHeadHtml: string | null = null

const readResolvedCssSafe = async (specifier: string): Promise<string> => {
  try {
    const resolvedPath = desktopRouteRequire.resolve(specifier)
    const raw = await fsPromises.readFile(resolvedPath, "utf8")
    return raw.replace(/\/\*[\s\S]*?\*\//g, "")
  } catch {
    return ""
  }
}

const getHostedOnboardingSsrHeadHtml = async (): Promise<string> => {
  if (cachedHostedOnboardingSsrHeadHtml !== null) {
    return cachedHostedOnboardingSsrHeadHtml
  }
  const [uiSdkLayerCss, uiSdkWebCss, ...oaRawSheets] = await Promise.all([
    readResolvedCssSafe("@ui-sdk/core/layer.css"),
    readResolvedCssSafe("@ui-sdk/core/web.css"),
    ...[
      "@openagentsinc/ui/styles/layers.css",
      "@openagentsinc/ui/styles/tokens.css",
      "@openagentsinc/ui/styles/tokens-standalone.css",
      "@openagentsinc/ui/styles/color-themes.css",
      "@openagentsinc/ui/styles/darklit-primitives.css",
      "@openagentsinc/ui/styles/arcade.css"
    ].map(readResolvedCssSafe)
  ])
  const oaCssSheets = oaRawSheets.filter((s) => s.length > 0)

  let extraUiSheets = ""
  try {
    const darklitPath = desktopRouteRequire.resolve("@openagentsinc/ui/styles/darklit-primitives.css")
    const stylesDir = darklitPath.slice(0, darklitPath.lastIndexOf("/"))
    const extraParts = await Promise.all(
      [
        "variables-primitive.css",
        "variables-components.css",
        "base.css",
        "globals.css",
        "components.css"
      ].map((rel) =>
        fsPromises
          .readFile(`${stylesDir}/${rel}`, "utf8")
          .then((raw) => raw.replace(/\/\*[\s\S]*?\*\//g, ""), () => "")
      )
    )
    extraUiSheets = extraParts.filter((s) => s.length > 0).join("\n")
  } catch {
    extraUiSheets = ""
  }

  const fontAndLayoutCss = `
@font-face { font-family: "Psionic Sans"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/PsionicSans-Variable.woff2) format("woff2"); }
@font-face { font-family: "Psionic Mono"; font-style: normal; font-display: swap; font-weight: 100 900; src: url(/fonts/PsionicMono-Variable.woff2) format("woff2"); }
@font-face { font-family: "Protomolecule"; font-style: normal; font-display: swap; font-weight: 400; src: url(/fonts/Protomolecule.otf) format("opentype"); }
:root { --font-sans: "Psionic Sans", sans-serif; --font-mono: "Psionic Mono", monospace; }
html, body { min-height: 100%; margin: 0; background: var(--oa-void, black); color: var(--oa-ink-primary, white); font-family: "Psionic Sans", sans-serif; -webkit-font-smoothing: antialiased; }
*, *::before, *::after { box-sizing: border-box; }
.oa-hosted-onboarding-sheet { max-width: 540px; width: 100%; margin: 0 auto; padding: 32px 24px; display: flex; flex-direction: column; gap: 20px; }
.oa-hosted-onboarding-page svg { width: 16px; height: 16px; flex-shrink: 0; }
.oa-hosted-onboarding-page .oa-ring-svg { width: 14px; height: 14px; }
.oa-hosted-onboarding-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.oa-hosted-onboarding-brand, .oa-hosted-onboarding-meta { display: flex; align-items: center; gap: 12px; }
.oa-hosted-onboarding-title { margin: 0; font-size: 20px; line-height: 26px; font-weight: 500; color: var(--oa-ink-primary); }
.oa-hosted-onboarding-pane { display: flex; flex-direction: column; gap: 16px; }
.oa-hosted-onboarding-oauth-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.oa-hosted-onboarding-form { display: flex; align-items: center; gap: 8px; }
.oa-hosted-onboarding-form > :first-child { flex: 1 1 auto; min-width: 0; }
.oa-hosted-onboarding-alert { display: flex; align-items: center; gap: 8px; font-size: 13px; line-height: 18px; color: var(--oa-ink-primary); }
.oa-hosted-onboarding-footer { display: flex; justify-content: flex-end; }
`
  const combinedCss = [
    uiSdkLayerCss,
    oaCssSheets[0] ?? "",
    extraUiSheets,
    ...oaCssSheets.slice(1),
    uiSdkWebCss ? `@layer components {\n${uiSdkWebCss}\n}` : "",
    fontAndLayoutCss
  ]
    .filter((chunk) => chunk.length > 0)
    .join("\n")

  cachedHostedOnboardingSsrHeadHtml = [
    '  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/PsionicSans-Variable.woff2">',
    '  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/PsionicMono-Variable.woff2">',
    `  <style data-oa-coalesce-ui="true">\n${combinedCss}\n  </style>`
  ].join("\n")
  return cachedHostedOnboardingSsrHeadHtml
}

const injectHostedOnboardingSsrHead = async (html: string): Promise<string> => {
  if (!html.includes("</head>")) return html
  const headHtml = await getHostedOnboardingSsrHeadHtml()
  return html.replace("</head>", `${headHtml}\n</head>`)
}

const RemoteQuickstartBodySchema = Schema.Struct({
  packId: Schema.optional(Schema.String),
  preferHighQuality: Schema.optional(Schema.Boolean)
})

const RecordOffloadTurnBodySchema = Schema.Struct({
  desktopHostId: Schema.String,
  modelLabel: Schema.optional(Schema.String),
  estimatedTokens: Schema.Number
})

const MirroredPreferencesBodySchema = Schema.Struct({
  syncMode: Schema.Literals(["cloud_sync", "local_only"]),
  pinnedProvider: Schema.NullOr(Schema.String),
  pinnedModel: Schema.NullOr(Schema.String),
  firstRunSkipped: Schema.Boolean,
  hybridOffload: Schema.optional(Schema.Boolean),
  apiKey: Schema.optional(Schema.String),
  byokApiKey: Schema.optional(Schema.String)
})

export const DESKTOP_HOST_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_HOSTS,
  ROUTE_CHAT_ENVIRONMENTS_V1,
  ROUTE_MINT_DESKTOP_TOKEN,
  ROUTE_PAIR_INIT,
  ROUTE_PAIR_APPROVE,
  ROUTE_PAIR_CLAIM,
  ROUTE_REGISTER_HOST,
  ROUTE_ISSUE_GRANT,
  ROUTE_REVOKE_HOST,
  ROUTE_HEARTBEAT_HOST,
  ROUTE_POLL_EXEC,
  ROUTE_SUBMIT_EXEC_RESULT,
  ROUTE_EXEC_START,
  ROUTE_EXEC_POLL,
  ROUTE_EXEC_KILL,
  ROUTE_SUBMIT_EXEC_OP_RESULT,
  ROUTE_DISPATCH_CONTROL,
  ROUTE_SUBMIT_CONTROL_RESULT,
  ROUTE_LIST_CONTROL_AUDIT,
  ROUTE_INTERNAL_LIST_HOSTS,
  ROUTE_INTERNAL_EXEC,
  ROUTE_HOSTED_ONBOARDING_COALESCE,
  ROUTE_HOST_SETUP_STATUS,
  ROUTE_HOST_LOCAL_MODELS_CATALOG,
  ROUTE_HOST_LOCAL_MODELS_STATUS,
  ROUTE_HOST_LOCAL_MODELS_JOBS,
  ROUTE_HOST_LOCAL_MODELS_QUICKSTART,
  ROUTE_HOST_LOCAL_MODELS_PAUSE,
  ROUTE_HOST_LOCAL_MODELS_RESUME,
  ROUTE_HOST_LOCAL_MODELS_EJECT,
  ROUTE_GET_OFFLOAD_SAVINGS,
  ROUTE_RECORD_OFFLOAD_SAVINGS,
  ROUTE_GET_MIRRORED_PREFERENCES,
  ROUTE_PUT_MIRRORED_PREFERENCES
]

const readDesktopHostId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const id = (params["id"] ?? "").trim()
  if (!isValidHostId(id)) {
    return yield* Effect.fail(new DesktopHostError("malformed", "Invalid desktop host id", 400))
  }
  return id
})

const readDesktopRequestId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const reqId = (params["requestId"] ?? "").trim()
  if (!isValidHostId(reqId)) {
    return yield* Effect.fail(
      new DesktopHostError("malformed", "Invalid desktop exec request id", 400)
    )
  }
  return reqId
})

const readDesktopCommandId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const cmdId = (params["commandId"] ?? "").trim()
  if (!isValidHostId(cmdId)) {
    return yield* Effect.fail(
      new DesktopHostError("malformed", "Invalid desktop control command id", 400)
    )
  }
  return cmdId
})

const readLocalModelJobId = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const jobId = (params["jobId"] ?? "").trim()
  if (!/^[A-Za-z0-9_.:-]{1,128}$/u.test(jobId)) {
    return yield* Effect.fail(
      new DesktopHostError("malformed", "Invalid local-model job id", 400)
    )
  }
  return jobId
})

const MIRROR_PREFS_HOST_ID = "prefs_sync_v1"
const MIRROR_PREFS_SESSION_ID = "setup_defaults"

export const DesktopHostRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      store,
      desktopHub,
      authenticate
    } = yield* ApiRouteSharedContext
    const offloadOpt = yield* Effect.serviceOption(HybridOffloadRouter)
    const offloadRouter = Option.isSome(offloadOpt)
      ? offloadOpt.value
      : HybridOffloadRouter.make({ desktopHub })
    const mirrorOpt = yield* Effect.serviceOption(CloudMirrorStore)
    const cloudMirror = Option.isSome(mirrorOpt)
      ? mirrorOpt.value
      : CloudMirrorStore.makeMemory()

    return [
      declareRoute(
        ROUTE_LIST_HOSTS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const data = yield* desktopHub.listHosts(principal.accountId)
            return yield* jsonResponse(data, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CHAT_ENVIRONMENTS_V1,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const data = yield* desktopHub.listHosts(principal.accountId)
            const environments = data.hosts.map((h) => ({
              host_pubkey: h.id,
              display_name: h.label || h.hostname || h.id.slice(0, 12),
              os: [h.platform, h.arch].filter(Boolean).join("/"),
              online: h.online,
              last_seen_ms: h.lastSeenMs,
              epoch: h.epoch,
              workspaces: h.workspaceRoots.map((root, idx) => ({
                workspace_id: `ws_${idx}_${root.split("/").filter(Boolean).pop() || "root"}`,
                name: root.split("/").filter(Boolean).pop() || root,
                local_path: root,
                repo_remote: "",
                repo_canonical: "",
                branch: ""
              }))
            }))
            return yield* jsonResponse({ environments }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_MINT_DESKTOP_TOKEN,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const origin = resolveRequestOrigin(req)
            const ttlSeconds = 60 * 60 * 24 * 14
            const nowMs = Date.now()
            const token =
              auth.sessionSecret.length > 0
                ? signSessionToken(
                    {
                      accountId: principal.accountId,
                      kind: principal.kind,
                      label: principal.label,
                      workosUserId: principal.workosUserId,
                      email: principal.email,
                      organizationId: principal.organizationId
                    },
                    auth.sessionSecret,
                    { nowMs, ttlSeconds }
                  )
                : ""
            const bridgeUrl = `${origin}/desktop-host-bridge.mjs`
            const installPrefix = `mkdir -p ~/.openagents/bin && curl -fsSL ${bridgeUrl} -o ~/.openagents/bin/desktop-host-bridge.mjs`
            const command =
              token.length > 0
                ? `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --token "${token}" --workspace "$PWD"`
                : `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --workspace "$PWD"`
            return yield* jsonResponse(
              {
                token,
                origin,
                expiresAtMs: nowMs + ttlSeconds * 1000,
                command
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PAIR_INIT,
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const body = yield* decodeJsonBody(PairInitRequestBody, req).pipe(
              Effect.catch(() => Effect.succeed({}))
            )
            const session = defaultDesktopPairingStore.initPairing(body, { origin })
            return yield* jsonResponse(session, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PAIR_APPROVE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(PairApproveRequestBody, req)
            const origin = resolveRequestOrigin(req)
            const ttlSeconds = 60 * 60 * 24 * 14
            const nowMs = Date.now()
            const token =
              auth.sessionSecret.length > 0
                ? signSessionToken(
                    {
                      accountId: principal.accountId,
                      kind: principal.kind,
                      label: principal.label,
                      workosUserId: principal.workosUserId,
                      email: principal.email,
                      organizationId: principal.organizationId
                    },
                    auth.sessionSecret,
                    { nowMs, ttlSeconds }
                  )
                : ""
            const bridgeUrl = `${origin}/desktop-host-bridge.mjs`
            const installPrefix = `mkdir -p ~/.openagents/bin && curl -fsSL ${bridgeUrl} -o ~/.openagents/bin/desktop-host-bridge.mjs`
            const command =
              token.length > 0
                ? `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --token "${token}" --workspace "$PWD"`
                : `${installPrefix} && node ~/.openagents/bin/desktop-host-bridge.mjs --origin ${origin} --workspace "$PWD"`
            const result = defaultDesktopPairingStore.approvePairing(
              body.code,
              {
                accountId: principal.accountId,
                token,
                origin,
                expiresAtMs: nowMs + ttlSeconds * 1000,
                command
              },
              nowMs
            )
            if (!result.ok) {
              return yield* jsonError(result.status, result.error)
            }
            return yield* jsonResponse(
              {
                ok: true,
                hostname: result.hostname,
                expiresAtMs: result.expiresAtMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PAIR_CLAIM,
        (req) =>
          Effect.gen(function*() {
            const body = yield* decodeJsonBody(PairClaimRequestBody, req)
            const result = defaultDesktopPairingStore.claimPairing(body.pollToken)
            if (result.status === "not_found") {
              return yield* jsonError(404, result.error)
            }
            if (result.status === "expired") {
              return yield* jsonError(410, result.error)
            }
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REGISTER_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(RegisterDesktopHostRequest, req)
            const host = yield* desktopHub.registerHost(principal.accountId, payload)
            return yield* jsonResponse({ host }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ISSUE_GRANT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(IssueDesktopGrantRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as IssueDesktopGrantRequest)
            )
            const grant = yield* desktopHub.issueGrant(principal.accountId, hostId, payload)
            return yield* jsonResponse({ grant }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REVOKE_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(RevokeDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as RevokeDesktopHostRequest)
            )
            const result = yield* desktopHub.revokeHost(principal.accountId, hostId, payload)
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HEARTBEAT_HOST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(HeartbeatDesktopHostRequest, req).pipe(
              Effect.orElseSucceed(() => ({}) as HeartbeatDesktopHostRequest)
            )
            const result = yield* desktopHub.heartbeatHost(principal.accountId, hostId, payload)
            return yield* jsonResponse(
              {
                ok: true,
                epoch: result.epoch,
                ...(result.control !== undefined ? { control: result.control } : {})
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_POLL_EXEC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const url = new URL(req.url, "http://localhost")
            const waitRaw = Number(url.searchParams.get("waitMs") ?? "15000")
            const waitMs = Number.isFinite(waitRaw) ? waitRaw : 15000
            const drainingRaw = (url.searchParams.get("draining") ?? "").trim().toLowerCase()
            const draining = drainingRaw === "1" || drainingRaw === "true"
            const result = yield* desktopHub.pollPendingExec(principal.accountId, hostId, {
              waitMs,
              draining
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SUBMIT_EXEC_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecResultRequest, req)
            const result = yield* desktopHub.submitExecResult(
              principal.accountId,
              hostId,
              requestId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_EXEC_START,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(StartDesktopExecOpRequest, req)
            const result = yield* desktopHub.startExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_EXEC_POLL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(PollDesktopExecOpRequest, req)
            const result = yield* desktopHub.pollExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_EXEC_KILL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(KillDesktopExecOpRequest, req)
            const result = yield* desktopHub.killExecOp(principal.accountId, hostId, payload)
            const status = "queued" in result && result.queued ? 202 : 200
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SUBMIT_EXEC_OP_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const requestId = yield* readDesktopRequestId
            const payload = yield* decodeJsonBody(SubmitDesktopExecOpResultRequest, req)
            const result = yield* desktopHub.submitExecOpResult(
              principal.accountId,
              hostId,
              requestId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_DISPATCH_CONTROL,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const payload = yield* decodeJsonBody(DesktopHostControlRequest, req)
            const actor = principal.email || principal.label || principal.accountId
            const result = yield* desktopHub.dispatchControlCommand(
              principal.accountId,
              hostId,
              actor,
              payload
            )
            const status = result.result !== undefined ? 200 : 202
            return yield* jsonResponse(result, status, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_SUBMIT_CONTROL_RESULT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const commandId = yield* readDesktopCommandId
            const payload = yield* decodeJsonBody(SubmitDesktopHostControlResultRequest, req)
            const result = yield* desktopHub.submitControlResult(
              principal.accountId,
              hostId,
              commandId,
              payload
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LIST_CONTROL_AUDIT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const url = new URL(req.url, "http://localhost")
            const limitRaw = url.searchParams.get("limit")
            const limitNum = limitRaw !== null ? Number(limitRaw) : undefined
            const result = yield* desktopHub.listControlAudit(principal.accountId, hostId, {
              ...(limitNum !== undefined && Number.isFinite(limitNum) ? { limit: limitNum } : {})
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_LIST_HOSTS,
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            let accountId = ""
            if (verifySandboxBridgeToken(req)) {
              accountId = (url.searchParams.get("accountId") ?? "").trim()
              if (accountId.length === 0) {
                return yield* jsonError(400, "accountId query parameter is required")
              }
            } else {
              const principal = yield* authenticate(req)
              accountId = principal.accountId
            }
            const data = yield* desktopHub.listHosts(accountId)
            return yield* jsonResponse(data, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_EXEC,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(ExecDesktopCommandRequest, req)
            let accountId = ""
            if (verifySandboxBridgeToken(req)) {
              accountId = (payload.accountId ?? "").trim()
              if (accountId.length === 0) {
                return yield* jsonError(
                  400,
                  "accountId is required for bridge-authenticated desktop exec"
                )
              }
            } else {
              const principal = yield* authenticate(req)
              accountId = principal.accountId
            }
            const outboxAlreadyRecorded = req.headers["x-oa-outbox-recorded"] === "1"
            const headerIdemKey =
              typeof req.headers["idempotency-key"] === "string" &&
              req.headers["idempotency-key"].trim().length > 0
                ? req.headers["idempotency-key"].trim()
                : undefined
            const explicitIdemKey = headerIdemKey ?? payload.idempotencyKey?.trim() ?? undefined
            const verifiedRetry =
              payload.verifiedRetry === true || req.headers["x-oa-verified-retry"] === "true"
            const confirmationToken =
              payload.confirmationToken?.trim() ||
              (typeof req.headers["x-oa-confirmation-token"] === "string"
                ? req.headers["x-oa-confirmation-token"].trim()
                : undefined) ||
              undefined
            const turnId = payload.turnId?.trim() || ""
            const conversationId = payload.conversationId?.trim() || ""

            const result =
              !outboxAlreadyRecorded &&
              turnId.length > 0 &&
              conversationId.length > 0 &&
              payload.readOnly !== true
                ? yield* executeWithSideEffectOutbox(store, {
                    ctx: {
                      accountId,
                      conversationId,
                      turnId,
                      ...(payload.toolCallId !== undefined
                        ? { toolCallId: payload.toolCallId }
                        : {}),
                      ...(explicitIdemKey !== undefined ? { idempotencyKey: explicitIdemKey } : {}),
                      verifiedRetry,
                      ...(confirmationToken !== undefined ? { confirmationToken } : {}),
                      sourceDevice: "control_plane"
                    },
                    target: "desktop_exec",
                    toolName: "desktop_exec",
                    args: {
                      command: payload.command,
                      ...(payload.hostId !== undefined ? { hostId: payload.hostId } : {}),
                      ...(payload.cwd !== undefined ? { cwd: payload.cwd } : {})
                    },
                    summary: payload.command.slice(0, 160),
                    execute: (idempotencyKey) =>
                      desktopHub.execCommand(accountId, { ...payload, idempotencyKey }),
                    extractReceipt: (r) => ({
                      status:
                        r.status === "completed" && (r.exitCode === 0 || r.exitCode === null)
                          ? "committed"
                          : "failed",
                      externalId: r.requestId,
                      httpStatus: 200,
                      ...(r.error ? { error: r.error } : {})
                    })
                  })
                : yield* desktopHub.execCommand(accountId, {
                    ...payload,
                    ...(explicitIdemKey !== undefined ? { idempotencyKey: explicitIdemKey } : {})
                  })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOSTED_ONBOARDING_COALESCE,
        (req) =>
          Effect.gen(function*() {
            const urlObj = new URL(req.url, "http://localhost")
            const rawTheme = urlObj.searchParams.get("theme")
            const activeTheme =
              rawTheme === "darklit" || rawTheme === "arcade" ? rawTheme : "psionic"
            const rawPath = urlObj.searchParams.get("path")
            const selectedPath = rawPath === "machine" ? "machine" : "cloud"
            const principalOpt = yield* authenticate(req).pipe(Effect.option)
            let pairedHostName: string | null = null
            let savedUsdLabel: string | null = null
            let cloudMirrorEnabled = false
            if (Option.isSome(principalOpt)) {
              const acctId = principalOpt.value.accountId
              const hostsData = yield* desktopHub.listHosts(acctId).pipe(
                Effect.orElseSucceed(() => ({ hosts: [], audit: [] }))
              )
              const onlineHost = hostsData.hosts.find((h) => h.online) ?? hostsData.hosts[0]
              if (onlineHost) {
                pairedHostName = onlineHost.label || onlineHost.hostname || onlineHost.id
              }
              const savings = yield* offloadRouter.getOffloadSavingsSummary(acctId)
              if (savings.totalEstimatedSavedUsdMicros > 0) {
                savedUsdLabel = formatOffloadSavedUsd(savings.totalEstimatedSavedUsdMicros)
              }
              const mirrored = yield* cloudMirror
                .getMirroredSession({
                  ownerAccountId: acctId,
                  originHostId: MIRROR_PREFS_HOST_ID,
                  originSessionId: MIRROR_PREFS_SESSION_ID
                })
                .pipe(Effect.orElseSucceed(() => null))
              cloudMirrorEnabled = mirrored !== null
            }

            const coalesceApp = CoalesceApp.define({
              name: "openagents-hosted-onboarding",
              config: { assetVersion: "v1" },
              routes: (router) => {
                router.get("/api/desktop/onboarding", (ctx) =>
                  HostedOnboardingCoalescePage.render(ctx, {
                    ...DEFAULT_HOSTED_ONBOARDING_PROPS,
                    activeTheme,
                    selectedPath,
                    pairedHostName,
                    savedUsdLabel,
                    cloudMirrorEnabled
                  })
                )
              }
            })
            const webHeaders = new Headers()
            for (const [k, v] of Object.entries(req.headers)) {
              if (typeof v === "string") webHeaders.set(k, v)
            }
            const fullUrl = req.url.startsWith("http") ? req.url : `http://localhost${req.url}`
            const webRes = yield* Effect.promise(() =>
              coalesceApp.handle(new Request(fullUrl, { method: "GET", headers: webHeaders }))
            )
            const rawTextBody = yield* Effect.promise(() => webRes.text())
            const contentType = webRes.headers.get("content-type") ?? ""
            const textBody = contentType.includes("text/html")
              ? yield* Effect.promise(() => injectHostedOnboardingSsrHead(rawTextBody))
              : rawTextBody
            const outHeaders: Record<string, string> = {}
            webRes.headers.forEach((val, key) => {
              outHeaders[key] = val
            })
            return HttpServerResponse.text(textBody, {
              status: webRes.status,
              headers: outHeaders
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_SETUP_STATUS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: { method: "GET", path: "/api/setup/status" }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_CATALOG,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: { method: "GET", path: "/api/local-models/catalog" }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_STATUS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: { method: "GET", path: "/api/local-models/status" }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_JOBS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: { method: "GET", path: "/api/local-models/jobs" }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_QUICKSTART,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const body = yield* decodeJsonBody(RemoteQuickstartBodySchema, req).pipe(
              Effect.orElseSucceed(() => ({}) as typeof RemoteQuickstartBodySchema.Type)
            )
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: {
                method: "POST",
                path: "/api/local-models/quickstart",
                body: {
                  ...(body.packId !== undefined ? { packId: body.packId } : {}),
                  ...(body.preferHighQuality !== undefined
                    ? { preferHighQuality: body.preferHighQuality }
                    : {})
                }
              }
            })
            if (out.response.status >= 200 && out.response.status < 300) {
              yield* offloadRouter.recordDesktopLocalModels(
                principal.accountId,
                out.hostId,
                [
                  {
                    runtimeKind: "inkling",
                    baseUrl: "http://127.0.0.1:8093",
                    models: [body.packId ?? "pq4a-1224-zeratul-3tier"],
                    gpuLabel: "Paired Host GPU",
                    available: true,
                    desktopHostId: out.hostId,
                    latencyMs: 12,
                    checkedAtMs: Date.now()
                  }
                ],
                { hostOnline: true }
              )
            }
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_PAUSE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const jobId = yield* readLocalModelJobId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: {
                method: "POST",
                path: `/api/local-models/jobs/${jobId}/pause`,
                body: {}
              }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_RESUME,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const jobId = yield* readLocalModelJobId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: {
                method: "POST",
                path: `/api/local-models/jobs/${jobId}/resume`,
                body: {}
              }
            })
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_HOST_LOCAL_MODELS_EJECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const hostId = yield* readDesktopHostId
            const out = yield* desktopHub.proxyLocalModelsDaemon(principal.accountId, {
              hostId,
              request: {
                method: "POST",
                path: "/api/local-models/eject",
                body: {}
              }
            })
            if (out.response.status >= 200 && out.response.status < 300) {
              yield* offloadRouter.setDesktopHostAvailability(
                principal.accountId,
                out.hostId,
                false
              )
            }
            return yield* jsonResponse(out.response.body, out.response.status, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_OFFLOAD_SAVINGS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const summary = yield* offloadRouter.getOffloadSavingsSummary(principal.accountId)
            return yield* jsonResponse(
              {
                summary,
                savedUsdLabel: formatOffloadSavedUsd(summary.totalEstimatedSavedUsdMicros)
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_RECORD_OFFLOAD_SAVINGS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(RecordOffloadTurnBodySchema, req)
            const decision = yield* offloadRouter.recordPairedHostTurnOffload(
              principal.accountId,
              {
                desktopHostId: body.desktopHostId,
                modelLabel: body.modelLabel ?? "psionic/pq4a-1224",
                estimatedTokens: body.estimatedTokens
              }
            )
            const summary = yield* offloadRouter.getOffloadSavingsSummary(principal.accountId)
            return yield* jsonResponse(
              {
                decision,
                summary,
                savedUsdLabel: formatOffloadSavedUsd(summary.totalEstimatedSavedUsdMicros)
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_MIRRORED_PREFERENCES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const stored = yield* cloudMirror.getMirroredSession({
              ownerAccountId: principal.accountId,
              originHostId: MIRROR_PREFS_HOST_ID,
              originSessionId: MIRROR_PREFS_SESSION_ID
            })
            if (!stored) {
              return yield* jsonResponse(
                {
                  synced: false,
                  syncMode: "local_only",
                  pinnedProvider: null,
                  pinnedModel: null,
                  firstRunSkipped: false,
                  hybridOffload: false
                },
                200,
                { "cache-control": "no-store" }
              )
            }
            let decoded: Record<string, unknown> = {}
            try {
              decoded = JSON.parse(stored.oa3eSummaryWire) as Record<string, unknown>
            } catch {
              decoded = {}
            }
            return yield* jsonResponse(
              {
                synced: true,
                syncMode: "cloud_sync",
                pinnedProvider:
                  typeof decoded["pinnedProvider"] === "string" ? decoded["pinnedProvider"] : null,
                pinnedModel:
                  typeof decoded["pinnedModel"] === "string" ? decoded["pinnedModel"] : null,
                firstRunSkipped: decoded["firstRunSkipped"] === true,
                hybridOffload: decoded["hybridOffload"] === true,
                updatedAtMs: stored.updatedAtMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PUT_MIRRORED_PREFERENCES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const body = yield* decodeJsonBody(MirroredPreferencesBodySchema, req)
            if (
              (body.apiKey !== undefined && body.apiKey.trim().length > 0) ||
              (body.byokApiKey !== undefined && body.byokApiKey.trim().length > 0)
            ) {
              return yield* jsonError(
                422,
                "BYOK API keys must stay client-encrypted in BrowserSessionVault and are never stored in CloudMirrorStore."
              )
            }
            if (body.syncMode === "local_only") {
              yield* cloudMirror.deleteMirroredSession({
                ownerAccountId: principal.accountId,
                originHostId: MIRROR_PREFS_HOST_ID,
                originSessionId: MIRROR_PREFS_SESSION_ID
              })
              return yield* jsonResponse(
                { ok: true, synced: false, syncMode: "local_only" },
                200,
                { "cache-control": "no-store" }
              )
            }
            const payloadJson = JSON.stringify({
              pinnedProvider: body.pinnedProvider,
              pinnedModel: body.pinnedModel,
              firstRunSkipped: body.firstRunSkipped,
              hybridOffload: body.hybridOffload === true
            })
            const nowMs = Date.now()
            yield* cloudMirror.upsertMirroredSession({
              ownerAccountId: principal.accountId,
              originHostId: MIRROR_PREFS_HOST_ID,
              originSessionId: MIRROR_PREFS_SESSION_ID,
              hostName: "Preferences Mirror",
              platform: "web",
              harness: "psionic-code",
              keyEpoch: 1,
              latestSeq: 1,
              updatedAtMs: nowMs,
              oa3eSummaryWire: payloadJson,
              oa3eTranscriptWire: "{}"
            })
            return yield* jsonResponse(
              {
                ok: true,
                synced: true,
                syncMode: "cloud_sync",
                pinnedProvider: body.pinnedProvider,
                pinnedModel: body.pinnedModel,
                firstRunSkipped: body.firstRunSkipped,
                hybridOffload: body.hybridOffload === true,
                updatedAtMs: nowMs
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
