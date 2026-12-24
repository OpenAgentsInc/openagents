/**
 * Zeratul Prompt-Derived Acceptance Gate (`promptGate.ts`).
 *
 * General, task-neutral Layer-1 verification contract derived strictly from the
 * user's Step-0 prompt (zero hidden test leakage, zero task-slug hardcoding):
 *
 *   1. Exact-Interface Rule (Anti-Protocol-Downgrade):
 *      Every literal remote/protocol interface in the prompt (e.g. `git clone user@host:/path`,
 *      `ssh user@host`, `http://host:port/path` + expected output) must be exercised over its
 *      real protocol/endpoint — substituting a local filesystem path (`git clone /path`) or
 *      weaker check is flagged as `PROTOCOL_DOWNGRADE` and does NOT clear the gate.
 *
 *   2. No-Mutation-After-Verify Rule:
 *      Tracks a monotonic `mutationEpoch` across edits, writes, mutating bash commands, and
 *      specialist escalations. Substantive mutations invalidate prior E2E and liveness receipts;
 *      ephemeral test cleanup (e.g. removing `/tmp/*` or a probe file/ref) preserves prior E2E
 *      receipts but invalidates post-cleanup liveness until a fresh read-only check passes.
 *
 *   3. Post-Cleanup Live Daemon & Target Integrity Rule:
 *      When the prompt requires live ports/daemons or target repos/paths, requires a final
 *      100% read-only bash verification at the latest `mutationEpoch` (zero subsequent mutations)
 *      proving every required listener/daemon is alive and target paths/repos remain intact.
 *
 *   4. Non-Destructive Cleanup & Subagent Accountability:
 *      Captures scripts written under `/tmp` so running `bash /tmp/selftest.sh` inspects the
 *      script body for exact interfaces vs. protocol downgrades, and requires observed container
 *      verification after any System-Two escalation when a prompt contract is active.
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
  host: Schema.String,
  port: Schema.Int,
  user: Schema.optional(Schema.String),
  remotePath: Schema.optional(Schema.String),
  urlPath: Schema.optional(Schema.String),
  expectedOutput: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  probeFile: Schema.optional(Schema.String),
  bindScope: Schema.Literals(["external", "any"]),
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
  expectedBranch: Schema.optional(Schema.String)
})
export interface PromptPathRequirement extends Schema.Schema.Type<typeof PromptPathRequirement> {}

export const PromptAcceptanceContract = Schema.Struct({
  hasActiveContract: Schema.Boolean,
  remoteInterfaces: Schema.Array(PromptRemoteInterface),
  requiredPorts: Schema.Array(PromptPortRequirement),
  requiredPaths: Schema.Array(PromptPathRequirement),
  loginDelegatedToUser: Schema.Boolean,
  postCleanupLivenessRequired: Schema.Boolean
})
export interface PromptAcceptanceContract
  extends Schema.Schema.Type<typeof PromptAcceptanceContract> {}

export interface PromptGateViolation {
  readonly code:
    | "PROTOCOL_DOWNGRADE"
    | "BIND_SCOPE_DOWNGRADE"
    | "POST_VERIFY_MUTATION"
    | "DESTRUCTIVE_CLEANUP"
    | "DETACHED_GIT_HEAD"
    | "UNVERIFIED_INTERFACE"
    | "MISSING_POST_CLEANUP_LIVENESS"
    | "MASKED_VERIFICATION"
  readonly checkId: string
  readonly message: string
}

export interface PromptGateCheckState {
  readonly id: string
  readonly kind: "exact_interface" | "post_cleanup_liveness"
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

const EXTERNAL_CLIENT_CUE_RE =
  /\b(?:on\s+my\s+(?:computer|machine|laptop)|from\s+(?:my\s+computer|another\s+(?:host|machine|client)|remote|outside)|remote\s+client)\b/i

const LOGIN_DELEGATED_RE =
  /\b(?:i(?:'ll|\s+will)\s+(?:set\s*up|setup|configure|handle)\s+(?:ssh\s+)?(?:login|auth|authentication|keys?)|you\s+don'?t\s+(?:have|need)\s+to\s+worry\s+about\s+(?:login|auth|keys?|that))\b/i

const COMMAND_POSITION_DAEMON_START_RE =
  /(?:^|[;&|\n]\s*|(?:\b(?:setsid|nohup|sudo|exec)\s+)+)(?:\/[^\s;&|]*\/)?(?:sshd\b(?!\s+-[tT]\b)|nginx\b(?!\s+-[tvT]\b)|apache2\b|caddy\b|gunicorn\b|uvicorn\b|flask\b|pypiserver\b|python3?\s+-m\s+http\.server\b)/im

const SUBSTANTIVE_DAEMON_OR_SETUP_RE =
  /\b(?:ssh-keygen|useradd|usermod|adduser|passwd|chpasswd|setsid\b|nohup\b|service\b|systemctl\b|supervisorctl\b|kill\b|pkill\b|killall\b|apt(?:-get)?\s+(?:install|remove|purge)|git\s+init\b|git\s+(?:-C\s+\S+\s+|--git-dir=\S+\s+)?config\b)/i

const EPHEMERAL_CLEANUP_HINT_RE =
  /\b(?:rm\s+(?:-[rfv]+\s+)?\/tmp\/|sed\s+-i\s+['"]\/[^'"]*(?:selftest|test|zeratul)[^'"]*\/d['"])/i

const DOC_PLACEHOLDER_HOSTS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "github.com",
  "pypi.org",
  "files.pythonhosted.org",
  "docs.python.org",
  "openagents.com"
])

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase())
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
      loginDelegatedToUser: false,
      postCleanupLivenessRequired: false
    }
  }

  const externalClientCue = EXTERNAL_CLIENT_CUE_RE.test(instruction)
  const loginDelegatedToUser = LOGIN_DELEGATED_RE.test(instruction)
  const workflow = extractWorkflowMetadata(instruction)

  const remoteInterfaces: Array<PromptRemoteInterface> = []
  const seenInterfaceIds = new Set<string>()
  const portsByNum = new Map<number, PromptPortRequirement>()
  const pathsByKey = new Map<string, PromptPathRequirement>()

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
          : {})
      })
    }
  }

  // 1. Git-over-SSH remotes: `git clone user@host:/path` or `git clone ssh://user@host[:port]/path`
  const gitSshScpRe =
    /\bgit\s+(?:clone|remote\s+add\s+\S+)\s+([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+):(\/[A-Za-z0-9_./-]+)/g
  let m: RegExpExecArray | null
  while ((m = gitSshScpRe.exec(instruction)) !== null) {
    const user = m[1]!
    const host = m[2]!
    const remotePath = normalizePosixPath(m[3]!)
    const id = `git_ssh:${remotePath}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
    if (!seenInterfaceIds.has(id)) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "git_ssh",
        raw: m[0].trim(),
        host,
        port: 22,
        user,
        remotePath,
        ...(workflow.gitBranch ? { gitBranch: workflow.gitBranch } : {}),
        ...(workflow.probeFile ? { probeFile: workflow.probeFile } : {}),
        ...(workflow.probeContent ? { expectedOutput: workflow.probeContent } : {}),
        bindScope,
        requiredDaemon: "sshd"
      })
    }
    upsertPort({ port: 22, protocol: "ssh", bindScope, daemonHint: "sshd" })
    upsertPath({
      path: remotePath,
      expectedKind: "git_bare_repo",
      ...(workflow.gitBranch ? { expectedBranch: workflow.gitBranch } : {})
    })
  }

  const gitSshUrlRe =
    /\bgit\s+(?:clone|remote\s+add\s+\S+)\s+ssh:\/\/(?:([A-Za-z0-9_.-]+)@)?([A-Za-z0-9_.-]+)(?::(\d{2,5}))?(\/[A-Za-z0-9_./-]+)/g
  while ((m = gitSshUrlRe.exec(instruction)) !== null) {
    const user = m[1]
    const host = m[2]!
    const port = m[3] ? Number.parseInt(m[3], 10) : 22
    const remotePath = normalizePosixPath(m[4]!)
    const id = `git_ssh:${remotePath}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
    if (!seenInterfaceIds.has(id)) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "git_ssh",
        raw: m[0].trim(),
        host,
        port,
        ...(user ? { user } : {}),
        remotePath,
        ...(workflow.gitBranch ? { gitBranch: workflow.gitBranch } : {}),
        ...(workflow.probeFile ? { probeFile: workflow.probeFile } : {}),
        ...(workflow.probeContent ? { expectedOutput: workflow.probeContent } : {}),
        bindScope,
        requiredDaemon: "sshd"
      })
    }
    upsertPort({ port, protocol: "ssh", bindScope, daemonHint: "sshd" })
    upsertPath({
      path: remotePath,
      expectedKind: "git_bare_repo",
      ...(workflow.gitBranch ? { expectedBranch: workflow.gitBranch } : {})
    })
  }

  // 2. Direct SSH commands (if not already covered by git_ssh)
  const sshCmdRe = /\bssh\s+(?:-p\s+(\d{2,5})\s+)?([A-Za-z0-9_.-]+)@([A-Za-z0-9_.-]+)\b/g
  while ((m = sshCmdRe.exec(instruction)) !== null) {
    const port = m[1] ? Number.parseInt(m[1], 10) : 22
    const user = m[2]!
    const host = m[3]!
    const id = `ssh:${host}:${port}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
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
        requiredDaemon: "sshd"
      })
    }
    upsertPort({ port, protocol: "ssh", bindScope, daemonHint: "sshd" })
  }

  // 3. HTTP/HTTPS endpoints (`curl http://server:8080/hello.html` or literal `http://...`)
  const httpUrlRe = /\b(https?):\/\/([A-Za-z0-9_.-]+)(?::(\d{2,5}))?(\/[^\s`'"<>)\]]*)?/gi
  while ((m = httpUrlRe.exec(instruction)) !== null) {
    const scheme = m[1]!.toLowerCase()
    const host = m[2]!
    const hostLower = host.toLowerCase()
    const explicitPort = m[3] ? Number.parseInt(m[3], 10) : undefined
    const rawUrlPath = (m[4] ?? "/").replace(/[.,;:'")\]`]+$/, "") || "/"
    if (
      DOC_PLACEHOLDER_HOSTS.has(hostLower) &&
      explicitPort === undefined &&
      !isLoopbackHost(hostLower)
    ) {
      continue
    }
    const port = explicitPort ?? (scheme === "https" ? 443 : 80)
    if (port < 1 || port > 65535) continue
    const id = `http:${port}:${rawUrlPath}`
    const bindScope: "external" | "any" =
      !isLoopbackHost(host) || externalClientCue ? "external" : "any"
    const expectedOutput = extractExpectedOutputNear(instruction, m.index + m[0].length)
    if (!seenInterfaceIds.has(id)) {
      seenInterfaceIds.add(id)
      remoteInterfaces.push({
        id,
        kind: "http",
        raw: m[0].replace(/[.,;:'")\]`]+$/, ""),
        host,
        port,
        urlPath: rawUrlPath,
        ...(expectedOutput ? { expectedOutput } : {}),
        bindScope,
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
          : /http|web|nginx/i.test(m[0])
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

  const requiredPorts = [...portsByNum.values()].sort((a, b) => a.port - b.port)
  const requiredPaths = [...pathsByKey.values()]
  const hasActiveContract = remoteInterfaces.length > 0 || requiredPorts.length > 0
  const postCleanupLivenessRequired = requiredPorts.length > 0 || requiredPaths.length > 0

  return {
    hasActiveContract,
    remoteInterfaces,
    requiredPorts,
    requiredPaths,
    loginDelegatedToUser,
    postCleanupLivenessRequired
  }
}

/**
 * Stricter read-only classifier for Prompt Gate liveness/integrity verification:
 * rejects daemon spawns, `git update-ref`, user/key management, and any file/repo mutation.
 */
