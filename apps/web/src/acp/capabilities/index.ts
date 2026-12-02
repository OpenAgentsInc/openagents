/**
 * ACP Client Capabilities Barrel & Unified Attacher (`attachAcpClientCapabilities`).
 *
 * Wires:
 *   1. Elicitation (`elicitation/create` Form & URL modes + `elicitation/complete`)
 *   2. Auth Lifecycle & Terminal Authentication (`auth/status`, `auth/status_update`,
 *      `authenticate`/`auth/login`, `logout`/`auth/logout`, `type: "terminal"` PTY auth + reconnect)
 *   3. MCP-over-ACP (`mcp/message` stateless MCP 2026-07-28 + in-process Progressive Gateway bridge)
 *   4. Policy-Gated Workspace FS (`fs/read_text_file`, `fs/write_text_file`)
 *   5. Policy-Gated Terminal Bridge (`terminal/create`, `output`, `wait_for_exit`, `kill`, `release`)
 */
import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"

import type { AcpClient } from "../client.ts"
import type {
  AcpClientCapabilities,
  AcpClientPromptSuggestionsCapabilities,
  AcpMeta
} from "../compat.ts"
import type { AcpRpcRequestHandler } from "../rpc.ts"
import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import {
  attachAcpElicitationHandler,
  type AcpElicitationAttachment,
  type AcpElicitationHandlerOptions
} from "./elicitation.ts"
import {
  attachAcpMcpOverAcp,
  type AcpMcpOverAcpAttachment,
  type AcpMcpOverAcpOptions
} from "./mcpOverAcp.ts"
import {
  authenticateWithAgent,
  authStatusUpdates,
  buildTerminalAuthClientCapability,
  extractTerminalAuthMethods,
  getAuthState,
  logoutFromAgent,
  subscribeAuthStatusUpdates
} from "./terminalAuth.ts"
import {
  attachAcpTerminalBridge,
  type AcpTerminalBridgeAttachment,
  type AcpTerminalBridgeOptions
} from "./terminalBridge.ts"
import {
  attachAcpWorkspaceFs,
  type AcpWorkspaceFsAttachment,
  type AcpWorkspaceFsOptions
} from "./workspaceFs.ts"

export * from "./elicitation.ts"
export * from "./terminalAuth.ts"
export * from "./mcpOverAcp.ts"
export * from "./workspaceFs.ts"
export * from "./terminalBridge.ts"

export interface AcpSupervisionEvent {
  readonly kind: "approval" | "elicitation"
  readonly sessionId?: string | undefined
  readonly mode?: "form" | "url" | undefined
  readonly elicitationId?: string | undefined
  readonly toolTitle?: string | undefined
  readonly command?: string | undefined
  readonly message?: string | undefined
  readonly host?: string | undefined
  readonly containsSensitiveFields?: boolean | undefined
  readonly discriminator?: string | undefined
}

export interface AttachAcpClientCapabilitiesOptions {
  /**
   * Optional `session/request_permission` handler.
   */
  readonly requestPermission?: AcpRpcRequestHandler | undefined
  /**
   * Optional unified supervision observer notified on blocking permission requests
   * (`session/request_permission`) and ACP `elicitation/create` (`form` / `url`)
   * so Mobile Push + iOS Live Activities stay synchronized across every ACP runtime.
   */
  readonly onSupervisionEvent?:
    | ((event: AcpSupervisionEvent) => Effect.Effect<void> | void)
    | undefined
  /**
   * Enable and configure ACP Elicitation (`elicitation/create` + `elicitation/complete`).
   */
  readonly elicitation?: AcpElicitationHandlerOptions | undefined
  /**
   * Advertise `auth: { terminal: true }` when an interactive PTY runner is available.
   */
  readonly terminalAuthAvailable?: boolean | undefined
  /**
   * Enable and configure MCP-over-ACP (`mcp/message`) server hosting on this client.
   */
  readonly mcpOverAcp?: AcpMcpOverAcpOptions | undefined
  /**
   * Enable and configure policy-gated workspace filesystem (`fs/read_text_file`, `fs/write_text_file`).
   */
  readonly workspaceFs?: AcpWorkspaceFsOptions | undefined
  /**
   * Enable and configure policy-gated client terminals (`terminal/*`).
   */
  readonly terminalBridge?: AcpTerminalBridgeOptions | undefined
  /**
   * Optional additional `session` client capabilities (e.g., `notices`, `list`, `compaction`, `promptSuggestions`).
   */
  readonly sessionCapabilities?: AcpClientCapabilities["session"] | undefined
  /**
   * Convenience flag to advertise `session.promptSuggestions` (`{}` or content-type opt-ins) per ACP Prompt Suggestions RFD.
   */
  readonly promptSuggestions?: boolean | AcpClientPromptSuggestionsCapabilities | undefined
  /**
   * Optional `_meta` included on `clientCapabilities`.
   */
  readonly _meta?: AcpMeta | undefined
}

