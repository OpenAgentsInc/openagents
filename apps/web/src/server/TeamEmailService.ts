/**
 * Transactional email delivery for Team invitations and direct team additions.
 *
 * Firm reason: 1 (Effect v4 control-plane service inside @openagentsinc/web)
 *
 * Uses Resend's HTTPS REST API (`POST https://api.resend.com/emails`) when
 * `RESEND_API_KEY` or `OA_RESEND_API_KEY` is configured, falling back to an
 * explicit `{ delivered: false, mode: "dry_run" }` receipt in local/self-hosted
 * environments without email credentials so callers never lie about delivery.
 */
import { Context, Effect, Layer } from "effect"
import { renderDarklitEmail } from "@openagentsinc/shared/outbound-layout.ts"
import type { TeamRole } from "@openagentsinc/shared/teams-projects.ts"

export interface TeamEmailInput {
  readonly kind: "invited" | "added"
  readonly recipientEmail: string
  readonly recipientName?: string | null | undefined
  readonly teamId: string
  readonly teamName: string
  readonly role: TeamRole
  readonly inviterLabel: string
  readonly inviterEmail?: string | null | undefined
  readonly inviteId?: string | null | undefined
  readonly expiresAtMs?: number | null | undefined
  readonly origin: string
}

export interface TeamEmailResult {
  readonly delivered: boolean
  readonly mode: "live" | "dry_run"
  readonly messageId: string | null
  readonly actionUrl: string
  readonly error: string | null
}

export interface RecordedTeamEmail {
  readonly input: TeamEmailInput
  readonly actionUrl: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

export interface TeamEmailServiceApi {
  readonly enabled: boolean
  readonly sendMembershipEmail: (input: TeamEmailInput) => Effect.Effect<TeamEmailResult>
}

const DEFAULT_FROM_EMAIL = "OpenAgents <no-reply@openagents.com>"
const DEFAULT_RESEND_URL = "https://api.resend.com/emails"
const DEFAULT_PUBLIC_ORIGIN = "https://openagents.com"
const EMAIL_TIMEOUT_MS = 8_000

const sanitizeSingleLine = (raw: string, maxLen = 160): string =>
  raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen)

export const resolveTeamEmailOrigin = (
  requestOrigin: string,
  configuredOrigin?: string | undefined
): string => {
  const candidate = (configuredOrigin ?? "").trim() || requestOrigin.trim()
  if (candidate.length > 0) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin
      }
    } catch {
      // fall through to default origin
    }
  }
  return DEFAULT_PUBLIC_ORIGIN
}

export const buildTeamEmailActionUrl = (
  input: Pick<TeamEmailInput, "kind" | "teamId" | "inviteId" | "origin">,
  configuredOrigin?: string | undefined
): string => {
  const baseOrigin = resolveTeamEmailOrigin(input.origin, configuredOrigin)
  if (input.kind === "invited") {
    const params = new URLSearchParams({ tab: "invitations" })
    const inviteId = (input.inviteId ?? "").trim()
    if (inviteId.length > 0) {
      params.set("invite", inviteId)
    }
    return `${baseOrigin}/teams?${params.toString()}`
  }
  const params = new URLSearchParams({ team: input.teamId })
  return `${baseOrigin}/teams?${params.toString()}`
}

export const renderTeamMembershipEmail = (
  input: TeamEmailInput,
  configuredOrigin?: string | undefined
): {
  readonly actionUrl: string
  readonly subject: string
  readonly text: string
  readonly html: string
} => {
  const actionUrl = buildTeamEmailActionUrl(input, configuredOrigin)
  const teamName = sanitizeSingleLine(input.teamName || "OpenAgents Team", 120) || "OpenAgents Team"
  const rawInviterLabel = sanitizeSingleLine(input.inviterLabel || "", 100)
  const rawInviterEmail = sanitizeSingleLine(input.inviterEmail ?? "", 120)
  const inviterDisplay = rawInviterLabel || rawInviterEmail || "A teammate"
  const recipientEmail = sanitizeSingleLine(input.recipientEmail.toLowerCase(), 200)
  const roleName = sanitizeSingleLine(input.role, 32) || "member"
  const roleLabel = `${/^[aeiou]/i.test(roleName) ? "an" : "a"} ${roleName}`

  const origin = resolveTeamEmailOrigin(input.origin, configuredOrigin)

  if (input.kind === "invited") {
    const subject = `${inviterDisplay} invited you to join ${teamName} on OpenAgents`
    const line = `${inviterDisplay} invited you to join ${teamName} as ${roleLabel}.`
    const footer = `Log in with ${recipientEmail} within 7 days.`
    const text = [line, "", `Accept invite: ${actionUrl}`, "", footer].join("\n")
    const html = renderDarklitEmail({
      origin,
      preview: subject,
      line,
      actions: [{ label: "Accept invite", href: actionUrl }],
      footer
    })
    return { actionUrl, subject, text, html }
  }

  const subject = `${inviterDisplay} added you to ${teamName} on OpenAgents`
  const line = `${inviterDisplay} added you to ${teamName} as ${roleLabel}.`
  const footer = `Log in with ${recipientEmail}.`
  const text = [line, "", `Open team: ${actionUrl}`, "", footer].join("\n")
  const html = renderDarklitEmail({
    origin,
    preview: subject,
    line,
    actions: [{ label: "Open team", href: actionUrl }],
    footer
  })
  return { actionUrl, subject, text, html }
}

