// Firm reason: 1 (Modular DesktopHostHub preview + consult_read RPC dispatchers extracted to keep DesktopHostHub.ts under monolith ceiling, #14386).
import { Effect } from "effect"
import {
  DESKTOP_CONSULT_READ_CAPABILITY,
  encodeDesktopConsultReadCommand,
  resolveDesktopHostSelector,
  type DesktopAuditEntry,
  type DesktopConsultReadRequest,
  type DesktopConsultReadResponse,
  type DesktopExecResult,
  type DesktopHostPresence,
  type DesktopRefusalCode,
  type ExecDesktopCommandRequest
} from "@openagentsinc/shared/desktop-host.ts"
import {
  DESKTOP_PREVIEW_CAPABILITY,
  encodeDesktopPreviewCommand,
  isPreviewErrorCode,
  PreviewError,
  type DesktopPreviewRequest,
  type DesktopPreviewResponse
} from "@openagentsinc/shared/preview.ts"

export interface HostErrorLike {
  readonly code: DesktopRefusalCode
  readonly status: number
  readonly message: string
}

const mapHostErrorToPreviewError = (err: HostErrorLike): PreviewError => {
  switch (err.code) {
    case "offline":
    case "not_found":
    case "draining":
      return new PreviewError(err.message, 503, "desktop_host_offline")
    case "timeout":
      return new PreviewError(err.message, 504, "desktop_host_timeout")
    case "forbidden":
    case "revoked":
    case "expired":
    case "stale_epoch":
    case "missing_right":
      return new PreviewError(err.message, 403, "forbidden")
    default:
      return new PreviewError(err.message, err.status || 502, "upstream_error")
  }
}

export const makeDesktopPreviewAndConsultMethods = <THostErr extends HostErrorLike>(deps: {
  readonly listHosts: (
    accountId: string
  ) => Effect.Effect<
    {
      readonly hosts: ReadonlyArray<DesktopHostPresence>
      readonly audit: ReadonlyArray<DesktopAuditEntry>
    },
    THostErr
  >
  readonly execCommand: (
    accountId: string,
    req: ExecDesktopCommandRequest
  ) => Effect.Effect<DesktopExecResult, THostErr>
  readonly makeHostError: (code: DesktopRefusalCode, message: string, status: number) => THostErr
}) => ({
  invokePreview: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly request: DesktopPreviewRequest
      readonly timeoutMs?: number | undefined
    }
  ): Effect.Effect<DesktopPreviewResponse, PreviewError> =>
    Effect.gen(function*() {
      const listed = yield* deps.listHosts(accountId).pipe(
        Effect.mapError(mapHostErrorToPreviewError)
      )
      const resolved = resolveDesktopHostSelector(listed.hosts, opts.hostId)
      if (!resolved.ok) {
        const msg =
          resolved.reason === "ambiguous"
            ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'.`
            : "No connected desktop host found for preview tunnel."
        return yield* Effect.fail(
          new PreviewError(
            msg,
            resolved.reason === "ambiguous" ? 400 : 503,
            "desktop_host_offline"
          )
        )
      }
      const host = resolved.host
      if (!host.online) {
        return yield* Effect.fail(
          new PreviewError(
            `Desktop host '${host.label || host.hostname || host.id.slice(0, 12)}' is offline.`,
            503,
            "desktop_host_offline"
          )
        )
      }
      if (!host.capabilities.includes(DESKTOP_PREVIEW_CAPABILITY)) {
        return yield* Effect.fail(
          new PreviewError(
            "Connected desktop host bridge must be updated to support live local previews.",
            503,
            "desktop_host_upgrade_required"
          )
        )
      }
      const command = encodeDesktopPreviewCommand(opts.request)
      const execResult = yield* deps
        .execCommand(accountId, {
          hostId: host.id,
          command,
          timeoutMs: opts.timeoutMs ?? 12_000
        })
        .pipe(Effect.mapError(mapHostErrorToPreviewError))

      let parsed: unknown
      try {
        parsed = JSON.parse(execResult.stdout.trim())
      } catch {
        return yield* Effect.fail(
          new PreviewError("Desktop host returned malformed preview payload.", 502, "upstream_error")
        )
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return yield* Effect.fail(
          new PreviewError("Desktop host returned unexpected preview payload.", 502, "upstream_error")
        )
      }
      const res = parsed as DesktopPreviewResponse
      if (!res.ok) {
        const code = isPreviewErrorCode(res.code) ? res.code : "upstream_error"
        return yield* Effect.fail(
          new PreviewError(res.error || "Desktop preview failed.", res.status || 502, code)
        )
      }
      return res
    }),

  invokeConsultRead: (
    accountId: string,
    opts: {
      readonly hostId?: string | undefined
      readonly request: DesktopConsultReadRequest
      readonly timeoutMs?: number | undefined
    }
  ): Effect.Effect<
    { readonly hostId: string; readonly response: DesktopConsultReadResponse },
    THostErr
  > =>
    Effect.gen(function*() {
      const listed = yield* deps.listHosts(accountId)
      const candidates = listed.hosts.filter(
        (h) =>
          h.online &&
          (h.capabilities.includes(DESKTOP_CONSULT_READ_CAPABILITY) ||
            h.capabilities.includes("chats_read")) &&
          h.activeGrants.some((g) => g.rights.includes("consult_read"))
      )
      const resolved = resolveDesktopHostSelector(
        opts.hostId ? listed.hosts : candidates.length > 0 ? candidates : listed.hosts,
        opts.hostId
      )
      if (!resolved.ok) {
        return yield* Effect.fail(
          deps.makeHostError(
            "offline",
            resolved.reason === "ambiguous"
              ? `Ambiguous desktop host selector '${opts.hostId ?? ""}'.`
              : "No connected desktop host with consult_read found.",
            resolved.reason === "ambiguous" ? 400 : 503
          )
        )
      }
      const host = resolved.host
      if (!host.online) {
        return yield* Effect.fail(
          deps.makeHostError("offline", `Desktop host '${host.id}' is offline.`, 503)
        )
      }
      const execResult = yield* deps.execCommand(accountId, {
        hostId: host.id,
        command: encodeDesktopConsultReadCommand(opts.request),
        timeoutMs: opts.timeoutMs ?? 10_000
      })
      let parsed: unknown
      try {
        parsed = JSON.parse(execResult.stdout.trim())
      } catch {
        return yield* Effect.fail(
          deps.makeHostError("malformed", "Desktop host returned malformed consult_read JSON.", 502)
        )
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return yield* Effect.fail(
          deps.makeHostError(
            "malformed",
            "Desktop host returned unexpected consult_read payload.",
            502
          )
        )
      }
      return { hostId: host.id, response: parsed as DesktopConsultReadResponse }
    })
})