export interface AcpAttachedCapabilities {
  /**
   * Exact `clientCapabilities` object to pass to `client.initialize({ clientCapabilities })`.
   */
  readonly clientCapabilities: AcpClientCapabilities
  readonly elicitation?: AcpElicitationAttachment | undefined
  readonly mcpOverAcp?: AcpMcpOverAcpAttachment | undefined
  readonly workspaceFs?: AcpWorkspaceFsAttachment | undefined
  readonly terminalBridge?: AcpTerminalBridgeAttachment | undefined
  readonly auth: {
    readonly terminalAdvertised: boolean
    readonly getAuthState: typeof getAuthState
    readonly authStatusUpdates: typeof authStatusUpdates
    readonly subscribeAuthStatusUpdates: typeof subscribeAuthStatusUpdates
    readonly authenticateWithAgent: typeof authenticateWithAgent
    readonly logoutFromAgent: typeof logoutFromAgent
    readonly extractTerminalAuthMethods: typeof extractTerminalAuthMethods
  }
  readonly dispose: Effect.Effect<void>
}

const emitSupervisionEvent = (
  observer: AttachAcpClientCapabilitiesOptions["onSupervisionEvent"],
  event: AcpSupervisionEvent
): Effect.Effect<void> => {
  if (!observer) return Effect.void
  return Effect.suspend(() => {
    const out = observer(event)
    return Effect.isEffect(out) ? out : Effect.void
  }).pipe(Effect.ignore)
}

const extractPermissionSupervisionEvent = (
  params: unknown,
  requestId: unknown
): AcpSupervisionEvent => {
  const rec =
    params !== null && typeof params === "object"
      ? (params as Record<string, unknown>)
      : {}
  const sessionId = typeof rec["sessionId"] === "string" ? rec["sessionId"] : undefined
  const toolCall =
    rec["toolCall"] !== null && typeof rec["toolCall"] === "object"
      ? (rec["toolCall"] as Record<string, unknown>)
      : {}
  const toolTitle =
    typeof toolCall["title"] === "string"
      ? toolCall["title"]
      : typeof rec["title"] === "string"
        ? rec["title"]
        : "Permission required"
  const rawInput =
    toolCall["rawInput"] !== null && typeof toolCall["rawInput"] === "object"
      ? (toolCall["rawInput"] as Record<string, unknown>)
      : {}
  const command =
    typeof rawInput["command"] === "string"
      ? rawInput["command"]
      : typeof rec["command"] === "string"
        ? rec["command"]
        : undefined
  const toolCallId = typeof toolCall["toolCallId"] === "string" ? toolCall["toolCallId"] : undefined
  return {
    kind: "approval",
    ...(sessionId !== undefined ? { sessionId } : {}),
    toolTitle,
    ...(command !== undefined ? { command } : {}),
    discriminator: `acp-perm:${toolCallId ?? String(requestId ?? "0")}`
  }
}

/**
 * Attaches all configured ACP client capability handlers onto an `AcpClient` within the
 * enclosing `Scope` and computes the exact `initialize` `clientCapabilities` advertisement.
 */