export class TeamEmailService extends Context.Service<TeamEmailService, TeamEmailServiceApi>()(
  "openagents/TeamEmailService"
) {
  static readonly makeDisabled = (configuredOrigin?: string): TeamEmailServiceApi =>
    TeamEmailService.of({
      enabled: false,
      sendMembershipEmail: (input) =>
        Effect.succeed({
          delivered: false,
          mode: "dry_run",
          messageId: null,
          actionUrl: buildTeamEmailActionUrl(input, configuredOrigin),
          error: null
        })
    })

  static readonly makeRecorder = (opts?: {
    readonly failWith?: string | undefined
    readonly configuredOrigin?: string | undefined
  }): {
    readonly service: TeamEmailServiceApi
    readonly layer: Layer.Layer<TeamEmailService>
    readonly sent: Array<RecordedTeamEmail>
  } => {
    const sent: Array<RecordedTeamEmail> = []
    const service = TeamEmailService.of({
      enabled: true,
      sendMembershipEmail: (input) =>
        Effect.sync(() => {
          const rendered = renderTeamMembershipEmail(input, opts?.configuredOrigin)
          if (opts?.failWith) {
            return {
              delivered: false,
              mode: "live" as const,
              messageId: null,
              actionUrl: rendered.actionUrl,
              error: opts.failWith
            }
          }
          sent.push({
            input,
            actionUrl: rendered.actionUrl,
            subject: rendered.subject,
            text: rendered.text,
            html: rendered.html
          })
          return {
            delivered: true,
            mode: "live" as const,
            messageId: `msg_${sent.length}`,
            actionUrl: rendered.actionUrl,
            error: null
          }
        })
    })
    return {
      service,
      layer: Layer.succeed(TeamEmailService, service),
      sent
    }
  }

  static readonly makeFromEnv = (
    env: Record<string, string | undefined> = process.env,
    fetchImpl: typeof fetch = globalThis.fetch
  ): TeamEmailServiceApi => {
    const resendKey = (env["OA_RESEND_API_KEY"] ?? env["RESEND_API_KEY"] ?? "").trim()
    const fromEmail = sanitizeSingleLine(
      env["OA_TEAM_FROM_EMAIL"] ?? DEFAULT_FROM_EMAIL,
      200
    ) || DEFAULT_FROM_EMAIL
    const apiUrl = (env["OA_RESEND_API_URL"] ?? DEFAULT_RESEND_URL).trim() || DEFAULT_RESEND_URL
    const configuredOrigin = (env["OA_PUBLIC_ORIGIN"] ?? "").trim() || undefined

    if (resendKey.length === 0) {
      return TeamEmailService.makeDisabled(configuredOrigin)
    }

    return TeamEmailService.of({
      enabled: true,
      sendMembershipEmail: (input) =>
        Effect.gen(function*() {
          const rendered = renderTeamMembershipEmail(input, configuredOrigin)
          const recipient = sanitizeSingleLine(input.recipientEmail.toLowerCase(), 250)
          const result = yield* Effect.promise(async (): Promise<TeamEmailResult> => {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS)
            timer.unref?.()
            try {
              const res = await fetchImpl(apiUrl, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${resendKey}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({
                  from: fromEmail,
                  to: [recipient],
                  subject: rendered.subject,
                  text: rendered.text,
                  html: rendered.html
                }),
                signal: controller.signal
              })
              if (!res.ok) {
                let detail = `HTTP ${res.status}`
                try {
                  const errJson = (await res.json()) as Record<string, unknown>
                  const msg = errJson["message"] ?? errJson["error"]
                  if (typeof msg === "string" && msg.trim().length > 0) {
                    detail = sanitizeSingleLine(msg, 180)
                  }
                } catch {
                  // ignore non-json error body
                }
                return {
                  delivered: false,
                  mode: "live",
                  messageId: null,
                  actionUrl: rendered.actionUrl,
                  error: detail
                }
              }
              let messageId: string | null = null
              try {
                const body = (await res.json()) as Record<string, unknown>
                if (typeof body["id"] === "string" && body["id"].trim().length > 0) {
                  messageId = body["id"].trim()
                }
              } catch {
                // ignore missing id
              }
              return {
                delivered: true,
                mode: "live",
                messageId,
                actionUrl: rendered.actionUrl,
                error: null
              }
            } catch (err) {
              const detail = controller.signal.aborted
                ? "Email provider timed out"
                : err instanceof Error
                  ? sanitizeSingleLine(err.message, 180)
                  : "Email request failed"
              return {
                delivered: false,
                mode: "live",
                messageId: null,
                actionUrl: rendered.actionUrl,
                error: detail
              }
            } finally {
              clearTimeout(timer)
            }
          })

          if (!result.delivered) {
            yield* Effect.logWarning(
              `teams.email_failed kind=${input.kind} teamId=${input.teamId} err=${result.error ?? "unknown"}`
            )
          } else {
            yield* Effect.logInfo(
              `teams.email_sent kind=${input.kind} teamId=${input.teamId} msgId=${result.messageId ?? "ok"}`
            )
          }
          return result
        })
    })
  }

  static readonly layerDisabled = Layer.sync(TeamEmailService, () =>
    TeamEmailService.makeDisabled()
  )

  static readonly layerFromEnv = Layer.sync(TeamEmailService, () =>
    TeamEmailService.makeFromEnv()
  )
}
