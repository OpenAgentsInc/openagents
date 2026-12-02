/**
 * Checked-in repository manifest (`openagents.json`) schema, 4-tier settings
 * precedence resolver (`Project override → Environment → openagents.json → Default`),
 * and explicit user-approval gating for untrusted repo scripts on local hosts.
 *
 * Pure ES2022 + Effect Schema (zero Node-only imports) — runs identically in
 * browser bundles, SSR, Vercel serverless functions, Confect, and Vitest.
 */
import { Schema } from "effect"
import { AgentRuntimeKind } from "./agent-runtimes.ts"

export const OPENAGENTS_REPO_CONFIG_FILE = "openagents.json"
export const OPENAGENTS_REPO_CONFIG_SCHEMA_URL =
  "https://openagents.com/schema/openagents.json"

export const REPO_CONFIG_PATH_MAX_LENGTH = 512
export const REPO_CONFIG_COMMAND_MAX_LENGTH = 4096
export const REPO_CONFIG_MAX_ACTIONS = 50
export const REPO_CONFIG_MAX_GLOBS = 128

// ---- Pure FIPS 180-4 SHA-256 (browser/SSR/Convex/Node safe) ----

const shaEncoder = new TextEncoder()

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export const sha256Hex = (input: string): string => {
  const bytes = shaEncoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3)
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^
        ((w2 >>> 19) | (w2 << 13)) ^
        (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
}

// ---- Validation Helpers ----

export const isSafeRelativeRepoPath = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > REPO_CONFIG_PATH_MAX_LENGTH ||
    trimmed.includes("\0") ||
    trimmed.includes("\r") ||
    trimmed.includes("\n") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/")
  ) {
    return false
  }
  const segments = trimmed.split("/")
  return segments.every((seg) => seg !== "..")
}

export const isSafeRepoGlob = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > REPO_CONFIG_PATH_MAX_LENGTH ||
    trimmed.includes("\0") ||
    trimmed.includes("\r") ||
    trimmed.includes("\n") ||
    trimmed.includes("\\") ||
    trimmed.startsWith("/")
  ) {
    return false
  }
  const segments = trimmed.split("/")
  return segments.every((seg) => seg !== "..")
}

const NonEmptyCommand = Schema.String.check(
  Schema.makeFilter(
    (s: string) => {
      const trimmed = s.trim()
      return (
        trimmed.length > 0 &&
        trimmed.length <= REPO_CONFIG_COMMAND_MAX_LENGTH &&
        !trimmed.includes("\0")
      )
    },
    {
      description: `Non-empty shell command (1..${REPO_CONFIG_COMMAND_MAX_LENGTH} chars, no NUL bytes)`
    }
  )
)

const SafeRelativePath = Schema.String.check(
  Schema.makeFilter(isSafeRelativeRepoPath, {
    description:
      "Repo-relative POSIX path without leading slash, backslashes, or '..' traversal"
  })
)

const SafeRepoGlob = Schema.String.check(
  Schema.makeFilter(isSafeRepoGlob, {
    description:
      "Repo-relative POSIX glob pattern without leading slash, backslashes, or '..' traversal"
  })
)

const NonEmptyTrimmedString = Schema.String.check(
  Schema.makeFilter((s: string) => s.trim().length > 0, {
    description: "Non-empty string"
  })
)

// ---- Schema Definitions ----

export const RepoScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug"
])
export type RepoScriptIcon = typeof RepoScriptIcon.Type

export const RepoLifecycleScriptKind = Schema.Literals([
  "setup",
  "dev",
  "verify",
  "settle"
])
export type RepoLifecycleScriptKind = typeof RepoLifecycleScriptKind.Type

export const RepoThreadEnvMode = Schema.Literals(["local", "worktree"])
export type RepoThreadEnvMode = typeof RepoThreadEnvMode.Type

export const RepoWorktreeSubmodules = Schema.Literals([
  "recursive",
  "top-level",
  "none"
])
export type RepoWorktreeSubmodules = typeof RepoWorktreeSubmodules.Type

export const RepoEffortLevel = Schema.Literals(["low", "medium", "high"])
export type RepoEffortLevel = typeof RepoEffortLevel.Type

