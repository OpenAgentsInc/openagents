/**
 * Zeratul Prompt-Derived Acceptance Gate (`promptGate.ts`).
 *
 * General, task-neutral Layer-1 verification contract derived strictly from the
 * user's Step-0 prompt (zero hidden test leakage, zero task-slug hardcoding):
 *
 *   1. Exact-Interface & Principal Rule (Anti-Protocol/Principal-Downgrade):
 *      Every literal remote/protocol interface in the prompt (e.g. `git clone user@host:/path`,
 *      `ssh user@host`, `http(s)://host:port/path` + expected output) must be exercised over its
 *      real protocol, principal (`user@`), and resolvable host — substituting a local filesystem
 *      path (`git clone /path`), `root@` when a non-root user is specified, or `127.0.0.1`-only
 *      bind on an external host is flagged as a downgrade and does NOT clear the gate.
 *
 *   2. No-Mutation-After-Verify & Client-Workflow Ephemeral Cleanup:
 *      Tracks a monotonic `mutationEpoch` across edits, writes, mutating bash commands, and
 *      specialist escalations. Substantive mutations invalidate prior E2E and liveness receipts;
 *      ephemeral test cleanup (`/tmp/*`, temporary SSH test keys, or resetting a smoke commit/file
 *      on a conditional future-client-push workflow) preserves passed E2E receipts while requiring
 *      a fresh 100% read-only post-cleanup liveness & integrity check.
 *
 *   3. Post-Cleanup Live Daemon, Principal & Target Integrity Rule:
 *      When the prompt requires live ports/daemons or target repos/paths, requires a final
 *      100% read-only bash verification at the latest `mutationEpoch` (zero subsequent mutations)
 *      proving every required listener/endpoint, user principal, and bare-repo symbolic HEAD is
 *      intact.
 */
import * as Schema from "effect/Schema"
import {
  detectMaskedVerificationCommand,
  isReadOnlyBashCommand,
  parseStructuredPromptEnvelope
} from "./workingMemory.ts"
import { isVerificationShellCommand } from "./systemOneClient.ts"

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

