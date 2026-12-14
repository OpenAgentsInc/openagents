import { Schema } from "effect"
import { RuntimeHealthCheckResult } from "@openagentsinc/shared/agent-runtimes.ts"
import { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MobilePushDevicePublic,
  type MobilePushSettingsResult,
  normalizeNotificationPreferences
} from "@openagentsinc/shared/mobile-notifications.ts"
import { OtlpExportConfig } from "@openagentsinc/shared/diagnostics.ts"
import { ProjectMcpAuthMode } from "@openagentsinc/shared/project-connectors.ts"
import {
  ProviderAccountPublic,
  ProviderOAuthCallbackMode,
  ProviderOAuthKind
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProjectRecord,
  ProjectThreadSummary,
  ProjectWorkspaceBundle,
  TeamsListResponse,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import { ProjectWorkflowsSnapshot } from "@openagentsinc/shared/workflows.ts"

export const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

// ---- Auth & Control Plane Health Wire Envelopes ----

export const AuthMeWireSchema = Schema.Struct({
  authenticated: Schema.optional(Schema.Boolean),
  signedIn: Schema.optional(Schema.Boolean),
  isAdmin: Schema.optional(Schema.Boolean),
  apiConsoleOnly: Schema.optional(Schema.Boolean),
  apiConsoleLaunch: Schema.optional(Schema.Boolean),
  simpleDec14Launch: Schema.optional(Schema.Boolean),
  launchStarterClaimed: Schema.optional(Schema.Boolean),
  thirdPartyLinked: Schema.optional(Schema.Boolean),
  needsThirdPartyLink: Schema.optional(Schema.Boolean),
  mode: Schema.optional(Schema.String),
  workosEnabled: Schema.optional(Schema.Boolean),
  principal: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        accountId: Schema.optional(Schema.NullOr(Schema.String)),
        label: Schema.optional(Schema.NullOr(Schema.String)),
        email: Schema.optional(Schema.NullOr(Schema.String))
      })
    )
  ),
  github: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        connected: Schema.optional(Schema.Boolean),
        needsReauth: Schema.optional(Schema.Boolean),
        login: Schema.optional(Schema.NullOr(Schema.String)),
        scopes: Schema.optional(Schema.Array(Schema.String))
      })
    )
  )
})

export const HealthWireSchema = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  controlPlaneOk: Schema.optional(Schema.Boolean),
  storageMode: Schema.optional(Schema.String),
  backendMode: Schema.optional(Schema.String),
  worker: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        label: Schema.optional(Schema.String)
      })
    )
  ),
  activeSessions: Schema.optional(Schema.Number),
  cachedRepos: Schema.optional(Schema.Array(Schema.String))
})

// ---- Workspace & Teams/Projects Wire Envelopes ----

export const EnvironmentsEnvelopeSchema = Schema.Struct({
  environments: Schema.optional(Schema.Array(SandboxEnvironment)),
  cachedRepos: Schema.optional(Schema.Array(Schema.String))
})

export const ConversationsEnvelopeSchema = Schema.Struct({
  conversations: Schema.optional(Schema.Array(ConversationSummary))
})

export const TeamsEnvelopeSchema = Schema.Struct({
  teams: Schema.optional(TeamsListResponse.fields.teams),
  pendingInvitations: Schema.optional(TeamsListResponse.fields.pendingInvitations)
})

export const ProjectsEnvelopeSchema = Schema.Struct({
  projects: Schema.optional(Schema.Array(ProjectRecord))
})

export const ProjectWorkspaceEnvelopeSchema = Schema.Struct({
  workspace: Schema.optional(Schema.NullOr(ProjectWorkspaceBundle))
})

export const ProjectMcpConnectorRawWireSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  enabled: Schema.Boolean,
  authMode: ProjectMcpAuthMode,
  hasToken: Schema.optional(Schema.Boolean),
  hasBearerToken: Schema.optional(Schema.Boolean),
  hasOAuthToken: Schema.optional(Schema.Boolean),
  hasRefreshToken: Schema.optional(Schema.Boolean),
  protocolPreference: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  updatedAtMs: Schema.optional(Schema.Number)
})

export const ProjectMcpConnectorsWireSchema = Schema.Struct({
  connectors: Schema.optional(Schema.Array(Schema.Unknown))
})

export const ProjectMcpToolsWireSchema = Schema.Struct({
  tools: Schema.optional(Schema.Array(JsonRecordSchema)),
  authRequired: Schema.optional(Schema.Array(JsonRecordSchema)),
  errors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        connectorId: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String)
      })
    )
  )
})

export const ProjectWorkflowsPartialWireSchema = Schema.Struct({
  projectId: Schema.optional(Schema.String),
  workflows: Schema.optional(ProjectWorkflowsSnapshot.fields.workflows),
  runs: Schema.optional(ProjectWorkflowsSnapshot.fields.runs),
  openQuestions: Schema.optional(ProjectWorkflowsSnapshot.fields.openQuestions),
  deliveries: Schema.optional(ProjectWorkflowsSnapshot.fields.deliveries),
  error: Schema.optional(Schema.NullOr(Schema.String))
})

// ---- Mobile Push Wire Envelopes ----