export const attachAcpClientCapabilities = (
  client: AcpClient,
  options: AttachAcpClientCapabilitiesOptions = {}
): Effect.Effect<AcpAttachedCapabilities, never, Scope.Scope> =>
  Effect.gen(function* () {
    const disposers: Array<Effect.Effect<void>> = []

    if (options.requestPermission) {
      const innerRequestPermission = options.requestPermission
      const wrappedRequestPermission: AcpRpcRequestHandler = (params, ctx) =>
        emitSupervisionEvent(
          options.onSupervisionEvent,
          extractPermissionSupervisionEvent(params, ctx.requestId)
        ).pipe(Effect.andThen(innerRequestPermission(params, ctx)))
      const unregPerm = yield* client.registerRequestHandler(
        CLIENT_METHODS.session_request_permission,
        wrappedRequestPermission
      )
      disposers.push(Effect.sync(() => unregPerm()))
    }

    const elicitationOptions: AcpElicitationHandlerOptions | undefined = options.elicitation
      ? {
          ...options.elicitation,
          onElicitation: (descriptor) =>
            emitSupervisionEvent(options.onSupervisionEvent, {
              kind: "elicitation",
              mode: descriptor.mode,
              ...(descriptor.scope.kind === "session"
                ? { sessionId: descriptor.scope.sessionId }
                : {}),
              ...(descriptor.mode === "url"
                ? {
                    elicitationId: descriptor.elicitationId,
                    host: descriptor.host,
                    message: descriptor.message
                  }
                : {
                    elicitationId: descriptor.requestKey,
                    containsSensitiveFields: descriptor.containsSensitiveFields,
                    message: descriptor.containsSensitiveFields
                      ? "Secure input required"
                      : descriptor.message
                  }),
              discriminator: `acp-elicit:${descriptor.mode}:${descriptor.requestKey}`
            }).pipe(Effect.andThen(options.elicitation!.onElicitation(descriptor)))
        }
      : undefined

    const elicitation = elicitationOptions
      ? yield* attachAcpElicitationHandler(client, elicitationOptions)
      : undefined
    if (elicitation) disposers.push(elicitation.dispose)

    const mcpOverAcp = options.mcpOverAcp
      ? yield* attachAcpMcpOverAcp(client, options.mcpOverAcp)
      : undefined
    if (mcpOverAcp) disposers.push(mcpOverAcp.dispose)

    const workspaceFs = options.workspaceFs
      ? yield* attachAcpWorkspaceFs(client, options.workspaceFs)
      : undefined
    if (workspaceFs) disposers.push(workspaceFs.dispose)

    const terminalBridge = options.terminalBridge
      ? yield* attachAcpTerminalBridge(client, options.terminalBridge)
      : undefined
    if (terminalBridge) disposers.push(terminalBridge.dispose)

    const authCap = buildTerminalAuthClientCapability(options.terminalAuthAvailable === true)

    const mergedSessionCapabilities: AcpClientCapabilities["session"] =
      options.promptSuggestions !== undefined
        ? {
            ...(options.sessionCapabilities ?? {}),
            promptSuggestions: options.promptSuggestions
          }
        : options.sessionCapabilities

    const clientCapabilities: AcpClientCapabilities = {
      ...(workspaceFs ? { fs: workspaceFs.capability } : {}),
      ...(terminalBridge && terminalBridge.capability ? { terminal: true } : {}),
      ...(authCap !== undefined ? { auth: authCap } : {}),
      ...(elicitation?.capability !== undefined ? { elicitation: elicitation.capability } : {}),
      ...(mergedSessionCapabilities !== undefined ? { session: mergedSessionCapabilities } : {}),
      ...(options._meta !== undefined ? { _meta: options._meta } : {})
    }

    const dispose: Effect.Effect<void> = Effect.forEach(disposers, (d) => d.pipe(Effect.ignore), {
      discard: true
    })

    return {
      clientCapabilities,
      ...(elicitation !== undefined ? { elicitation } : {}),
      ...(mcpOverAcp !== undefined ? { mcpOverAcp } : {}),
      ...(workspaceFs !== undefined ? { workspaceFs } : {}),
      ...(terminalBridge !== undefined ? { terminalBridge } : {}),
      auth: {
        terminalAdvertised: authCap !== undefined,
        getAuthState,
        authStatusUpdates,
        subscribeAuthStatusUpdates,
        authenticateWithAgent,
        logoutFromAgent,
        extractTerminalAuthMethods
      },
      dispose
    }
  })
