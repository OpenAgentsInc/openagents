import { RingGlyph } from "@openagentsinc/ui"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  ButtonLink,
  Checkbox,
  Input,
  SegmentedControl,
  Select,
  SubmitButton
} from "@openagentsinc/ui/primitives"
import { ConversationAccessSchema } from "@openagentsinc/shared/conversation-access.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { Effect, Queue, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

const TeamOptionSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  role: Schema.String,
  visibility: Schema.String
})

const ProjectOptionSchema = Schema.Struct({
  id: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  slug: Schema.String,
  name: Schema.String
})

const DeviceLookupStateSchema = Schema.Struct({
  found: Schema.Boolean,
  userCode: Schema.String,
  status: Schema.optional(Schema.String),
  clientName: Schema.optional(Schema.String),
  requestedScopes: Schema.optional(Schema.Array(Schema.String)),
  teamHint: Schema.optional(Schema.String),
  projectHint: Schema.optional(Schema.String),
  accessHint: Schema.optional(ConversationAccessSchema),
  expiresAtMs: Schema.optional(Schema.Number),
  expired: Schema.optional(Schema.Boolean)
})

const LookupPayloadSchema = Schema.Struct({
  accountLabel: Schema.String,
  device: DeviceLookupStateSchema,
  teams: Schema.Array(TeamOptionSchema),
  projects: Schema.Array(ProjectOptionSchema)
})

export const ActivateDevicePageProps = Schema.Struct({
  initialCode: Schema.String,
  initialTeamHint: Schema.optional(Schema.String)
})
export type ActivateDevicePageProps = typeof ActivateDevicePageProps.Type

