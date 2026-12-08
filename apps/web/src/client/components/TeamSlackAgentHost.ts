// Firm reason: 1 (Client host controller mounting TeamSlackAgentPanel inside TeamsPage with typed Effect UI commands for pairing, Socket Mode control, channel binding, live test ping, and compliance JSONL export).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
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
  TeamSlackAgentPanel,
  TeamSlackOperationsSnapshot,
  TeamSlackOperationsSubpanel
} from "@openagentsinc/ui/workbench"
import { EncryptionTierConsentModal } from "@openagentsinc/ui/ai"
import { Dialog } from "@openagentsinc/ui/primitives"
import { isDesktopHost, openDesktopExternalUrl } from "../services/DesktopBridge.ts"
import { hasAnyActiveE2eeSession } from "../services/E2eeSecurityClient.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"

export const TeamSlackAgentHostProps = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  canManage: Schema.Boolean,
  requireEncryptionConsent: Schema.optional(Schema.Boolean)
})
export type TeamSlackAgentHostProps = typeof TeamSlackAgentHostProps.Type

const LoadSlackBundleResult = UiSchema.TaggedEnum({
  Loaded: {
    overview: TeamSlackOverviewResponse,
    manifest: SlackManifestResponse,
    projects: Schema.Array(SlackBindableProjectItem),
    operations: Schema.NullOr(TeamSlackOperationsSnapshot)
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

const PendingSlackConnectSchema = Schema.Struct({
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
})

const TeamSlackAgentHostModel = Schema.Struct({
  loadedTeamId: Schema.String,
  overview: Schema.NullOr(TeamSlackOverviewResponse),
  manifest: Schema.NullOr(SlackManifestResponse),
  projects: Schema.Array(SlackBindableProjectItem),
  operations: Schema.NullOr(TeamSlackOperationsSnapshot),
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  pendingSlackConsent: Schema.NullOr(PendingSlackConnectSchema),
  consentedSlackPromotion: Schema.Boolean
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
  RequestedExportCompliance: {},
  RequestedCreateAutomation: {
    title: Schema.String,
    destinationChannelId: Schema.String,
    cronOrOnceSpec: Schema.String,
    instruction: Schema.String
  },
  RequestedDeleteAutomation: { automationId: Schema.String },
  RequestedCancelWatch: { watchId: Schema.String },
  RequestedConnectServiceAccount: { pluginName: Schema.String, accessToken: Schema.String },
  RequestedDisconnectServiceAccount: { pluginName: Schema.String },
  RequestedCreateWorkspaceRecipe: { name: Schema.String, repo: Schema.String, vcpus: Schema.Number },
  RequestedStoreMemory: { subjectKey: Schema.String, text: Schema.String },
  RequestedForgetMemory: { memoryId: Schema.String },
  RequestedRestoreMemory: { memoryId: Schema.String },
  CancelledSlackEncryptionConsent: {},
  ConfirmedSlackEncryptionConsent: {}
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
    const [ovRes, manRes, prjRes, opsRes] = await Promise.all([
      defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}/slack`, {
        credentials: "same-origin",
        cache: "no-store",
        timeoutMs: 15_000
      }),
      defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}/slack/manifest`, {
        credentials: "same-origin",
        cache: "no-store",
        timeoutMs: 15_000
      }),
      defaultApiHttpBoundary.fetch(`/api/projects?teamId=${encodeURIComponent(teamId)}`, {
        credentials: "same-origin",
        cache: "no-store",
        timeoutMs: 15_000
      }),
      defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}/slack/operations`, {
        credentials: "same-origin",
        cache: "no-store",
        timeoutMs: 15_000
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
    const operations = opsRes.ok
      ? ((await opsRes.json()) as TeamSlackOperationsSnapshot)
      : null

    return LoadSlackBundleResult.Loaded({ overview, manifest, projects, operations })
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
        const res = await defaultApiHttpBoundary.fetch(url, {
          method,
          ...(method === "DELETE"
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: bodyJson
              }),
          credentials: "same-origin",
          timeoutMs: 15_000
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
    notice: null,
    pendingSlackConsent: null,
    consentedSlackPromotion: false
  })
}).make({
  init: () => ({
    loadedTeamId: "",
    overview: null,
    manifest: null,
    projects: [],
    operations: null,
    loading: false,
    busy: false,
    error: null,
    notice: null,
    pendingSlackConsent: null,
    consentedSlackPromotion: false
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
            operations: result.operations,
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

    RequestedConnectWorkspace: ($, payload) => {
      const needsConsent =
        !$.model.consentedSlackPromotion &&
        ($.props.requireEncryptionConsent === true || hasAnyActiveE2eeSession())
      if (needsConsent) {
        return $.evolve({
          pendingSlackConsent: payload,
          error: null,
          notice: null
        })
      }
      return $.evolve({ busy: true, pendingSlackConsent: null, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/connect`,
          bodyJson: JSON.stringify(payload),
          successNotice: "Connected. Mention @OpenAgents in any channel.",
          returnsOverview: true
        })
      )
    },

    CancelledSlackEncryptionConsent: ($) =>
      $.evolve({ pendingSlackConsent: null }),

    ConfirmedSlackEncryptionConsent: ($) => {
      const payload = $.model.pendingSlackConsent
      if (!payload) return $.model
      return $.evolve({
        busy: true,
        pendingSlackConsent: null,
        consentedSlackPromotion: true,
        error: null,
        notice: null
      }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/connect`,
          bodyJson: JSON.stringify(payload),
          successNotice: "Connected. Mention @OpenAgents in any channel.",
          returnsOverview: true
        })
      )
    },

    RequestedSocketControl: ($, { action }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/socket`,
          bodyJson: JSON.stringify({ action }),
          successNotice:
            action === "stop" ? "Agent paused." : action === "start" ? "Agent started." : "Agent reconnected.",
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
          successNotice: `Sent a test message to ${channel}.`,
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
    },

    RequestedCreateAutomation: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/automations`,
          bodyJson: JSON.stringify({
            title: payload.title,
            triggerKind: "schedule",
            cronOrOnceSpec: payload.cronOrOnceSpec,
            instruction: payload.instruction,
            destinationChannelId: payload.destinationChannelId,
            destinationVisibility: "public"
          }),
          successNotice: `Saved scheduled automation "${payload.title}".`,
          returnsOverview: false
        })
      ),

    RequestedDeleteAutomation: ($, { automationId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "DELETE",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/automations/${encodeURIComponent(automationId)}`,
          bodyJson: "{}",
          successNotice: "Deleted automation.",
          returnsOverview: false
        })
      ),

    RequestedCancelWatch: ($, { watchId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "DELETE",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/watches/${encodeURIComponent(watchId)}`,
          bodyJson: "{}",
          successNotice: "Cancelled resource watch.",
          returnsOverview: false
        })
      ),

    RequestedConnectServiceAccount: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/service-accounts`,
          bodyJson: JSON.stringify(payload),
          successNotice: `Connected shared service account for ${payload.pluginName}.`,
          returnsOverview: false
        })
      ),

    RequestedDisconnectServiceAccount: ($, { pluginName }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "DELETE",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/service-accounts/${encodeURIComponent(pluginName)}`,
          bodyJson: "{}",
          successNotice: `Disconnected service account for ${pluginName}.`,
          returnsOverview: false
        })
      ),

    RequestedCreateWorkspaceRecipe: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/workspaces`,
          bodyJson: JSON.stringify({
            name: payload.name,
            repositories: [{ provider: "github", identifier: payload.repo }],
            setupScript: "pnpm install --offline || pnpm install",
            vcpus: payload.vcpus
          }),
          successNotice: `Warmed zero-secret Workspace snapshot recipe "${payload.name}".`,
          returnsOverview: false
        })
      ),

    RequestedStoreMemory: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/memories`,
          bodyJson: JSON.stringify({
            subjectKey: payload.subjectKey,
            text: payload.text,
            contradictAndRetireExistingSubject: true
          }),
          successNotice: `Stored scoped memory for "${payload.subjectKey}".`,
          returnsOverview: false
        })
      ),

    RequestedForgetMemory: ($, { memoryId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/memories/${encodeURIComponent(memoryId)}/forget`,
          bodyJson: "{}",
          successNotice: "Archived memory.",
          returnsOverview: false
        })
      ),

    RequestedRestoreMemory: ($, { memoryId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        PostSlackJsonCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/slack/memories/${encodeURIComponent(memoryId)}/restore`,
          bodyJson: "{}",
          successNotice: "Restored archived memory.",
          returnsOverview: false
        })
      )
  },

  view: (h, model) => {
    const props = h.props
    return h.div.class("flex flex-col gap-6").children(
      TeamSlackAgentPanel(h, {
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
      }),
      TeamSlackOperationsSubpanel(h, {
        key: `slack-ops-subpanel-${props.teamId}`,
        props: {
          canManage: props.canManage,
          busy: model.busy,
          operations: model.operations
        },
        onEmit: {
          RequestedCreateAutomation: (p) =>
            TeamSlackAgentHostMessage.RequestedCreateAutomation(p),
          RequestedDeleteAutomation: (p) =>
            TeamSlackAgentHostMessage.RequestedDeleteAutomation(p),
          RequestedCancelWatch: (p) =>
            TeamSlackAgentHostMessage.RequestedCancelWatch(p),
          RequestedConnectServiceAccount: (p) =>
            TeamSlackAgentHostMessage.RequestedConnectServiceAccount(p),
          RequestedDisconnectServiceAccount: (p) =>
            TeamSlackAgentHostMessage.RequestedDisconnectServiceAccount(p),
          RequestedCreateWorkspaceRecipe: (p) =>
            TeamSlackAgentHostMessage.RequestedCreateWorkspaceRecipe(p),
          RequestedStoreMemory: (p) =>
            TeamSlackAgentHostMessage.RequestedStoreMemory(p),
          RequestedForgetMemory: (p) =>
            TeamSlackAgentHostMessage.RequestedForgetMemory(p),
          RequestedRestoreMemory: (p) =>
            TeamSlackAgentHostMessage.RequestedRestoreMemory(p)
        }
      }),
      Dialog(h, {
        key: `slack-encryption-consent-dialog-${props.teamId}`,
        open: model.pendingSlackConsent !== null,
        onClose: TeamSlackAgentHostMessage.CancelledSlackEncryptionConsent(),
        title: "Connect Workspace to Slack",
        hideHeader: true,
        size: "md",
        testId: "slack-encryption-consent-dialog",
        children: EncryptionTierConsentModal(h, {
          open: model.pendingSlackConsent !== null,
          fromTier: "e2ee_pq",
          toTier: "pro_cloud_cmek",
          targetSurface: "Slack",
          submitting: model.busy,
          testId: "slack-encryption-consent-modal",
          onCancel: TeamSlackAgentHostMessage.CancelledSlackEncryptionConsent(),
          onConfirm: TeamSlackAgentHostMessage.ConfirmedSlackEncryptionConsent()
        })
      })
    )
  }
})
