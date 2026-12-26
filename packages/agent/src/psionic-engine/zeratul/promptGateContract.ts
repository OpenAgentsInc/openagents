/**
 * Zeratul Prompt-Derived Acceptance Contract Extraction & Mutation Classifiers (`promptGateContract.ts`).
 *
 * Pure, task-neutral Step-0 contract schemas, deterministic prompt parsing, read-only liveness
 * classification, and ephemeral vs. substantive bash mutation classifiers consumed by `ZeratulPromptGate`.
 */
import * as Schema from "effect/Schema"
import { isReadOnlyBashCommand, parseStructuredPromptEnvelope } from "./workingMemory.ts"

export const PromptInterfaceKind = Schema.Literals(["git_ssh", "ssh", "http"])
export type PromptInterfaceKind = typeof PromptInterfaceKind.Type

export const PromptCheckStatus = Schema.Literals([
  "pending",
  "downgraded",
  "stale",
  "passed"
])
export type PromptCheckStatus = typeof PromptCheckStatus.Type

export const PromptRemoteInterface = Schema.Struct({
  id: Schema.String,
  kind: PromptInterfaceKind,
  raw: Schema.String,
  scheme: Schema.optional(Schema.Literals(["http", "https"])),
  host: Schema.String,
  port: Schema.Int,
  user: Schema.optional(Schema.String),
  remotePath: Schema.optional(Schema.String),
  urlPath: Schema.optional(Schema.String),
  expectedOutput: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  probeFile: Schema.optional(Schema.String),
  bindScope: Schema.Literals(["external", "any"]),
  localHosted: Schema.optional(Schema.Boolean),
  requiredDaemon: Schema.optional(Schema.String)
})
export interface PromptRemoteInterface extends Schema.Schema.Type<typeof PromptRemoteInterface> {}

export const PromptPortRequirement = Schema.Struct({
  port: Schema.Int,
  protocol: Schema.Literals(["ssh", "http", "tcp"]),
  bindScope: Schema.Literals(["external", "any"]),
  daemonHint: Schema.optional(Schema.String)
})
export interface PromptPortRequirement extends Schema.Schema.Type<typeof PromptPortRequirement> {}

export const PromptPathRequirement = Schema.Struct({
  path: Schema.String,
  expectedKind: Schema.Literals(["git_bare_repo", "directory_or_file"]),
  expectedBranch: Schema.optional(Schema.String),
  writableByUser: Schema.optional(Schema.String)
})
export interface PromptPathRequirement extends Schema.Schema.Type<typeof PromptPathRequirement> {}

export const PromptFileTokenRequirement = Schema.Struct({
  path: Schema.String,
  token: Schema.String
})
export interface PromptFileTokenRequirement
  extends Schema.Schema.Type<typeof PromptFileTokenRequirement> {}

export const PromptQuantitativeThreshold = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["speedup_multiplier", "percentage_min"]),
  comparator: Schema.Literal("gte"),
  targetValue: Schema.Number,
  unit: Schema.Literals(["x", "%"]),
  rawClause: Schema.String
})
export interface PromptQuantitativeThreshold
  extends Schema.Schema.Type<typeof PromptQuantitativeThreshold> {}

export const PromptAcceptanceContract = Schema.Struct({
  hasActiveContract: Schema.Boolean,
  remoteInterfaces: Schema.Array(PromptRemoteInterface),
  requiredPorts: Schema.Array(PromptPortRequirement),
  requiredPaths: Schema.Array(PromptPathRequirement),
  requiredFileTokens: Schema.optional(Schema.Array(PromptFileTokenRequirement)),
  quantitativeThresholds: Schema.optional(Schema.Array(PromptQuantitativeThreshold)),
  streamingParserCheckRequired: Schema.optional(Schema.Boolean),
  artifactInspectionPaths: Schema.optional(Schema.Array(Schema.String)),
  requiredUsers: Schema.Array(Schema.String),
  loginDelegatedToUser: Schema.Boolean,
  clientWorkflowConditional: Schema.Boolean,
  postCleanupLivenessRequired: Schema.Boolean
})
export interface PromptAcceptanceContract
  extends Schema.Schema.Type<typeof PromptAcceptanceContract> {}

export interface PromptGateViolation {
  readonly code:
    | "PROTOCOL_DOWNGRADE"
    | "PRINCIPAL_DOWNGRADE"
    | "BIND_SCOPE_DOWNGRADE"
    | "POST_VERIFY_MUTATION"
    | "DESTRUCTIVE_CLEANUP"
    | "DETACHED_GIT_HEAD"
    | "UNVERIFIED_INTERFACE"
    | "MISSING_FILE_DIRECTIVE"
    | "UNMET_QUANTITATIVE_THRESHOLD"
    | "UNVERIFIED_STREAMING_PARSER"
    | "UNINSPECTED_ARTIFACT"
    | "MISSING_POST_CLEANUP_LIVENESS"
    | "MASKED_VERIFICATION"
  readonly checkId: string
  readonly message: string
}