export const RepoExecutionTarget = Schema.Literals(["cloud", "desktop"])
export type RepoExecutionTarget = typeof RepoExecutionTarget.Type

export const RepoRuntimeMode = Schema.Literals(["auto", "ask", "plan"])
export type RepoRuntimeMode = typeof RepoRuntimeMode.Type

export const RepoThreadHarness = Schema.Literals([
  "auto",
  "oa-worker",
  "claude",
  "codex",
  "gemini-acp"
])
export type RepoThreadHarness = typeof RepoThreadHarness.Type

export const RepoScriptObject = Schema.Struct({
  name: Schema.optional(NonEmptyTrimmedString),
  command: NonEmptyCommand,
  cwd: Schema.optional(SafeRelativePath),
  icon: Schema.optional(RepoScriptIcon),
  async: Schema.optional(Schema.Boolean),
  runOnWorktreeCreate: Schema.optional(Schema.Boolean),
  runOnSettle: Schema.optional(Schema.Boolean),
  stopOnSettle: Schema.optional(Schema.Boolean),
  previewUrl: Schema.optional(NonEmptyTrimmedString),
  autoOpenPreview: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(
    Schema.Number.check(
      Schema.makeFilter((n: number) => Number.isFinite(n) && n >= 1000 && n <= 3_600_000, {
        description: "Script timeout in milliseconds (1000..3600000)"
      })
    )
  )
})
export type RepoScriptObject = typeof RepoScriptObject.Type

export const RepoLifecycleScriptEntry = Schema.Union([
  NonEmptyCommand,
  RepoScriptObject
])
export type RepoLifecycleScriptEntry = typeof RepoLifecycleScriptEntry.Type

export const RepoNamedAction = Schema.Struct({
  id: Schema.optional(NonEmptyTrimmedString),
  name: NonEmptyTrimmedString,
  command: NonEmptyCommand,
  cwd: Schema.optional(SafeRelativePath),
  icon: Schema.optional(RepoScriptIcon),
  async: Schema.optional(Schema.Boolean),
  runOnWorktreeCreate: Schema.optional(Schema.Boolean),
  runOnSettle: Schema.optional(Schema.Boolean),
  stopOnSettle: Schema.optional(Schema.Boolean),
  previewUrl: Schema.optional(NonEmptyTrimmedString),
  autoOpenPreview: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(Schema.Number)
})
export type RepoNamedAction = typeof RepoNamedAction.Type

export const RepoScriptsConfig = Schema.Struct({
  setup: Schema.optional(RepoLifecycleScriptEntry),
  dev: Schema.optional(RepoLifecycleScriptEntry),
  verify: Schema.optional(RepoLifecycleScriptEntry),
  settle: Schema.optional(RepoLifecycleScriptEntry),
  actions: Schema.optional(
    Schema.Array(RepoNamedAction).check(
      Schema.makeFilter((arr) => arr.length <= REPO_CONFIG_MAX_ACTIONS, {
        description: `At most ${REPO_CONFIG_MAX_ACTIONS} named repo actions`
      })
    )
  )
})
export type RepoScriptsConfig = typeof RepoScriptsConfig.Type

export const RepoWorktreeLayout = Schema.Struct({
  create: NonEmptyCommand,
  remove: Schema.optional(NonEmptyCommand)
})
export type RepoWorktreeLayout = typeof RepoWorktreeLayout.Type

export const RepoWorktreeConfig = Schema.Struct({
  defaultEnvMode: Schema.optional(RepoThreadEnvMode),
  submodules: Schema.optional(RepoWorktreeSubmodules),
  sparsePatternsPath: Schema.optional(SafeRelativePath),
  ignoreRepositories: Schema.optional(Schema.Array(SafeRelativePath))
})
export type RepoWorktreeConfig = typeof RepoWorktreeConfig.Type

