/**
 * Layer 8 — Standalone CLI subcommands for OpenAgents Cloud Control-Plane API (`psi cloud ...`, `#14942`).
 *
 * Subcommands:
 *   psi cloud whoami [--json]
 *   psi cloud status [--json]
 *   psi cloud teams [--json]
 *   psi cloud team <slug-or-id> [--json]
 *   psi cloud envs [--json]
 *   psi cloud env <name-or-id> [--json]
 *   psi cloud hosts [--json]
 *   psi cloud conversations [--limit N] [--json]
 *   psi cloud use <team-slug-or-id> [--env <env-name-or-id>] [--json]
 *   psi cloud unbind [--json]
 *   psi cloud api <GET|POST|PATCH|PUT|DELETE> <path> [--data <json>] [--json]
 */
import * as Effect from "effect/Effect"
import {
  bindWorkspaceToCloudTeam,
  callOpenAgentsApi,
  clearWorkspaceCloudBinding,
  fetchCloudStatusSummary,
  getCloudEnvironment,
  getCloudTeam,
  listCloudConversations,
  listCloudEnvironments,
  listCloudHostEnvironments,
  listCloudTeams,
  type CloudApiClientOptions,
  type CloudApiMethod
} from "../cloud/openagentsApi.ts"

const VALID_METHODS = new Set<CloudApiMethod>(["GET", "POST", "PATCH", "PUT", "DELETE"])

export interface RunCloudCliOptions extends CloudApiClientOptions {
  readonly cwd?: string | undefined
  readonly stdout?: ((text: string) => void) | undefined
  readonly stderr?: ((text: string) => void) | undefined
  readonly runEffect?: (<A>(eff: Effect.Effect<A>) => Promise<A>) | undefined
}

const CLOUD_HELP = `Usage: psi cloud <command> [options]

Inspect and bind OpenAgents Cloud teams, environments, hosts, conversations, and APIs.

Commands:
  whoami [--json]                         Show signed-in account, GitHub login, and USD credits
  status [--json]                         Show cloud login + current workspace .openagents/cloud.json binding
  teams [--json]                          List teams accessible to your OpenAgents Cloud account
  team <slug-or-id> [--json]              Inspect a team, its members, and its default environment
  envs [--json]                           List sandbox environments and attached repositories
  env <name-or-id> [--json]               Inspect a single sandbox environment and its repos
  hosts [--json]                          List registered desktop/remote host environments
  conversations [--limit N] [--json]      List recent OpenAgents Cloud conversations
  use <team> [--env <env>] [--json]       Bind this workspace (.openagents/cloud.json) to a team & environment
  unbind [--json]                         Remove .openagents/cloud.json workspace binding
  sync <enable|disable|status> [--json]   Toggle opt-in OA3E v3 SessionHost -> Cloud mirroring
  api <METHOD> <path> [--data <json>]     Send an authenticated request to the OpenAgents API

Examples:
  psi cloud teams
  psi cloud team graphene-grotto --json
  psi cloud use graphene-grotto
  psi cloud api GET /api/auth/me --json
`

interface ParsedFlags {
  readonly positionals: ReadonlyArray<string>
  readonly json: boolean
  readonly envSelector?: string | undefined
  readonly data?: string | undefined
  readonly limit?: number | undefined
  readonly syncKey?: string | undefined
}

function parseCloudFlags(args: ReadonlyArray<string>): ParsedFlags {
  const positionals: Array<string> = []
  let json = false
  let envSelector: string | undefined
  let data: string | undefined
  let limit: number | undefined
  let syncKey: string | undefined

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!
    if (tok === "--json") {
      json = true
    } else if (tok === "--env" && args[i + 1]) {
      envSelector = args[++i]
    } else if (tok.startsWith("--env=")) {
      envSelector = tok.slice(6)
    } else if ((tok === "--data" || tok === "-d") && args[i + 1]) {
      data = args[++i]
    } else if (tok.startsWith("--data=")) {
      data = tok.slice(7)
    } else if ((tok === "--sync-key" || tok === "--import-key") && args[i + 1]) {
      syncKey = args[++i]
    } else if (tok.startsWith("--sync-key=")) {
      syncKey = tok.slice(11)
    } else if (tok.startsWith("--import-key=")) {
      syncKey = tok.slice(13)
    } else if (tok === "--limit" && args[i + 1]) {
      const n = Number(args[++i])
      if (Number.isFinite(n) && n > 0) limit = Math.floor(n)
    } else if (tok.startsWith("--limit=")) {
      const n = Number(tok.slice(8))
      if (Number.isFinite(n) && n > 0) limit = Math.floor(n)
    } else if (tok === "--") {
      positionals.push(...args.slice(i + 1))
      break
    } else {
      positionals.push(tok)
    }
  }
  return { positionals, json, envSelector, data, limit, syncKey }
}

