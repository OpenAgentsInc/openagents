/**
 * Subprocess environment secret scrubbing for workspace shell commands and MCP stdio servers.
 *
 * Strips sensitive parent credentials (API keys, cloud secrets, auth tokens, private keys)
 * by default while preserving safe runtime variables and supporting an explicit allowlist
 * plus post-scrub explicit overrides (e.g. trusted MCP server `env` pairs).
 */

export const DEFAULT_SENSITIVE_ENV_NAMES: ReadonlySet<string> = new Set([
  "OPENAGENTS_API_KEY",
  "OA_API_KEY",
  "OA_SESSION_TOKEN",
  "OA_SESSION_SECRET",
  "OA_NIP_OPT_SECRET",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "GROQ_API_KEY",
  "PERPLEXITY_API_KEY",
  "TOGETHER_API_KEY",
  "OPENROUTER_API_KEY",
  "FIREWORKS_API_KEY",
  "HUGGINGFACE_API_KEY",
  "HF_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_PAT",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "PYPI_API_TOKEN",
  "DOCKER_PASSWORD",
  "CARGO_REGISTRY_TOKEN",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "TWILIO_AUTH_TOKEN",
  "SENDGRID_API_KEY",
  "SLACK_BOT_TOKEN",
  "SLACK_TOKEN",
  "DISCORD_TOKEN",
  "LINEAR_API_KEY",
  "WORKOS_API_KEY",
  "CONVEX_DEPLOY_KEY",
  "VERCEL_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "SENTRY_AUTH_TOKEN",
  "DATADOG_API_KEY",
  "DATABASE_URL",
  "POSTGRES_PASSWORD",
  "REDIS_PASSWORD",
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT"
])

export const GIT_REPO_HIJACK_ENV_NAMES: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT"
])

const GIT_CONFIG_INDEXED_ENV_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/i

export function isGitRepoHijackEnvKey(key: string): boolean {
  const upper = key.trim().toUpperCase()
  return GIT_REPO_HIJACK_ENV_NAMES.has(upper) || GIT_CONFIG_INDEXED_ENV_RE.test(upper)
}

export const DEFAULT_SENSITIVE_ENV_PATTERNS: ReadonlyArray<RegExp> = [
  /_API_KEY$/i,
  /_SECRET_KEY$/i,
  /_ACCESS_TOKEN$/i,
  /_PRIVATE_KEY$/i,
  /_AUTH_TOKEN$/i,
  /_REFRESH_TOKEN$/i,
  /_CLIENT_SECRET$/i,
  /_SIGNING_SECRET$/i,
  /_WEBHOOK_SECRET$/i,
  /_SESSION_TOKEN$/i,
  /_SESSION_SECRET$/i,
  /_SECRET$/i,
  /_PASSWORD$/i,
  /_PASSWD$/i,
  /_TOKEN$/i,
  GIT_CONFIG_INDEXED_ENV_RE
]

export const SAFE_RUNTIME_ENV_NAMES: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "PWD",
  "OLDPWD",
  "PAGER",
  "EDITOR",
  "VISUAL",
  "GIT_TERMINAL_PROMPT",
  "NO_PROXY",
  "no_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NODE_EXTRA_CA_CERTS",
  "PSIONIC_CA_CERT",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "CI"
])

export interface ScrubSubprocessEnvOptions {
  /** Enable secret scrubbing (default: `true`). When `false`, parent env passes through intact. */
  readonly scrubEnv?: boolean | undefined
  /** Explicit variable names (or trailing-`*` prefixes like `MYAPP_*`) permitted through scrubbing. */
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  /** Explicit key-value overrides applied after scrubbing (e.g. `PAGER`, trusted MCP server `env`). */
  readonly extraEnv?: Readonly<Record<string, string | undefined>> | undefined
  /** Additional exact variable names to strip. */
  readonly extraSensitiveNames?: ReadonlyArray<string> | undefined
}

export interface ScrubSubprocessEnvReport {
  readonly env: Record<string, string | undefined>
  readonly strippedKeys: ReadonlyArray<string>
  readonly allowlistedKeys: ReadonlyArray<string>
}

export function isSensitiveEnvKey(
  key: string,
  extraSensitiveNames?: ReadonlySet<string>
): boolean {
  if (SAFE_RUNTIME_ENV_NAMES.has(key)) return false
  const upper = key.toUpperCase()
  if (DEFAULT_SENSITIVE_ENV_NAMES.has(upper)) return true
  if (extraSensitiveNames && (extraSensitiveNames.has(key) || extraSensitiveNames.has(upper))) {
    return true
  }
  for (const pattern of DEFAULT_SENSITIVE_ENV_PATTERNS) {
    if (pattern.test(key)) return true
  }
  return false
}

function matchesAllowlist(key: string, allowlist: ReadonlyArray<string>): boolean {
  for (const rawEntry of allowlist) {
    const entry = rawEntry.trim()
    if (entry.length === 0) continue
    if (entry === "*") return true
    if (entry.endsWith("*")) {
      const prefix = entry.slice(0, -1)
      if (key.startsWith(prefix)) return true
    } else if (key === entry) {
      return true
    }
  }
  return false
}

/**
 * Scrub sensitive credentials from `parentEnv` and return both the cleaned child environment
 * and a structured report of stripped vs. explicitly allowlisted keys.
 */
export function scrubSubprocessEnvWithReport(
  parentEnv: Readonly<Record<string, string | undefined>>,
  options: ScrubSubprocessEnvOptions = {}
): ScrubSubprocessEnvReport {
  const scrubEnabled = options.scrubEnv !== false
  const allowlist = options.envAllowlist ?? []
  const extraSensitiveSet =
    options.extraSensitiveNames && options.extraSensitiveNames.length > 0
      ? new Set(options.extraSensitiveNames.map((k) => k.trim().toUpperCase()))
      : undefined

  const cleaned: Record<string, string | undefined> = {}
  const strippedKeys: Array<string> = []
  const allowlistedKeys: Array<string> = []

  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue
    if (!scrubEnabled) {
      cleaned[key] = value
      continue
    }
    if (isSensitiveEnvKey(key, extraSensitiveSet)) {
      if (allowlist.length > 0 && matchesAllowlist(key, allowlist)) {
        cleaned[key] = value
        allowlistedKeys.push(key)
      } else {
        strippedKeys.push(key)
      }
      continue
    }
    cleaned[key] = value
  }

  if (options.extraEnv) {
    for (const [key, value] of Object.entries(options.extraEnv)) {
      if (value === undefined) {
        delete cleaned[key]
      } else {
        cleaned[key] = value
      }
    }
  }

  return {
    env: cleaned,
    strippedKeys,
    allowlistedKeys
  }
}

/**
 * Return a scrubbed child-process environment object suitable for `child_process.spawn`.
 */
export function scrubSubprocessEnv(
  parentEnv: Readonly<Record<string, string | undefined>>,
  options: ScrubSubprocessEnvOptions = {}
): Record<string, string | undefined> {
  return scrubSubprocessEnvWithReport(parentEnv, options).env
}