export const RepoPathScopeConfig = Schema.Struct({
  allowedPathGlobs: Schema.optional(
    Schema.Array(SafeRepoGlob).check(
      Schema.makeFilter((arr) => arr.length <= REPO_CONFIG_MAX_GLOBS, {
        description: `At most ${REPO_CONFIG_MAX_GLOBS} allowedPathGlobs`
      })
    )
  ),
  forbiddenPathGlobs: Schema.optional(
    Schema.Array(SafeRepoGlob).check(
      Schema.makeFilter((arr) => arr.length <= REPO_CONFIG_MAX_GLOBS, {
        description: `At most ${REPO_CONFIG_MAX_GLOBS} forbiddenPathGlobs`
      })
    )
  )
})
export type RepoPathScopeConfig = typeof RepoPathScopeConfig.Type

export const RepoCoordinatorPreferences = Schema.Struct({
  providerAccountId: Schema.optional(NonEmptyTrimmedString),
  model: Schema.optional(NonEmptyTrimmedString),
  effort: Schema.optional(RepoEffortLevel),
  planBeforeStart: Schema.optional(Schema.Boolean),
  maxConcurrentThreads: Schema.optional(
    Schema.Number.check(
      Schema.makeFilter(
        (n: number) => Number.isInteger(n) && n >= 1 && n <= 32,
        { description: "maxConcurrentThreads must be an integer between 1 and 32" }
      )
    )
  )
})
export type RepoCoordinatorPreferences = typeof RepoCoordinatorPreferences.Type

export const RepoThreadPreferences = Schema.Struct({
  providerAccountId: Schema.optional(NonEmptyTrimmedString),
  runtimeId: Schema.optional(NonEmptyTrimmedString),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  model: Schema.optional(NonEmptyTrimmedString),
  effort: Schema.optional(RepoEffortLevel),
  harness: Schema.optional(RepoThreadHarness),
  executionTarget: Schema.optional(RepoExecutionTarget),
  envMode: Schema.optional(RepoThreadEnvMode),
  runtimeMode: Schema.optional(RepoRuntimeMode)
})
export type RepoThreadPreferences = typeof RepoThreadPreferences.Type

export const RepoWorkflowStepConfig = Schema.Struct({
  kind: Schema.Literals(["agent", "ask", "sleep"]),
  name: NonEmptyTrimmedString,
  brief: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  runtimeId: Schema.optional(NonEmptyTrimmedString),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  providerAccountId: Schema.optional(NonEmptyTrimmedString),
  model: Schema.optional(NonEmptyTrimmedString),
  effort: Schema.optional(RepoEffortLevel),
  executionTarget: Schema.optional(RepoExecutionTarget),
  duration: Schema.optional(Schema.String)
})
export type RepoWorkflowStepConfig = typeof RepoWorkflowStepConfig.Type

export const RepoWorkflowConfig = Schema.Struct({
  name: NonEmptyTrimmedString,
  description: Schema.optional(Schema.String),
  steps: Schema.Array(RepoWorkflowStepConfig)
})
export type RepoWorkflowConfig = typeof RepoWorkflowConfig.Type

export const OpenAgentsRepoConfig = Schema.Struct({
  $schema: Schema.optional(Schema.String),
  iconPath: Schema.optional(SafeRelativePath),
  scripts: Schema.optional(RepoScriptsConfig),
  worktreeLayout: Schema.optional(RepoWorktreeLayout),
  worktree: Schema.optional(RepoWorktreeConfig),
  pathScope: Schema.optional(RepoPathScopeConfig),
  // Top-level convenience aliases matching flat repo-config style
  defaultThreadEnvMode: Schema.optional(RepoThreadEnvMode),
  worktreeSubmodules: Schema.optional(RepoWorktreeSubmodules),
  worktreeSparsePatternsPath: Schema.optional(SafeRelativePath),
  ignoreRepositories: Schema.optional(Schema.Array(SafeRelativePath)),
  allowedPathGlobs: Schema.optional(
    Schema.Array(SafeRepoGlob).check(
      Schema.makeFilter((arr) => arr.length <= REPO_CONFIG_MAX_GLOBS, {
        description: `At most ${REPO_CONFIG_MAX_GLOBS} allowedPathGlobs`
      })
    )
  ),
  forbiddenPathGlobs: Schema.optional(
    Schema.Array(SafeRepoGlob).check(
      Schema.makeFilter((arr) => arr.length <= REPO_CONFIG_MAX_GLOBS, {
        description: `At most ${REPO_CONFIG_MAX_GLOBS} forbiddenPathGlobs`
      })
    )
  ),
  coordinator: Schema.optional(RepoCoordinatorPreferences),
  thread: Schema.optional(RepoThreadPreferences),
  workflows: Schema.optional(Schema.Array(RepoWorkflowConfig))
})
export type OpenAgentsRepoConfig = typeof OpenAgentsRepoConfig.Type