type CloudErrShape = {
  readonly code: string
  readonly message: string
  readonly status?: number | undefined
}

const matchCloudEffect = <A>(
  eff: Effect.Effect<A, CloudErrShape>
): Effect.Effect<
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: CloudErrShape }
> =>
  eff.pipe(
    Effect.match({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (error) => ({ ok: false as const, error })
    })
  )

export const runCloudCliEffect = (
  argv: ReadonlyArray<string>,
  options: RunCloudCliOptions = {}
): Effect.Effect<number> =>
  Effect.gen(function* () {
    const out = options.stdout ?? ((t: string) => process.stdout.write(t))
    const err = options.stderr ?? ((t: string) => process.stderr.write(t))
    const cwd = options.cwd ?? process.cwd()

    const parsed = parseCloudFlags(argv)
    const sub = parsed.positionals[0]?.trim().toLowerCase() ?? "help"
    const rest = parsed.positionals.slice(1)

    if (sub === "help" || sub === "--help" || sub === "-h") {
      out(CLOUD_HELP)
      return 0
    }

    const emitError = (error: CloudErrShape): number => {
      if (parsed.json) {
        out(`${JSON.stringify({ ok: false, error }, null, 2)}\n`)
      } else {
        err(`OpenAgents Cloud error (${error.code}): ${error.message}\n`)
      }
      return 1
    }

    if (sub === "whoami" || sub === "status") {
      const status = yield* Effect.promise(() => fetchCloudStatusSummary(cwd, options))
      if (parsed.json) {
        out(`${JSON.stringify({ ok: status.whoami.loggedIn, ...status }, null, 2)}\n`)
        return status.whoami.loggedIn ? 0 : 1
      }
      const w = status.whoami
      const { formatOpenAgentsOriginForDisplay, formatOpenAgentsWhoamiLines } =
        yield* Effect.promise(() => import("../auth/openagentsAuth.ts"))
      const displayOrigin = formatOpenAgentsOriginForDisplay(w.origin, w.originOverride)
      if (!w.loggedIn) {
        out(`Not logged in to ${displayOrigin}. Run 'psi login'.\n`)
        return 1
      }
      const lines = formatOpenAgentsWhoamiLines(w)
      if (sub === "status") {
        if (status.binding) {
          lines.push(
            `Team:    ${status.binding.teamName} (${status.binding.teamSlug} · ${status.binding.teamId})`
          )
          if (status.binding.environmentId) {
            lines.push(
              `Env:     ${status.binding.environmentName ?? status.binding.environmentId} (${status.binding.environmentId})`
            )
          }
          if (status.binding.repos.length > 0) {
            lines.push(`Repos:   ${status.binding.repos.map((r) => r.slug).join(", ")}`)
          }
        } else {
          lines.push(`Team:    (unbound — run 'psi cloud use <team-slug>')`)
        }
      }
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (sub === "teams") {
      const res = yield* matchCloudEffect(listCloudTeams(options))
      if (!res.ok) return emitError(res.error)
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, teams: res.value }, null, 2)}\n`)
        return 0
      }
      if (res.value.length === 0) {
        out("No OpenAgents teams found for this account.\n")
        return 0
      }
      for (const t of res.value) {
        out(
          `${t.slug.padEnd(20)} ${t.name} (${t.role ?? "member"}, ${t.plan ?? "free"}, id=${t.id})\n`
        )
      }
      return 0
    }

    if (sub === "team") {
      const selector = rest[0]
      if (!selector) {
        err("Usage: psi cloud team <slug-or-id> [--json]\n")
        return 2
      }
      const res = yield* matchCloudEffect(getCloudTeam(selector, options))
      if (!res.ok) return emitError(res.error)
      const { team, members } = res.value
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, ...res.value }, null, 2)}\n`)
        return 0
      }
      const lines = [
        `Team:        ${team.name} (${team.slug})`,
        `ID:          ${team.id}`,
        `Plan:        ${team.plan ?? "free"} (${team.visibility ?? "private"})`,
        ...(team.description ? [`Description: ${team.description}`] : []),
        ...(team.defaultEnvironmentId ? [`Default Env: ${team.defaultEnvironmentId}`] : []),
        `Members (${members.length}): ${members.map((m) => `${m.email ?? m.displayName ?? m.accountId} [${m.role}]`).join(", ")}`
      ]
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (sub === "envs" || sub === "environments") {
      const res = yield* matchCloudEffect(listCloudEnvironments(options))
      if (!res.ok) return emitError(res.error)
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, environments: res.value }, null, 2)}\n`)
        return 0
      }
      if (res.value.length === 0) {
        out("No sandbox environments found.\n")
        return 0
      }
      for (const e of res.value) {
        const repos = e.repos.length > 0 ? ` repos=[${e.repos.map((r) => r.slug).join(", ")}]` : ""
        out(`${e.name.padEnd(20)} id=${e.id}${e.teamId ? ` team=${e.teamId}` : ""}${repos}\n`)
      }
      return 0
    }

    if (sub === "env" || sub === "environment") {
      const selector = rest[0]
      if (!selector) {
        err("Usage: psi cloud env <name-or-id> [--json]\n")
        return 2
      }
      const res = yield* matchCloudEffect(getCloudEnvironment(selector, options))
      if (!res.ok) return emitError(res.error)
      const e = res.value
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, environment: e }, null, 2)}\n`)
        return 0
      }
      const lines = [
        `Environment: ${e.name}`,
        `ID:          ${e.id}`,
        ...(e.teamId ? [`Team ID:     ${e.teamId}`] : []),
        ...(e.image ? [`Image:       ${e.image}`] : []),
        ...(e.description ? [`Description: ${e.description}`] : []),
        `Repos (${e.repos.length}):  ${e.repos.length > 0 ? e.repos.map((r) => `${r.slug}@${r.ref ?? "main"}`).join(", ") : "(none)"}`
      ]
      out(`${lines.join("\n")}\n`)
      return 0
    }

    if (sub === "hosts") {
      const res = yield* matchCloudEffect(listCloudHostEnvironments(options))
      if (!res.ok) return emitError(res.error)
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, hosts: res.value }, null, 2)}\n`)
        return 0
      }
      if (res.value.length === 0) {
        out("No registered desktop/remote hosts found.\n")
        return 0
      }
      for (const h of res.value) {
        out(
          `${h.online ? "ONLINE " : "offline"} ${h.display_name} (${h.os ?? "unknown"}, workspaces=${h.workspaces.length})\n`
        )
      }
      return 0
    }

    if (sub === "conversations" || sub === "sessions") {
      const res = yield* matchCloudEffect(listCloudConversations({ limit: parsed.limit }, options))
      if (!res.ok) return emitError(res.error)
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, conversations: res.value }, null, 2)}\n`)
        return 0
      }
      if (res.value.length === 0) {
        out("No cloud conversations found.\n")
        return 0
      }
      for (const c of res.value) {
        out(`${c.id}  ${c.title ?? "(untitled)"}${c.workspace ? `  [${c.workspace}]` : ""}\n`)
      }
      return 0
    }

    if (sub === "use") {
      const teamSelector = rest[0]
      if (!teamSelector) {
        err("Usage: psi cloud use <team-slug-or-id> [--env <env-name-or-id>] [--json]\n")
        return 2
      }
      const res = yield* matchCloudEffect(
        bindWorkspaceToCloudTeam({ cwd, teamSelector, envSelector: parsed.envSelector }, options)
      )
      if (!res.ok) return emitError(res.error)
      const { binding, filePath } = res.value
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, filePath, binding }, null, 2)}\n`)
        return 0
      }
      out(
        `Bound workspace to ${binding.teamName} (${binding.teamSlug})` +
          (binding.environmentName ? ` · env: ${binding.environmentName}` : "") +
          `\nSaved: ${filePath}\n`
      )
      return 0
    }

    if (sub === "unbind") {
      const removed = clearWorkspaceCloudBinding(cwd)
      if (parsed.json) {
        out(`${JSON.stringify({ ok: true, removed }, null, 2)}\n`)
        return 0
      }
      out(
        removed
          ? "Removed .openagents/cloud.json workspace binding.\n"
          : "No workspace cloud binding found.\n"
      )
      return 0
    }

    if (sub === "sync") {
      const action = (rest[0] ?? "status").trim().toLowerCase()
      if (
        action !== "enable" &&
        action !== "disable" &&
        action !== "status" &&
        action !== "export-key"
      ) {
        err(
          "Usage: psi cloud sync <enable|disable|status|export-key> [--sync-key <code>] [--json]\n"
        )
        return 2
      }
      const osMod = yield* Effect.promise(() => import("node:os"))
      const homeDir = options.homeDir ?? osMod.homedir()
      const {
        ensureStableOriginHostId,
        formatClientSyncRecoveryCode,
        provisionOrLoadCloudMirrorKey,
        readStoredCloudSyncConfig,
        resolveCloudSyncConfigPath,
        writeStoredCloudSyncConfig
      } = yield* Effect.promise(() => import("./cloudSyncConfig.ts"))
      const { decodeMirrorBase64Url, encodeMirrorBase64Url } = yield* Effect.promise(
        () => import("@openagentsinc/shared/cloud-mirror.ts")
      )

      const existing = readStoredCloudSyncConfig(homeDir)
      const configPath = resolveCloudSyncConfigPath(homeDir)

      if (action === "export-key") {
        if (!existing?.clientSyncSecretBase64Url) {
          return emitError({
            code: "sync_not_configured",
            message: "Enable Cloud Sync first with 'psi cloud sync enable' before exporting a sync key."
          })
        }
        const secretBytes = decodeMirrorBase64Url(existing.clientSyncSecretBase64Url)
        const mirrorBytes = existing.mirrorKeyBase64Url
          ? decodeMirrorBase64Url(existing.mirrorKeyBase64Url)
          : undefined
        const syncKey = formatClientSyncRecoveryCode({
          clientSecret32: secretBytes,
          mirrorKey32: mirrorBytes && mirrorBytes.byteLength === 32 ? mirrorBytes : undefined,
          keyEpoch: existing.keyEpoch
        })
        const syncUri = `psioniccode://sync-key?syncKey=${encodeURIComponent(syncKey)}`
        if (parsed.json) {
          out(
            `${JSON.stringify(
              {
                ok: true,
                keyEpoch: existing.keyEpoch,
                syncKey,
                syncUri
              },
              null,
              2
            )}\n`
          )
          return 0
        }
        out(`Sync key: ${syncKey}\nPair URI: ${syncUri}\n`)
        return 0
      }

      if (action === "status") {
        // Zero network calls when checking local Mode-1 / Mode-2 sync status!
        const enabled = existing?.enabled === true
        const originHostId = ensureStableOriginHostId(existing, homeDir)
        const payload = {
          ok: true,
          enabled,
          mode: enabled ? "cloud_account" : "paired_host",
          e2ee: "OA3E-v3",
          originHostId,
          hostName: existing?.hostName ?? osMod.hostname(),
          keyEpoch: existing?.keyEpoch ?? 1,
          accountId: existing?.accountId ?? null,
          configPath
        }
        if (parsed.json) {
          out(`${JSON.stringify(payload, null, 2)}\n`)
          return 0
        }
        out(
          `Cloud sync: ${enabled ? "enabled (OA3E v3 E2EE)" : "disabled (Mode 1 zero-cloud)"}\n` +
            `Host ID:    ${payload.originHostId} (${payload.hostName})\n` +
            `Key epoch:  ${payload.keyEpoch}\n` +
            `Config:     ${configPath}\n`
        )
        return 0
      }

      if (action === "disable") {
        const originHostId = ensureStableOriginHostId(existing, homeDir)
        const nextConfig = {
          version: 1 as const,
          enabled: false,
          originHostId,
          hostName: existing?.hostName ?? osMod.hostname(),
          ...(existing?.accountId ? { accountId: existing.accountId } : {}),
          ...(existing?.origin ? { origin: existing.origin } : {}),
          keyEpoch: existing?.keyEpoch ?? 1,
          mirrorKeyBase64Url: existing?.mirrorKeyBase64Url ?? "",
          ...(existing?.clientSyncSecretBase64Url
            ? { clientSyncSecretBase64Url: existing.clientSyncSecretBase64Url }
            : {}),
          ...(existing?.prfSaltBase64Url ? { prfSaltBase64Url: existing.prfSaltBase64Url } : {}),
          ...(existing?.credentialId ? { credentialId: existing.credentialId } : {}),
          updatedAt: new Date().toISOString()
        }
        writeStoredCloudSyncConfig(nextConfig, homeDir)
        if (parsed.json) {
          out(
            `${JSON.stringify(
              {
                ok: true,
                enabled: false,
                originHostId,
                configPath
              },
              null,
              2
            )}\n`
          )
          return 0
        }
        out(`Cloud sync disabled for ${originHostId}. Mode 1 sends zero packets to OpenAgents Cloud.\n`)
        return 0
      }

      // action === "enable"
      const { loadValidOpenAgentsAuth, resolveOpenAgentsOrigin } = yield* Effect.promise(
        () => import("../auth/openagentsAuth.ts")
      )
      const env = options.env ?? process.env
      const fetchImpl = options.fetchImpl ?? globalThis.fetch
      const auth = yield* Effect.promise(() =>
        loadValidOpenAgentsAuth({ env, homeDir, fetchImpl })
      )
      if (!auth) {
        return emitError({
          code: "auth_required",
          message: "Log in first with 'psi login' before enabling Mode-2 Cloud Sync."
        })
      }

      const provisionedResult = yield* Effect.tryPromise({
        try: () =>
          provisionOrLoadCloudMirrorKey({
            accountId: auth.accountId,
            origin: auth.origin || resolveOpenAgentsOrigin(env),
            accessToken: auth.accessToken,
            existing,
            importedSyncKey: parsed.syncKey,
            fetchImpl
          }),
        catch: (e) => ({
          code: "keyring_provision_failed",
          message: e instanceof Error ? e.message : String(e)
        })
      }).pipe(Effect.result)

      if (provisionedResult._tag === "Failure") {
        return emitError(provisionedResult.failure)
      }
      const provisioned = provisionedResult.success
      const originHostId = ensureStableOriginHostId(existing, homeDir)
      const hostName = existing?.hostName ?? osMod.hostname()
      const nextConfig = {
        version: 1 as const,
        enabled: true,
        originHostId,
        hostName,
        accountId: auth.accountId,
        origin: auth.origin,
        keyEpoch: provisioned.keyEpoch,
        mirrorKeyBase64Url: encodeMirrorBase64Url(provisioned.mirrorKey32),
        clientSyncSecretBase64Url: encodeMirrorBase64Url(provisioned.clientSecret32),
        prfSaltBase64Url: provisioned.prfSaltBase64Url,
        credentialId: provisioned.credentialId,
        updatedAt: new Date().toISOString()
      }
      writeStoredCloudSyncConfig(nextConfig, homeDir)
      if (parsed.json) {
        out(
          `${JSON.stringify(
            {
              ok: true,
              enabled: true,
              e2ee: "OA3E-v3",
              originHostId,
              hostName,
              accountId: auth.accountId,
              keyEpoch: provisioned.keyEpoch,
              configPath
            },
            null,
            2
          )}\n`
        )
        return 0
      }
      out(
        `Cloud sync enabled (OA3E v3 E2EE) for ${hostName} (${originHostId}).\n` +
          `Account: ${auth.email || auth.accountId} · Key epoch: ${provisioned.keyEpoch}\n` +
          `Saved:   ${configPath}\n`
      )
      return 0
    }

    if (sub === "api") {
      const rawMethod = (rest[0] ?? "").toUpperCase() as CloudApiMethod
      const apiPath = rest[1]
      if (!VALID_METHODS.has(rawMethod) || !apiPath) {
        err("Usage: psi cloud api <GET|POST|PATCH|PUT|DELETE> <path> [--data <json>] [--json]\n")
        return 2
      }
      let body: unknown = undefined
      if (parsed.data !== undefined) {
        try {
          body = JSON.parse(parsed.data) as unknown
        } catch {
          body = parsed.data
        }
      }
      const res = yield* matchCloudEffect(
        callOpenAgentsApi({ method: rawMethod, path: apiPath, body }, options)
      )
      if (!res.ok) return emitError(res.error)
      if (parsed.json) {
        out(`${JSON.stringify(res.value, null, 2)}\n`)
      } else {
        out(`HTTP ${res.value.status} ${res.value.method} ${res.value.path}\n`)
        out(
          typeof res.value.data === "string"
            ? `${res.value.data}\n`
            : `${JSON.stringify(res.value.data, null, 2)}\n`
        )
      }
      return res.value.ok ? 0 : 1
    }

    err(`Unknown 'psi cloud' subcommand '${sub}'. Run 'psi cloud --help'.\n`)
    return 2
  })

export async function runCloudCli(
  argv: ReadonlyArray<string>,
  options: RunCloudCliOptions = {}
): Promise<number> {
  if (!options.runEffect) {
    throw new Error(
      "runCloudCli requires options.runEffect when invoked outside runCloudCliEffect / cli.ts"
    )
  }
  return options.runEffect(runCloudCliEffect(argv, options))
}
