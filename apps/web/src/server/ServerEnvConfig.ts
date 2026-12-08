// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted env configuration for source control, OAuth connectors, and Slack server services #14523).
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect"

const optString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const t = v.trim()
        return t.length > 0 ? Option.some(t) : Option.none()
      })
    )
  )

const optRedacted = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const t = Redacted.value(r).trim()
        return t.length > 0 ? Option.some(Redacted.make(t)) : Option.none()
      })
    )
  )

const firstString = (names: ReadonlyArray<string>): Config.Config<Option.Option<string>> =>
  Config.all(names.map(optString)).pipe(
    Config.map((opts) => {
      for (const o of opts) {
        if (Option.isSome(o)) return o
      }
      return Option.none()
    })
  )

const firstRedacted = (
  names: ReadonlyArray<string>
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.all(names.map(optRedacted)).pipe(
    Config.map((opts) => {
      for (const o of opts) {
        if (Option.isSome(o)) return o
      }
      return Option.none()
    })
  )

const toEnvRecord = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

// ---------------------------------------------------------------------------
// Source Control & Issue Tracker Env Config
// ---------------------------------------------------------------------------

export interface SourceControlEnvConfig {
  readonly githubToken: Option.Option<Redacted.Redacted<string>>
  readonly gitlabToken: Option.Option<Redacted.Redacted<string>>
  readonly gitlabHost: string
  readonly gitlabWebhookSecret: Option.Option<Redacted.Redacted<string>>
  readonly linearApiKey: Option.Option<Redacted.Redacted<string>>
  readonly linearTeamKey: string
  readonly jiraApiToken: Option.Option<Redacted.Redacted<string>>
  readonly jiraEmail: Option.Option<string>
  readonly jiraSite: Option.Option<string>
  readonly jiraProjectKey: string
}

export const sourceControlEnvConfig: Config.Config<SourceControlEnvConfig> = Config.all({
  githubToken: firstRedacted(["GITHUB_TOKEN", "GH_TOKEN"]),
  gitlabToken: firstRedacted(["GITLAB_TOKEN", "OA_GITLAB_TOKEN"]),
  gitlabHost: optString("GITLAB_HOST").pipe(Config.map((o) => Option.getOrElse(o, () => "gitlab.com"))),
  gitlabWebhookSecret: firstRedacted(["OA_GITLAB_WEBHOOK_SECRET", "GITLAB_WEBHOOK_SECRET"]),
  linearApiKey: firstRedacted(["LINEAR_API_KEY", "OA_LINEAR_API_KEY"]),
  linearTeamKey: optString("LINEAR_TEAM_KEY").pipe(Config.map((o) => Option.getOrElse(o, () => ""))),
  jiraApiToken: firstRedacted(["JIRA_API_TOKEN", "OA_JIRA_API_TOKEN"]),
  jiraEmail: firstString(["JIRA_EMAIL", "OA_JIRA_EMAIL"]),
  jiraSite: firstString(["JIRA_SITE", "OA_JIRA_SITE"]),
  jiraProjectKey: optString("JIRA_PROJECT_KEY").pipe(Config.map((o) => Option.getOrElse(o, () => "")))
})

export const loadSourceControlEnvConfigEffect = (
  env: NodeJS.ProcessEnv = process.env
): Effect.Effect<SourceControlEnvConfig> =>
  sourceControlEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadSourceControlEnvConfig = (
  env: NodeJS.ProcessEnv = process.env
): SourceControlEnvConfig => Effect.runSync(loadSourceControlEnvConfigEffect(env))

// ---------------------------------------------------------------------------
// Scoped OAuth Connector Env Config
// ---------------------------------------------------------------------------

export interface OAuthConnectorCredentialsConfig {
  readonly clientId: Option.Option<string>
  readonly clientSecret: Option.Option<Redacted.Redacted<string>>
}

export const makeOAuthConnectorEnvConfig = (
  provider: string
): Config.Config<OAuthConnectorCredentialsConfig> => {
  const upper = provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
  const idKeys =
    provider === "google_drive" || provider === "google_workspace" || provider === "google_docs" || provider === "google"
      ? ["OA_OAUTH_GOOGLE_CLIENT_ID", "OA_CONSUMER_OAUTH_GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_ID"]
      : provider === "dropbox"
        ? ["OA_OAUTH_DROPBOX_CLIENT_ID", "OA_CONSUMER_OAUTH_DROPBOX_CLIENT_ID", "DROPBOX_APP_KEY"]
        : [`OA_OAUTH_${upper}_CLIENT_ID`, `OA_CONSUMER_OAUTH_${upper}_CLIENT_ID`]
  const secretKeys =
    provider === "google_drive" || provider === "google_workspace" || provider === "google_docs" || provider === "google"
      ? [
          "OA_OAUTH_GOOGLE_CLIENT_SECRET",
          "OA_CONSUMER_OAUTH_GOOGLE_CLIENT_SECRET",
          "GOOGLE_CLIENT_SECRET"
        ]
      : provider === "dropbox"
        ? [
            "OA_OAUTH_DROPBOX_CLIENT_SECRET",
            "OA_CONSUMER_OAUTH_DROPBOX_CLIENT_SECRET",
            "DROPBOX_APP_SECRET"
          ]
        : [`OA_OAUTH_${upper}_CLIENT_SECRET`, `OA_CONSUMER_OAUTH_${upper}_CLIENT_SECRET`]
  return Config.all({
    clientId: firstString(idKeys),
    clientSecret: firstRedacted(secretKeys)
  })
}

export const loadOAuthConnectorEnvConfig = (
  provider: string,
  env: NodeJS.ProcessEnv = process.env
): OAuthConnectorCredentialsConfig =>
  Effect.runSync(
    makeOAuthConnectorEnvConfig(provider)
      .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
      .pipe(Effect.orDie)
  )

// ---------------------------------------------------------------------------
// Slack Agent Env Config
// ---------------------------------------------------------------------------

export interface SlackAgentEnvConfig {
  readonly cursorSecret: Redacted.Redacted<string>
  readonly botToken: Option.Option<Redacted.Redacted<string>>
  readonly appToken: Option.Option<Redacted.Redacted<string>>
  readonly signingSecret: Option.Option<Redacted.Redacted<string>>
  readonly clientId: Option.Option<string>
  readonly clientSecret: Option.Option<Redacted.Redacted<string>>
}

export const slackAgentEnvConfig: Config.Config<SlackAgentEnvConfig> = Config.all({
  cursorSecret: optRedacted("OA_SESSION_SECRET").pipe(
    Config.map((o) => Option.getOrElse(o, () => Redacted.make("oa-slack-cursor-secret")))
  ),
  botToken: firstRedacted(["OA_SLACK_BOT_TOKEN", "SLACK_BOT_TOKEN"]),
  appToken: firstRedacted(["OA_SLACK_APP_TOKEN", "SLACK_APP_TOKEN"]),
  signingSecret: firstRedacted(["OA_SLACK_SIGNING_SECRET", "SLACK_SIGNING_SECRET"]),
  clientId: firstString(["OA_SLACK_CLIENT_ID", "SLACK_CLIENT_ID"]),
  clientSecret: firstRedacted(["OA_SLACK_CLIENT_SECRET", "SLACK_CLIENT_SECRET"])
})

export const loadSlackAgentEnvConfigEffect = (
  env: NodeJS.ProcessEnv = process.env
): Effect.Effect<SlackAgentEnvConfig> =>
  slackAgentEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadSlackAgentEnvConfig = (
  env: NodeJS.ProcessEnv = process.env
): SlackAgentEnvConfig => Effect.runSync(loadSlackAgentEnvConfigEffect(env))