export type RepoConfigParseResult =
  | { readonly ok: true; readonly config: OpenAgentsRepoConfig }
  | { readonly ok: false; readonly error: string }

const decodeRepoConfigSync = Schema.decodeUnknownSync(OpenAgentsRepoConfig)

export const parseOpenAgentsRepoConfig = (
  input: string | unknown
): RepoConfigParseResult => {
  let raw: unknown = input
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input)
    } catch (err) {
      return {
        ok: false,
        error: `Invalid JSON in ${OPENAGENTS_REPO_CONFIG_FILE}: ${
          err instanceof Error ? err.message : String(err)
        }`
      }
    }
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      error: `${OPENAGENTS_REPO_CONFIG_FILE} must be a JSON object.`
    }
  }
  try {
    const config = decodeRepoConfigSync(raw)
    return { ok: true, config }
  } catch (err) {
    return {
      ok: false,
      error: `Invalid ${OPENAGENTS_REPO_CONFIG_FILE}: ${
        err instanceof Error ? err.message : String(err)
      }`
    }
  }
}

// ---- Untrusted Repo Script Approval Gating (Local Hosts) ----

export const RepoScriptApprovalKind = Schema.Literals([
  "setup",
  "dev",
  "verify",
  "settle",
  "worktreeLayout.create",
  "worktreeLayout.remove",
  "action"
])
export type RepoScriptApprovalKind = typeof RepoScriptApprovalKind.Type

export const RepoScriptDescriptor = Schema.Struct({
  scriptKey: Schema.String,
  kind: RepoScriptApprovalKind,
  label: Schema.String,
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  digest: Schema.String,
  runOnWorktreeCreate: Schema.optional(Schema.Boolean),
  runOnSettle: Schema.optional(Schema.Boolean),
  stopOnSettle: Schema.optional(Schema.Boolean),
  async: Schema.optional(Schema.Boolean),
  previewUrl: Schema.optional(Schema.String)
})
export type RepoScriptDescriptor = typeof RepoScriptDescriptor.Type

export const RepoScriptApprovalRecord = Schema.Struct({
  repoId: Schema.String,
  scriptKey: Schema.String,
  kind: RepoScriptApprovalKind,
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  digest: Schema.String,
  approvedBy: Schema.String,
  approvedAtMs: Schema.Number
})
export type RepoScriptApprovalRecord = typeof RepoScriptApprovalRecord.Type

export const computeRepoScriptDigest = (input: {
  readonly kind: RepoScriptApprovalKind
  readonly scriptKey: string
  readonly command: string
  readonly cwd?: string | undefined
}): string =>
  sha256Hex(
    JSON.stringify([
      "oa-repo-script-v1",
      input.kind,
      input.scriptKey,
      input.command.trim(),
      (input.cwd ?? "").trim()
    ])
  )