export interface PromptGateCheckState {
  readonly id: string
  readonly kind:
    | "exact_interface"
    | "file_token"
    | "quantitative_threshold"
    | "streaming_chunk_selftest"
    | "artifact_numeric_inspection"
    | "post_cleanup_liveness"
  readonly status: PromptCheckStatus
  readonly verifiedAtMutationEpoch: number | undefined
  readonly detail: string
}

export interface PromptGateStopEvaluation {
  readonly allowStop: boolean
  readonly label: "ACCEPT" | "REJECT_PROMPT_GATE"
  readonly directive?: string | undefined
  readonly unmetCheckIds: ReadonlyArray<string>
  readonly violations: ReadonlyArray<PromptGateViolation>
}

export type PromptGateMutationClass = "none" | "ephemeral_cleanup" | "substantive"

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"])

const PRIVATE_HOST_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".docker",
  ".docker.internal",
  ".svc",
  ".cluster.local",
  ".localhost",
  ".test"
]

const EXTERNAL_CLIENT_CUE_RE =
  /\b(?:on\s+my\s+(?:computer|machine|laptop)|from\s+(?:my\s+computer|another\s+(?:host|machine|client)|remote|outside)|remote\s+client)\b/i

const LOGIN_DELEGATED_RE =
  /\b(?:i(?:'ll|\s+will)\s+(?:set\s*up|setup|configure|handle)\s+(?:ssh\s+)?(?:login|auth|authentication|keys?)|you\s+don'?t\s+(?:have|need)\s+to\s+worry\s+about\s+(?:login|auth|keys?|that))\b/i

const CLIENT_WORKFLOW_CONDITIONAL_RE =
  /\b(?:so\s+that\s+i\s+can\s+run|if\s+i\s+run|when\s+(?:i|a\s+user|someone)\s+push(?:es)?)\b/i

const GREP_QUOTED_PATTERN_RE =
  /\b(?:e?grep|fgrep|rg|pgrep)\s+(?:-[A-Za-z0-9]+\s+)*(?:'[^']*'|"[^"]*")/g

const COMMAND_POSITION_DAEMON_START_RE =
  /(?:^|[;&(\n]\s*|\|\s+|(?:\b(?:setsid|nohup|sudo|exec|env)\s+)+)(?:\/[^\s;&|]*\/)?(?:sshd\b(?!\s+-[tT]\b)|nginx\b(?!\s+-[tvT]\b)|apache2\b|caddy\b|gunicorn\b|uvicorn\b|flask\b|pypiserver\b|python3?\s+-m\s+(?:http\.server|pypiserver)\b)/im

const SUBSTANTIVE_DAEMON_OR_SETUP_RE =
  /\b(?:ssh-keygen|useradd|usermod|adduser|passwd|chpasswd|setsid\b|nohup\b|service\s+\S+\s+(?!status\b)|systemctl\s+(?!status\b|is-active\b|is-enabled\b|show\b|list-)|supervisorctl\s+(?!status\b)|kill\b|pkill\b|killall\b|apt(?:-get)?\s+(?:install|remove|purge)|git\s+init\b|git\s+(?:-C\s+\S+\s+|--git-dir=\S+\s+)?config\s+(?!--get\b|--get-all\b|--get-regexp\b|--list\b|-l\b))/i

const EPHEMERAL_KEY_OR_LINE_CLEANUP_RE =
  /\b(?:sed\s+-i\s+['"]\/[^'"]*(?:selftest|test|temp|tk|zeratul)[^'"]*\/d['"]|truncate\s+-s\s*0\s+[^\s;|&]*authorized_keys)/i

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase())
}

function isPrivateOrLoopbackIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim())
  if (!m) return false
  const octets = [m[1]!, m[2]!, m[3]!, m[4]!].map((x) => Number.parseInt(x, 10))
  if (octets.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return false
  const [a, b] = [octets[0]!, octets[1]!]
  return (
    a === 127 ||
    a === 0 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

/**
 * Distinguish container/local service endpoints (`localhost`, `127.0.0.1`, single-label `server`,
 * `*.local`, `*.internal`) from public internet documentation/upstream URLs (`www.koth.org`,
 * `github.com`, `pypi.org`, `archive.ubuntu.com`, etc.).
 */
export function isContainerOrLocalServiceHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  if (lower.length === 0) return false
  if (isLoopbackHost(lower) || isPrivateOrLoopbackIpv4(lower)) return true
  if (!lower.includes(".")) return true
  return PRIVATE_HOST_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

export function normalizePosixPath(p: string): string {
  const trimmed = p.trim().replace(/[.,;:'")\]`]+$/, "")
  return trimmed.replace(/\/+$/, "") || "/"
}

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function extractExpectedOutputNear(text: string, anchorIdx: number): string | undefined {
  const window = text.slice(anchorIdx, Math.min(text.length, anchorIdx + 220))
  const patterns: ReadonlyArray<RegExp> = [
    /(?:see|get|receive|returns?|outputs?|prints?|responds?\s+with|contains?|body(?:\s+is)?)\s+(?:the\s+)?(?:output\s+|text\s+|response\s+)?["'`]([^"'`\n]{1,120})["'`]/i,
    /output\s*[:=]\s*["'`]([^"'`\n]{1,120})["'`]/i
  ]
  for (const re of patterns) {
    const m = re.exec(window)
    if (m?.[1] && m[1].trim().length > 0) {
      return m[1].trim()
    }
  }
  return undefined
}

function extractWorkflowMetadata(instruction: string): {
  readonly gitBranch?: string | undefined
  readonly probeFile?: string | undefined
  readonly probeContent?: string | undefined
} {
  let gitBranch: string | undefined
  const pushMatch = /\bgit\s+push\s+(?:-[A-Za-z]+\s+)*\S+\s+([A-Za-z0-9_./-]+)/.exec(instruction)
  if (pushMatch?.[1]) {
    gitBranch = pushMatch[1].trim()
  }

  let probeFile: string | undefined
  let probeContent: string | undefined
  const echoMatch = /echo\s+["']([^"'\n]{1,120})["']\s*>\s*([A-Za-z0-9_./-]+)/.exec(instruction)
  if (echoMatch?.[1] && echoMatch?.[2]) {
    probeContent = echoMatch[1].trim()
    probeFile = echoMatch[2].trim()
  }
  return {
    ...(gitBranch ? { gitBranch } : {}),
    ...(probeFile ? { probeFile } : {}),
    ...(probeContent ? { probeContent } : {})
  }
}

function isPreExistingRemoteServiceMention(instruction: string, matchIndex: number): boolean {
  const before = instruction.slice(Math.max(0, matchIndex - 90), matchIndex)
  return /\b(?:already\s+running|is\s+running|currently\s+running|available|hosted|reachable)\s+(?:at|on)\s*$/i.test(
    before
  )
}

/**
 * Deterministically extract a `PromptAcceptanceContract` strictly from the user's
 * task prompt (stripping any harness preamble via `parseStructuredPromptEnvelope`).
 */
export function extractPromptAcceptanceContract(rawPrompt: string): PromptAcceptanceContract {
  const parsed = parseStructuredPromptEnvelope(rawPrompt)
  const instruction = parsed.spec.objective
  if (instruction.trim().length === 0) {
    return {
      hasActiveContract: false,
      remoteInterfaces: [],
      requiredPorts: [],
      requiredPaths: [],
      requiredFileTokens: [],
      quantitativeThresholds: [],
      streamingParserCheckRequired: false,
      artifactInspectionPaths: [],
      requiredUsers: [],
      loginDelegatedToUser: false,
      clientWorkflowConditional: false,
      postCleanupLivenessRequired: false
    }
  }

  const externalClientCue = EXTERNAL_CLIENT_CUE_RE.test(instruction)
  const loginDelegatedToUser = LOGIN_DELEGATED_RE.test(instruction)
  const workflow = extractWorkflowMetadata(instruction)
  const hasHttpServerTheme =
    /\b(?:http|https|web\s*server|webserver|nginx|apache2?|caddy|flask|fastapi|uvicorn|gunicorn|pypiserver|pypi\s+server)\b/i.test(
      instruction
    )

  const remoteInterfaces: Array<PromptRemoteInterface> = []
  const seenInterfaceIds = new Set<string>()
  const portsByNum = new Map<number, PromptPortRequirement>()
  const pathsByKey = new Map<string, PromptPathRequirement>()
  const usersSet = new Set<string>()

  const upsertPort = (req: PromptPortRequirement): void => {
    const existing = portsByNum.get(req.port)
    if (!existing) {
      portsByNum.set(req.port, req)
      return
    }
    portsByNum.set(req.port, {
      port: req.port,
      protocol: existing.protocol !== "tcp" ? existing.protocol : req.protocol,
      bindScope:
        existing.bindScope === "external" || req.bindScope === "external" ? "external" : "any",
      ...(existing.daemonHint ?? req.daemonHint
        ? { daemonHint: existing.daemonHint ?? req.daemonHint }
        : {})
    })
  }

  const upsertPath = (req: PromptPathRequirement): void => {
    const key = normalizePosixPath(req.path)
    if (key === "/" || key.startsWith("/tmp/") || key === "/tmp") return
    const existing = pathsByKey.get(key)
    if (!existing || req.expectedKind === "git_bare_repo") {
      pathsByKey.set(key, {
        path: key,
        expectedKind: req.expectedKind,
        ...(req.expectedBranch ?? existing?.expectedBranch
          ? { expectedBranch: req.expectedBranch ?? existing?.expectedBranch }
          : {}),
        ...(req.writableByUser ?? existing?.writableByUser
          ? { writableByUser: req.writableByUser ?? existing?.writableByUser }
          : {})
      })
    }
  }

  const recordGitSshInterface = (input: {
    readonly raw: string
    readonly user?: string | undefined
    readonly host: string
    readonly port: number
    readonly remotePath: string
  }): void => {
    if (!isContainerOrLocalServiceHost(input.host)) return
    const id = `git_ssh:${input.remotePath}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(input.host) || externalClientCue ? "external" : "any"
    const nonRootUser =
      input.user && input.user.toLowerCase() !== "root" ? input.user : undefined
    if (nonRootUser) {
      usersSet.add(nonRootUser)
    }
    if (!seenInterfaceIds.has(id)) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "git_ssh",
        raw: input.raw,
        host: input.host,
        port: input.port,
        ...(input.user ? { user: input.user } : {}),
        remotePath: input.remotePath,
        ...(workflow.gitBranch ? { gitBranch: workflow.gitBranch } : {}),
        ...(workflow.probeFile ? { probeFile: workflow.probeFile } : {}),
        ...(workflow.probeContent ? { expectedOutput: workflow.probeContent } : {}),
        bindScope,
        localHosted: true,
        requiredDaemon: "sshd"
      })
    }
    upsertPort({ port: input.port, protocol: "ssh", bindScope, daemonHint: "sshd" })
    upsertPath({
      path: input.remotePath,
      expectedKind: "git_bare_repo",
      ...(workflow.gitBranch ? { expectedBranch: workflow.gitBranch } : {}),
      ...(nonRootUser ? { writableByUser: nonRootUser } : {})
    })
  }

  // 1a. Git-over-SSH remotes: `git clone user@host:/path` or `git remote add origin user@host:/path`
  const gitSshScpRe =
    /\bgit\s+(?:clone|remote\s+add\s+\S+)\s+([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+):(\/[A-Za-z0-9_./-]+)/g
  let m: RegExpExecArray | null
  while ((m = gitSshScpRe.exec(instruction)) !== null) {
    recordGitSshInterface({
      raw: m[0].trim(),
      user: m[1]!,
      host: m[2]!,
      port: 22,
      remotePath: normalizePosixPath(m[3]!)
    })
  }

  // 1b. Prose Git-over-SSH server specs: `over SSH at git@localhost:/git/project`
  const proseGitSshScpRe =
    /\b(?:over\s+ssh\s+(?:at\s+)?|ssh\s+(?:remote|repo(?:sitory)?|server)\s+(?:at\s+)?)`?([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+):(\/[A-Za-z0-9_./-]+)`?/gi
  while ((m = proseGitSshScpRe.exec(instruction)) !== null) {
    recordGitSshInterface({
      raw: `${m[1]!}@${m[2]!}:${normalizePosixPath(m[3]!)}`,
      user: m[1]!,
      host: m[2]!,
      port: 22,
      remotePath: normalizePosixPath(m[3]!)
    })
  }

  // 1c. `ssh://[user@]host[:port]/path`
  const gitSshUrlRe =
    /\b(?:git\s+(?:clone|remote\s+add\s+\S+)\s+)?ssh:\/\/(?:([A-Za-z0-9_.-]+)@)?([A-Za-z0-9_.-]+)(?::(\d{2,5}))?(\/[A-Za-z0-9_./-]+)/g
  while ((m = gitSshUrlRe.exec(instruction)) !== null) {
    recordGitSshInterface({
      raw: m[0].trim(),
      user: m[1],
      host: m[2]!,
      port: m[3] ? Number.parseInt(m[3], 10) : 22,
      remotePath: normalizePosixPath(m[4]!)
    })
  }

  // 2. Direct SSH commands (if not already covered by git_ssh)
  const sshCmdRe = /\bssh\s+(?:-p\s+(\d{2,5})\s+)?([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+)\b/g
  while ((m = sshCmdRe.exec(instruction)) !== null) {
    const port = m[1] ? Number.parseInt(m[1], 10) : 22
    const user = m[2]!
    const host = m[3]!
    if (!isContainerOrLocalServiceHost(host)) continue
    const id = `ssh:${host}:${port}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
    if (user.toLowerCase() !== "root") {
      usersSet.add(user)
    }
    if (!seenInterfaceIds.has(id) && !remoteInterfaces.some((r) => r.kind === "git_ssh")) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "ssh",
        raw: m[0].trim(),
        host,
        port,
        user,
        bindScope,
        localHosted: true,
        requiredDaemon: "sshd"
      })
    }
    upsertPort({ port, protocol: "ssh", bindScope, daemonHint: "sshd" })
  }

  // 3. HTTP/HTTPS endpoints (`curl http://server:8080/hello.html` or literal `https://localhost:8443/...`)
  const httpUrlRe = /\b(https?):\/\/([A-Za-z0-9_.-]+)(?::(\d{2,5}))?(\/[^\s`'"<>)\]]*)?/gi
  while ((m = httpUrlRe.exec(instruction)) !== null) {
    const scheme = m[1]!.toLowerCase() === "https" ? ("https" as const) : ("http" as const)
    const host = m[2]!
    const explicitPort = m[3] ? Number.parseInt(m[3], 10) : undefined
    const rawUrlPath = (m[4] ?? "/").replace(/[.,;:'")\]`]+$/, "") || "/"
    if (!isContainerOrLocalServiceHost(host)) {
      continue
    }
    const port = explicitPort ?? (scheme === "https" ? 443 : 80)
    if (port < 1 || port > 65535) continue
    const preExistingRemote =
      !isLoopbackHost(host) &&
      host.toLowerCase() !== "server" &&
      isPreExistingRemoteServiceMention(instruction, m.index)
    if (preExistingRemote) {
      continue
    }
    const id = `${scheme}:${port}:${rawUrlPath}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
    const expectedOutput = extractExpectedOutputNear(instruction, m.index + m[0].length)
    if (!seenInterfaceIds.has(id)) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "http",
        raw: m[0].replace(/[.,;:'")\]`]+$/, ""),
        scheme,
        host,
        port,
        urlPath: rawUrlPath,
        ...(expectedOutput ? { expectedOutput } : {}),
        bindScope,
        localHosted: true,
        requiredDaemon: "http"
      })
    }
    upsertPort({ port, protocol: "http", bindScope, daemonHint: "http" })
  }

  // 4. Explicit port mentions (`port 8080`, `listening on port 5000`, `webserver on port 8080`)
  const explicitPortRe =
    /\b(?:(?:web\s*server|http\s*server|server|service|daemon|nginx|listen(?:ing)?|running|bind|serve|serving)\b[^\n.;]{0,40}\bport\s+(\d{2,5})\b|\bport\s+(\d{2,5})\b[^\n.;]{0,30}\b(?:http|web|server|listen|serve|running))/gi
  while ((m = explicitPortRe.exec(instruction)) !== null) {
    const portNum = Number.parseInt(m[1] ?? m[2] ?? "", 10)
    if (Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535) {
      const protocol: "ssh" | "http" | "tcp" =
        portNum === 22
          ? "ssh"
          : /http|https|web|nginx|apache|caddy|pypi/i.test(m[0]) || hasHttpServerTheme
            ? "http"
            : "tcp"
      upsertPort({
        port: portNum,
        protocol,
        bindScope: externalClientCue ? "external" : "any",
        ...(protocol === "ssh"
          ? { daemonHint: "sshd" }
          : protocol === "http"
            ? { daemonHint: "http" }
            : {})
      })
    }
  }

  // 5. Explicit literal token-in-file placement requirements
  const fileTokenMap = new Map<string, PromptFileTokenRequirement>()
  const explicitFileTokenRe =
    /\b(?:add|place|put|define|configure|include|insert|write)\b[^\n.;]{0,90}`([A-Za-z_][A-Za-z0-9_.-]{2,48})`[^\n.;]{0,45}\b(?:to|in|into|inside)\s+`(\/(?!tmp\/)[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`/gi
  while ((m = explicitFileTokenRe.exec(instruction)) !== null) {
    const token = m[1]?.trim()
    const targetFile = m[2] ? normalizePosixPath(m[2]) : undefined
    if (token && targetFile && !targetFile.startsWith("/tmp/")) {
      fileTokenMap.set(`${targetFile}::${token}`, { path: targetFile, token })
    }
  }

  // 6. Explicit quantitative speedup (`>= 5000x faster`) & minimum accuracy/match (`>= 98% identical`) thresholds
  const quantitativeMap = new Map<string, PromptQuantitativeThreshold>()
  const speedupThresholdRe =
    /(?:(?:speedup(?:\s+ratios?)?|faster)[^\n.;]{0,60}?(?:at\s+least|minimum(?:\s+of)?|>=|≥)\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*x\b|(?:at\s+least|minimum(?:\s+of)?|>=|≥)\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*x\s*(?:faster|speedup)\b)/gi
  while ((m = speedupThresholdRe.exec(instruction)) !== null) {
    const rawNum = (m[1] ?? m[2] ?? "").replace(/,/g, "")
    const val = Number.parseFloat(rawNum)
    if (Number.isFinite(val) && val >= 2) {
      const id = `threshold:speedup:${val}x`
      quantitativeMap.set(id, {
        id,
        kind: "speedup_multiplier",
        comparator: "gte",
        targetValue: val,
        unit: "x",
        rawClause: m[0].replace(/\s+/g, " ").trim().slice(0, 140)
      })
    }
  }
  const percentMinThresholdRe =
    /(?:(?:match|accuracy|identical(?:\s+pixels)?|similarity|precision|recall|f1(?:\s+score)?)[^\n.;]{0,75}?(?:with\s+)?(?:at\s+least|minimum(?:\s+of)?|>=|≥)\s*(\d+(?:\.\d+)?)\s*%|(?:>=|≥|at\s+least|minimum(?:\s+of)?)\s*(\d+(?:\.\d+)?)\s*%\s*(?:identical(?:\s+pixels)?|pixel\s+match|match|accuracy|similarity)\b)/gi
  while ((m = percentMinThresholdRe.exec(instruction)) !== null) {
    const val = Number.parseFloat(m[1] ?? m[2] ?? "")
    if (Number.isFinite(val) && val >= 50 && val <= 100) {
      const id = `threshold:percent:${val}`
      quantitativeMap.set(id, {
        id,
        kind: "percentage_min",
        comparator: "gte",
        targetValue: val,
        unit: "%",
        rawClause: m[0].replace(/\s+/g, " ").trim().slice(0, 140)
      })
    }
  }

  // 7. Streaming / incremental delta parser self-check contract
  const streamingParserCheckRequired =
    /\b(?:streaming\s+(?:responses?|parsers?|tool\s*calls?|deltas?|chunks?|json)|corrupted\s+streaming|extract_[a-z0-9_]*streaming|incremental\s+(?:stream|chunk|delta)\s+(?:parser|state\s+machine))\b/i.test(
      instruction
    )

  // 8. Binary / 3D CAD / engineering geometry output artifact numeric & parametric inspection contract
  const artifactPathSet = new Set<string>()
  const hasExplicitDimensionalSpec =
    /\b(?:\d+(?:\.\d+)?\s*(?:mm|cm|deg|degrees?)\b|(?:outer_diameter|diameter|radius|thickness|height|length|twist_angle|angle|num_blades|blades?|solid|parametric)\s*[=:])/i.test(
      instruction
    ) ||
    (/\b(?:single\s+solid|PartDesign|TopoShape|parametric|bounding\s+box|volume)\b/i.test(
      instruction
    ) &&
      /\b\d+\b/.test(instruction))
  if (hasExplicitDimensionalSpec) {
    const cadArtifactRe =
      /(\/(?!tmp\/)[A-Za-z0-9_./-]+\.(?:fcstd|stl|step|stp|iges|igs|brep|glb|gltf|dxf))\b/gi
    while ((m = cadArtifactRe.exec(instruction)) !== null) {
      if (m[1]) {
        artifactPathSet.add(normalizePosixPath(m[1]))
      }
    }
  }
  const artifactInspectionPaths = [...artifactPathSet].sort()

  const requiredPorts = [...portsByNum.values()].sort((a, b) => a.port - b.port)
  const requiredPaths = [...pathsByKey.values()]
  const requiredFileTokens = [...fileTokenMap.values()]
  const quantitativeThresholds = [...quantitativeMap.values()]
  const requiredUsers = [...usersSet].sort()
  const hasActiveContract =
    remoteInterfaces.length > 0 ||
    requiredPorts.length > 0 ||
    requiredFileTokens.length > 0 ||
    quantitativeThresholds.length > 0 ||
    streamingParserCheckRequired ||
    artifactInspectionPaths.length > 0
  const clientWorkflowConditional =
    remoteInterfaces.some((r) => r.kind === "git_ssh") &&
    Boolean(workflow.gitBranch) &&
    CLIENT_WORKFLOW_CONDITIONAL_RE.test(instruction)
  const postCleanupLivenessRequired = requiredPorts.length > 0 || requiredPaths.length > 0

  return {
    hasActiveContract,
    remoteInterfaces,
    requiredPorts,
    requiredPaths,
    requiredFileTokens,
    quantitativeThresholds,
    streamingParserCheckRequired,
    artifactInspectionPaths,
    requiredUsers,
    loginDelegatedToUser,
    clientWorkflowConditional,
    postCleanupLivenessRequired
  }
}

/**
 * Stricter read-only classifier for Prompt Gate liveness/integrity verification.
 */
export function isStrictlyReadOnlyForPromptGate(command: string): boolean {
  const trimmed = command.replace(GREP_QUOTED_PATTERN_RE, "grep PATTERN").trim()
  if (trimmed.length === 0) return false
  if (/\b(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln|truncate)\b/.test(trimmed)) return false
  if (!isReadOnlyBashCommand(trimmed)) return false
  if (/\bgit\s+(?:-C\s+\S+\s+|--git-dir=\S+\s+)?update-ref\b/i.test(trimmed)) return false
  if (SUBSTANTIVE_DAEMON_OR_SETUP_RE.test(trimmed)) return false
  if (COMMAND_POSITION_DAEMON_START_RE.test(trimmed)) return false
  return true
}

/**
 * Extract any `/tmp/...` script created via shell heredoc or redirect so subsequent
 * executions (`bash /tmp/selftest.sh`) can be inspected for exact interfaces vs. downgrades.
 */
export function extractInlineTempScripts(command: string): ReadonlyArray<{
  readonly path: string
  readonly body: string
}> {
  const found: Array<{ readonly path: string; readonly body: string }> = []
  const lines = command.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const hdr =
      /(?:cat|tee)\s+(?:-[a-zA-Z]+\s+)?(?:>\s*(\/tmp\/[^\s;|&)'"]+)\s*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?|<<-?\s*['"]?([A-Za-z0-9_]+)['"]?\s*>\s*(\/tmp\/[^\s;|&)'"]+)|(\/tmp\/[^\s;|&)'"]+)\s*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?)/.exec(
        line
      )
    if (!hdr) continue
    const scriptPath = hdr[1] ?? hdr[4] ?? hdr[5]
    const delimiter = hdr[2] ?? hdr[3] ?? hdr[6]
    if (!scriptPath || !delimiter) continue
    const bodyLines: Array<string> = []
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j]!.trim() === delimiter) {
        found.push({ path: scriptPath, body: bodyLines.join("\n") })
        i = j
        break
      }
      bodyLines.push(lines[j]!)
    }
  }
  return found
}

function isAllowedProbeFileCleanupArg(arg: string, contract: PromptAcceptanceContract): boolean {
  const clean = arg.replace(/^['"]|['"]$/g, "")
  if (clean.startsWith("/tmp/")) return true
  if (clean.endsWith("/.ssh/authorized_keys") && contract.loginDelegatedToUser) return true
  if (!contract.clientWorkflowConditional) return false
  for (const iface of contract.remoteInterfaces) {
    if (iface.probeFile && (clean === iface.probeFile || clean.endsWith(`/${iface.probeFile}`))) {
      return true
    }
  }
  return false
}

/**
 * Classify a bash command's mutation impact relative to the Prompt Acceptance Contract.
 */
export function classifyBashMutationForPromptGate(
  command: string,
  contract: PromptAcceptanceContract
): PromptGateMutationClass {
  if (isStrictlyReadOnlyForPromptGate(command)) {
    return "none"
  }

  const withoutTmpHeredocs = command.replace(
    /(?:cat|tee)[^\n]*\/tmp\/[^\n]*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?[^\n]*\n[\s\S]*?\n\1\b/g,
    " "
  )

  if (
    SUBSTANTIVE_DAEMON_OR_SETUP_RE.test(withoutTmpHeredocs) ||
    COMMAND_POSITION_DAEMON_START_RE.test(withoutTmpHeredocs)
  ) {
    return "substantive"
  }

  for (const reqPath of contract.requiredPaths) {
    const escaped = escapeRegExp(reqPath.path)
    if (new RegExp(`\\brm\\s+[^\\n;&|]*${escaped}(?:\\s|$|[;&|])`).test(withoutTmpHeredocs)) {
      return "substantive"
    }
  }
  if (
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+[^\n;&|]*?\/(?:var\/www\/html|srv\/www|var\/www)(?:\s|$|[;&|])/.test(
      withoutTmpHeredocs
    )
  ) {
    return "substantive"
  }

  const strippedSafeRedirects = withoutTmpHeredocs.replace(
    /(?:[0-9]|&)?>>?\s*(?:\/dev\/null|\/dev\/tcp\/[^\s;|&)'"]+|\/tmp\/[^\s;|&)'"]+)/g,
    " "
  )
  if (/(?:^|[^0-9>])>(?!&)|>>/.test(strippedSafeRedirects)) {
    return "substantive"
  }

  const withoutClientBranchReset = contract.clientWorkflowConditional
    ? strippedSafeRedirects.replace(
        /\bgit\s+(?:-C\s+\S+\s+|--git-dir=\S+\s+)?update-ref\s+-d\s+refs\/heads\/[^\s;&|]+/g,
        " "
      )
    : strippedSafeRedirects
  const hadClientBranchReset = withoutClientBranchReset !== strippedSafeRedirects

  const hasNonCleanupMutator =
    /\b(?:mv|cp|mkdir|rmdir|touch|chmod|chown|ln|truncate(?!\s+-s\s*0\s+[^\s;|&]*authorized_keys)|perl\s+-i|tee|patch|install|git\s+(?:commit|push|reset|rebase|checkout|switch|merge|cherry-pick|clean|gc|init|clone|tag|am|apply|rm|mv|update-ref)|make|cmake|gcc|g\+\+|clang|rustc)\b/.test(
      withoutClientBranchReset
    )
  if (!hasNonCleanupMutator) {
    const rmMatches = [...withoutClientBranchReset.matchAll(/\brm\s+(?:-[a-zA-Z]+\s+)*([^\n;&|]+)/g)]
    const allRmAreEphemeral = rmMatches.every((rmMatch) => {
      const args = (rmMatch[1] ?? "")
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 0 && !t.startsWith("-"))
      return args.length > 0 && args.every((arg) => isAllowedProbeFileCleanupArg(arg, contract))
    })
    if (
      allRmAreEphemeral &&
      (rmMatches.length > 0 ||
        hadClientBranchReset ||
        EPHEMERAL_KEY_OR_LINE_CLEANUP_RE.test(withoutClientBranchReset))
    ) {
      return "ephemeral_cleanup"
    }
  }

  if (
    extractInlineTempScripts(command).length > 0 &&
    isStrictlyReadOnlyForPromptGate(withoutTmpHeredocs)
  ) {
    return "ephemeral_cleanup"
  }

  return "substantive"
}

export function hasFatalGitOrSshError(output: string): boolean {
  return /\b(?:fatal:\s+(?:not a git repository|could not read from remote|repository\b[^\n]*not found|unable to access)|permission denied\s*\(|connection refused|connection timed out|host key verification failed|ssh:\s+connect to host|kex_exchange_identification|no route to host)\b/i.test(
    output
  )
}

export function hasHttpFailureOutput(output: string): boolean {
  return /\b(?:HTTP\/[0-9.]+\s+[45]\d\d\b|curl:\s*\(\d+\)|connection refused|failed to connect|could not resolve host|empty reply from server)\b/i.test(
    output
  )
}

export function hasLivenessTransportFailure(output: string): boolean {
  return /\b(?:curl:\s*\((?:6|7|28|52|56)\)|connection refused|failed to connect|could not resolve host|empty reply from server|not listening|not running)\b/i.test(
    output
  )
}

export function detectsDestructiveTargetRemoval(
  text: string,
  contract: PromptAcceptanceContract
): string | undefined {
  for (const reqPath of contract.requiredPaths) {
    const escaped = escapeRegExp(reqPath.path)
    const rmMatch = new RegExp(
      `\\brm\\s+-[a-zA-Z]*r[a-zA-Z]*\\s+[^\\n;&|]*?${escaped}(?=$|[\\s;&|])`
    ).exec(text)
    if (rmMatch) {
      const after = text.slice(rmMatch.index + rmMatch[0].length)
      const recreated = new RegExp(
        `\\b(?:git\\s+init\\b[^\\n]*?${escaped}|mkdir\\s+(?:-p\\s+)?${escaped})\\b`
      ).test(after)
      if (!recreated) {
        return reqPath.path
      }
    }
  }
  const webRootMatch =
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+[^\n;&|]*?(\/(?:var\/www\/html|srv\/www|var\/www))(?=$|[\s;&|])/.exec(
      text
    )
  if (webRootMatch?.[1]) {
    const afterMatch = text.slice(webRootMatch.index + webRootMatch[0].length)
    if (!/\bmkdir\s+(?:-p\s+)?\/(?:var\/www\/html|srv\/www|var\/www)\b/.test(afterMatch)) {
      return webRootMatch[1]
    }
  }
  return undefined
}

export function buildHttpEndpointPattern(iface: PromptRemoteInterface): RegExp {
  const urlPath = iface.urlPath ?? "/"
  const portPart =
    iface.port === 80
      ? "(?::80)?"
      : iface.port === 443
        ? "(?::443)?"
        : `:${String(iface.port)}`
  const schemePart = iface.scheme === "https" ? "https" : "https?"
  const pathPart =
    urlPath === "/"
      ? "(?:\\/[^\\s'\"?#&)]*)?"
      : iface.expectedOutput
        ? `${escapeRegExp(urlPath)}\\/?`
        : `${escapeRegExp(urlPath)}(?:\\/[^\\s'\"?#&)]*)?`
  return new RegExp(
    `${schemePart}:\\/\\/[A-Za-z0-9_.$-]+${portPart}${pathPart}(?=$|[\\s'"?#&)])`,
    "i"
  )
}

export function specialistDestroyedStaticDeployment(summaryText: string): boolean {
  for (const sentence of summaryText.split(/(?:\r?\n|\.\s+)/)) {
    if (
      /\b(?:preserv(?:e|ed|ing)|kept|keep(?:ing)?|without\s+(?:deleting|removing|touching)|intact)\b/i.test(
        sentence
      )
    ) {
      continue
    }
    if (
      /\b(?:deleted|removed|wiped)\b[^\n.]*(?:\/var\/www\/(?:html|[A-Za-z0-9_.-]+)|\/srv\/www)/i.test(
        sentence
      )
    ) {
      return true
    }
  }
  return false
}
