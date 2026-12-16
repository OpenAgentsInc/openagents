import { Route } from "effect/ui"
import { Schema } from "effect"

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Lander: Route.make("/lander"),
  PsionicCode: Route.make("/psionic-code"),
  PsionicCodeMinimal: Route.make("/psionic-code/minimal"),
  PsionicCodeChangelog: Route.make("/psionic-code/changelog"),
  Dashboard: Route.make("/dashboard"),
  Console: Route.make("/console"),
  Models: Route.make("/models"),
  Markets: Route.make("/markets"),
  ModelDetail: Route.make("/models/:slug", { params: { slug: Schema.String } }),
  Playground: Route.make("/playground"),
  Swarm: Route.make("/swarm"),
  Status: Route.make("/status"),
  Stats: Route.make("/stats"),
  Download: Route.make("/download"),
  Changelog: Route.make("/changelog"),
  ChangelogPsionicCode: Route.make("/changelog/psionic-code"),
  BlogIndex: Route.make("/blog"),
  BlogPost: Route.make("/blog/:slug", { params: { slug: Schema.String } }),
  PublicProjectsIndex: Route.make("/p"),
  PublicTeam: Route.make("/p/:teamSlug", { params: { teamSlug: Schema.String } }),
  PublicProject: Route.make("/p/:teamSlug/:projectSlug", {
    params: { teamSlug: Schema.String, projectSlug: Schema.String }
  }),
  OpenAgentsPublicTeam: Route.make("/openagents"),
  OpenAgentsPublicProject: Route.make("/openagents/:projectSlug", {
    params: { projectSlug: Schema.String }
  }),
  Sarah: Route.make("/sarah"),
  SarahPrivate: Route.make("/sarah-private"),
  SarahSession: Route.make("/sarah/:sessionToken", {
    params: { sessionToken: Schema.String }
  }),
  Quantum: Route.make("/quantum"),
  QuantumSession: Route.make("/quantum/:sessionToken", {
    params: { sessionToken: Schema.String }
  }),
  Login: Route.make("/login", {
    search: {
      next: Schema.optional(Schema.String),
      return_to: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String)
    }
  }),
  Claim: Route.make("/claim"),
  Activate: Route.make("/activate", {
    search: {
      code: Schema.optional(Schema.String),
      team: Schema.optional(Schema.String)
    }
  }),
  ChatIndex: Route.make("/chat"),
  Conversation: Route.make("/chat/:id", { params: { id: Schema.String } }),
  LegacyConversation: Route.make("/c/:id", { params: { id: Schema.String } }),
  Projects: Route.make("/projects"),
  ProjectWorkspace: Route.make("/projects/:id", { params: { id: Schema.String } }),
  Inbox: Route.make("/inbox"),
  Teams: Route.make("/teams"),
  TeamDocs: Route.make("/teams/:teamId/docs", { params: { teamId: Schema.String } }),
  TeamDoc: Route.make("/teams/:teamId/docs/:docId", {
    params: { teamId: Schema.String, docId: Schema.String }
  }),
  Environments: Route.make("/environments"),
  Mesh: Route.make("/mesh"),
  MeshTab: Route.make("/mesh/:tab", { params: { tab: Schema.String } }),
  Earn: Route.make("/earn"),
  Settings: Route.make("/settings"),
  SettingsAccounts: Route.make("/settings/accounts"),
  SettingsApiKeys: Route.make("/settings/api-keys"),
  SettingsBilling: Route.make("/settings/billing"),
  SettingsMembers: Route.make("/settings/members"),
  SettingsWorkspaces: Route.make("/settings/workspaces"),
  SettingsRateLimits: Route.make("/settings/rate-limits"),
  SettingsPrivacy: Route.make("/settings/privacy"),
  SettingsConnectors: Route.make("/settings/connectors"),
  SettingsNotifications: Route.make("/settings/notifications"),
  SettingsVoice: Route.make("/settings/voice"),
  SettingsUsage: Route.make("/settings/usage"),
  SettingsKeybindings: Route.make("/settings/keybindings"),
  SettingsDiagnostics: Route.make("/settings/diagnostics"),
  SettingsCatchAll: Route.make("/settings/*"),
  Library: Route.make("/library"),
  LibraryGroup: Route.make("/library/:group", { params: { group: Schema.String } }),
  LibraryComponent: Route.make("/library/:group/:component", {
    params: { group: Schema.String, component: Schema.String }
  }),
  LibraryStory: Route.make("/library/:group/:component/:story", {
    params: { group: Schema.String, component: Schema.String, story: Schema.String }
  }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