const normalizeLifecycleEntry = (
  kind: RepoLifecycleScriptKind,
  entry: RepoLifecycleScriptEntry
): RepoScriptDescriptor => {
  if (typeof entry === "string") {
    const command = entry.trim()
    const scriptKey = `scripts.${kind}`
    return {
      scriptKey,
      kind,
      label: kind.charAt(0).toUpperCase() + kind.slice(1),
      command,
      digest: computeRepoScriptDigest({ kind, scriptKey, command }),
      ...(kind === "setup" ? { runOnWorktreeCreate: true } : {}),
      ...(kind === "settle" ? { runOnSettle: true } : {})
    }
  }
  const command = entry.command.trim()
  const cwd = entry.cwd?.trim() || undefined
  const scriptKey = `scripts.${kind}`
  return {
    scriptKey,
    kind,
    label: entry.name?.trim() || kind.charAt(0).toUpperCase() + kind.slice(1),
    command,
    ...(cwd !== undefined ? { cwd } : {}),
    digest: computeRepoScriptDigest({ kind, scriptKey, command, cwd }),
    ...(entry.runOnWorktreeCreate !== undefined
      ? { runOnWorktreeCreate: entry.runOnWorktreeCreate }
      : kind === "setup"
        ? { runOnWorktreeCreate: true }
        : {}),
    ...(entry.runOnSettle !== undefined
      ? { runOnSettle: entry.runOnSettle }
      : kind === "settle"
        ? { runOnSettle: true }
        : {}),
    ...(entry.stopOnSettle !== undefined ? { stopOnSettle: entry.stopOnSettle } : {}),
    ...(entry.async !== undefined ? { async: entry.async } : {}),
    ...(entry.previewUrl !== undefined ? { previewUrl: entry.previewUrl.trim() } : {})
  }
}

export const extractRepoScripts = (
  config: OpenAgentsRepoConfig
): ReadonlyArray<RepoScriptDescriptor> => {
  const out: Array<RepoScriptDescriptor> = []
  const scripts = config.scripts
  if (scripts?.setup !== undefined) {
    out.push(normalizeLifecycleEntry("setup", scripts.setup))
  }
  if (scripts?.dev !== undefined) {
    out.push(normalizeLifecycleEntry("dev", scripts.dev))
  }
  if (scripts?.verify !== undefined) {
    out.push(normalizeLifecycleEntry("verify", scripts.verify))
  }
  if (scripts?.settle !== undefined) {
    out.push(normalizeLifecycleEntry("settle", scripts.settle))
  }
  if (config.worktreeLayout !== undefined) {
    const createCmd = config.worktreeLayout.create.trim()
    out.push({
      scriptKey: "worktreeLayout.create",
      kind: "worktreeLayout.create",
      label: "Worktree Layout (Create)",
      command: createCmd,
      digest: computeRepoScriptDigest({
        kind: "worktreeLayout.create",
        scriptKey: "worktreeLayout.create",
        command: createCmd
      })
    })
    if (config.worktreeLayout.remove !== undefined) {
      const removeCmd = config.worktreeLayout.remove.trim()
      out.push({
        scriptKey: "worktreeLayout.remove",
        kind: "worktreeLayout.remove",
        label: "Worktree Layout (Remove)",
        command: removeCmd,
        digest: computeRepoScriptDigest({
          kind: "worktreeLayout.remove",
          scriptKey: "worktreeLayout.remove",
          command: removeCmd
        })
      })
    }
  }
  if (scripts?.actions !== undefined) {
    scripts.actions.forEach((action, index) => {
      const actionSlug = (action.id?.trim() || action.name.trim())
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "") || `action-${index + 1}`
      const scriptKey = `scripts.actions.${actionSlug}`
      const command = action.command.trim()
      const cwd = action.cwd?.trim() || undefined
      out.push({
        scriptKey,
        kind: "action",
        label: action.name.trim(),
        command,
        ...(cwd !== undefined ? { cwd } : {}),
        digest: computeRepoScriptDigest({
          kind: "action",
          scriptKey,
          command,
          cwd
        }),
        ...(action.runOnWorktreeCreate !== undefined
          ? { runOnWorktreeCreate: action.runOnWorktreeCreate }
          : {}),
        ...(action.runOnSettle !== undefined ? { runOnSettle: action.runOnSettle } : {}),
        ...(action.stopOnSettle !== undefined ? { stopOnSettle: action.stopOnSettle } : {}),
        ...(action.async !== undefined ? { async: action.async } : {}),
        ...(action.previewUrl !== undefined ? { previewUrl: action.previewUrl.trim() } : {})
      })
    })
  }
  return out
}

export type RepoScriptGateDecision =
  | {
      readonly allowed: true
      readonly reason: "approved" | "cloud_sandbox_isolated"
      readonly digest: string
      readonly approval?: RepoScriptApprovalRecord | undefined
    }
  | {
      readonly allowed: false
      readonly reason: "requires_user_approval" | "digest_changed" | "denied_by_policy"
      readonly digest: string
      readonly previousDigest?: string | undefined
      readonly message: string
    }

