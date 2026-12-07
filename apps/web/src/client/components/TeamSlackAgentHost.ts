// Firm reason: 1 (Client host controller mounting TeamSlackAgentPanel inside TeamsPage with typed Effect UI commands for pairing, Socket Mode control, channel binding, live test ping, and compliance JSONL export).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  SlackAmbientMode,
  SlackChannelVisibility,
  SlackDmPolicy,
  SlackExecutionTarget,
  SlackManifestResponse,
  SlackTransportMode,
  TeamSlackOverviewResponse
} from "@openagentsinc/shared/slack-agent.ts"
import {
  SlackBindableProjectItem,
  TeamSlackAgentPanel
} from "@openagentsinc/ui/workbench"
import { isDesktopHost, openDesktopExternalUrl } from "../services/DesktopBridge.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"

export const TeamSlackAgentHostProps = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  canManage: Schema.Boolean
})
export type TeamSlackAgentHostProps = typeof TeamSlackAgentHostProps.Type

const LoadSlackBundleResult = UiSchema.TaggedEnum({
  Loaded: {
    overview: TeamSlackOverviewResponse,
    manifest: SlackManifestResponse,
    projects: Schema.Array(SlackBindableProjectItem)
  },
  Failed: { message: Schema.String }
})
type LoadSlackBundleResult = typeof LoadSlackBundleResult.Type

const SlackMutationResult = UiSchema.TaggedEnum({
  OverviewUpdated: {
    overview: TeamSlackOverviewResponse,
    notice: Schema.String
  },
  NoticeOnly: {
    notice: Schema.String,
    reload: Schema.Boolean
  },
  Failed: { message: Schema.String }
})
type SlackMutationResult = typeof SlackMutationResult.Type