export const ActivateDevicePageModel = Schema.Struct({
  fetchedKey: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  submitting: Schema.Boolean,
  submittingAction: Schema.NullOr(Schema.Literals(["approved", "denied"])),
  codeInput: Schema.String,
  accountLabel: Schema.String,
  device: Schema.NullOr(DeviceLookupStateSchema),
  teams: Schema.Array(TeamOptionSchema),
  projects: Schema.Array(ProjectOptionSchema),
  selectedTeamId: Schema.String,
  selectedProjectId: Schema.String,
  defaultAccess: ConversationAccessSchema,
  scopeRead: Schema.Boolean,
  scopeWrite: Schema.Boolean,
  approved: Schema.Boolean,
  denied: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type ActivateDevicePageModel = typeof ActivateDevicePageModel.Type

export const ActivateDevicePageMessage = UiSchema.TaggedEnum({
  AutoLookupTriggered: { code: Schema.String, teamHint: Schema.String },
  ChangedCodeInput: { value: Schema.String },
  SubmittedLookup: {},
  SettledLookup: {
    ok: Schema.Boolean,
    payload: Schema.NullOr(LookupPayloadSchema),
    teamHint: Schema.String,
    error: Schema.NullOr(Schema.String)
  },
  PickedTeam: { teamId: Schema.String },
  PickedProject: { projectId: Schema.String },
  PickedAccess: { access: ConversationAccessSchema },
  ToggledScopeRead: { checked: Schema.Boolean },
  ToggledScopeWrite: { checked: Schema.Boolean },
  ClickedApprove: {},
  ClickedDeny: {},
  SettledDecision: {
    ok: Schema.Boolean,
    decision: Schema.Literals(["approved", "denied"]),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  }
})
export type ActivateDevicePageMessage = typeof ActivateDevicePageMessage.Type

const LookupDeviceCodeCommand = Command.make(
  "openagents/ActivateDeviceLookup",
  {
    args: {
      code: Schema.String,
      teamHint: Schema.String
    },
    mode: "switch"
  },
  ({ code, teamHint }) =>
    Effect.promise(async () => {
      try {
        const qs = code.trim().length > 0 ? `?code=${encodeURIComponent(code.trim())}` : ""
        const res = await fetch(`/api/auth/device/lookup${qs}`, {
          method: "GET",
          credentials: "same-origin",
          headers: { accept: "application/json" }
        })
        if (res.status === 401 && typeof window !== "undefined") {
          const next = `${window.location.pathname}${window.location.search}`
          window.location.replace(`/login?next=${encodeURIComponent(next)}`)
          return ActivateDevicePageMessage.SettledLookup({
            ok: false,
            payload: null,
            teamHint,
            error: "Redirecting to log in…"
          })
        }
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          return ActivateDevicePageMessage.SettledLookup({
            ok: false,
            payload: null,
            teamHint,
            error:
              typeof json["error"] === "string"
                ? json["error"]
                : `Lookup failed (${res.status}).`
          })
        }
        const accountObj = (json["account"] ?? {}) as Record<string, unknown>
        const deviceObj = (json["device"] ?? {}) as Record<string, unknown>
        const rawTeams = Array.isArray(json["teams"]) ? json["teams"] : []
        const rawProjects = Array.isArray(json["projects"]) ? json["projects"] : []
        const rawAccessHint = deviceObj["accessHint"]
        return ActivateDevicePageMessage.SettledLookup({
          ok: true,
          teamHint,
          error: null,
          payload: {
            accountLabel:
              typeof accountObj["email"] === "string" && accountObj["email"].length > 0
                ? accountObj["email"]
                : typeof accountObj["label"] === "string"
                  ? accountObj["label"]
                  : "Signed in",
            device: {
              found: Boolean(deviceObj["found"]),
              userCode: typeof deviceObj["userCode"] === "string" ? deviceObj["userCode"] : code,
              ...(typeof deviceObj["status"] === "string" ? { status: deviceObj["status"] } : {}),
              ...(typeof deviceObj["clientName"] === "string"
                ? { clientName: deviceObj["clientName"] }
                : {}),
              ...(Array.isArray(deviceObj["requestedScopes"])
                ? {
                    requestedScopes: deviceObj["requestedScopes"].filter(
                      (s): s is string => typeof s === "string"
                    )
                  }
                : {}),
              ...(typeof deviceObj["teamHint"] === "string"
                ? { teamHint: deviceObj["teamHint"] }
                : {}),
              ...(typeof deviceObj["projectHint"] === "string"
                ? { projectHint: deviceObj["projectHint"] }
                : {}),
              ...(rawAccessHint === "private" ||
              rawAccessHint === "people" ||
              rawAccessHint === "team"
                ? { accessHint: rawAccessHint }
                : {}),
              ...(typeof deviceObj["expiresAtMs"] === "number"
                ? { expiresAtMs: deviceObj["expiresAtMs"] }
                : {}),
              ...(typeof deviceObj["expired"] === "boolean"
                ? { expired: deviceObj["expired"] }
                : {})
            },
            teams: rawTeams
              .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
              .map((t) => ({
                id: String(t["id"] ?? ""),
                slug: String(t["slug"] ?? ""),
                name: String(t["name"] ?? "Team"),
                role: String(t["role"] ?? "member"),
                visibility: String(t["visibility"] ?? "private")
              }))
              .filter((t) => t.id.length > 0),
            projects: rawProjects
              .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
              .map((p) => ({
                id: String(p["id"] ?? ""),
                teamId: typeof p["teamId"] === "string" ? p["teamId"] : null,
                slug: String(p["slug"] ?? ""),
                name: String(p["name"] ?? "Project")
              }))
              .filter((p) => p.id.length > 0)
          }
        })
      } catch (err) {
        return ActivateDevicePageMessage.SettledLookup({
          ok: false,
          payload: null,
          teamHint,
          error: `Network error: ${String(err)}`
        })
      }
    })
)

const SubmitDeviceDecisionCommand = Command.make(
  "openagents/ActivateDeviceDecision",
  {
    args: {
      decision: Schema.Literals(["approved", "denied"]),
      userCode: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      projectId: Schema.NullOr(Schema.String),
      defaultAccess: ConversationAccessSchema,
      scopes: Schema.Array(Schema.String)
    },
    mode: "switch"
  },
  ({ decision, userCode, teamId, projectId, defaultAccess, scopes }) =>
    Effect.promise(async () => {
      try {
        const endpoint =
          decision === "approved" ? "/api/auth/device/approve" : "/api/auth/device/deny"
        const body =
          decision === "approved"
            ? {
                userCode,
                teamId,
                projectId,
                defaultAccess,
                scopes
              }
            : { userCode }
        const res = await fetch(endpoint, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body)
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          return ActivateDevicePageMessage.SettledDecision({
            ok: false,
            decision,
            notice: null,
            error:
              typeof json["error"] === "string"
                ? json["error"]
                : `Action failed (${res.status}).`
          })
        }
        return ActivateDevicePageMessage.SettledDecision({
          ok: true,
          decision,
          notice:
            decision === "approved"
              ? "Agent authorized. It can access your personal workspace and any team or project you belong to. Return to your terminal."
              : "Request denied.",
          error: null
        })
      } catch (err) {
        return ActivateDevicePageMessage.SettledDecision({
          ok: false,
          decision,
          notice: null,
          error: `Network error: ${String(err)}`
        })
      }
    })
)