/**
 * Fail-closed approval gate for untrusted checked-in `openagents.json` scripts.
 *
 * On local workstations (`executionHost === "local"`), NO script from `openagents.json`
 * (`setup`, `dev`, `verify`, `settle`, `worktreeLayout`, or `actions`) may run without
 * an explicit user approval record matching the exact SHA-256 digest of `(kind, scriptKey, command, cwd)`.
 * Any command edit invalidates previous approval (`digest_changed`).
 */
export const evaluateRepoScriptApprovalGate = (input: {
  readonly executionHost: "local" | "cloud"
  readonly repoId: string
  readonly descriptor: RepoScriptDescriptor
  readonly approvals: ReadonlyArray<RepoScriptApprovalRecord>
  readonly managedPolicyAllowed?: boolean | undefined
  readonly requireApprovalInCloud?: boolean | undefined
}): RepoScriptGateDecision => {
  const { descriptor } = input
  if (input.managedPolicyAllowed === false) {
    return {
      allowed: false,
      reason: "denied_by_policy",
      digest: descriptor.digest,
      message: `Managed policy disables executing repo script "${descriptor.label}" (${descriptor.scriptKey}).`
    }
  }

  const matching = input.approvals.find(
    (a) =>
      a.repoId === input.repoId &&
      a.scriptKey === descriptor.scriptKey &&
      a.digest === descriptor.digest
  )
  if (matching !== undefined) {
    return {
      allowed: true,
      reason: "approved",
      digest: descriptor.digest,
      approval: matching
    }
  }

  if (input.executionHost === "cloud" && input.requireApprovalInCloud !== true) {
    return {
      allowed: true,
      reason: "cloud_sandbox_isolated",
      digest: descriptor.digest
    }
  }

  const prior = input.approvals.find(
    (a) => a.repoId === input.repoId && a.scriptKey === descriptor.scriptKey
  )
  if (prior !== undefined) {
    return {
      allowed: false,
      reason: "digest_changed",
      digest: descriptor.digest,
      previousDigest: prior.digest,
      message: `Repo script "${descriptor.label}" (${descriptor.scriptKey}) changed in ${OPENAGENTS_REPO_CONFIG_FILE} since it was approved. Explicit re-approval is required before running on a local host.`
    }
  }

  return {
    allowed: false,
    reason: "requires_user_approval",
    digest: descriptor.digest,
    message: `Explicit user approval is required before executing untrusted repo script "${descriptor.label}" (${descriptor.scriptKey}) on a local host.`
  }
}

export const createRepoScriptApproval = (input: {
  readonly repoId: string
  readonly descriptor: RepoScriptDescriptor
  readonly approvedBy: string
  readonly approvedAtMs?: number | undefined
}): RepoScriptApprovalRecord => ({
  repoId: input.repoId,
  scriptKey: input.descriptor.scriptKey,
  kind: input.descriptor.kind,
  command: input.descriptor.command,
  ...(input.descriptor.cwd !== undefined ? { cwd: input.descriptor.cwd } : {}),
  digest: input.descriptor.digest,
  approvedBy: input.approvedBy,
  approvedAtMs: input.approvedAtMs ?? Date.now()
})

// ---- 4-Tier Settings Precedence Resolver ----
// Strict order: Project override → Environment → openagents.json → Default

export const SettingsPrecedenceTier = Schema.Literals([
  "project",
  "environment",
  "openagents.json",
  "default"
])
export type SettingsPrecedenceTier = typeof SettingsPrecedenceTier.Type

export interface GovernedRepoSettings {
  readonly coordinatorProviderAccountId: string | null
  readonly coordinatorModel: string
  readonly coordinatorEffort: RepoEffortLevel
  readonly planBeforeStart: boolean
  readonly maxConcurrentThreads: number
  readonly threadProviderAccountId: string | null
  readonly threadModel: string
  readonly threadEffort: RepoEffortLevel
  readonly threadHarness: RepoThreadHarness
  readonly threadExecutionTarget: RepoExecutionTarget
  readonly defaultThreadEnvMode: RepoThreadEnvMode
  readonly runtimeMode: RepoRuntimeMode
  readonly worktreeSubmodules: RepoWorktreeSubmodules
  readonly allowedPathGlobs: ReadonlyArray<string>
  readonly forbiddenPathGlobs: ReadonlyArray<string>
}