const TeamSlackAgentHostModel = Schema.Struct({
  loadedTeamId: Schema.String,
  overview: Schema.NullOr(TeamSlackOverviewResponse),
  manifest: Schema.NullOr(SlackManifestResponse),
  projects: Schema.Array(SlackBindableProjectItem),
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const TeamSlackAgentHostMessage = UiSchema.TaggedEnum({
  AutoLoad: { teamId: Schema.String },
  SettledLoad: { result: LoadSlackBundleResult },
  SettledMutation: { result: SlackMutationResult },
  RequestedOpenUrl: { url: Schema.String },
  RequestedConnectWorkspace: {
    botToken: Schema.optional(Schema.String),
    appToken: Schema.optional(Schema.String),
    signingSecret: Schema.optional(Schema.String),
    transportMode: SlackTransportMode,
    dmPolicy: SlackDmPolicy,
    defaultExecutionTarget: SlackExecutionTarget,
    defaultModel: Schema.String,
    teamMonthlyBudgetUsdMicros: Schema.Number,
    defaultChannelBudgetUsdMicros: Schema.Number,
    startSocketMode: Schema.Boolean
  },
  RequestedSocketControl: { action: Schema.Literals(["start", "stop", "reconnect"]) },
  RequestedDisconnect: {},
  RequestedSendTest: { channel: Schema.String, message: Schema.optional(Schema.String) },
  RequestedSyncChannels: {},
  RequestedUpsertChannel: {
    slackChannelId: Schema.String,
    slackChannelName: Schema.String,
    channelVisibility: SlackChannelVisibility,
    projectId: Schema.String,
    agentPersonaName: Schema.String,
    executionTarget: SlackExecutionTarget,
    ambientMode: SlackAmbientMode,
    monthlyBudgetUsdMicros: Schema.Number
  },
  RequestedRefresh: {},
  RequestedExportCompliance: {}
})
type TeamSlackAgentHostMessage = typeof TeamSlackAgentHostMessage.Type

const extractHttpError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const body = (await res.json()) as { readonly error?: string }
    if (typeof body?.error === "string" && body.error.trim().length > 0) {
      return body.error.trim()
    }
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

const openExternalLink = (url: string) => {
  if (isMobileHost()) {
    void invokeMobileRpc("mobile.openExternal", { url }).catch(() => undefined)
  } else if (isDesktopHost()) {
    void openDesktopExternalUrl(url)
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer")
  }
}

const fetchSlackBundle = async (teamId: string): Promise<LoadSlackBundleResult> => {
  try {
    const [ovRes, manRes, prjRes] = await Promise.all([
      fetch(`/api/teams/${encodeURIComponent(teamId)}/slack`, {
        credentials: "same-origin",
        cache: "no-store"
      }),
      fetch(`/api/teams/${encodeURIComponent(teamId)}/slack/manifest`, {
        credentials: "same-origin",
        cache: "no-store"
      }),
      fetch(`/api/projects?teamId=${encodeURIComponent(teamId)}`, {
        credentials: "same-origin",
        cache: "no-store"
      })
    ])
    if (!ovRes.ok) {
      return LoadSlackBundleResult.Failed({
        message: await extractHttpError(ovRes, "Failed to load Slack Agent status")
      })
    }
    if (!manRes.ok) {
      return LoadSlackBundleResult.Failed({
        message: await extractHttpError(manRes, "Failed to load Slack App Manifest")
      })
    }
    const overview = (await ovRes.json()) as TeamSlackOverviewResponse
    const manifest = (await manRes.json()) as SlackManifestResponse
    const prjJson = prjRes.ok
      ? ((await prjRes.json()) as { projects?: Array<{ id?: string; name?: string }> })
      : { projects: [] }
    const projects: Array<SlackBindableProjectItem> = (prjJson.projects ?? [])
      .filter((p) => typeof p?.id === "string" && p.id.length > 0)
      .map((p) => ({ id: String(p.id), name: String(p.name || p.id) }))

    return LoadSlackBundleResult.Loaded({ overview, manifest, projects })
  } catch (err) {
    return LoadSlackBundleResult.Failed({
      message: err instanceof Error ? err.message : String(err)
    })
  }
}

const LoadSlackBundleCmd = Command.make(
  "openagents/TeamSlackLoadBundle",
  { args: { teamId: Schema.String }, mode: "switch" },
  ({ teamId }) =>
    Effect.promise(async () =>
      TeamSlackAgentHostMessage.SettledLoad({ result: await fetchSlackBundle(teamId) })
    )
)

const PostSlackJsonCmd = Command.make(
  "openagents/TeamSlackPostJson",
  {
    args: {
      method: Schema.Literals(["POST", "PUT", "DELETE"]),
      url: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String,
      returnsOverview: Schema.Boolean
    },
    mode: "switch"
  },
  ({ method, url, bodyJson, successNotice, returnsOverview }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(url, {
          method,
          ...(method === "DELETE"
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: bodyJson
              }),
          credentials: "same-origin"
        })
        if (!res.ok) {
          return TeamSlackAgentHostMessage.SettledMutation({
            result: SlackMutationResult.Failed({
              message: await extractHttpError(res, "Slack Agent request failed")
            })
          })
        }
        if (returnsOverview) {
          const overview = (await res.json()) as TeamSlackOverviewResponse
          return TeamSlackAgentHostMessage.SettledMutation({
            result: SlackMutationResult.OverviewUpdated({
              overview,
              notice: successNotice
            })
          })
        }
        return TeamSlackAgentHostMessage.SettledMutation({
          result: SlackMutationResult.NoticeOnly({
            notice: successNotice,
            reload: true
          })
        })
      } catch (err) {
        return TeamSlackAgentHostMessage.SettledMutation({
          result: SlackMutationResult.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

export const TeamSlackAgentHost = Html.component({
  name: "TeamSlackAgentHost",
  props: TeamSlackAgentHostProps,
  model: TeamSlackAgentHostModel,
  message: TeamSlackAgentHostMessage,
  restore: (model) => ({
    ...model,
    loadedTeamId: "",
    loading: false,
    busy: false,
    error: null,
    notice: null
  })
}).make({
  init: () => ({
    loadedTeamId: "",
    overview: null,
    manifest: null,
    projects: [],
    loading: false,
    busy: false,
    error: null,
    notice: null
  }),

  subscriptions: ({ props, model }) => {
    if (!props.teamId || model.loadedTeamId === props.teamId || model.loading) return []
    return [
      Subscription.make(
        `openagents/TeamSlackAutoLoad/${props.teamId}`,
        Stream.callback<TeamSlackAgentHostMessage>((queue) =>
          Effect.sync(() => {
            Queue.offerUnsafe(
              queue,
              TeamSlackAgentHostMessage.AutoLoad({ teamId: props.teamId })
            )
          })
        )
      )
    ]
  },

  update: {
    AutoLoad: ($, { teamId }) =>
      $.evolve({ loadedTeamId: teamId, loading: true, error: null }).run(
        LoadSlackBundleCmd.make({ teamId })
      ),

    SettledLoad: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ loading: false, busy: false, error: result.message })
        : $.evolve({
            overview: result.overview,
            manifest: result.manifest,
            projects: [...result.projects],
            loading: false,
            busy: false,
            error: null
          }),

    SettledMutation: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      if (result._tag === "OverviewUpdated") {
        return $.evolve({
          overview: result.overview,
          busy: false,
          error: null,
          notice: result.notice
        })
      }
      const next = $.evolve({ busy: false, error: null, notice: result.notice })
      return result.reload
        ? next.run(LoadSlackBundleCmd.make({ teamId: $.props.teamId }))
        : next
    },

    RequestedOpenUrl: ($, { url }) => {
      openExternalLink(url)
      return $.model
    },

    RequestedConnectWorkspace: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/connect`,
          bodyJson: JSON.stringify(payload),
          successNotice:
            "Slack workspace paired and verified. Invite @OpenAgents to any channel to start!",
          returnsOverview: true
        })
      ),

    RequestedSocketControl: ($, { action }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/socket`,
          bodyJson: JSON.stringify({ action }),
          successNotice: `Socket Mode ${action} complete.`,
          returnsOverview: true
        })
      ),

    RequestedDisconnect: ($) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "DELETE",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack`,
          bodyJson: "",
          successNotice: "Disconnected Slack workspace.",
          returnsOverview: false
        })
      ),

    RequestedSendTest: ($, { channel, message }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/test-message`,
          bodyJson: JSON.stringify({ channel, ...(message ? { message } : {}) }),
          successNotice: `Sent live verification ping to ${channel}!`,
          returnsOverview: false
        })
      ),

    RequestedSyncChannels: ($) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/sync-channels`,
          bodyJson: "{}",
          successNotice: "Synced public and private Slack workspace channels.",
          returnsOverview: true
        })
      ),

    RequestedUpsertChannel: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "PUT",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/channels/${encodeURIComponent(payload.slackChannelId)}`,
          bodyJson: JSON.stringify(payload),
          successNotice: `Saved channel binding for #${payload.slackChannelName}.`,
          returnsOverview: false
        })
      ),

    RequestedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        LoadSlackBundleCmd.make({ teamId: $.props.teamId })
      ),

    RequestedExportCompliance: ($) => {
      openExternalLink(`/api/teams/${encodeURIComponent($.props.teamId)}/slack/compliance/export`)
      return $.model
    }
  },

  view: (h, model) => {
    const props = h.props
    return TeamSlackAgentPanel(h, {
      key: `slack-agent-panel-${props.teamId}`,
      props: {
        teamId: props.teamId,
        teamName: props.teamName,
        canManage: props.canManage,
        overview: model.overview,
        manifest: model.manifest,
        projects: model.projects,
        loading: model.loading,
        busy: model.busy,
        error: model.error,
        notice: model.notice
      },
      onEmit: {
        RequestedOpenExternalUrl: ({ url }) =>
          TeamSlackAgentHostMessage.RequestedOpenUrl({ url }),
        RequestedConnectWorkspace: (req) =>
          TeamSlackAgentHostMessage.RequestedConnectWorkspace(req),
        RequestedSocketControl: ({ action }) =>
          TeamSlackAgentHostMessage.RequestedSocketControl({ action }),
        RequestedDisconnectWorkspace: () =>
          TeamSlackAgentHostMessage.RequestedDisconnect(),
        RequestedSendTestMessage: ({ channel, message }) =>
          TeamSlackAgentHostMessage.RequestedSendTest({ channel, message }),
        RequestedSyncChannels: () => TeamSlackAgentHostMessage.RequestedSyncChannels(),
        RequestedUpsertChannel: (req) =>
          TeamSlackAgentHostMessage.RequestedUpsertChannel(req),
        RequestedRefresh: () => TeamSlackAgentHostMessage.RequestedRefresh(),
        RequestedExportCompliance: () =>
          TeamSlackAgentHostMessage.RequestedExportCompliance()
      }
    })
  }
})
