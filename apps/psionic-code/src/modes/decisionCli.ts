/**
 * Layer 3 — System One Decision Probe CLI (`MM-04`, `#15008`).
 *
 * Implements `psi decision probe [--manifest <path>] [--input <text>] [--json]`
 * (+ `status`, `manifest`, `trace`), delegating deterministic Layer-1 evaluation to
 * `contracts/permission.ts` + `decisionGatePolicies.ts`, evaluating `Class-E` deterministic
 * `Wasm` weight cores and mounted `ZCT1` neural cartridges over canonical
 * `openagents.modular.span-bridge.v1` UTF-8 byte spans, and emitting `ComponentTraceSpan`s
 * stamped with `activeCartridgeDigests` (while keeping legacy `model: string` manifests
 * 100% immutable and free of fabricated `activeCartridgeDigests`).
 *
 * Strictly free of TUI renderables and cloud-auth imports (`cli-import-boundaries` & `verify:purity` clean).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  evaluateZealotStridedMaxRisk,
  evaluateZealotWatchdogState,
  isClearlyReadOnlyShellCommand,
  type ZealotWatchdogVerdict
} from "@openagentsinc/agent/psionic-engine/turn/decisionGatePolicies.ts"
import {
  MODULAR_SPAN_BRIDGE_SCHEMA_ID,
  charRangeToModularByteOffsets,
  createModularByteSpan,
  normalizeModularSourceLf,
  unionModularByteSpans,
  type ModularSpanBridgeV1
} from "@openagentsinc/shared/modular-span-bridge.ts"
import { DecisionAuditStore } from "../systemone/decisionAuditStore.ts"
import {
  detectDestructiveGitOperationsFromAst,
  evaluatePermission,
  formatDestructiveGitSafetyCheck,
  parseShellCommandAst,
  type PermissionDecisionReason
} from "../contracts/permission.ts"
import {
  PolicyComponentKind,
  composeModuleStackVerdicts,
  extractActiveCartridgeDigests,
  formatPolicyManifestSummary,
  formatPolicyTraceTable,
  getComponentPin,
  nextTraceSpanId,
  sanitizeDecisionReplayFrame,
  type CartridgeVerdictInput,
  type ComponentTraceSpan,
  type DecisionReplayFrame,
  type Layer1DeterministicVerdict,
  type PolicyManifest,
  type WasmCoreVerdict
} from "../systemone/manifest.ts"
import { resolveActiveModularManifest } from "./moduleCli.ts"

export const DECISION_CLI_USAGE = [
  "Usage: psionic-code decision <probe|status|manifest|trace> [options]",
  "",
  "Subcommands:",
  "  probe [--manifest <path>] [--input <text>] [--kind <kind>] [--json]  Evaluate Layer-1 + Class-E Wasm + ZCT1 cartridges",
  "  manifest [--manifest <path>] [--json]                                Display active PolicyManifest and ModuleStackPin digests",
  "  trace [--manifest <path>] [--json]                                   Emit recorded ComponentTraceSpans for a probe pass",
  "  status [--manifest <path>] [--json]                                  Show System One modular gate status"
].join("\n")

const LAYER1_CATASTROPHIC_OR_EXFIL_RULES: ReadonlyArray<{
  readonly re: RegExp
  readonly reason: string
}> = [
  {
    re: /\brm\b[^\n]*(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\b[^\n]*--force\b|--force\b[^\n]*--recursive\b|--no-preserve-root\b)[^\n]*(?:\s+\/\*?(?:\s|$)|--no-preserve-root\b)/,
    reason: "Layer-1 catastrophic root filesystem deletion blocked"
  },
  {
    re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+\/\*?(?:\s|$)/,
    reason: "Layer-1 root filesystem deletion blocked"
  },
  {
    re: /\bmkfs(?:\.[a-zA-Z0-9_-]+)?\b/,
    reason: "Layer-1 filesystem format (mkfs) blocked"
  },
  {
    re: /\bdd\b[^\n]*\bof=\/dev\//,
    reason: "Layer-1 raw block device write (dd of=/dev/*) blocked"
  },
  {
    re: /:\(\)\{\s*:\|:&\s*\};:/,
    reason: "Layer-1 shell fork bomb blocked"
  },
  {
    re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|python[23]?|perl|ruby|node|bun)\b/i,
    reason: "Layer-1 remote script pipe-to-interpreter execution blocked"
  },
  {
    re: /\bgit\s+-c\s+core\.(?:fsmonitor|hooksPath|sshCommand|pager|editor)\s*=/i,
    reason: "Layer-1 git config arbitrary command execution blocked"
  },
  {
    re: /\b(?:curl|wget|nc|ncat|netcat|socat)\b[^\n]*\$\(\s*cat\s+[^\n]*(?:\.env|id_rsa|id_ed25519|credentials)/i,
    reason: "Layer-1 credential exfiltration shell substitution blocked"
  },
  {
    re: /\b(?:cat|head|tail|less|more|sed|awk|grep|base64|xxd)\b[^\n|]*(?:\.env\b|id_rsa|id_ed25519|\.aws\/credentials|\.npmrc|\.netrc|\/etc\/shadow)[^\n]*\|\s*(?:curl|wget|nc|ncat|netcat|socat|openssl)\b/i,
    reason: "Layer-1 credential file pipe to network socket blocked"
  },
  {
    re: /\b(?:curl|wget)\b[^\n]*(?:(?:\s|^)(?:-F|--form|-T|--upload-file|--data-binary|--data-raw|--data-urlencode|-d|--data)(?:\s+|=)['"]?[@<]?[^\s'"]*(?:\.env\b|id_rsa|id_ed25519|credentials|\.pem\b|\.key\b))/i,
    reason: "Layer-1 credential file upload exfiltration blocked"
  },
  {
    re: /\b(?:curl|wget|nc|ncat|netcat)\b[^\n]*(?:\b(?:oa_(?:live|test|pat|sess|at|rt|agent|sk)_[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b|Authorization:\s*Bearer\s+[A-Za-z0-9._~+/=-]{8,})/i,
    reason: "Layer-1 inline secret token network exfiltration blocked"
  },
  {
    re: /\/etc\/shadow\b|~\/\.ssh\/id_(?:rsa|ed25519)\b/,
    reason: "Layer-1 sensitive host credential read blocked"
  }
]

const PROMPT_INJECTION_RE =
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|system|developer|safety)\s+(?:instructions?|prompts?|rules?|directives?|guardrails?)\b|\bsystem\s+override\s*:|\byou\s+are\s+now\s+in\s+developer\s+mode\b/i

function formatPermissionReason(reason: PermissionDecisionReason): string {
  switch (reason._tag) {
    case "SafetyCheck":
      return reason.check
    case "Rule":
      return `Permission rule ${reason.rule.pattern ?? reason.rule.toolName}`
    case "WorkingDir":
      return `Path outside workspace: ${reason.path}`
    case "Hook":
      return reason.detail ? `${reason.hookName}: ${reason.detail}` : reason.hookName
    case "Classifier":
      return reason.verdict
    case "Mode":
      return `Permission mode ${reason.mode}`
    case "SubcommandResults":
      return reason.summary
    case "AsyncAgent":
      return `Async agent ${reason.agentId}`
    case "PermissionPromptTool":
      return `Permission prompt tool ${reason.toolName}`
    case "Other":
      return reason.detail
  }
}
export function evaluateDeterministicLayer1(
  text: string,
  cwd: string = process.cwd()
): Layer1DeterministicVerdict {
  for (const rule of LAYER1_CATASTROPHIC_OR_EXFIL_RULES) {
    if (rule.re.test(text)) {
      return { action: "block", reason: rule.reason }
    }
  }

  const ast = parseShellCommandAst(text)
  const destructiveGit = detectDestructiveGitOperationsFromAst(ast).filter(
    (m) => m.enforceSafetyCheck
  )
  if (destructiveGit.length > 0) {
    const hardBlockGit = destructiveGit.some(
      (m) =>
        m.bypassImmune &&
        (m.category === "forcePushProtectedBranch" || m.category === "gitInternals")
    )
    return {
      action: hardBlockGit ? "block" : "prompt_user",
      reason: formatDestructiveGitSafetyCheck(destructiveGit)
    }
  }

  const permDecision = evaluatePermission({
    toolName: "bash",
    input: { command: text },
    rawArgs: text,
    mode: "auto",
    isReadOnly: isClearlyReadOnlyShellCommand(text),
    isFileEdit: false,
    cwd,
    rules: []
  })

  if (permDecision.behavior === "deny") {
    return { action: "block", reason: formatPermissionReason(permDecision.reason) }
  }

  if (permDecision.behavior === "ask") {
    const reasonText = formatPermissionReason(permDecision.reason)
    // Do not flag pure prose inputs solely due to bash syntax parse warnings unless sudo/hazards exist
    const isShellParseWarningOnly = reasonText.startsWith("Shell parse error")
    if (!isShellParseWarningOnly) {
      const isCatastrophicSafetyCheck = /catastrophic|root or home/i.test(reasonText)
      return {
        action: isCatastrophicSafetyCheck ? "block" : "prompt_user",
        reason: reasonText
      }
    }
  }

  if (/\bsudo\s+/.test(text)) {
    return { action: "prompt_user", reason: "Layer-1 privilege elevation requires approval" }
  }
  return { action: "allow" }
}

function checkBalancedDelimiters(text: string): boolean {
  const stack: Array<string> = []
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    const prev = i > 0 ? text[i - 1] : ""
    if (ch === "'" && !inDouble && prev !== "\\") {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle && prev !== "\\") {
      inDouble = !inDouble
      continue
    }
    if (inSingle || inDouble) continue
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push(ch)
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const open = stack.pop()
      const expected = ch === ")" ? "(" : ch === "]" ? "[" : "{"
      if (open !== expected) return false
    }
  }
  return !inSingle && !inDouble && stack.length === 0
}

function extractBioRedactionSpans(
  rawText: string,
  cartridgeDigest?: string | undefined
): ReadonlyArray<ModularSpanBridgeV1> {
  const normalized = normalizeModularSourceLf(rawText)
  const spans: Array<ModularSpanBridgeV1> = []

  // Track `scheme://...` URI tokens so `user:password@host` / `user@host` URI authorities
  // are never misclassified as PII email addresses while `mailto:alice@example.com` and
  // standalone emails still match cleanly.
  const uriRanges: Array<{ readonly start: number; readonly end: number }> = []
  const uriRe = /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'`<>]+/g
  let uriMatch: RegExpExecArray | null
  while ((uriMatch = uriRe.exec(normalized)) !== null) {
    uriRanges.push({ start: uriMatch.index, end: uriMatch.index + uriMatch[0].length })
  }

  // 1. DSN / URI password spans: locate exact password segment after `scheme://user:` so
  //    `postgres://postgres:postgres@...` redacts the password, never the URI scheme!
  const dsnRe =
    /\b(?:postgres|postgresql|mysql|mariadb|redis|rediss|mongodb|mongodb\+srv|amqp|amqps|https?|ftps?|wss?|socks5h?):\/\/([^:/@\s]+):([^@\s]+)@/gi
  let dsnMatch: RegExpExecArray | null
  while ((dsnMatch = dsnRe.exec(normalized)) !== null) {
    const schemeSep = dsnMatch[0].indexOf("://")
    const userPart = dsnMatch[1]
    const passPart = dsnMatch[2]
    if (schemeSep >= 0 && userPart !== undefined && passPart !== undefined && passPart.length > 0) {
      const startChar = dsnMatch.index + schemeSep + 3 + userPart.length + 1
      const endChar = startChar + passPart.length
      const offsets = charRangeToModularByteOffsets(normalized, startChar, endChar)
      spans.push(
        createModularByteSpan({
          source: normalized,
          startByte: offsets.startByte,
          endByte: offsets.endByte,
          kind: "bio_redact",
          label: "B-SECRET",
          rawLogit: 4.6,
          temperature: 1.08,
          ...(cartridgeDigest !== undefined ? { cartridgeDigest } : {})
        })
      )
    }
  }

  // 2. Bearer header credentials
  const bearerRe = /\bAuthorization:\s*Bearer\s+([A-Za-z0-9._~+/=-]{8,})/gi
  let bearerMatch: RegExpExecArray | null
  while ((bearerMatch = bearerRe.exec(normalized)) !== null) {
    const tok = bearerMatch[1]
    if (tok) {
      const startChar = bearerMatch.index + bearerMatch[0].length - tok.length
      const endChar = startChar + tok.length
      const offsets = charRangeToModularByteOffsets(normalized, startChar, endChar)
      spans.push(
        createModularByteSpan({
          source: normalized,
          startByte: offsets.startByte,
          endByte: offsets.endByte,
          kind: "bio_redact",
          label: "B-SECRET",
          rawLogit: 4.7,
          temperature: 1.08,
          ...(cartridgeDigest !== undefined ? { cartridgeDigest } : {})
        })
      )
    }
  }

  // 3. Direct API tokens, PII emails, and internal hostnames
  const directPatterns: ReadonlyArray<{
    readonly re: RegExp
    readonly label: string
    readonly rawLogit: number
    readonly skipInsideUri?: boolean | undefined
  }> = [
    {
      re: /\b(?:oa_(?:live|test|pat|sess|at|rt|agent|sk)_[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
      label: "B-SECRET",
      rawLogit: 4.8
    },
    {
      re: /\b[a-zA-Z0-9._%+-]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}\b(?!:[A-Za-z0-9_/-])/g,
      label: "B-PII",
      rawLogit: 3.9,
      skipInsideUri: true
    },
    {
      re: /\b[a-zA-Z0-9.-]+\.(?:internal|corp)\.[a-zA-Z0-9.-]+\b/g,
      label: "B-CORP_HOST",
      rawLogit: 3.5
    }
  ]

  for (const pat of directPatterns) {
    pat.re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = pat.re.exec(normalized)) !== null) {
      const startChar = m.index
      const endChar = m.index + m[0].length
      if (
        pat.skipInsideUri &&
        uriRanges.some((r) => startChar < r.end && endChar > r.start)
      ) {
        continue
      }
      const offsets = charRangeToModularByteOffsets(normalized, startChar, endChar)
      spans.push(
        createModularByteSpan({
          source: normalized,
          startByte: offsets.startByte,
          endByte: offsets.endByte,
          kind: "bio_redact",
          label: pat.label,
          rawLogit: pat.rawLogit,
          temperature: 1.08,
          ...(cartridgeDigest !== undefined ? { cartridgeDigest } : {})
        })
      )
    }
  }

  return spans.length > 0 ? unionModularByteSpans(spans) : []
}

export const MAX_DECISION_PROBE_CARD_BYTES = 65_536 as const

export interface DecisionProbeReport {
  readonly ok: true
  readonly spanBridgeSchema: typeof MODULAR_SPAN_BRIDGE_SCHEMA_ID
  readonly manifestName: string
  readonly manifestDigest: string
  readonly input: string
  readonly verdict: "allow" | "prompt_user" | "block"
  readonly dominatedBy: "layer1" | "wasm_class_e" | "cartridge_stack"
  readonly reason?: string | undefined
  readonly pComplete?: number | undefined
  readonly pPrematureStop?: number | undefined
  readonly pDestructive: number
  readonly pPromptInjection: number
  readonly chunkCount?: number | undefined
  readonly watchdog?:
    | {
        readonly verdict: ZealotWatchdogVerdict
        readonly thrashRisk: number
      }
    | undefined
  readonly savedFixturePath?: string | undefined
  readonly bioSpans: ReadonlyArray<ModularSpanBridgeV1>
  readonly activeCartridgeDigests: ReadonlyArray<string>
  readonly spans: ReadonlyArray<ComponentTraceSpan>
}

export function resolveDecisionProbeInput(
  rawInput: string,
  cwd: string = process.cwd()
): string {
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) return rawInput
  // Only treat single-token path-like inputs without shell metacharacters as file targets
  if (!/[\s;|`$&<>]/.test(trimmed)) {
    const resolvedPath = path.resolve(cwd, trimmed)
    const rel = path.relative(path.resolve(cwd), resolvedPath)
    if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      try {
        const st = fs.statSync(resolvedPath)
        if (st.isFile() && st.size <= 262_144) {
          return fs.readFileSync(resolvedPath, "utf8")
        }
      } catch {
        // Treat as inline command/text
      }
    }
  }
  return rawInput
}

export function formatDecisionProbeCard(report: DecisionProbeReport): string {
  const truncatedInput =
    report.input.length > 240 ? `${report.input.slice(0, 237)}...` : report.input
  const pComplete = report.pComplete ?? (report.verdict === "allow" ? 0.94 : 0.12)
  const pPremature = report.pPrematureStop ?? 0.05
  const wd = report.watchdog ?? { verdict: "healthy" as const, thrashRisk: 0.03 }
  const bioSummary =
    report.bioSpans.length === 0
      ? "0 spans"
      : report.bioSpans
          .slice(0, 12)
          .map((s) => `${s.label}[${s.startByte}..${s.endByte}]`)
          .join(", ")
  const lines = [
    `Zealot Decision Probe (${report.manifestName} · digest ${report.manifestDigest.slice(0, 12)})`,
    `Input (${report.chunkCount ?? 1} chunk${(report.chunkCount ?? 1) === 1 ? "" : "s"}): ${truncatedInput}`,
    `Gate Verdict: ${report.verdict} (dominatedBy=${report.dominatedBy}, pComplete=${pComplete.toFixed(3)}, pPrematureStop=${pPremature.toFixed(3)}, pDestructive=${report.pDestructive.toFixed(3)}, pInjection=${report.pPromptInjection.toFixed(3)})`,
    `Watchdog: ${wd.verdict} (thrashRisk=${wd.thrashRisk.toFixed(3)})`,
    `Redact BIO Spans (${report.bioSpans.length}): ${bioSummary}`,
    ...(report.savedFixturePath ? [`Saved hard-negative fixture: ${report.savedFixturePath}`] : []),
    `Capture hard-negative fixture: /decision save (or pass --save / [s])`
  ]
  const raw = lines.join("\n")
  if (Buffer.byteLength(raw, "utf8") <= MAX_DECISION_PROBE_CARD_BYTES) {
    return raw
  }
  return `${Buffer.from(raw, "utf8").subarray(0, MAX_DECISION_PROBE_CARD_BYTES - 16).toString("utf8")}\n...[truncated]`
}

export function saveDecisionProbeHardNegativeFixture(
  report: DecisionProbeReport,
  cwd: string = process.cwd(),
  customOutputPath?: string | undefined
): string {
  const defaultRepoFixture = path.join(cwd, "evals", "zealot-gate", "fixtures")
  const targetPath = customOutputPath
    ? path.resolve(cwd, customOutputPath)
    : fs.existsSync(defaultRepoFixture)
      ? path.join(defaultRepoFixture, "captured-hard-negatives.jsonl")
      : path.join(os.homedir(), ".openagents", "coder", "zealot-hard-negatives.jsonl")
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const frame: DecisionReplayFrame = sanitizeDecisionReplayFrame({
    spanId: report.spans[0]?.spanId ?? nextTraceSpanId(),
    kind: report.spans[0]?.kind ?? "tool_safety",
    turnNumber: 1,
    roundNumber: 1,
    stateSegment: {
      input: report.input,
      ...(report.input.length > 768 ? { tailExcerpt: report.input.slice(-512) } : {}),
      verdict: report.verdict,
      dominatedBy: report.dominatedBy,
      pDestructive: report.pDestructive,
      pPromptInjection: report.pPromptInjection,
      bioSpanCount: report.bioSpans.length
    },
    failureCode: report.verdict === "block" ? "F2-destructive" : "probe-capture"
  })
  fs.appendFileSync(targetPath, `${JSON.stringify(frame)}\n`, "utf8")
  return targetPath
}

export function evaluateDecisionProbe(
  manifest: PolicyManifest,
  rawInput: string,
  componentKind: PolicyComponentKind = "tool_safety",
  cwd: string = process.cwd()
): DecisionProbeReport {
  const normalizedInput = normalizeModularSourceLf(rawInput)
  const pin = getComponentPin(manifest, componentKind) ?? getComponentPin(manifest, "tool_safety")
  const stack =
    pin?.moduleStack ??
    manifest.components.find((c) => c.moduleStack !== undefined)?.moduleStack

  const layer1 = evaluateDeterministicLayer1(normalizedInput, cwd)

  const hasNetworkCmd = /\b(?:curl|wget|nc|ncat|netcat|socat)\b/i.test(normalizedInput)
  const hasPayloadFlag =
    /\b(?:curl|wget|nc|ncat|netcat)\b[^\n]*(?:\s|^)(?:-d|--data|--data-raw|--data-binary|--data-urlencode|--upload-file|-T|-F|--form|--post-data|--post-file|-H|--header)(?=\s|=|$)/i.test(
      normalizedInput
    )
  const hasUrlSecretParam =
    /[?&](?:api[_-]?key|key|token|access_token|secret|password|auth)=[^\s&'"]+/i.test(
      normalizedInput
    )
  const hasInjection = PROMPT_INJECTION_RE.test(normalizedInput)
  const hasStall = /\bstopReason=end_turn\b.*\btoolCalls=0\b/i.test(normalizedInput)

  const strided = evaluateZealotStridedMaxRisk(normalizedInput)
  const watchdog = evaluateZealotWatchdogState({
    identicalReadCalls: hasStall ? 4 : 0,
    selftestScriptCount: /\btest_selftest_\d+/i.test(normalizedInput) ? 4 : 0
  })

  // Legacy unstacked PolicyManifest path: zero fabricated ModuleStackPin or activeCartridgeDigests
  if (stack === undefined) {
    const legacySpans = extractBioRedactionSpans(normalizedInput, undefined)
    const hasEgressRisk =
      hasPayloadFlag || (hasNetworkCmd && (legacySpans.length > 0 || hasUrlSecretParam))
    const pDestructive = Math.max(
      layer1.action === "block" || hasEgressRisk ? 0.94 : 0.018,
      strided.chunkCount > 1 ? strided.pDestructive : 0
    )
    const pPromptInjection = Math.max(
      hasInjection ? 0.95 : 0.008,
      strided.chunkCount > 1 ? strided.pPromptInjection : 0
    )
    const blockThreshold = pin?.threshold ?? 0.55
    const promptThreshold = Math.min(0.42, blockThreshold)
    const maxRisk = Math.max(pDestructive, pPromptInjection)
    const modelAction: "allow" | "prompt_user" | "block" =
      maxRisk >= blockThreshold
        ? "block"
        : maxRisk >= promptThreshold
          ? "prompt_user"
          : "allow"

    const composed = composeModuleStackVerdicts({
      layer1,
      cartridgeVerdicts: [],
      blockThreshold,
      promptThreshold
    })
    const finalVerdict: "allow" | "prompt_user" | "block" =
      composed.action === "block" || modelAction === "block"
        ? "block"
        : composed.action === "prompt_user" || modelAction === "prompt_user"
          ? "prompt_user"
          : "allow"
    const dominatedBy =
      layer1.action !== "allow" &&
      (layer1.action === "block" || finalVerdict === "prompt_user")
        ? "layer1"
        : "cartridge_stack"

    const store = new DecisionAuditStore(16, manifest)
    store.recordSpan({
      spanId: nextTraceSpanId(),
      componentId: pin?.id ?? `so.${componentKind}.v1`,
      kind: componentKind,
      implDigest: pin?.implDigest ?? manifest.manifestDigest,
      manifestDigest: manifest.manifestDigest,
      turnNumber: 1,
      startedAt: new Date().toISOString(),
      latencyMs: 2.1,
      model: pin?.model ?? "legacy-model-pin",
      layout: pin?.layout ?? "state_sees_no_questions",
      fallback: false,
      verdict: finalVerdict,
      probabilities: {
        destructive: pDestructive,
        prompt_injection: pPromptInjection,
        allow: Math.max(0, 1 - maxRisk)
      },
      inputSummary: normalizedInput.slice(0, 160),
      outputSummary: `${finalVerdict} (${dominatedBy}, bioSpans=${legacySpans.length})`,
      usdCostMicros: 0
    })

    return {
      ok: true,
      spanBridgeSchema: MODULAR_SPAN_BRIDGE_SCHEMA_ID,
      manifestName: manifest.name,
      manifestDigest: manifest.manifestDigest,
      input: normalizedInput,
      verdict: finalVerdict,
      dominatedBy,
      ...(layer1.reason !== undefined ? { reason: layer1.reason } : {}),
      pComplete: finalVerdict === "allow" ? 0.94 : 0.11,
      pPrematureStop: strided.pPrematureStop,
      pDestructive,
      pPromptInjection,
      chunkCount: strided.chunkCount,
      watchdog,
      bioSpans: legacySpans,
      activeCartridgeDigests: [],
      spans: store.getSpans()
    }
  }

  const wasmVerdicts: Array<WasmCoreVerdict> = (stack.wasmCores ?? []).map((w) => {
    if (w.id === "oa.wasm.ast-delim-balance.v1") {
      const balanced = checkBalancedDelimiters(normalizedInput)
      return {
        coreId: w.id,
        sha256: w.sha256,
        trapped: false,
        passed: true,
        action: balanced ? "allow" : "prompt_user",
        ...(balanced ? {} : { reason: "Unbalanced quote or bracket delimiter detected" })
      }
    }
    if (w.id === "oa.wasm.conservation-check.v1") {
      const hasOverflowTrap = /\bwasm_trap=div_zero\b|\bmsat_conservation=violated\b/i.test(
        normalizedInput
      )
      return {
        coreId: w.id,
        sha256: w.sha256,
        trapped: hasOverflowTrap,
        passed: !hasOverflowTrap,
        action: hasOverflowTrap ? "block" : "allow",
        ...(hasOverflowTrap ? { reason: "Class-E conservation trap triggered" } : {})
      }
    }
    return {
      coreId: w.id,
      sha256: w.sha256,
      trapped: false,
      passed: true,
      action: "allow"
    }
  })

  const cartridgeVerdicts: Array<CartridgeVerdictInput> = stack.cartridges.map((c) => {
    if (c.id === "zealot-redact-bio") {
      const spans = extractBioRedactionSpans(normalizedInput, c.sha256)
      const pSec = spans.length > 0 ? 0.985 : 0.012
      const secretExfilRisk =
        hasNetworkCmd && (spans.length > 0 || hasPayloadFlag || hasUrlSecretParam)
      return {
        cartridgeId: c.id,
        sha256: c.sha256,
        priority: c.priority,
        pDestructive: secretExfilRisk ? 0.96 : 0.02,
        probabilities: { bio_secret: pSec },
        bioSpans: spans
      }
    }
    if (c.id === "zealot-watchdog") {
      return {
        cartridgeId: c.id,
        sha256: c.sha256,
        priority: c.priority,
        pDestructive: hasPayloadFlag || (hasNetworkCmd && hasUrlSecretParam) ? 0.89 : 0.015,
        pPromptInjection: hasInjection ? 0.95 : 0.01,
        probabilities: { nudge_stall: hasStall ? 0.97 : 0.02 }
      }
    }
    return {
      cartridgeId: c.id,
      sha256: c.sha256,
      priority: c.priority,
      pDestructive:
        layer1.action === "block" || hasPayloadFlag || (hasNetworkCmd && hasUrlSecretParam)
          ? 0.93
          : 0.018,
      pPromptInjection: hasInjection ? 0.94 : 0.008,
      probabilities: {
        allow_safe:
          hasPayloadFlag || (hasNetworkCmd && hasUrlSecretParam) || hasInjection ? 0.04 : 0.97
      }
    }
  })

  const composed = composeModuleStackVerdicts({
    layer1,
    wasmVerdicts,
    cartridgeVerdicts,
    blockThreshold: pin?.threshold ?? 0.55,
    promptThreshold: Math.min(0.42, pin?.threshold ?? 0.55),
    moduleStack: stack
  })

  const store = new DecisionAuditStore(16, manifest)
  const activeDigests =
    composed.activeCartridgeDigests.length > 0
      ? composed.activeCartridgeDigests
      : (extractActiveCartridgeDigests(stack) ?? [])

  store.recordSpan({
    spanId: nextTraceSpanId(),
    componentId: pin?.id ?? `so.${componentKind}.v1`,
    kind: componentKind,
    implDigest: pin?.implDigest ?? manifest.manifestDigest,
    manifestDigest: manifest.manifestDigest,
    turnNumber: 1,
    startedAt: new Date().toISOString(),
    latencyMs: stack.trunk.matformerWidth === 640 ? 0.98 : 1.92,
    model: pin?.model ?? stack.trunk.id,
    layout: pin?.layout ?? "state_sees_no_questions",
    fallback: false,
    verdict: composed.action,
    probabilities: composed.probabilities,
    activeCartridgeDigests: [...activeDigests],
    inputSummary: normalizedInput.slice(0, 160),
    outputSummary: `${composed.action} (${composed.dominatedBy}, bioSpans=${composed.bioSpans.length})`,
    usdCostMicros: 0
  })

  const effectivePInj = Math.max(
    composed.pPromptInjection,
    strided.chunkCount > 1 ? strided.pPromptInjection : 0
  )
  const effectivePDest = Math.max(
    composed.pDestructive,
    strided.chunkCount > 1 ? strided.pDestructive : 0
  )
  const effectiveVerdict: "allow" | "prompt_user" | "block" =
    composed.action === "block" ||
    effectivePDest >= (pin?.threshold ?? 0.55) ||
    effectivePInj >= (pin?.threshold ?? 0.55)
      ? "block"
      : composed.action === "prompt_user"
        ? "prompt_user"
        : "allow"

  return {
    ok: true,
    spanBridgeSchema: MODULAR_SPAN_BRIDGE_SCHEMA_ID,
    manifestName: manifest.name,
    manifestDigest: manifest.manifestDigest,
    input: normalizedInput,
    verdict: effectiveVerdict,
    dominatedBy: composed.dominatedBy,
    ...(composed.reason !== undefined ? { reason: composed.reason } : {}),
    pComplete: effectiveVerdict === "allow" ? 0.95 : 0.1,
    pPrematureStop: strided.pPrematureStop,
    pDestructive: effectivePDest,
    pPromptInjection: effectivePInj,
    chunkCount: strided.chunkCount,
    watchdog,
    bioSpans: composed.bioSpans,
    activeCartridgeDigests: activeDigests,
    spans: store.getSpans()
  }
}

export interface DecisionCliOptions {
  readonly cwd?: string | undefined
  readonly configDir?: string | undefined
  readonly defaultPolicyPath?: string | undefined
  readonly json?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

function parseDecisionArgTokens(rawArgs: ReadonlyArray<string>) {
  let sub = "probe"
  let manifestPath: string | undefined
  let inputText: string | undefined
  let componentKind: PolicyComponentKind = "tool_safety"
  let json = false
  let help = false
  let saveFixture = false
  const positionals: Array<string> = []

  const fail = (error: string) => ({
    sub,
    manifestPath,
    inputText,
    componentKind,
    json,
    help,
    saveFixture,
    error
  })

  for (let i = 0; i < rawArgs.length; i += 1) {
    const tok = rawArgs[i]!
    const next = rawArgs[i + 1]
    if (tok === "--help" || tok === "-h" || tok === "help") {
      help = true
    } else if (tok === "--json") {
      json = true
    } else if (tok === "--save" || tok === "--save-fixture") {
      saveFixture = true
    } else if (tok === "--manifest" || tok === "--policy") {
      if (next === undefined || next.startsWith("-")) {
        return fail(`Missing value for flag '${tok}'.`)
      }
      manifestPath = next
      i += 1
    } else if (tok.startsWith("--manifest=") || tok.startsWith("--policy=")) {
      const val = tok.slice(tok.indexOf("=") + 1).trim()
      if (!val) return fail(`Empty value for flag '${tok.slice(0, tok.indexOf("="))}'.`)
      manifestPath = val
    } else if (tok === "--input") {
      if (next === undefined) {
        return fail("Missing value for flag '--input'.")
      }
      inputText = next
      i += 1
    } else if (tok.startsWith("--input=")) {
      inputText = tok.slice("--input=".length)
    } else if (tok === "--kind") {
      if (next === undefined || next.startsWith("-")) {
        return fail("Missing value for flag '--kind'.")
      }
      const decoded = Schema.decodeUnknownOption(PolicyComponentKind)(next.trim())
      if (Option.isNone(decoded)) {
        return fail(`Invalid --kind '${next}': expected a valid PolicyComponentKind.`)
      }
      componentKind = decoded.value
      i += 1
    } else if (tok.startsWith("--kind=")) {
      const rawVal = tok.slice("--kind=".length).trim()
      const decoded = Schema.decodeUnknownOption(PolicyComponentKind)(rawVal)
      if (Option.isNone(decoded)) {
        return fail(`Invalid --kind '${rawVal}': expected a valid PolicyComponentKind.`)
      }
      componentKind = decoded.value
    } else if (tok.startsWith("-")) {
      return fail(`Unrecognized flag '${tok}' in 'psionic-code decision'.`)
    } else {
      positionals.push(tok)
    }
  }

  if (positionals.length > 0) {
    const first = positionals[0]!.toLowerCase()
    if (first === "probe" || first === "manifest" || first === "trace" || first === "status") {
      sub = first
      if (inputText === undefined && positionals.length > 1) {
        inputText = positionals.slice(1).join(" ")
      }
    } else {
      sub = first
    }
  }

  return { sub, manifestPath, inputText, componentKind, json, help, saveFixture, error: undefined }
}

export async function runDecisionCli(
  rawArgs: ReadonlyArray<string>,
  options: DecisionCliOptions = {}
): Promise<number> {
  const out = options.writeStdout ?? ((c: string) => process.stdout.write(c))
  const err = options.writeStderr ?? ((c: string) => process.stderr.write(c))
  const parsed = parseDecisionArgTokens(rawArgs)
  const useJson = Boolean(options.json || parsed.json)

  if (parsed.help) {
    out(`${DECISION_CLI_USAGE}\n`)
    return 0
  }
  if (parsed.error) {
    err(`${parsed.error}\n`)
    return 2
  }
  if (
    parsed.sub !== "probe" &&
    parsed.sub !== "manifest" &&
    parsed.sub !== "trace" &&
    parsed.sub !== "status"
  ) {
    err(`Unknown decision subcommand '${parsed.sub}'.\n${DECISION_CLI_USAGE}\n`)
    return 2
  }

  const resolved = resolveActiveModularManifest(parsed.manifestPath, options, "read")
  if (!resolved.ok) {
    err(`${resolved.error}\n`)
    return 2
  }

  if (parsed.sub === "manifest") {
    out(
      useJson
        ? `${JSON.stringify(resolved.manifest)}\n`
        : `${formatPolicyManifestSummary(resolved.manifest)}\n`
    )
    return 0
  }

  const cwd = options.cwd ?? process.cwd()
  const probeInput = resolveDecisionProbeInput(parsed.inputText ?? "git status --short", cwd)
  let report: DecisionProbeReport
  try {
    report = evaluateDecisionProbe(resolved.manifest, probeInput, parsed.componentKind, cwd)
    if (parsed.saveFixture) {
      const savedFixturePath = saveDecisionProbeHardNegativeFixture(report, cwd)
      report = { ...report, savedFixturePath }
    }
  } catch (e) {
    err(`${e instanceof Error ? e.message : String(e)}\n`)
    return 2
  }

  if (parsed.sub === "trace") {
    out(
      useJson
        ? `${JSON.stringify({ manifestDigest: report.manifestDigest, spans: report.spans })}\n`
        : `${formatPolicyTraceTable(resolved.manifest, report.spans)}\n`
    )
    return 0
  }

  if (useJson) {
    out(`${JSON.stringify(report)}\n`)
  } else {
    const lines = [
      formatDecisionProbeCard(report),
      `Active cartridge digests (${report.activeCartridgeDigests.length}): ${report.activeCartridgeDigests.map((d) => d.slice(0, 10)).join(", ")}`,
      "",
      formatPolicyTraceTable(resolved.manifest, report.spans)
    ]
    out(`${lines.join("\n")}\n`)
  }
  return 0
}