export type GovernedRepoSettingKey = keyof GovernedRepoSettings

export const GOVERNED_REPO_SETTING_KEYS: ReadonlyArray<GovernedRepoSettingKey> = [
  "coordinatorProviderAccountId",
  "coordinatorModel",
  "coordinatorEffort",
  "planBeforeStart",
  "maxConcurrentThreads",
  "threadProviderAccountId",
  "threadModel",
  "threadEffort",
  "threadHarness",
  "threadExecutionTarget",
  "defaultThreadEnvMode",
  "runtimeMode",
  "worktreeSubmodules",
  "allowedPathGlobs",
  "forbiddenPathGlobs"
]

export type TierSettingsOverride = {
  readonly [K in GovernedRepoSettingKey]?: GovernedRepoSettings[K] | null | undefined
}

export const BUILTIN_REPO_SETTINGS_DEFAULTS: GovernedRepoSettings = {
  coordinatorProviderAccountId: null,
  coordinatorModel: "google/gemini-4-neon",
  coordinatorEffort: "medium",
  planBeforeStart: false,
  maxConcurrentThreads: 5,
  threadProviderAccountId: null,
  threadModel: "google/gemini-4-neon",
  threadEffort: "medium",
  threadHarness: "auto",
  threadExecutionTarget: "cloud",
  defaultThreadEnvMode: "worktree",
  runtimeMode: "auto",
  worktreeSubmodules: "recursive",
  allowedPathGlobs: [],
  forbiddenPathGlobs: []
}

export interface SettingTierInspectionEntry<T = unknown> {
  readonly tier: SettingsPrecedenceTier
  readonly value: T | null
  readonly inherited: boolean
  readonly selected: boolean
}

export interface ResolvedRepoSettingsHierarchy {
  readonly effective: GovernedRepoSettings
  readonly sources: Readonly<Record<GovernedRepoSettingKey, SettingsPrecedenceTier>>
  readonly chain: Readonly<
    Record<GovernedRepoSettingKey, ReadonlyArray<SettingTierInspectionEntry>>
  >
}

export const extractTierOverrideFromRepoConfig = (
  config: OpenAgentsRepoConfig | null | undefined
): TierSettingsOverride => {
  if (!config) return {}
  const allowedPathGlobs =
    config.pathScope?.allowedPathGlobs ?? config.allowedPathGlobs
  const forbiddenPathGlobs =
    config.pathScope?.forbiddenPathGlobs ?? config.forbiddenPathGlobs
  const defaultThreadEnvMode =
    config.thread?.envMode ??
    config.worktree?.defaultEnvMode ??
    config.defaultThreadEnvMode
  const worktreeSubmodules =
    config.worktree?.submodules ?? config.worktreeSubmodules

  return {
    ...(config.coordinator?.providerAccountId !== undefined
      ? { coordinatorProviderAccountId: config.coordinator.providerAccountId.trim() }
      : {}),
    ...(config.coordinator?.model !== undefined
      ? { coordinatorModel: config.coordinator.model.trim() }
      : {}),
    ...(config.coordinator?.effort !== undefined
      ? { coordinatorEffort: config.coordinator.effort }
      : {}),
    ...(config.coordinator?.planBeforeStart !== undefined
      ? { planBeforeStart: config.coordinator.planBeforeStart }
      : {}),
    ...(config.coordinator?.maxConcurrentThreads !== undefined
      ? { maxConcurrentThreads: config.coordinator.maxConcurrentThreads }
      : {}),
    ...(config.thread?.providerAccountId !== undefined
      ? { threadProviderAccountId: config.thread.providerAccountId.trim() }
      : {}),
    ...(config.thread?.model !== undefined
      ? { threadModel: config.thread.model.trim() }
      : {}),
    ...(config.thread?.effort !== undefined
      ? { threadEffort: config.thread.effort }
      : {}),
    ...(config.thread?.harness !== undefined
      ? { threadHarness: config.thread.harness }
      : {}),
    ...(config.thread?.executionTarget !== undefined
      ? { threadExecutionTarget: config.thread.executionTarget }
      : {}),
    ...(defaultThreadEnvMode !== undefined ? { defaultThreadEnvMode } : {}),
    ...(config.thread?.runtimeMode !== undefined
      ? { runtimeMode: config.thread.runtimeMode }
      : {}),
    ...(worktreeSubmodules !== undefined ? { worktreeSubmodules } : {}),
    ...(allowedPathGlobs !== undefined
      ? { allowedPathGlobs: allowedPathGlobs.map((g) => g.trim()) }
      : {}),
    ...(forbiddenPathGlobs !== undefined
      ? { forbiddenPathGlobs: forbiddenPathGlobs.map((g) => g.trim()) }
      : {})
  }
}