const ACCESS_SEGMENTS = [
  { value: "team", label: "Team" },
  { value: "private", label: "Only me" },
  { value: "people", label: "People" }
] as const

const autoLookupSubscription = (fetchKey: string, code: string, teamHint: string) =>
  Subscription.make(
    `openagents/ActivateDeviceAutoLookup:${fetchKey}`,
    Stream.callback<ActivateDevicePageMessage>((queue) =>
      Effect.sync(() => {
        Queue.offerUnsafe(
          queue,
          ActivateDevicePageMessage.AutoLookupTriggered({ code, teamHint })
        )
      })
    )
  )

export const ActivateDevicePage = Html.component({
  name: "ActivateDevicePage",
  props: ActivateDevicePageProps,
  model: ActivateDevicePageModel,
  message: ActivateDevicePageMessage
}).make({
  init: ({ props }) => ({
    fetchedKey: null,
    loading: false,
    submitting: false,
    submittingAction: null,
    codeInput: props.initialCode.trim().toUpperCase(),
    accountLabel: "",
    device: null,
    teams: [],
    projects: [],
    selectedTeamId: props.initialTeamHint?.trim() || "__personal__",
    selectedProjectId: "__none__",
    defaultAccess: "private",
    scopeRead: true,
    scopeWrite: true,
    approved: false,
    denied: false,
    error: null,
    notice: null
  }),
  subscriptions: ({ model, props }) => {
    const key = `${props.initialCode.trim().toUpperCase()}::${props.initialTeamHint ?? ""}`
    if (typeof window === "undefined" || model.fetchedKey === key) return []
    return [autoLookupSubscription(key, props.initialCode, props.initialTeamHint ?? "")]
  },
  update: {
    AutoLookupTriggered: ($, { code, teamHint }) => {
      const key = `${code.trim().toUpperCase()}::${teamHint}`
      if ($.model.fetchedKey === key) return $.model
      return $.evolve({
        fetchedKey: key,
        loading: true,
        codeInput: code.trim().toUpperCase() || $.model.codeInput,
        error: null
      }).run(LookupDeviceCodeCommand.make({ code, teamHint }))
    },
    ChangedCodeInput: ($, { value }) =>
      $.evolve({ codeInput: value.toUpperCase(), error: null, approved: false, denied: false }),
    SubmittedLookup: ($) =>
      $.evolve({ loading: true, error: null, approved: false, denied: false }).run(
        LookupDeviceCodeCommand.make({
          code: $.model.codeInput,
          teamHint: $.props.initialTeamHint ?? ""
        })
      ),
    SettledLookup: ($, { ok, payload, teamHint, error }) => {
      if (!ok || !payload) {
        return $.evolve({ loading: false, error })
      }
      const hint = teamHint.trim() || payload.device.teamHint?.trim() || ""
      const matchedTeam =
        hint.length > 0
          ? (payload.teams.find((t) => t.id === hint || t.slug === hint) ?? null)
          : null
      const selectedTeamId = matchedTeam ? matchedTeam.id : "__personal__"
      const projHint = payload.device.projectHint?.trim() ?? ""
      const matchedProj =
        projHint.length > 0 ? payload.projects.find((p) => p.id === projHint) : undefined
      const scopes = payload.device.requestedScopes ?? ["mcp:read", "mcp:write"]
      return $.evolve({
        loading: false,
        accountLabel: payload.accountLabel,
        device: payload.device,
        teams: payload.teams,
        projects: payload.projects,
        selectedTeamId,
        selectedProjectId: matchedProj ? matchedProj.id : "__none__",
        defaultAccess:
          payload.device.accessHint ?? (selectedTeamId === "__personal__" ? "private" : "team"),
        scopeRead: scopes.includes("mcp:read") || scopes.includes("mcp:write"),
        scopeWrite: scopes.includes("mcp:write"),
        codeInput: payload.device.userCode || $.model.codeInput,
        error: null
      })
    },
    PickedTeam: ($, { teamId }) =>
      $.evolve({
        selectedTeamId: teamId,
        selectedProjectId: "__none__",
        defaultAccess: teamId === "__personal__" ? "private" : "team"
      }),
    PickedProject: ($, { projectId }) => $.evolve({ selectedProjectId: projectId }),
    PickedAccess: ($, { access }) => $.evolve({ defaultAccess: access }),
    ToggledScopeRead: ($, { checked }) =>
      $.evolve({ scopeRead: checked || $.model.scopeWrite }),
    ToggledScopeWrite: ($, { checked }) =>
      $.evolve({ scopeWrite: checked, ...(checked ? { scopeRead: true } : {}) }),
    ClickedApprove: ($) => {
      const code = $.model.codeInput.trim()
      if (code.length === 0) {
        return $.evolve({ error: "Enter the verification code." })
      }
      const scopes = [
        ...($.model.scopeRead ? ["mcp:read"] : []),
        ...($.model.scopeWrite ? ["mcp:write"] : [])
      ]
      if (scopes.length === 0) {
        return $.evolve({ error: "Select a scope." })
      }
      return $.evolve({ submitting: true, submittingAction: "approved" as const, error: null }).run(
        SubmitDeviceDecisionCommand.make({
          decision: "approved",
          userCode: code,
          teamId: $.model.selectedTeamId === "__personal__" ? null : $.model.selectedTeamId,
          projectId: $.model.selectedProjectId === "__none__" ? null : $.model.selectedProjectId,
          defaultAccess: $.model.defaultAccess,
          scopes
        })
      )
    },
    ClickedDeny: ($) => {
      const code = $.model.codeInput.trim()
      if (code.length === 0) return $.model
      return $.evolve({ submitting: true, submittingAction: "denied" as const, error: null }).run(
        SubmitDeviceDecisionCommand.make({
          decision: "denied",
          userCode: code,
          teamId: null,
          projectId: null,
          defaultAccess: "private",
          scopes: []
        })
      )
    },
    SettledDecision: ($, { ok, decision, notice, error }) =>
      $.evolve({
        submitting: false,
        submittingAction: null,
        approved: ok && decision === "approved",
        denied: ok && decision === "denied",
        ...(ok && $.model.device ? { device: { ...$.model.device, status: decision } } : {}),
        notice,
        error
      })
  },
  view: (h, model) => {
    const awaitingInitialLookup =
      model.loading ||
      (model.fetchedKey === null &&
        model.device === null &&
        h.props.initialCode.trim().length > 0)
    const teamItems = [
      { value: "__personal__", label: "All workspaces (Personal default)" },
      ...model.teams.map((t) => ({
        value: t.id,
        label: `${t.name} (${t.role})`
      }))
    ]
    const scopedProjects = model.projects.filter((p) =>
      model.selectedTeamId === "__personal__"
        ? p.teamId === null
        : p.teamId === model.selectedTeamId
    )
    const projectItems = [
      { value: "__none__", label: "None (agent chooses)" },
      ...scopedProjects.map((p) => ({ value: p.id, label: p.name }))
    ]
    const isTeamSelected = model.selectedTeamId !== "__personal__"
    const decided = model.approved || model.denied
    const selectedTeamName =
      model.teams.find((t) => t.id === model.selectedTeamId)?.name ?? "All workspaces"
    const selectedProjectName =
      model.projects.find((p) => p.id === model.selectedProjectId)?.name ?? null
    const accessLabel =
      ACCESS_SEGMENTS.find((a) => a.value === model.defaultAccess)?.label ?? "Only me"
    const approvedScopeLabel = [
      selectedTeamName,
      ...(selectedProjectName ? [selectedProjectName] : []),
      isTeamSelected ? `${accessLabel} by default` : "All personal & team projects accessible"
    ].join(" · ")
    const canApprove =
      !awaitingInitialLookup &&
      !model.submitting &&
      !model.approved &&
      !model.denied &&
      model.codeInput.trim().length >= 4 &&
      (model.device === null ||
        (model.device.found && !model.device.expired && model.device.status === "pending"))

    return h.main
      .class("flex min-h-screen flex-col items-center justify-center bg-surface px-4 py-10")
      .attrs({ "data-testid": "activate-device-page" })
      .children(
        h.div
          .class(
            "flex w-full max-w-lg flex-col gap-5 rounded-2xl border border-default bg-surface-secondary p-6"
          )
          .children(
            h.div.class("flex items-center justify-between gap-3").children(
              h.div.class("flex items-center gap-2.5").children(
                awaitingInitialLookup || model.submitting
                  ? RingGlyph(h, { state: "working", size: 14 })
                  : model.approved
                    ? RingGlyph(h, { state: "semantic", tone: "ok", size: 14 })
                    : Icon(h, { name: "shield", size: 14 }),
                h.h1.class("text-base font-semibold text-primary").children("Authorize Agent")
              ),
              model.accountLabel.length > 0
                ? h.span
                    .class("oa-inline-pair-muted")
                    .attrs({ "data-testid": "activate-account-badge" })
                    .children(model.accountLabel)
                : null
            ),

            decided
              ? null
              : h.p.class("text-xs leading-relaxed text-secondary").children(
                  "Enter your agent code. Approved tokens can access your personal workspace and any team or project you belong to."
                ),

            model.error
              ? Alert(h, {
                  color: "danger",
                  variant: "soft",
                  description: model.error,
                  attrs: { "data-testid": "activate-error-alert" }
                })
              : null,

            model.notice
              ? Alert(h, {
                  color: model.approved ? "success" : "info",
                  variant: "soft",
                  description: model.notice,
                  attrs: { "data-testid": "activate-notice-alert" }
                })
              : null,

            decided
              ? null
              : h.div.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs font-medium text-primary").children("Code"),
              h.div.class("flex items-center gap-2").children(
                Input(h, {
                  value: model.codeInput,
                  placeholder: "ABCD-EFGH",
                  size: "md",
                  disabled: model.submitting || model.approved,
                  ariaLabel: "Code",
                  testId: "activate-code-input",
                  onInput: (value) => ActivateDevicePageMessage.ChangedCodeInput({ value })
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "md",
                  loading: awaitingInitialLookup,
                  disabled: model.submitting || model.codeInput.trim().length === 0,
                  attrs: { "data-testid": "activate-lookup-btn" },
                  onClick: ActivateDevicePageMessage.SubmittedLookup(),
                  children: "Verify"
                })
              )
            ),

            model.device !== null
              ? model.device.found
                ? h.div
                    .class(
                      "flex flex-col gap-1.5 rounded-xl border border-subtle bg-surface p-3.5 text-xs"
                    )
                    .attrs({ "data-testid": "activate-device-summary" })
                    .children(
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.span.class("font-medium text-primary").children(
                          model.device.clientName || "Agent"
                        ),
                        h.span.class("oa-inline-pair-muted").children(
                          model.device.expired
                            ? "Expired"
                            : model.device.status ?? "pending"
                        )
                      ),
                      h.span.class("text-tertiary").children(
                        `${model.device.userCode} · ${(model.device.requestedScopes ?? ["mcp:read", "mcp:write"]).join(", ")}`
                      ),
                      model.approved
                        ? h.span
                            .class("text-secondary")
                            .attrs({ "data-testid": "activate-approved-scope" })
                            .children(approvedScopeLabel)
                        : null
                    )
                : model.codeInput.trim().length > 0 && !model.loading
                  ? Alert(h, {
                      color: "warning",
                      variant: "soft",
                      description: `Code "${model.codeInput}" not found.`,
                      attrs: { "data-testid": "activate-not-found-alert" }
                    })
                  : null
              : null,

            !model.approved && !model.denied
              ? h.div.class("flex flex-col gap-3.5").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.span.class("text-xs font-medium text-primary").children("Default workspace"),
                    Select(h, {
                      key: "activate-team-select",
                      props: {
                        value: model.selectedTeamId,
                        items: teamItems,
                        size: "sm",
                        disabled: awaitingInitialLookup || model.submitting,
                        ariaLabel: "Default workspace",
                        testId: "activate-team-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => ActivateDevicePageMessage.PickedTeam({ teamId: value })
                      }
                    }),
                    h.span
                      .class("text-[11px] text-tertiary")
                      .attrs({ "data-testid": "activate-workspace-scope-note" })
                      .children(
                        "Used when an agent omits teamId. It can still access any team or project you belong to."
                      )
                  ),

                  scopedProjects.length > 0
                    ? h.div.class("flex flex-col gap-1").children(
                        h.span
                          .class("text-xs font-medium text-primary")
                          .children("Default project (optional)"),
                        Select(h, {
                          key: "activate-project-select",
                          props: {
                            value: model.selectedProjectId,
                            items: projectItems,
                            size: "sm",
                            disabled: awaitingInitialLookup || model.submitting,
                            ariaLabel: "Default project",
                            testId: "activate-project-select"
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              ActivateDevicePageMessage.PickedProject({ projectId: value })
                          }
                        })
                      )
                    : null,

                  isTeamSelected
                    ? h.div.class("flex flex-col gap-1").children(
                        h.span
                          .class("text-xs font-medium text-primary")
                          .children("Default visibility"),
                        SegmentedControl(h, {
                          key: "activate-access-segment",
                          value: model.defaultAccess,
                          options: ACCESS_SEGMENTS,
                          size: "sm",
                          block: true,
                          disabled: awaitingInitialLookup || model.submitting,
                          ariaLabel: "Default visibility",
                          testId: "activate-access-segment",
                          onChange: (value) =>
                            ActivateDevicePageMessage.PickedAccess({
                              access:
                                value === "private" || value === "people" ? value : "team"
                            })
                        })
                      )
                    : null,

                  h.div
                    .class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3 text-xs")
                    .children(
                      h.span.class("font-medium text-primary").children("Scopes"),
                      Checkbox(h, {
                        key: "activate-scope-read",
                        checked: model.scopeRead,
                        disabled: awaitingInitialLookup || model.submitting || model.scopeWrite,
                        label: "Read (mcp:read)",
                        testId: "activate-scope-read",
                        onCheckedChange: (checked) =>
                          ActivateDevicePageMessage.ToggledScopeRead({ checked })
                      }),
                      Checkbox(h, {
                        key: "activate-scope-write",
                        checked: model.scopeWrite,
                        disabled: awaitingInitialLookup || model.submitting,
                        label: "Import & write (mcp:write)",
                        testId: "activate-scope-write",
                        onCheckedChange: (checked) =>
                          ActivateDevicePageMessage.ToggledScopeWrite({ checked })
                      })
                    ),

                  h.div.class("flex items-center justify-end gap-2 pt-1").children(
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      loading: model.submittingAction === "denied",
                      disabled:
                        awaitingInitialLookup ||
                        model.submitting ||
                        model.codeInput.trim().length === 0,
                      attrs: { "data-testid": "activate-deny-btn" },
                      onClick: ActivateDevicePageMessage.ClickedDeny(),
                      children: "Deny"
                    }),
                    SubmitButton(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      loading: model.submittingAction === "approved",
                      disabled: !canApprove,
                      attrs: { "data-testid": "activate-approve-btn" },
                      onClick: ActivateDevicePageMessage.ClickedApprove(),
                      children: [
                        Icon(h, { name: "shield", size: 14 }),
                        h.span("Approve")
                      ]
                    })
                  )
                )
              : h.div.class("flex items-center justify-between gap-2 pt-2").children(
                  ButtonLink(h, {
                    href: AppRoute.print(AppRoute.Teams()),
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    attrs: { "data-testid": "activate-open-teams-link" },
                    children: "Teams"
                  }),
                  ButtonLink(h, {
                    href: AppRoute.print(AppRoute.ChatIndex()),
                    color: "primary",
                    variant: "solid",
                    size: "sm",
                    attrs: { "data-testid": "activate-open-chat-link" },
                    children: "Chat"
                  })
                )
          )
      )
  }
})