export function isStrictlyReadOnlyForPromptGate(command: string): boolean {
  const trimmed = command.trim()
  if (trimmed.length === 0) return false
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

/**
 * Classify a bash command's mutation impact relative to the Prompt Acceptance Contract:
 *   - `"none"`: strictly read-only command
 *   - `"ephemeral_cleanup"`: removes ONLY `/tmp/...` artifacts, a test probe file inside a webroot
 *     (never deleting the webroot dir or target repo), a test branch ref (`update-ref -d`), or a
 *     tagged temporary SSH test key line
 *   - `"substantive"`: creates/edits configs, hooks, repos, installs packages, starts/stops daemons,
 *     or removes target directories/repos
 */
export function classifyBashMutationForPromptGate(
  command: string,
  contract: PromptAcceptanceContract
): PromptGateMutationClass {
  if (isStrictlyReadOnlyForPromptGate(command)) {
    return "none"
  }

  // Strip heredoc payloads targeting /tmp/* before inspecting mutation tokens outside /tmp
  const withoutTmpHeredocs = command.replace(
    /(?:cat|tee)[^\n]*\/tmp\/[^\n]*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?[^\n]*\n[\s\S]*?\n\1\b/g,
    " "
  )

  // Substantive if it starts/stops daemons, installs packages, modifies git config/init, or writes outside /tmp
  if (
    SUBSTANTIVE_DAEMON_OR_SETUP_RE.test(withoutTmpHeredocs) ||
    COMMAND_POSITION_DAEMON_START_RE.test(withoutTmpHeredocs)
  ) {
    return "substantive"
  }

  // Check if it destroys any required target path (e.g., `rm -rf /git/server`) or wipes a webroot directory (`rm -rf /var/www/html`)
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

  // Check if any write redirection targets outside `/tmp/`, `/dev/null`, and read-only `/dev/tcp/*` probes
  const strippedSafeRedirects = withoutTmpHeredocs.replace(
    /(?:[0-9]|&)?>>?\s*(?:\/dev\/null|\/dev\/tcp\/[^\s;|&)'"]+|\/tmp\/[^\s;|&)'"]+)/g,
    " "
  )
  if (/(?:^|[^0-9>])>(?!&)|>>/.test(strippedSafeRedirects)) {
    return "substantive"
  }

  // Only removing `/tmp/*` test artifacts or a tagged temporary SSH key line is ephemeral cleanup.
  // Deleting deployed files outside `/tmp/` or running `git update-ref -d` is a substantive post-verify mutation!
  const hasNonCleanupMutator =
    /\b(?:mv|cp|mkdir|rmdir|touch|chmod|chown|ln|truncate|perl\s+-i|tee|patch|install|git\s+(?:commit|push|reset|rebase|checkout|switch|merge|cherry-pick|clean|gc|init|clone|tag|am|apply|rm|mv|update-ref)|make|cmake|gcc|g\+\+|clang|rustc)\b/.test(
      strippedSafeRedirects
    )
  if (!hasNonCleanupMutator) {
    const rmMatches = [...strippedSafeRedirects.matchAll(/\brm\s+(?:-[a-zA-Z]+\s+)*([^\n;&|]+)/g)]
    const allRmAreEphemeral = rmMatches.every((rmMatch) => {
      const args = (rmMatch[1] ?? "").trim().split(/\s+/).filter((t) => t.length > 0 && !t.startsWith("-"))
      return args.length > 0 && args.every((arg) => arg.replace(/^['"]|['"]$/g, "").startsWith("/tmp/"))
    })
    if (allRmAreEphemeral && (rmMatches.length > 0 || EPHEMERAL_CLEANUP_HINT_RE.test(strippedSafeRedirects))) {
      return "ephemeral_cleanup"
    }
  }

  // Purely creating a `/tmp/...` script (without modifying workspace files) is ephemeral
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
    if (new RegExp(`\\brm\\s+-[a-zA-Z]*r[a-zA-Z]*\\s+[^\\n;&|]*?${escaped}(?=$|[\\s;&|])`).test(text)) {
      return reqPath.path
    }
  }
  const webRootMatch =
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+[^\n;&|]*?(\/(?:var\/www\/html|srv\/www|var\/www))(?=$|[\s;&|])/.exec(
      text
    )
  if (webRootMatch?.[1]) {
    // Allow `rm -rf /var/www/html && mkdir -p /var/www/html` only if it's not a trailing cleanup
    const afterMatch = text.slice(webRootMatch.index + webRootMatch[0].length)
    if (!/\bmkdir\s+(?:-p\s+)?\/(?:var\/www\/html|srv\/www|var\/www)\b/.test(afterMatch)) {
      return webRootMatch[1]
    }
  }
  return undefined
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
      const branch = iface.gitBranch ? ` and push to \`${iface.gitBranch}\`` : ""
      return `Exercise real SSH transport for \`${iface.raw}\` (port ${iface.port}${branch}) — NEVER substitute local path \`git clone ${iface.remotePath}\`; verify via live \`sshd\` (e.g. temporary Ed25519 key + \`GIT_SSH_COMMAND="ssh -i /tmp/... -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes" git clone ...@127.0.0.1:${iface.remotePath}\`).`
    }
    if (iface.kind === "ssh") {
      return `Exercise real SSH connection over port ${iface.port} (\`${iface.raw}\`) against live \`sshd\`.`
    }
    const bindHint =
      iface.bindScope === "external"
        ? ` (server MUST bind \`0.0.0.0:${iface.port}\`, not \`127.0.0.1\`-only)`
        : ""
    const expectedHint = iface.expectedOutput
      ? ` and verify HTTP 200 body matches "${iface.expectedOutput}"`
      : " and verify HTTP 200 response"
    return `Exercise HTTP endpoint \`${iface.urlPath ?? "/"}\` on port ${iface.port}${bindHint}${expectedHint}.`
  }

  private describeLivenessRequirement(): string {
    const portList = this.contract.requiredPorts.map((p) => `${p.port}/${p.protocol}`).join(", ")
    const pathList = this.contract.requiredPaths
      .map((p) =>
        p.expectedKind === "git_bare_repo"
          ? `${p.path} (valid bare git repo, executable hook, AND \`git --git-dir=${p.path} symbolic-ref HEAD\` === \`refs/heads/${p.expectedBranch ?? "master"}\` — NEVER detached SHA; deploy hooks must checkout branch name or use \`git archive\`, NOT \`checkout -f "$newrev"\`)`
          : p.path
      )
      .join(", ")
    const httpEndpoints = this.contract.remoteInterfaces
      .filter((r) => r.kind === "http")
      .map(
        (r) =>
          `http://127.0.0.1:${r.port}${r.urlPath ?? "/"} returns HTTP 200${r.expectedOutput ? ` with "${r.expectedOutput}"` : ""}`
      )
      .join(", ")
    const parts = [
      portList ? `ports [${portList}] listening` : "",
      pathList ? `paths [${pathList}] intact` : "",
      httpEndpoints ? `live endpoints [${httpEndpoints}]` : ""
    ].filter((s) => s.length > 0)
    return `Clean up ONLY temporary files under \`/tmp/\` (do NOT delete deployed webroot files or pushed branch refs via \`update-ref -d\` after verifying), then run ONE 100% read-only bash command confirming ${parts.join(" and ")} — with ZERO mutations afterward.`
  }

  getContract(): PromptAcceptanceContract {
    return this.contract
  }

  hasActiveContract(): boolean {
    return this.contract.hasActiveContract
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
  }

  /**
   * Record an external System-Two subagent escalation.
   * Always invalidates `post_cleanup_liveness` so the outer controller directly verifies live
   * ports, daemons, and target/symbolic-HEAD integrity in the container. Accepts specialist
   * exact-interface receipts ONLY when the summary reports concrete non-downgraded verification.
   */
  observeExternalSpecialistMutation(summaryText: string): void {
    if (!this.contract.hasActiveContract) return
    this.advanceMutationEpoch("substantive", "System-Two specialist execution")

    const specialistUndidDeployment =
      /\b(?:update-ref\s+-d|removed?\b[^\n.]*(?:refs\/heads\/|\/var\/www\/[^\s`]*\/[A-Za-z0-9_.-]+)|cleaned\b[^\n.]*(?:update-ref\s+-d|refs\/heads\/|\/var\/www\/[^\s`]*\/[A-Za-z0-9_.-]+))/i.test(
        summaryText
      )

    for (const iface of this.contract.remoteInterfaces) {
      if (iface.kind === "git_ssh" && iface.remotePath) {
        const escapedPath = escapeRegExp(iface.remotePath)
        const mentionsSshClone = new RegExp(
          `(?:ssh:\\/\\/[^\\s\`'"]*${escapedPath}|[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:${escapedPath})`,
          "i"
        ).test(summaryText)
        const mentionsPush = /\bpush(?:ed|ing)?\b/i.test(summaryText)
        const mentionsLocalClone = new RegExp(
          `clon(?:ed|ing)\\s+\`?${escapedPath}\`?(?:\\s|,|\\.)`,
          "i"
        ).test(summaryText)

        if (
          mentionsSshClone &&
          mentionsPush &&
          !specialistUndidDeployment &&
          !hasFatalGitOrSshError(summaryText)
        ) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Specialist verified real SSH git clone+push to \`${iface.remotePath}\` @m${this.mutationEpoch} (outer read-only liveness & symbolic-HEAD check still required).`
          )
          this.clearViolation(iface.id)
        } else if (mentionsLocalClone && !mentionsSshClone) {
          this.markCheckStatus(
            iface.id,
            "downgraded",
            `Specialist summary only cloned local path \`${iface.remotePath}\` without testing SSH transport (\`${iface.raw}\`). Verify real SSH clone+push over port ${iface.port} now.`
          )
          this.pushViolation({
            code: "PROTOCOL_DOWNGRADE",
            checkId: iface.id,
            message: `Specialist bypassed SSH transport by cloning local path \`${iface.remotePath}\`.`
          })
        } else if (specialistUndidDeployment) {
          this.markCheckStatus(
            iface.id,
            "stale",
            `Specialist deleted pushed branch ref or deployed output file AFTER verifying. Re-run SSH clone+push without deleting deployed files/refs afterward.`
          )
          this.pushViolation({
            code: "POST_VERIFY_MUTATION",
            checkId: iface.id,
            message: "Specialist mutated/deleted verified refs or deployed outputs after self-test."
          })
        }
      } else if (iface.kind === "http") {
        const urlPath = iface.urlPath ?? "/"
        const portStr = String(iface.port)
        const mentionsEndpoint =
          new RegExp(`:${portStr}${escapeRegExp(urlPath)}`, "i").test(summaryText) &&
          /\b200\b/.test(summaryText)
        const mentionsExpected = !iface.expectedOutput || summaryText.includes(iface.expectedOutput)
        if (
          mentionsEndpoint &&
          mentionsExpected &&
          !specialistUndidDeployment &&
          !hasHttpFailureOutput(summaryText)
        ) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Specialist verified HTTP ${portStr}${urlPath}${iface.expectedOutput ? ` returning "${iface.expectedOutput}"` : ""} @m${this.mutationEpoch} (outer read-only liveness check still required).`
          )
          this.clearViolation(iface.id)
        } else if (specialistUndidDeployment) {
          this.markCheckStatus(
            iface.id,
            "stale",
            `Specialist deleted deployed content after HTTP verification. Ensure \`http://127.0.0.1:${portStr}${urlPath}\` returns HTTP 200${iface.expectedOutput ? ` with "${iface.expectedOutput}"` : ""} with zero subsequent destructive cleanup.`
          )
          this.pushViolation({
            code: "POST_VERIFY_MUTATION",
            checkId: iface.id,
            message: "Specialist removed deployed HTTP output after self-test."
          })
        }
      }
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
              ? `Invalidated by mutation @m${this.mutationEpoch} (${reason}). Re-run ONE 100% read-only liveness & integrity check with zero mutations afterward.`
              : `Invalidated by substantive mutation @m${this.mutationEpoch} (${reason}). Re-run exact-interface verification.`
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
          `(?:--bind\\s+(?:0\\.0\\.0\\.0|::)\\b|listen\\s+(?:0\\.0\\.0\\.0:)?${portReq.port}\\b|-b\\s+0\\.0\\.0\\.0:${portReq.port}\\b)`,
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
              `Server on port ${portReq.port} was bound to loopback-only (\`127.0.0.1\`), but prompt requires external host access (\`${httpCheck.host}:${portReq.port}\`). Bind \`0.0.0.0:${portReq.port}\`.`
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

    // 3. Classify mutation impact using `combinedText` (so executing a mutating `/tmp/selftest.sh`
    //    is NEVER misclassified as read-only) BEFORE evaluating check passes.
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
        message: `Command removed configured target directory \`${destroyedTarget}\`. Remove only individual test files or \`/tmp/*\` artifacts — never delete configured webroots or repositories.`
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
        const usesSshTransport =
          new RegExp(
            `(?:git\\s+(?:clone|ls-remote|fetch|push|remote\\s+add\\s+\\S+)[^\\n]*?(?:[A-Za-z0-9_.-]+@[A-Za-z0-9_.$-]+:${escapedPath}|ssh:\\/\\/[^\\s'"]+${escapedPath})|git_ssh_command[^\\n]*ssh[^\\n]*git\\s+(?:clone|push))`,
            "i"
          ).test(combinedText) ||
          (new RegExp(`\\bssh\\b[^\\n]*?(?:git-upload-pack|git-receive-pack)[^\\n]*${escapedPath}`, "i").test(
            combinedText
          ) &&
            /\bgit\s+push\b/i.test(combinedText))

        const usesLocalPathClone = new RegExp(
          `\\bgit\\s+clone\\s+(?:-[A-Za-z]+\\s+)*(?:file:\\/\\/)?${escapedPath}(?:\\s|$|['"])`,
          "i"
        ).test(combinedText)

        if (usesLocalPathClone && !usesSshTransport) {
          const cur = this.checkStates.get(iface.id)
          if (cur?.status !== "passed") {
            this.markCheckStatus(
              iface.id,
              "downgraded",
              `PROTOCOL DOWNGRADE: \`git clone ${iface.remotePath}\` used a local file path instead of SSH transport (\`${iface.raw}\`). Test a real SSH clone+push over port ${iface.port} against live \`sshd\`.`
            )
            this.pushViolation({
              code: "PROTOCOL_DOWNGRADE",
              checkId: iface.id,
              message: `Local path \`git clone ${iface.remotePath}\` substituted for SSH remote \`${iface.raw}\`.`
            })
          }
        } else if (usesSshTransport && cleanPassed && !hasFatalGitOrSshError(input.output)) {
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
              `Verified real SSH git transport to \`${iface.remotePath}\` over port ${iface.port} @m${this.mutationEpoch}.`
            )
            this.clearViolation(iface.id)
          }
        }
      } else if (iface.kind === "ssh") {
        const usesSsh = /\bssh\b[^\n]*[A-Za-z0-9_.-]+@[A-Za-z0-9_.$-]+/i.test(combinedText)
        if (usesSsh && cleanPassed && !hasFatalGitOrSshError(input.output)) {
          this.markCheckStatus(
            iface.id,
            "passed",
            `Verified SSH connection over port ${iface.port} @m${this.mutationEpoch}.`
          )
          this.clearViolation(iface.id)
        }
      } else if (iface.kind === "http") {
        const urlPath = iface.urlPath ?? "/"
        const portStr = String(iface.port)
        const hitsEndpoint =
          new RegExp(
            `https?:\\/\\/[A-Za-z0-9_.$-]+:${portStr}${escapeRegExp(urlPath)}(?=$|[\\s'"?#&)])`,
            "i"
          ).test(combinedText) ||
          (iface.port === 80 &&
            new RegExp(
              `https?:\\/\\/[A-Za-z0-9_.$-]+(?::80)?${escapeRegExp(urlPath)}(?=$|[\\s'"?#&)])`,
              "i"
            ).test(combinedText))

        if (hitsEndpoint && cleanPassed && !hasHttpFailureOutput(input.output) && !this.detectedBindScopeDowngrade) {
          const expectedOk =
            !iface.expectedOutput ||
            input.output.includes(iface.expectedOutput) ||
            (combinedText.includes(iface.expectedOutput) &&
              /\b(?:grep|assert|test\s|\[|\[\[|==|!=|python3?\b)/i.test(combinedText))
          if (expectedOk) {
            this.markCheckStatus(
              iface.id,
              "passed",
              `Verified HTTP ${portStr}${urlPath}${iface.expectedOutput ? ` returning "${iface.expectedOutput}"` : ""} @m${this.mutationEpoch}.`
            )
            this.clearViolation(iface.id)
          }
        }
      }
    }

    // 5. Evaluate Post-Cleanup Read-Only Liveness & Integrity Check
    //    MUST be strictly read-only (`mutationClass === "none"`) and pass with exit 0!
    if (this.contract.postCleanupLivenessRequired && mutationClass === "none" && cleanPassed) {
      const combinedOut = input.output
      const portsVerified = this.contract.requiredPorts.every((p) => {
        const portStr = String(p.port)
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
          (p.protocol === "ssh" && /\b(?:sshd|ssh[_:\s]+ok)\b/i.test(combinedOut)) ||
          (p.protocol === "http" &&
            (/\b(?:http\.server|nginx|caddy|apache2|gunicorn|uvicorn|HTTP\/[0-9.]+\s+(?:200|301|302|403|404)|HTTP\s+(?:200|301|302|403|404))\b/i.test(
              combinedOut
            ) ||
              ((combinedText.includes(`:${portStr}`) || combinedText.includes(`/${portStr}`)) &&
                /\b(?:200|301|302|403|404|listening)\b/i.test(combinedOut))))
        return probedPort && sawPortOrDaemon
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
              new RegExp(`--git-dir=${escapeRegExp(reqPath.path)}\\b|-C\\s+${escapeRegExp(reqPath.path)}\\b`).test(
                combinedText
              ))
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
          const checksHook = /post-receive/i.test(combinedText)
          const confirmsHook = !checksHook || /post-receive|\bOK\b|\btrue\b/i.test(combinedOut)
          return checksBareOrRepo && confirmsBare && checksSymbolicHead && confirmsSymbolicHead && confirmsHook
        }
        return true
      })

      const httpEndpointsLive = this.contract.remoteInterfaces
        .filter((r) => r.kind === "http")
        .every((iface) => {
          const urlPath = iface.urlPath ?? "/"
          const portStr = String(iface.port)
          const checkedEndpoint = new RegExp(
            `https?:\\/\\/[A-Za-z0-9_.$-]+:${portStr}${escapeRegExp(urlPath)}(?=$|[\\s'"?#&)])`,
            "i"
          ).test(combinedText)
          if (!checkedEndpoint) return false
          if (/\b(?:HTTP\/[0-9.]+\s+[45]\d\d\b|HTTP\s+[45]\d\d\b)/i.test(combinedOut)) {
            return false
          }
          if (iface.expectedOutput && !combinedOut.includes(iface.expectedOutput)) {
            return false
          }
          return true
        })

      if (detachedHeadDetected) {
        this.markCheckStatus(
          "post_cleanup_liveness",
          "stale",
          `DETACHED GIT HEAD: \`${detachedHeadDetected.path}/HEAD\` is a detached SHA instead of symbolic ref \`refs/heads/${detachedHeadDetected.expectedBranch}\` (usually caused by \`git checkout -f "$newrev"\` in \`post-receive\`). Fix \`post-receive\` to deploy via \`git --work-tree=... --git-dir=${detachedHeadDetected.path} checkout -f "$branch"\` or \`git --git-dir=${detachedHeadDetected.path} archive "$newrev" | tar -x -C ...\`, restore \`git --git-dir=${detachedHeadDetected.path} symbolic-ref HEAD refs/heads/${detachedHeadDetected.expectedBranch}\`, and re-run read-only liveness check.`
        )
        this.pushViolation({
          code: "DETACHED_GIT_HEAD",
          checkId: "post_cleanup_liveness",
          message: `Bare repo \`${detachedHeadDetected.path}\` has detached HEAD instead of \`refs/heads/${detachedHeadDetected.expectedBranch}\`.`
        })
      } else if (
        portsVerified &&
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
              : "UNVERIFIED_INTERFACE",
          checkId: st.id,
          message: st.detail
        })
      }
    }

    const lines = [
      `PROMPT GATE BLOCKED (${unmet.length} required contract check${unmet.length === 1 ? "" : "s"} unmet):`,
      ...unmet.map((u) => `- [${u.status.toUpperCase()}] ${u.id}: ${u.detail}`),
      "Fix and verify every unmet check above via `bash` (without masking exit codes), clean up only temporary test artifacts without deleting configured directories/repos, and finish with ONE 100% read-only liveness+integrity check with ZERO mutations afterward."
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
  formatForContext(maxChars = 950): string {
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