const isDefinedTierValue = (value: unknown): boolean =>
  value !== undefined && value !== null

/**
 * Resolves settings using strict 4-tier precedence:
 *   1. `project` (Project override)
 *   2. `environment` (Environment setting)
 *   3. `openagents.json` (Checked-in repo manifest)
 *   4. `default` (Built-in default)
 *
 * `null` or `undefined` at any tier means "inherit from the next lower tier".
 */
export const resolveFourTierSettings = (input: {
  readonly projectOverride?: TierSettingsOverride | null | undefined
  readonly environment?: TierSettingsOverride | null | undefined
  readonly repoConfig?: OpenAgentsRepoConfig | null | undefined
  readonly defaults?: Partial<GovernedRepoSettings> | undefined
}): ResolvedRepoSettingsHierarchy => {
  const defaults: GovernedRepoSettings = {
    ...BUILTIN_REPO_SETTINGS_DEFAULTS,
    ...(input.defaults ?? {})
  }
  const project = input.projectOverride ?? {}
  const env = input.environment ?? {}
  const repo = extractTierOverrideFromRepoConfig(input.repoConfig)

  const effective: Record<string, unknown> = {}
  const sources: Record<string, SettingsPrecedenceTier> = {}
  const chain: Record<string, ReadonlyArray<SettingTierInspectionEntry>> = {}

  for (const key of GOVERNED_REPO_SETTING_KEYS) {
    const projectVal = project[key]
    const envVal = env[key]
    const repoVal = repo[key]
    const defaultVal = defaults[key]

    let winnerTier: SettingsPrecedenceTier = "default"
    let winnerVal: unknown = defaultVal

    if (isDefinedTierValue(projectVal)) {
      winnerTier = "project"
      winnerVal = projectVal
    } else if (isDefinedTierValue(envVal)) {
      winnerTier = "environment"
      winnerVal = envVal
    } else if (isDefinedTierValue(repoVal)) {
      winnerTier = "openagents.json"
      winnerVal = repoVal
    }

    effective[key] = winnerVal
    sources[key] = winnerTier
    chain[key] = [
      {
        tier: "project",
        value: isDefinedTierValue(projectVal) ? projectVal : null,
        inherited: !isDefinedTierValue(projectVal),
        selected: winnerTier === "project"
      },
      {
        tier: "environment",
        value: isDefinedTierValue(envVal) ? envVal : null,
        inherited: !isDefinedTierValue(envVal),
        selected: winnerTier === "environment"
      },
      {
        tier: "openagents.json",
        value: isDefinedTierValue(repoVal) ? repoVal : null,
        inherited: !isDefinedTierValue(repoVal),
        selected: winnerTier === "openagents.json"
      },
      {
        tier: "default",
        value: defaultVal ?? null,
        inherited: false,
        selected: winnerTier === "default"
      }
    ]
  }

  return {
    effective: effective as unknown as GovernedRepoSettings,
    sources: sources as Record<GovernedRepoSettingKey, SettingsPrecedenceTier>,
    chain: chain as Record<
      GovernedRepoSettingKey,
      ReadonlyArray<SettingTierInspectionEntry>
    >
  }
}