export const NotificationPreferencesPartialWireSchema = Schema.Struct({
  notificationsEnabled: Schema.optional(Schema.Boolean),
  liveActivitiesEnabled: Schema.optional(Schema.Boolean),
  notifyOnApproval: Schema.optional(Schema.Boolean),
  notifyOnQuestion: Schema.optional(Schema.Boolean),
  notifyOnCompletion: Schema.optional(Schema.Boolean),
  notifyOnFailure: Schema.optional(Schema.Boolean),
  quietHoursEnabled: Schema.optional(Schema.Boolean),
  quietHoursStartMinute: Schema.optional(Schema.Number),
  quietHoursEndMinute: Schema.optional(Schema.Number),
  utcOffsetMinutes: Schema.optional(Schema.Number),
  timezone: Schema.optional(Schema.String)
})

export const MobilePushSettingsWireSchema = Schema.Struct({
  preferences: Schema.optional(NotificationPreferencesPartialWireSchema),
  devices: Schema.optional(Schema.Array(MobilePushDevicePublic)),
  updatedAtMs: Schema.optional(Schema.Number)
})

export const normalizeMobilePushSettingsWire = (
  raw: typeof MobilePushSettingsWireSchema.Type,
  fallbackDevices: ReadonlyArray<MobilePushDevicePublic> = []
): MobilePushSettingsResult => ({
  preferences: normalizeNotificationPreferences(
    DEFAULT_NOTIFICATION_PREFERENCES,
    raw.preferences
  ),
  devices: raw.devices !== undefined ? [...raw.devices] : [...fallbackDevices],
  updatedAtMs: typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now()
})

// ---- Provider Accounts, Runtimes, Diagnostics & Briefings Wire Envelopes ----

export const ProviderAccountsListWireSchema = Schema.Struct({
  accounts: Schema.optional(Schema.Array(Schema.Unknown)),
  checkedAtMs: Schema.optional(Schema.Number)
})

export const StartProviderOAuthWireSchema = Schema.Struct({
  flowId: Schema.String,
  provider: ProviderOAuthKind,
  authorizeUrl: Schema.String,
  redirectUri: Schema.String,
  callbackMode: ProviderOAuthCallbackMode,
  expiresAtMs: Schema.Number
})

export const ProviderAccountEnvelopeSchema = Schema.Struct({
  account: ProviderAccountPublic
})

export const RuntimeHealthCheckEnvelopeSchema = Schema.Struct({
  result: RuntimeHealthCheckResult
})

export const DiagnosticsOtlpEnvelopeSchema = Schema.Struct({
  otlp: OtlpExportConfig
})

export const MuteBriefingTopicWireSchema = Schema.Struct({
  topic: Schema.optional(Schema.String),
  mutedItems: Schema.optional(Schema.Number)
})

export const RunBriefingsNowWireSchema = Schema.Struct({
  ingestedCount: Schema.optional(Schema.Number),
  sourcesChecked: Schema.optional(Schema.Number)
})

// ---- Sovereign Identity Wire Envelopes ----

export const UpdateDataRightsWireSchema = Schema.Struct({
  dataRights: Schema.optional(
    Schema.Struct({
      ownerEncryptedDefault: Schema.optional(Schema.Boolean),
      allowRedactedEvalSharing: Schema.optional(Schema.Boolean)
    })
  )
})

export const AtifExportEnvelopeSchema = Schema.Struct({
  bundle: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        canonicalDigestSha256: Schema.optional(Schema.String),
        traceCount: Schema.optional(Schema.Number)
      })
    )
  )
})

export const NipAgentExportEnvelopeSchema = Schema.Struct({
  definition: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        digestSha256: Schema.optional(Schema.String)
      })
    )
  )
})

export const Nip98SignInWireSchema = Schema.Struct({
  npub: Schema.optional(Schema.String)
})

// ---- Session & Team/Project Command Envelopes ----

export const ConversationCreatedEnvelopeSchema = Schema.Struct({
  conversation: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String)
    })
  )
})

export const EnvironmentSavedEnvelopeSchema = Schema.Struct({
  environment: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String)
    })
  )
})

export const MagicVerifyEnvelopeSchema = Schema.Struct({
  next: Schema.optional(Schema.Unknown)
})

export const DesktopTokenEnvelopeSchema = Schema.Struct({
  command: Schema.optional(Schema.String),
  origin: Schema.optional(Schema.String),
  expiresAtMs: Schema.optional(Schema.Number)
})

export const TeamEnvelopeSchema = Schema.Struct({
  team: Schema.optional(TeamSummary)
})

export const InviteTeamMemberEnvelopeSchema = Schema.Struct({
  kind: Schema.optional(Schema.Literals(["added", "invited"])),
  emailDelivered: Schema.optional(Schema.Boolean),
  emailError: Schema.optional(Schema.NullOr(Schema.String))
})

export const ProjectEnvelopeSchema = Schema.Struct({
  project: Schema.optional(ProjectRecord)
})

export const ThreadEnvelopeSchema = Schema.Struct({
  thread: Schema.optional(ProjectThreadSummary)
})

export const RequiredThreadEnvelopeSchema = Schema.Struct({
  thread: ProjectThreadSummary
})

export const AuthorizeUrlEnvelopeSchema = Schema.Struct({
  authorizeUrl: Schema.optional(Schema.String)
})

export const MultiModelLaunchEnvelopeSchema = Schema.Struct({
  launched: Schema.optional(Schema.Unknown)
})