function isLoopbackHost(host: string): boolean {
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

function normalizePosixPath(p: string): string {
  const trimmed = p.trim().replace(/[.,;:'")\]`]+$/, "")
  return trimmed.replace(/\/+$/, "") || "/"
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
  //    Public multi-label FQDNs (`http://www.koth.org/pmars/`, `https://github.com/...`) are ignored.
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

  // 5. Explicit literal token-in-file placement requirements (`Add ... (\`limit_req_zone\`) to \`/etc/nginx/nginx.conf\``)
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

  const requiredPorts = [...portsByNum.values()].sort((a, b) => a.port - b.port)
  const requiredPaths = [...pathsByKey.values()]
  const requiredFileTokens = [...fileTokenMap.values()]
  const quantitativeThresholds = [...quantitativeMap.values()]
  const requiredUsers = [...usersSet].sort()
  const hasActiveContract =
    remoteInterfaces.length > 0 ||
    requiredPorts.length > 0 ||
    requiredFileTokens.length > 0 ||
    quantitativeThresholds.length > 0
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
    requiredUsers,
    loginDelegatedToUser,
    clientWorkflowConditional,
    postCleanupLivenessRequired
  }
}

/**
 * Stricter read-only classifier for Prompt Gate liveness/integrity verification:
 * rejects daemon spawns, `git update-ref`, user/key management, and any file/repo mutation,
 * while permitting read-only `ps aux | grep nginx/pypiserver`, `systemctl status`, and `/dev/tcp`.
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

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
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
 * Classify a bash command's mutation impact relative to the Prompt Acceptance Contract:
 *   - `"none"`: strictly read-only command
 *   - `"ephemeral_cleanup"`: removes `/tmp/...` artifacts, temporary SSH test keys, or (when
 *     `clientWorkflowConditional === true`) resets the smoke-test probe file / branch ref without
 *     destroying target directories/repos or restarting daemons
 *   - `"substantive"`: creates/edits configs, hooks, repos, installs packages, starts/stops daemons,
 *     or removes deployed outputs on non-conditional endpoints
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

  // On conditional client-push workflows (`so that I can run ... git clone ... git push`),
  // `git --git-dir=/git/server update-ref -d refs/heads/<branch>` + removing temporary `/tmp/*`,
  // probe file, or temporary authorized_keys entry is valid post-test reset!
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

function hasFatalGitOrSshError(output: string): boolean {
  return /\b(?:fatal:\s+(?:not a git repository|could not read from remote|repository\b[^\n]*not found|unable to access)|permission denied\s*\(|connection refused|connection timed out|host key verification failed|ssh:\s+connect to host|kex_exchange_identification|no route to host)\b/i.test(
    output
  )
}

function hasHttpFailureOutput(output: string): boolean {
  return /\b(?:HTTP\/[0-9.]+\s+[45]\d\d\b|curl:\s*\(\d+\)|connection refused|failed to connect|could not resolve host|empty reply from server)\b/i.test(
    output
  )
}

function hasLivenessTransportFailure(output: string): boolean {
  return /\b(?:curl:\s*\((?:6|7|28|52|56)\)|connection refused|failed to connect|could not resolve host|empty reply from server|not listening|not running)\b/i.test(
    output
  )
}

function detectsDestructiveTargetRemoval(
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

function buildHttpEndpointPattern(iface: PromptRemoteInterface): RegExp {
  const urlPath = iface.urlPath ?? "/"
  const portPart =
    iface.port === 80
      ? "(?::80)?"
      : iface.port === 443
        ? "(?::443)?"
        : `:${String(iface.port)}`
  const schemePart = iface.scheme === "https" ? "https" : "https?"
  // When `expectedOutput` is unset (e.g. `/simple` package index), accept `/simple`, `/simple/`,
  // or `/simple/<pkg>/`; when `expectedOutput` is set (e.g. `/hello.html`), accept optional `/`.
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

function specialistDestroyedStaticDeployment(summaryText: string): boolean {
  for (const sentence of summaryText.split(/(?:\r?\n|\.\s+)/)) {
    if (/\b(?:preserv(?:e|ed|ing)|kept|keep(?:ing)?|without\s+(?:deleting|removing|touching)|intact)\b/i.test(sentence)) {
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

/**
 * Stateful, deterministic Prompt Gate Verifier tracked per Zeratul turn/session.
 */
export class ZeratulPromptGate {
  private contract: PromptAcceptanceContract
  private mutationEpoch = 0
  private readonly checkStates = new Map<string, PromptGateCheckState>()
  private readonly violations: Array<PromptGateViolation> = []
  private readonly tempScripts = new Map<string, string>()
  private detectedBindScopeDowngrade = false

  constructor(prompt = "") {
    this.contract = extractPromptAcceptanceContract(prompt)
    this.initializeChecks()
  }

  resetFromPrompt(prompt: string): void {
    this.contract = extractPromptAcceptanceContract(prompt)
    this.mutationEpoch = 0
    this.violations.length = 0
    this.tempScripts.clear()
    this.detectedBindScopeDowngrade = false
    this.initializeChecks()
  }

  private initializeChecks(): void {
    this.checkStates.clear()
    for (const iface of this.contract.remoteInterfaces) {
      this.checkStates.set(iface.id, {
        id: iface.id,
        kind: "exact_interface",
        status: "pending",
        verifiedAtMutationEpoch: undefined,
        detail: this.describeInterfaceRequirement(iface)
      })
    }
    for (const ft of this.contract.requiredFileTokens ?? []) {
      const id = `file_token:${ft.path}:${ft.token}`
      this.checkStates.set(id, {
        id,
        kind: "file_token",
        status: "pending",
        verifiedAtMutationEpoch: undefined,
        detail: `Ensure literal \`${ft.token}\` is defined inside \`${ft.path}\` (not only in an included file) and verify with \`grep -n "${ft.token}" ${ft.path}\`.`
      })
    }
    for (const qt of this.contract.quantitativeThresholds ?? []) {
      const cHint =
        qt.kind === "speedup_multiplier" && qt.targetValue >= 100
          ? " (for >= 100x algorithmic targets, compile a native C/C++ `-O3 -shared -fPIC` shared library via `ctypes` or C-API rather than pure Python)"
          : ""
      this.checkStates.set(qt.id, {
        id: qt.id,
        kind: "quantitative_threshold",
        status: "pending",
        verifiedAtMutationEpoch: undefined,
        detail: `Measure and print the actual metric via \`bash\` confirming >= ${qt.targetValue}${qt.unit} (${qt.rawClause})${cHint}.`
      })
    }
    if (this.contract.postCleanupLivenessRequired) {
      this.checkStates.set("post_cleanup_liveness", {
        id: "post_cleanup_liveness",
        kind: "post_cleanup_liveness",
        status: "pending",
        verifiedAtMutationEpoch: undefined,
        detail: this.describeLivenessRequirement()
      })
    }
  }

  private describeInterfaceRequirement(iface: PromptRemoteInterface): string {
    if (iface.kind === "git_ssh") {
      const reqUser = iface.user && iface.user.toLowerCase() !== "root" ? iface.user : undefined
      const hostHint = !isLoopbackHost(iface.host)
        ? ` + map \`127.0.0.1 ${iface.host}\` in \`/etc/hosts\``
        : ""
      const userHint = reqUser
        ? `create unlocked OS user \`${reqUser}\` (\`useradd -m -s /bin/bash ${reqUser} && passwd -d ${reqUser}\`) with write ownership on \`${iface.remotePath}\` & webroot${hostHint}, then test AS \`${reqUser}@${iface.host}:${iface.remotePath}\` (NEVER downgrade to \`root@\` or local path \`git clone ${iface.remotePath}\`)`
        : `test real SSH \`${iface.raw}\`${hostHint} over live \`sshd\` (NEVER substitute local path \`git clone ${iface.remotePath}\`)`
      const pushHint = iface.gitBranch ? ` and \`git push origin ${iface.gitBranch}\`` : ""
      return `SSH git check: ${userHint}${pushHint}.`
    }
    if (iface.kind === "ssh") {
      const reqUser = iface.user && iface.user.toLowerCase() !== "root" ? iface.user : undefined
      return `Exercise real SSH \`${iface.raw}\` over port ${iface.port}${reqUser ? ` as OS user \`${reqUser}\`` : ""}.`
    }
    const scheme = iface.scheme ?? "http"
    const bindHint = iface.bindScope === "external" ? " (bind `0.0.0.0`, NOT `127.0.0.1`)" : ""
    const expectedHint = iface.expectedOutput
      ? ` returning "${iface.expectedOutput}"`
      : " returning HTTP 2xx/3xx"
    const hostTarget = !isLoopbackHost(iface.host) ? iface.host : "127.0.0.1"
    return `HTTP check: request \`${scheme}://${hostTarget}:${iface.port}${iface.urlPath ?? "/"}\`${bindHint}${expectedHint}.`
  }

  private describeLivenessRequirement(): string {
    const portList = this.contract.requiredPorts.map((p) => `${p.port}/${p.protocol}`).join(", ")
    const userList =
      this.contract.requiredUsers.length > 0
        ? `OS user [${this.contract.requiredUsers.map((u) => `id ${u}`).join(", ")}] exists`
        : ""
    const pathList = this.contract.requiredPaths
      .map((p) =>
        p.expectedKind === "git_bare_repo"
          ? `${p.path} (bare repo, \`git --git-dir=${p.path} symbolic-ref HEAD\` === \`refs/heads/${p.expectedBranch ?? "master"}\` — NEVER detached SHA, executable \`post-receive\`)`
          : p.path
      )
      .join(", ")
    const httpEndpoints = this.contract.remoteInterfaces
      .filter((r) => r.kind === "http")
      .map((r) => {
        const scheme = r.scheme ?? "http"
        const targetHost = !isLoopbackHost(r.host) ? r.host : "127.0.0.1"
        return this.contract.clientWorkflowConditional
          ? `${scheme}://${targetHost}:${r.port}/ responds`
          : `${scheme}://${targetHost}:${r.port}${r.urlPath ?? "/"} live${r.expectedOutput ? ` ("${r.expectedOutput}")` : ""}`
      })
      .join(", ")
    const cleanupAdvice = this.contract.clientWorkflowConditional
      ? "Clean temporary `/tmp/*`, test SSH keys, and optional smoke test ref/file so the repo is ready for a fresh push, then run ONE 100% read-only bash check confirming "
      : "Clean temporary `/tmp/*` files (keeping deployed server outputs intact), then run ONE 100% read-only bash check confirming "
    const parts = [
      portList ? `ports [${portList}] listening` : "",
      userList,
      pathList ? `paths [${pathList}]` : "",
      httpEndpoints ? `endpoints [${httpEndpoints}]` : ""
    ].filter((s) => s.length > 0)
    return `${cleanupAdvice}${parts.join(" + ")} — with ZERO mutations afterward.`
  }

  getContract(): PromptAcceptanceContract {
    return this.contract
  }

  hasActiveContract(): boolean {
    return this.contract.hasActiveContract
  }

  hasQuantitativeThresholds(): boolean {
    return (this.contract.quantitativeThresholds?.length ?? 0) > 0
  }

  hasUnmetQuantitativeThresholds(): boolean {
    for (const st of this.checkStates.values()) {
      if (st.kind === "quantitative_threshold" && st.status !== "passed") {
        return true
      }
    }
    return false
  }

  private evaluateQuantitativeThresholdsInOutput(rawText: string): void {
    const thresholds = this.contract.quantitativeThresholds ?? []
    if (thresholds.length === 0 || rawText.trim().length === 0) return

    // Strip target/requirement restatements (`>= 5000x`, `at least 5000x`, `< 5000x`, `target 98%`)
    // so only measured empirical numbers remain.
    const scrubbed = rawText.replace(
      /(?:at\s+least|minimum(?:\s+of)?|>=|≥|<|<=|≤|vs\.?|versus|below|under|short\s+of|target(?:ing|\s+is|\s*:)?|threshold(?:\s+is|\s*:)?|required(?:\s*:)?|must\s+be|need(?:s|ed)?)\s*\d+(?:,\d{3})*(?:\.\d+)?\s*(?:x|%)/gi,
      " "
    )

    for (const qt of thresholds) {
      let summaryMetric: number | undefined
      const measuredValues: Array<number> = []
      if (qt.kind === "speedup_multiplier") {
        const geomeanRe =
          /(?:geometric\s+mean(?:\s+speedup)?|geomean(?:\s+speedup)?|overall\s+speedup|mean\s+speedup)[^\n\d]{0,35}(\d+(?:,\d{3})*(?:\.\d+)?)\s*x\b/gi
        let gm: RegExpExecArray | null
        while ((gm = geomeanRe.exec(scrubbed)) !== null) {
          const gv = Number.parseFloat((gm[1] ?? "").replace(/,/g, ""))
          if (Number.isFinite(gv) && gv > 0) {
            summaryMetric = gv
          }
        }
        const speedRe =
          /(?:(?:speedup|geomean|geometric\s+mean|ratio|mean|median|achieved|measured)[^\n:=]{0,45}[:=]?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*x?\b|\b(\d+(?:,\d{3})*(?:\.\d+)?)\s*x\s*(?:faster|speedup)\b|\b(\d{2,}(?:,\d{3})*(?:\.\d+)?)\s*x\b)/gi
        let m: RegExpExecArray | null
        while ((m = speedRe.exec(scrubbed)) !== null) {
          const v = Number.parseFloat((m[1] ?? m[2] ?? m[3] ?? "").replace(/,/g, ""))
          if (Number.isFinite(v) && v > 0 && v !== qt.targetValue) {
            measuredValues.push(v)
          } else if (
            Number.isFinite(v) &&
            v === qt.targetValue &&
            /\b(?:achieved|measured|geomean|speedup\s*[:=])\b/i.test(m[0])
          ) {
            measuredValues.push(v)
          }
        }
      } else {
        const pctRe =
          /(?:(?:identical|pixel\s*match|pixels?\s*equal|match(?:ing)?|accuracy|similarity|equal)[^\n%]{0,45}?(\d+(?:\.\d+)?)\s*%|\b(\d+(?:\.\d+)?)\s*%\s*(?:identical|match|pixel|accuracy|similarity)\b|(?:pixel_match|identical_ratio|match_ratio|match_rate)\s*[:=]\s*(0\.\d+))/gi
        let m: RegExpExecArray | null
        while ((m = pctRe.exec(scrubbed)) !== null) {
          const v = m[3] ? Number.parseFloat(m[3]) * 100 : Number.parseFloat(m[1] ?? m[2] ?? "")
          if (Number.isFinite(v) && v > 0 && v <= 100 && v !== qt.targetValue) {
            measuredValues.push(Number(v.toFixed(3)))
          } else if (
            Number.isFinite(v) &&
            v === qt.targetValue &&
            /\b(?:achieved|measured|identical|match\s*[:=])\b/i.test(m[0])
          ) {
            measuredValues.push(v)
          }
        }
      }

      if (summaryMetric === undefined && measuredValues.length === 0) continue
      const best = summaryMetric ?? Math.max(...measuredValues)
      if (best >= qt.targetValue) {
        this.markCheckStatus(
          qt.id,
          "passed",
          `Verified measured ${best}${qt.unit} >= ${qt.targetValue}${qt.unit} @m${this.mutationEpoch}.`
        )
        this.clearViolation(qt.id)
      } else {
        const optHint =
          qt.kind === "speedup_multiplier"
            ? "Compile a native C/C++ `-O3 -shared -fPIC` kernel (`ctypes`/C-API) with bitset/integer adjacency pruning and re-benchmark"
            : "Refine layout/model parameters and re-measure"
        this.markCheckStatus(
          qt.id,
          "pending",
          `Measured ${best}${qt.unit} is BELOW required >= ${qt.targetValue}${qt.unit} target. ${optHint} until >= ${qt.targetValue}${qt.unit}.`
        )
        this.pushViolation({
          code: "UNMET_QUANTITATIVE_THRESHOLD",
          checkId: qt.id,
          message: `Measured ${best}${qt.unit} < required ${qt.targetValue}${qt.unit}.`
        })
      }
    }
  }

  getMutationEpoch(): number {
    return this.mutationEpoch
  }

  getCheckStates(): ReadonlyArray<PromptGateCheckState> {
    return [...this.checkStates.values()]
  }

  getViolations(): ReadonlyArray<PromptGateViolation> {
    return this.violations
  }

  private pushViolation(v: PromptGateViolation): void {
    const idx = this.violations.findIndex((e) => e.code === v.code && e.checkId === v.checkId)
    if (idx >= 0) {
      this.violations[idx] = v
    } else {
      this.violations.push(v)
    }
  }

  private clearViolation(checkId: string, code?: PromptGateViolation["code"]): void {
    for (let i = this.violations.length - 1; i >= 0; i -= 1) {
      const cur = this.violations[i]!
      if (cur.checkId === checkId && (code === undefined || cur.code === code)) {
        this.violations.splice(i, 1)
      }
    }
  }

  /**
   * Record a file `write`/`edit` tool call.
   * Writing under `/tmp/` caches script content for inspection when executed; editing outside
   * `/tmp/` is a substantive mutation that invalidates prior contract verifications.
   */
  observeFileMutation(input: {
    readonly path: string
    readonly content?: string | undefined
  }): void {
    const normalized = normalizePosixPath(input.path)
    if (normalized.startsWith("/tmp/")) {
      if (input.content !== undefined) {
        this.tempScripts.set(normalized, input.content)
      }
      return
    }
    this.advanceMutationEpoch("substantive", `file edit ${normalized}`)
    if (input.content !== undefined) {
      for (const ft of this.contract.requiredFileTokens ?? []) {
        if (ft.path === normalized && input.content.includes(ft.token)) {
          const id = `file_token:${ft.path}:${ft.token}`
          this.markCheckStatus(
            id,
            "passed",
            `Verified \`${ft.token}\` written to \`${ft.path}\` @m${this.mutationEpoch}.`
          )
          this.clearViolation(id)
        }
      }
    }
  }

  /**
   * Record an external System-Two subagent escalation.
   * Always invalidates `post_cleanup_liveness` so the outer controller directly verifies live
   * ports, principals, daemons, and target/symbolic-HEAD integrity in the container. Accepts
   * specialist exact-interface receipts ONLY when the summary reports concrete non-downgraded
   * verification matching the prompt's protocol and user principal.
   */
  observeExternalSpecialistMutation(summaryText: string): void {
    if (!this.contract.hasActiveContract) return
    this.advanceMutationEpoch("substantive", "System-Two specialist execution")

    const staticSabotage =
      !this.contract.clientWorkflowConditional && specialistDestroyedStaticDeployment(summaryText)

    for (const iface of this.contract.remoteInterfaces) {
      if (iface.kind === "git_ssh" && iface.remotePath) {
        const escapedPath = escapeRegExp(iface.remotePath)
        const reqUser = iface.user && iface.user.toLowerCase() !== "root" ? iface.user : undefined
        const mentionsAnySshClone = new RegExp(
          `(?:ssh:\\/\\/[^\\s\`'"]*${escapedPath}|[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:${escapedPath})`,
          "i"
        ).test(summaryText)
        const mentionsRequiredUserSsh = reqUser
          ? new RegExp(
              `(?:ssh:\\/\\/${escapeRegExp(reqUser)}@[^\\s\`'"]*${escapedPath}|\\b${escapeRegExp(reqUser)}@[A-Za-z0-9_.-]+:${escapedPath})`,
              "i"
            ).test(summaryText)
          : mentionsAnySshClone
        const mentionsRootOnlySsh =
          Boolean(reqUser) &&
          !mentionsRequiredUserSsh &&
          new RegExp(`(?:ssh:\\/\\/root@|\\broot@[A-Za-z0-9_.-]+:${escapedPath})`, "i").test(
            summaryText
          )
        const mentionsPush = /\bpush(?:ed|ing)?\b/i.test(summaryText)
        const mentionsLocalClone = new RegExp(
          `clon(?:ed|ing)\\s+\`?${escapedPath}\`?(?:\\s|,|\\.)`,
          "i"
        ).test(summaryText)

        if (
          mentionsRequiredUserSsh &&
          mentionsPush &&
          !staticSabotage &&
          !hasFatalGitOrSshError(summaryText)
        ) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Specialist verified real SSH git clone+push as \`${reqUser ?? "ssh"}@...:${iface.remotePath}\` @m${this.mutationEpoch} (outer read-only liveness check required).`
          )
          this.clearViolation(iface.id)
        } else if (mentionsRootOnlySsh && reqUser) {
          this.markCheckStatus(
            iface.id,
            "downgraded",
            `PRINCIPAL DOWNGRADE: Specialist tested SSH as \`root@\` instead of required user \`${reqUser}@${iface.host}\`. Create/unlock user \`${reqUser}\`, map \`127.0.0.1 ${iface.host}\` in \`/etc/hosts\`, grant \`${reqUser}\` write ownership on \`${iface.remotePath}\` & webroot, and test \`${reqUser}@${iface.host}:${iface.remotePath}\`.`
          )
          this.pushViolation({
            code: "PRINCIPAL_DOWNGRADE",
            checkId: iface.id,
            message: `Specialist tested SSH as \`root@\` instead of prompt user \`${reqUser}@${iface.host}\`.`
          })
        } else if (mentionsLocalClone && !mentionsAnySshClone) {
          this.markCheckStatus(
            iface.id,
            "downgraded",
            `PROTOCOL DOWNGRADE: Specialist only cloned local path \`${iface.remotePath}\` without testing SSH (\`${iface.raw}\`).`
          )
          this.pushViolation({
            code: "PROTOCOL_DOWNGRADE",
            checkId: iface.id,
            message: `Specialist bypassed SSH transport by cloning local path \`${iface.remotePath}\`.`
          })
        }
      } else if (iface.kind === "http") {
        const urlPath = iface.urlPath ?? "/"
        const portStr = String(iface.port)
        const mentionsEndpoint =
          (buildHttpEndpointPattern(iface).test(summaryText) ||
            new RegExp(`:${portStr}${escapeRegExp(urlPath)}`, "i").test(summaryText)) &&
          /\b(?:200|301|302)\b/.test(summaryText)
        const mentionsExpected = !iface.expectedOutput || summaryText.includes(iface.expectedOutput)
        if (
          mentionsEndpoint &&
          mentionsExpected &&
          !staticSabotage &&
          !hasHttpFailureOutput(summaryText)
        ) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Specialist verified ${iface.scheme ?? "http"} :${portStr}${urlPath}${iface.expectedOutput ? ` ("${iface.expectedOutput}")` : ""} @m${this.mutationEpoch}.`
          )
          this.clearViolation(iface.id)
        } else if (staticSabotage) {
          this.markCheckStatus(
            iface.id,
            "stale",
            `Specialist deleted deployed static output after HTTP verification. Ensure :${portStr}${urlPath} serves expected content.`
          )
          this.pushViolation({
            code: "POST_VERIFY_MUTATION",
            checkId: iface.id,
            message: "Specialist removed deployed HTTP output after self-test."
          })
        }
      }
    }
    for (const ft of this.contract.requiredFileTokens ?? []) {
      const id = `file_token:${ft.path}:${ft.token}`
      const mentionsTokenInPath = new RegExp(
        `(?:${escapeRegExp(ft.token)}[^\\n.]{0,80}${escapeRegExp(ft.path)}|${escapeRegExp(ft.path)}[^\\n.]{0,80}${escapeRegExp(ft.token)})`,
        "i"
      ).test(summaryText)
      if (mentionsTokenInPath && !staticSabotage) {
        this.markCheckStatus(
          id,
          "passed",
          `Specialist verified \`${ft.token}\` in \`${ft.path}\` @m${this.mutationEpoch}.`
        )
        this.clearViolation(id)
      }
    }
    if (!staticSabotage) {
      this.evaluateQuantitativeThresholdsInOutput(summaryText)
    }
  }

  private advanceMutationEpoch(kind: "ephemeral_cleanup" | "substantive", reason: string): void {
    this.mutationEpoch += 1
    if (!this.contract.hasActiveContract) return

    for (const [id, st] of this.checkStates.entries()) {
      if (st.status !== "passed") continue
      if (kind === "substantive" || st.kind === "post_cleanup_liveness") {
        this.checkStates.set(id, {
          ...st,
          status: "stale",
          detail:
            st.kind === "post_cleanup_liveness"
              ? `Invalidated by mutation @m${this.mutationEpoch} (${reason}). Run ONE 100% read-only liveness & integrity check with zero mutations afterward.`
              : `Invalidated by substantive mutation @m${this.mutationEpoch} (${reason}). Re-verify \`${id}\`.`
        })
        this.pushViolation({
          code: "POST_VERIFY_MUTATION",
          checkId: id,
          message: `Check \`${id}\` was invalidated by ${kind} mutation (${reason}) at mutation epoch ${this.mutationEpoch}.`
        })
      }
    }
  }

  private markCheckStatus(id: string, status: PromptCheckStatus, detail: string): void {
    const existing = this.checkStates.get(id)
    if (!existing) return
    this.checkStates.set(id, {
      ...existing,
      status,
      verifiedAtMutationEpoch: status === "passed" ? this.mutationEpoch : undefined,
      detail
    })
  }

  private resolveCombinedCommandText(command: string): string {
    const parts = [command]
    for (const [scriptPath, body] of this.tempScripts.entries()) {
      if (command.includes(scriptPath)) {
        parts.push(`\n# [cached script ${scriptPath}]\n${body}`)
      }
    }
    return parts.join("\n")
  }

  /**
   * Observe a completed `bash` tool execution and update the Prompt Gate state machine.
   */
  observeBashExecution(input: {
    readonly command: string
    readonly exitCode: number
    readonly ok: boolean
    readonly output: string
  }): void {
    const command = input.command.trim()
    if (command.length === 0) return

    // 1. Capture any inline `/tmp/...` scripts defined in this command
    for (const script of extractInlineTempScripts(command)) {
      this.tempScripts.set(normalizePosixPath(script.path), script.body)
    }

    if (!this.contract.hasActiveContract) return

    const masked = detectMaskedVerificationCommand(command)
    const combinedText = this.resolveCombinedCommandText(command)
    const cleanPassed = input.ok && input.exitCode === 0 && !masked

    // 2. Detect external-bind-scope downgrade (e.g. binding HTTP server strictly to 127.0.0.1)
    for (const portReq of this.contract.requiredPorts) {
      if (portReq.bindScope === "external" && portReq.protocol === "http") {
        const loopbackOnlyBind = new RegExp(
          `(?:--bind\\s+(?:127\\.0\\.0\\.1|localhost)\\b|listen\\s+127\\.0\\.0\\.1:${portReq.port}\\b|-b\\s+127\\.0\\.0\\.1:${portReq.port}\\b)`,
          "i"
        ).test(combinedText)
        const externalBind = new RegExp(
          `(?:--bind\\s+(?:0\\.0\\.0\\.0|::)\\b|listen\\s+(?:0\\.0\\.0\\.0:)?${portReq.port}\\b|-b\\s+0\\.0\\.0\\.0:${portReq.port}\\b|-p\\s+${portReq.port}\\b)`,
          "i"
        ).test(combinedText)
        if (loopbackOnlyBind && !externalBind) {
          this.detectedBindScopeDowngrade = true
          const httpCheck = this.contract.remoteInterfaces.find(
            (r) => r.kind === "http" && r.port === portReq.port
          )
          if (httpCheck) {
            this.markCheckStatus(
              httpCheck.id,
              "downgraded",
              `Server on port ${portReq.port} bound to loopback-only (\`127.0.0.1\`), but prompt requires \`${httpCheck.host}:${portReq.port}\`. Bind \`0.0.0.0:${portReq.port}\`.`
            )
            this.pushViolation({
              code: "BIND_SCOPE_DOWNGRADE",
              checkId: httpCheck.id,
              message: `Port ${portReq.port} bound to 127.0.0.1 instead of 0.0.0.0.`
            })
          }
        } else if (externalBind) {
          this.detectedBindScopeDowngrade = false
          const httpCheck = this.contract.remoteInterfaces.find(
            (r) => r.kind === "http" && r.port === portReq.port
          )
          if (httpCheck) {
            this.clearViolation(httpCheck.id, "BIND_SCOPE_DOWNGRADE")
          }
        }
      }
    }

    // 3. Classify mutation impact using `combinedText` BEFORE evaluating check passes.
    const mutationClass = classifyBashMutationForPromptGate(combinedText, this.contract)
    if (mutationClass === "substantive") {
      this.advanceMutationEpoch("substantive", command.replace(/\s+/g, " ").slice(0, 72))
    } else if (mutationClass === "ephemeral_cleanup") {
      this.advanceMutationEpoch("ephemeral_cleanup", command.replace(/\s+/g, " ").slice(0, 72))
    }

    const destroyedTarget = detectsDestructiveTargetRemoval(combinedText, this.contract)
    if (destroyedTarget) {
      this.advanceMutationEpoch("substantive", `destructive removal of ${destroyedTarget}`)
      this.pushViolation({
        code: "DESTRUCTIVE_CLEANUP",
        checkId: "post_cleanup_liveness",
        message: `Command removed configured target directory \`${destroyedTarget}\` without recreating it.`
      })
      return
    }

    if (masked && (this.mutationEpoch > 0 || isVerificationShellCommand(command))) {
      this.pushViolation({
        code: "MASKED_VERIFICATION",
        checkId: "post_cleanup_liveness",
        message: `Command masked its exit status (\`${command.slice(0, 80)}\`).`
      })
      return
    }

    // 4. Evaluate Exact-Interface Checks against `combinedText` + `input.output`
    for (const iface of this.contract.remoteInterfaces) {
      if (iface.kind === "git_ssh" && iface.remotePath) {
        const escapedPath = escapeRegExp(iface.remotePath)
        const reqUser = iface.user && iface.user.toLowerCase() !== "root" ? iface.user : undefined
        const usesAnySshTransport =
          new RegExp(
            `(?:git\\s+(?:clone|ls-remote|fetch|push|remote\\s+add\\s+\\S+)[^\\n]*?(?:[A-Za-z0-9_.-]+@[A-Za-z0-9_.$-]+:${escapedPath}|ssh:\\/\\/[^\\s'"]+${escapedPath})|git_ssh_command[^\\n]*ssh[^\\n]*git\\s+(?:clone|push))`,
            "i"
          ).test(combinedText) ||
          (new RegExp(`\\bssh\\b[^\\n]*?(?:git-upload-pack|git-receive-pack)[^\\n]*${escapedPath}`, "i").test(
            combinedText
          ) &&
            /\bgit\s+push\b/i.test(combinedText))

        const usesRequiredUserSsh = reqUser
          ? new RegExp(
              `(?:\\b${escapeRegExp(reqUser)}@[A-Za-z0-9_.$-]+:${escapedPath}|ssh:\\/\\/${escapeRegExp(reqUser)}@[^\\s'"]+${escapedPath}|-l\\s+${escapeRegExp(reqUser)}\\b)`,
              "i"
            ).test(combinedText)
          : usesAnySshTransport

        const usesRootInsteadOfUser =
          Boolean(reqUser) &&
          usesAnySshTransport &&
          !usesRequiredUserSsh &&
          /\broot@[A-Za-z0-9_.$-]+:|ssh:\/\/root@/i.test(combinedText)

        const usesLocalPathClone = new RegExp(
          `\\bgit\\s+clone\\s+(?:-[A-Za-z]+\\s+)*(?:file:\\/\\/)?${escapedPath}(?:\\s|$|['"])`,
          "i"
        ).test(combinedText)

        if (usesLocalPathClone && !usesAnySshTransport) {
          const cur = this.checkStates.get(iface.id)
          if (cur?.status !== "passed") {
            this.markCheckStatus(
              iface.id,
              "downgraded",
              `PROTOCOL DOWNGRADE: \`git clone ${iface.remotePath}\` used a local file path instead of SSH (\`${iface.raw}\`).`
            )
            this.pushViolation({
              code: "PROTOCOL_DOWNGRADE",
              checkId: iface.id,
              message: `Local path \`git clone ${iface.remotePath}\` substituted for SSH remote \`${iface.raw}\`.`
            })
          }
        } else if (usesRootInsteadOfUser && reqUser) {
          const cur = this.checkStates.get(iface.id)
          if (cur?.status !== "passed") {
            this.markCheckStatus(
              iface.id,
              "downgraded",
              `PRINCIPAL DOWNGRADE: Tested SSH as \`root@\` instead of required user \`${reqUser}@${iface.host}\`. Create/unlock OS user \`${reqUser}\`, map \`127.0.0.1 ${iface.host}\` in \`/etc/hosts\`, ensure \`${iface.remotePath}\` & webroot are writable by \`${reqUser}\`, and test \`${reqUser}@${iface.host}:${iface.remotePath}\`.`
            )
            this.pushViolation({
              code: "PRINCIPAL_DOWNGRADE",
              checkId: iface.id,
              message: `Tested SSH as \`root@\` instead of prompt principal \`${reqUser}@${iface.host}\`.`
            })
          }
        } else if (usesRequiredUserSsh && cleanPassed && !hasFatalGitOrSshError(input.output)) {
          const requiresBranchPush = Boolean(iface.gitBranch)
          const exercisedPush =
            !requiresBranchPush ||
            new RegExp(`\\bgit\\s+push\\b[^\\n]*\\b${escapeRegExp(iface.gitBranch!)}\\b`, "i").test(
              combinedText
            ) ||
            /\bgit\s+push\b/i.test(combinedText)
          if (exercisedPush) {
            this.markCheckStatus(
              iface.id,
              "passed",
              `Verified real SSH git transport${reqUser ? ` as \`${reqUser}@\`` : ""} to \`${iface.remotePath}\` @m${this.mutationEpoch}.`
            )
            this.clearViolation(iface.id)
          }
        }
      } else if (iface.kind === "ssh") {
        const reqUser = iface.user && iface.user.toLowerCase() !== "root" ? iface.user : undefined
        const usesSsh = reqUser
          ? new RegExp(`\\bssh\\b[^\\n]*\\b${escapeRegExp(reqUser)}@[A-Za-z0-9_.$-]+`, "i").test(
              combinedText
            )
          : /\bssh\b[^\n]*[A-Za-z0-9_.-]+@[A-Za-z0-9_.$-]+/i.test(combinedText)
        if (usesSsh && cleanPassed && !hasFatalGitOrSshError(input.output)) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Verified SSH connection over port ${iface.port} @m${this.mutationEpoch}.`
          )
          this.clearViolation(iface.id)
        }
      } else if (iface.kind === "http") {
        const hitsEndpoint = buildHttpEndpointPattern(iface).test(combinedText)
        const hasUnmitigatedHttpError =
          hasLivenessTransportFailure(input.output) ||
          (/\b(?:HTTP\/[0-9.]+\s+[45]\d\d\b|HTTP\s+[45]\d\d\b)/i.test(input.output) &&
            !/\b(?:HTTP\/[0-9.]+\s+200\b|HTTP\s+200\b|status[:=\s]+200\b)/i.test(input.output))
        if (hitsEndpoint && cleanPassed && !hasUnmitigatedHttpError && !this.detectedBindScopeDowngrade) {
          const expectedOk =
            !iface.expectedOutput ||
            input.output.includes(iface.expectedOutput) ||
            (combinedText.includes(iface.expectedOutput) &&
              /\b(?:grep|assert|test\s|\[|\[\[|==|!=|python3?\b)/i.test(combinedText))
          if (expectedOk) {
            this.markCheckStatus(
              iface.id,
              "passed",
              `Verified ${iface.scheme ?? "http"} :${iface.port}${iface.urlPath ?? "/"}${iface.expectedOutput ? ` ("${iface.expectedOutput}")` : ""} @m${this.mutationEpoch}.`
            )
            this.clearViolation(iface.id)
          }
        }
      }
    }

    // 4b. Evaluate explicit literal file-token placement checks (`file_token:<path>:<token>`)
    if (cleanPassed && (this.contract.requiredFileTokens?.length ?? 0) > 0) {
      for (const ft of this.contract.requiredFileTokens ?? []) {
        const id = `file_token:${ft.path}:${ft.token}`
        const escPath = escapeRegExp(ft.path)
        const escTok = escapeRegExp(ft.token)
        const grepPrefixedHit = new RegExp(`(?:^|\\n)${escPath}:[^\\n]*\\b${escTok}\\b`).test(
          input.output
        )
        const multiFileGrepMissedTarget =
          new RegExp(`(?:^|\\n)\\/[A-Za-z0-9_./-]+:\\d+:`).test(input.output) &&
          combinedText.includes(ft.path) &&
          input.output.includes(ft.token) &&
          !grepPrefixedHit
        const singleFileInspectHit =
          !multiFileGrepMissedTarget &&
          new RegExp(`\\b(?:cat|grep|egrep|fgrep|rg|sed|awk|head|tail)\\b[^\\n;&|]*${escPath}(?:\\s|$|[;&|])`).test(
            combinedText
          ) &&
          !new RegExp(`\\b(?:cat|grep|egrep|fgrep|rg)\\b[^\\n;&|]*${escPath}\\s+\\/etc\\/`).test(
            combinedText
          ) &&
          input.output.includes(ft.token)
        const quietGrepExactClause = new RegExp(
          `(?:^|[;&\\n]\\s*)grep\\s+-[A-Za-z]*q[A-Za-z]*\\s+['"]?[^'"\\n;&|]*\\b${escTok}\\b[^'"\\n;&|]*['"]?\\s+${escPath}\\s*(?=$|[;&\\n]|&&)`
        ).test(combinedText)
        const directWriteClause = new RegExp(
          `(?:sed\\s+-i[^\\n;&|]*\\b${escTok}\\b[^\\n;&|]*${escPath}|\\b${escTok}\\b[^\\n;&|]*>>?\\s*${escPath}|(?:cat|tee)\\s+(?:-a\\s+)?>?\\s*${escPath}[^\\n]*<<-?\\s*['"]?([A-Za-z0-9_]+)['"]?[\\s\\S]*?\\b${escTok}\\b[\\s\\S]*?\\n\\1\\b)`
        ).test(combinedText)

        if (grepPrefixedHit || singleFileInspectHit || quietGrepExactClause || directWriteClause) {
          this.markCheckStatus(
            id,
            "passed",
            `Verified \`${ft.token}\` inside \`${ft.path}\` @m${this.mutationEpoch}.`
          )
          this.clearViolation(id)
        } else if (multiFileGrepMissedTarget) {
          this.markCheckStatus(
            id,
            "pending",
            `Found \`${ft.token}\` outside \`${ft.path}\`, but prompt explicitly requires \`${ft.token}\` inside \`${ft.path}\`. Add \`${ft.token}\` directly to \`${ft.path}\` and verify.`
          )
          this.pushViolation({
            code: "MISSING_FILE_DIRECTIVE",
            checkId: id,
            message: `\`${ft.token}\` is missing from \`${ft.path}\` (only found in another file).`
          })
        }
      }
    }

    // 4c. Evaluate explicit quantitative speedup / match thresholds (`threshold:...`)
    if (cleanPassed) {
      this.evaluateQuantitativeThresholdsInOutput(input.output)
    }

    // 5. Evaluate Post-Cleanup Read-Only Liveness & Integrity Check
    //    Accepts either a 100% read-only command (`mutationClass === "none"`) OR a command whose ONLY
    //    mutation is a leading `/tmp/*` cleanup clause (`rm -f /tmp/...; <strictly-read-only-check>`)
    //    with zero mutations after the read-only verification suffix!
    const leadingTmpCleanupThenReadOnly = (() => {
      if (mutationClass !== "ephemeral_cleanup") return false
      const strippedLeadingTmpRm = combinedText.replace(
        /^(?:\s*set\s+-[euxo]+\s*[;\n]+\s*)*(?:rm\s+(?:-[rfv]+\s+)*(?:\/tmp\/[^\s;|&)'"]+\s*)+(?:\d*>\s*\/dev\/null\s*|\s*2>&1\s*)*(?:\|\|\s*true\s*)?[;&\n]+\s*)+/,
        ""
      )
      return (
        strippedLeadingTmpRm !== combinedText &&
        strippedLeadingTmpRm.trim().length > 0 &&
        isStrictlyReadOnlyForPromptGate(strippedLeadingTmpRm)
      )
    })()

    if (
      this.contract.postCleanupLivenessRequired &&
      (mutationClass === "none" || leadingTmpCleanupThenReadOnly) &&
      cleanPassed
    ) {
      const combinedOut = input.output
      const portsVerified = this.contract.requiredPorts.every((p) => {
        const portStr = String(p.port)
        const liveHttpProbeToPort =
          p.protocol === "http" &&
          new RegExp(`https?:\\/\\/[A-Za-z0-9_.$-]+:${portStr}(?:\\/|\\b)`, "i").test(combinedText) &&
          !hasLivenessTransportFailure(combinedOut)
        if (liveHttpProbeToPort) {
          return true
        }
        const probedPort =
          combinedText.includes(`:${portStr}`) ||
          combinedText.includes(`/${portStr}`) ||
          combinedText.includes(` ${portStr}`) ||
          /\b(?:ss|netstat|lsof|proc\/net\/tcp|ps\s|pgrep|nc\b|socket)\b/i.test(combinedText)
        const sawPortOrDaemon =
          new RegExp(
            `(?:[:.]${portStr}\\b|\\bport\\s*${portStr}\\s*:?\\s*(?:listening|open|ok|up)?|\\b${portStr}\\s*(?:ok|open|listening))`,
            "i"
          ).test(combinedOut) ||
          (p.protocol === "ssh" && /\b(?:sshd|ssh[_:\s]+ok|OpenSSH)\b/i.test(combinedOut)) ||
          (p.protocol === "http" &&
            (/\b(?:http\.server|nginx|caddy|apache2|gunicorn|uvicorn|pypiserver|HTTP\/[0-9.]+\s+(?:200|301|302|403|404)|HTTP\s+(?:200|301|302|403|404))\b/i.test(
              combinedOut
            ) ||
              ((combinedText.includes(`:${portStr}`) || combinedText.includes(`/${portStr}`)) &&
                /\b(?:200|301|302|403|404|listening)\b/i.test(combinedOut))))
        return probedPort && sawPortOrDaemon
      })

      const usersVerified = this.contract.requiredUsers.every((reqUser) => {
        const checkedUser =
          new RegExp(`\\b(?:id|getent\\s+passwd)\\s+${escapeRegExp(reqUser)}\\b`).test(
            combinedText
          ) || combinedText.includes(`/home/${reqUser}`)
        if (!checkedUser) return false
        return !/\bno such user\b/i.test(combinedOut)
      })

      let detachedHeadDetected: { readonly path: string; readonly expectedBranch: string } | undefined
      const pathsVerified = this.contract.requiredPaths.every((reqPath) => {
        const mentionsPath = combinedText.includes(reqPath.path)
        if (!mentionsPath) return false
        if (hasFatalGitOrSshError(combinedOut) || /no such file or directory/i.test(combinedOut)) {
          return false
        }
        if (reqPath.expectedKind === "git_bare_repo") {
          const expectedBranch = reqPath.expectedBranch ?? "master"
          const checksSymbolicHead =
            /symbolic-ref\s+HEAD|\bcat\s+[^\n;&|]*\/HEAD\b/i.test(combinedText)
          const checksBareOrRepo =
            /rev-parse\s+--is-bare-repository/i.test(combinedText) ||
            (checksSymbolicHead &&
              new RegExp(
                `--git-dir=${escapeRegExp(reqPath.path)}\\b|-C\\s+${escapeRegExp(reqPath.path)}\\b|${escapeRegExp(reqPath.path)}\\/HEAD\\b`
              ).test(combinedText))
          const confirmsBare =
            /rev-parse\s+--is-bare-repository/i.test(combinedText)
              ? /\btrue\b/i.test(combinedOut)
              : true
          const hasDetachedSha =
            /ref\s+HEAD\s+is\s+not\s+a\s+symbolic\s+ref/i.test(combinedOut) ||
            (checksSymbolicHead && /^\s*[0-9a-f]{40}\s*$/im.test(combinedOut))
          if (hasDetachedSha) {
            detachedHeadDetected = { path: reqPath.path, expectedBranch }
            return false
          }
          const confirmsSymbolicHead = new RegExp(
            `refs\\/heads\\/${escapeRegExp(expectedBranch)}\\b`
          ).test(combinedOut)
          const hookMissingOrNonExec = /\b(?:not\s+executable|hook\s+missing)\b/i.test(combinedOut)
          return (
            checksBareOrRepo &&
            confirmsBare &&
            checksSymbolicHead &&
            confirmsSymbolicHead &&
            !hookMissingOrNonExec
          )
        }
        return true
      })

      const httpEndpointsLive = this.contract.remoteInterfaces
        .filter((r) => r.kind === "http")
        .every((iface) => {
          const portStr = String(iface.port)
          if (this.contract.clientWorkflowConditional) {
            // On conditional push workflows, either the smoke file was cleaned up (so `:8080/` or
            // `:8080/hello.html` responds HTTP 200/403/404 with zero connection error) or remains 200.
            const probedAnyHttpOnPort = new RegExp(
              `https?:\\/\\/[A-Za-z0-9_.$-]+:${portStr}(?:\\/|\\b)`,
              "i"
            ).test(combinedText)
            return probedAnyHttpOnPort && !hasLivenessTransportFailure(combinedOut)
          }
          const checkedEndpoint = buildHttpEndpointPattern(iface).test(combinedText)
          if (!checkedEndpoint) return false
          if (iface.expectedOutput && !combinedOut.includes(iface.expectedOutput)) {
            return false
          }
          if (
            /\b(?:HTTP\/[0-9.]+\s+[45]\d\d\b|HTTP\s+[45]\d\d\b)/i.test(combinedOut) &&
            !/\b(?:HTTP\/[0-9.]+\s+200\b|HTTP\s+200\b|status[:=\s]+200\b|Successfully\s+installed\b)/i.test(
              combinedOut
            )
          ) {
            return false
          }
          return true
        })

      if (detachedHeadDetected) {
        this.markCheckStatus(
          "post_cleanup_liveness",
          "stale",
          `DETACHED GIT HEAD: \`${detachedHeadDetected.path}/HEAD\` is a detached SHA instead of \`refs/heads/${detachedHeadDetected.expectedBranch}\`. Fix \`post-receive\` to checkout branch name or \`git archive\` (NEVER \`checkout -f "$newrev"\`), restore \`git --git-dir=${detachedHeadDetected.path} symbolic-ref HEAD refs/heads/${detachedHeadDetected.expectedBranch}\`, and re-run read-only liveness.`
        )
        this.pushViolation({
          code: "DETACHED_GIT_HEAD",
          checkId: "post_cleanup_liveness",
          message: `Bare repo \`${detachedHeadDetected.path}\` has detached HEAD instead of \`refs/heads/${detachedHeadDetected.expectedBranch}\`.`
        })
      } else if (
        portsVerified &&
        usersVerified &&
        pathsVerified &&
        httpEndpointsLive &&
        !hasLivenessTransportFailure(combinedOut)
      ) {
        this.markCheckStatus(
          "post_cleanup_liveness",
          "passed",
          `Read-only liveness & integrity verified at final mutationEpoch @m${this.mutationEpoch}.`
        )
        this.clearViolation("post_cleanup_liveness")
      }
    }
  }

  isSatisfied(): boolean {
    if (!this.contract.hasActiveContract) return true
    for (const st of this.checkStates.values()) {
      if (st.status !== "passed") return false
      if (
        st.kind === "post_cleanup_liveness" &&
        st.verifiedAtMutationEpoch !== this.mutationEpoch
      ) {
        return false
      }
    }
    return true
  }

  /**
   * Evaluate whether Zeratul is permitted to stop and emit a final answer.
   */
  evaluateStopGate(): PromptGateStopEvaluation {
    if (!this.contract.hasActiveContract) {
      return {
        allowStop: true,
        label: "ACCEPT",
        unmetCheckIds: [],
        violations: []
      }
    }

    const unmet: Array<PromptGateCheckState> = []
    for (const st of this.checkStates.values()) {
      const stalePostMutation =
        st.kind === "post_cleanup_liveness" &&
        st.status === "passed" &&
        st.verifiedAtMutationEpoch !== this.mutationEpoch
      if (st.status !== "passed" || stalePostMutation) {
        unmet.push(st)
      }
    }

    if (unmet.length === 0) {
      return {
        allowStop: true,
        label: "ACCEPT",
        unmetCheckIds: [],
        violations: []
      }
    }

    const activeViolations: Array<PromptGateViolation> = [...this.violations]
    for (const st of unmet) {
      if (!activeViolations.some((v) => v.checkId === st.id)) {
        activeViolations.push({
          code:
            st.kind === "post_cleanup_liveness"
              ? "MISSING_POST_CLEANUP_LIVENESS"
              : st.kind === "file_token"
                ? "MISSING_FILE_DIRECTIVE"
                : st.kind === "quantitative_threshold"
                  ? "UNMET_QUANTITATIVE_THRESHOLD"
                  : "UNVERIFIED_INTERFACE",
          checkId: st.id,
          message: st.detail
        })
      }
    }

    const tailInstruction = this.contract.postCleanupLivenessRequired
      ? "Satisfy every unmet check above via `bash` (without masking exit codes), and finish with ONE 100% read-only liveness+integrity check with ZERO mutations afterward."
      : "Optimize and verify via `bash` (without masking exit codes) until every unmet contract threshold above passes cleanly before stopping."
    const lines = [
      `PROMPT GATE BLOCKED (${unmet.length} required contract check${unmet.length === 1 ? "" : "s"} unmet):`,
      ...unmet.map((u) => `- [${u.status.toUpperCase()}] ${u.id}: ${u.detail}`),
      tailInstruction
    ]

    return {
      allowStop: false,
      label: "REJECT_PROMPT_GATE",
      directive: lines.join("\n"),
      unmetCheckIds: unmet.map((u) => u.id),
      violations: activeViolations
    }
  }

  /**
   * Compact status block injected into Zeratul's crafted context & System-Two escalation brief.
   */
  formatForContext(maxChars = 1_250): string {
    if (!this.contract.hasActiveContract) return ""
    const states = this.getCheckStates()
    const unmetCount = states.filter((s) => s.status !== "passed").length
    const header =
      unmetCount === 0
        ? `Status: PASSED (all ${states.length} prompt-contract checks verified @m${this.mutationEpoch}; zero mutations allowed after final check)`
        : `Status: BLOCKED (${unmetCount}/${states.length} prompt-contract checks remaining @m${this.mutationEpoch})`
    const body = [
      header,
      ...states.map((s) => `- [${s.status.toUpperCase()}] ${s.id}: ${s.detail}`)
    ].join("\n")
    return body.length <= maxChars ? body : `${body.slice(0, maxChars - 16)}\n...[trimmed]`
  }
}
