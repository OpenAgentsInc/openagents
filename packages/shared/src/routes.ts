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
  Login: Route.make("/login", {
    search: {
      next: Schema.optional(Schema.String),
      return_to: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String)
    }
  }),
  Claim: Route.make("/claim", {
    search: {
      auto_claim: Schema.optional(Schema.String)
    }
  }),
  Activate: Route.make("/activate", {
    search: {
      code: Schema.optional(Schema.String),
      team: Schema.optional(Schema.String)
    }
  }),
  ChatIndex: Route.make("/chat"),
  Conversation: Route.make("/chat/:id", { params: { id: Schema.String } }),
  LegacyConversation: Route.make("/c/:id", { params: { id: Schema.String } }),
  SharedSession: Route.make("/s/:shareId", { params: { shareId: Schema.String } }),
  Inbox: Route.make("/inbox"),
  Teams: Route.make("/teams"),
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
  SettingsNotifications: Route.make("/settings/notifications"),
  SettingsExtensions: Route.make("/settings/extensions"),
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
  Explorer: Route.make("/explorer", {
    search: {
      q: Schema.optional(Schema.String),
      family: Schema.optional(Schema.String),
      rail: Schema.optional(Schema.String),
      unconfirmed: Schema.optional(Schema.String),
      cursor: Schema.optional(Schema.String)
    }
  }),
  ExplorerTx: Route.make("/explorer/tx/:txId", { params: { txId: Schema.String } }),
  ExplorerActor: Route.make("/explorer/actor/:actorId", { params: { actorId: Schema.String } }),
  ExplorerArtifact: Route.make("/explorer/artifact/:artifactKey", {
    params: { artifactKey: Schema.String }
  }),
  ExplorerArtifactWildcard: Route.make("/explorer/artifact/*"),
  Plugins: Route.make("/plugins"),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type

export type ParsedOpenAgentsDeepLink =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "project_thread"; readonly projectId: string; readonly conversationId: string }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "settings"; readonly section?: string | undefined }
  | { readonly kind: "environments" }
  | { readonly kind: "machine"; readonly hostId: string }
  | {
      readonly kind: "pair"
      readonly code?: string | undefined
      readonly localOrigin?: string | undefined
      readonly endpointId?: string | undefined
    }
  | { readonly kind: "unknown" }

export const parseOpenAgentsDeepLink = (rawUrl: string): ParsedOpenAgentsDeepLink => {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return { kind: "unknown" }
  const normalized = trimmed.startsWith("openagents://")
    ? trimmed
    : trimmed.startsWith("/")
      ? `openagents://${trimmed.replace(/^\/+/, "")}`
      : trimmed
  if (!normalized.toLowerCase().startsWith("openagents://")) {
    return { kind: "unknown" }
  }
  const rest = normalized.slice("openagents://".length).split(/[?#]/)[0] ?? ""
  const segments = rest
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (segments.length === 0) return { kind: "unknown" }

  const decodeSeg = (seg: string): string => {
    try {
      return decodeURIComponent(seg)
    } catch {
      return seg
    }
  }

  if (segments[0] === "chat" && segments.length >= 2) {
    return { kind: "conversation", conversationId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "projects" && segments.length >= 4 && segments[2] === "threads") {
    return {
      kind: "project_thread",
      projectId: decodeSeg(segments[1]!),
      conversationId: decodeSeg(segments[3]!)
    }
  }
  if (segments[0] === "projects" && segments.length >= 2) {
    return { kind: "project", projectId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "settings") {
    return {
      kind: "settings",
      ...(segments[1] ? { section: decodeSeg(segments[1]) } : {})
    }
  }
  if (segments[0] === "environments") {
    return { kind: "environments" }
  }
  if (segments[0] === "machines" && segments.length >= 2) {
    return { kind: "machine", hostId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "pair") {
    const queryPart = normalized.includes("?") ? normalized.slice(normalized.indexOf("?") + 1).split("#")[0] ?? "" : ""
    const params = new URLSearchParams(queryPart)
    const code = params.get("code")?.trim() || undefined
    const localOrigin = params.get("localOrigin")?.trim() || undefined
    const endpointId = params.get("endpointId")?.trim() || undefined
    return {
      kind: "pair",
      ...(code ? { code } : {}),
      ...(localOrigin ? { localOrigin } : {}),
      ...(endpointId ? { endpointId } : {})
    }
  }
  return { kind: "unknown" }
}

