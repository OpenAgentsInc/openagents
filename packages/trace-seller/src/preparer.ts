import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  parseAndValidateAtif,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type { AtifRedactionSummary } from "@openagentsinc/shared/sovereign-identity.ts"
import {
  extractAtifValuationFeatures,
  type ExtractedAtifValuationData,
  type TraceValuationDescriptorV1,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import { Effect } from "effect"
import { resolveTraceSellerDir } from "./config.ts"
import { TraceSellerRedactionTripwireError } from "./errors.ts"
import { coerceSessionFileToAtifString } from "./scanner.ts"
import { scrubBip39MnemonicsInText } from "./wallet/bip39Nip06.ts"

export interface PreparedTraceBundle {
  readonly sessionId: string
  readonly sourceFilePath: string
  readonly stagedAtifPath: string
  readonly visibility: TraceVisibility
  readonly canonicalAtifJsonl: string
  readonly valuation: ExtractedAtifValuationData
  readonly redactionSummary: AtifRedactionSummary
  readonly descriptor: TraceValuationDescriptorV1
}

interface MutableRedactionCounts {
  secretsScrubbed: number
  emailsScrubbed: number
  headersScrubbed: number
  tokensScrubbed: number
  pathsScrubbed: number
  zealotBioSpansScrubbed?: number | undefined
}

export type ZealotBioRedactTag =
  | "O"
  | "B-SECRET"
  | "I-SECRET"
  | "B-PII"
  | "I-PII"
  | "B-CORP_ID"
  | "I-CORP_ID"

export interface ZealotBioRedactionSpan {
  readonly startChar: number
  readonly endChar: number
  readonly tag: Exclude<ZealotBioRedactTag, "O">
  readonly category: "SECRET" | "PII" | "CORP_ID"
}

const ZEALOT_BIO_SECRET_RE =
  /(?:\b(?:npm_[A-Za-z0-9]{24,}|pypi-[A-Za-z0-9_-]{32,}|whsec_[A-Za-z0-9_-]{20,}|(?:rk|pk)_live_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{24,}|databricks_pat_[A-Za-z0-9_-]{20,})\b|\b(?:redis|rediss|postgres|postgresql|mysql|mongodb(?:\+srv)?):\/\/:[^@\s"']+@)/g
const ZEALOT_BIO_PII_SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g
const ZEALOT_BIO_CORP_ID_RE =
  /\b(?:CORP-[A-Z0-9]{4,}-[0-9]{3,}|EMP-[0-9]{5,10}|[A-Za-z0-9-]+(?:\.corp|\.internal)\.[A-Za-z0-9.-]+)\b/g

/**
 * Co-resident `Zealot-Redact` 7-tag BIO (`O`, `B-SECRET`, `I-SECRET`, `B-PII`, `I-PII`,
 * `B-CORP_ID`, `I-CORP_ID`) span detector for `trace-seller` ATIF-v2.0 preparation.
 */
export function detectZealotBioRedactionSpans(
  input: string,
  visibility: TraceVisibility = "public"
): ReadonlyArray<ZealotBioRedactionSpan> {
  const spans: Array<ZealotBioRedactionSpan> = []
  const collect = (
    re: RegExp,
    tag: Exclude<ZealotBioRedactTag, "O">,
    category: "SECRET" | "PII" | "CORP_ID"
  ) => {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(input)) !== null) {
      spans.push({
        startChar: m.index,
        endChar: m.index + m[0].length,
        tag,
        category
      })
    }
  }
  collect(ZEALOT_BIO_SECRET_RE, "B-SECRET", "SECRET")
  collect(ZEALOT_BIO_PII_SSN_RE, "B-PII", "PII")
  if (visibility === "public") {
    collect(ZEALOT_BIO_CORP_ID_RE, "B-CORP_ID", "CORP_ID")
  }
  spans.sort((a, b) => a.startChar - b.startChar || b.endChar - a.endChar)
  const merged: Array<ZealotBioRedactionSpan> = []
  for (const sp of spans) {
    const prev = merged[merged.length - 1]
    if (prev && sp.startChar < prev.endChar) continue
    merged.push(sp)
  }
  return merged
}

const SECRET_SUBSTRINGS: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
  {
    label: "pem_private_key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
  },
  {
    label: "openagents_token",
    re: /\b(?:oa_(?:live|test|pat|sess|at|rt|agent|sk)_[A-Za-z0-9._-]{12,}|oak_[A-Za-z0-9]+\.[A-Za-z0-9_-]{8,}|smct_[A-Za-z0-9_-]{12,})\b/g
  },
  {
    label: "openai_or_anthropic_key",
    re: /\bsk-(?:ant-|proj-|svcacct-|or-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g
  },
  {
    label: "github_token",
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
  },
  {
    label: "gitlab_token",
    re: /\bglpat-[A-Za-z0-9_-]{16,}\b/g
  },
  {
    label: "google_api_key",
    re: /\bAIza[0-9A-Za-z_-]{30,}\b/g
  },
  {
    label: "aws_access_key",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  {
    label: "slack_token",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g
  },
  {
    label: "nostr_nsec",
    re: /\bnsec1[02-9ac-hj-np-z]{50,}\b/g
  },
  {
    label: "jwt_bearer",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
  },
  {
    label: "auth_header",
    re: /\b(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)[^\s"',;]+/gi
  },
  {
    label: "cookie_header",
    re: /\b((?:Set-)?Cookie\s*:\s*)[^\r\n"']+/gi
  },
  {
    label: "url_userinfo",
    re: /\b(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi
  },
  {
    label: "env_secret_assignment",
    re: /\b([A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|MNEMONIC|SEED_PHRASE)[A-Z0-9_]*\s*=\s*)([^\s"'`]+|"[^"]+"|'[^']+')/g
  }
]

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const UNIX_USER_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+/g
const WIN_USER_PATH_RE = /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/g
const GIT_SSH_REMOTE_RE = /\bgit@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?\b/g
const PRIVATE_HOST_RE = /\bhttps?:\/\/[A-Za-z0-9.-]+\.(?:internal|corp|lan|local)(?::\d+)?(?:\/[^\s"']*)?/gi

const scrubStringValue = (
  input: string,
  visibility: TraceVisibility,
  counts: MutableRedactionCounts
): string => {
  let text = redactProviderSecrets(input)
  if (text !== input) {
    counts.secretsScrubbed += 1
  }

  for (const rule of SECRET_SUBSTRINGS) {
    text = text.replace(rule.re, (...args) => {
      if (rule.label === "auth_header" || rule.label === "cookie_header") {
        counts.headersScrubbed += 1
        return `${String(args[1])}[REDACTED:${rule.label}]`
      }
      if (rule.label === "url_userinfo") {
        counts.secretsScrubbed += 1
        return `${String(args[1])}[REDACTED:url_auth]@`
      }
      if (rule.label === "env_secret_assignment") {
        counts.secretsScrubbed += 1
        return `${String(args[1])}[REDACTED:env_secret]`
      }
      counts.tokensScrubbed += 1
      return `[REDACTED:${rule.label}]`
    })
  }

  const mnemonicScrubbed = scrubBip39MnemonicsInText(text)
  if (mnemonicScrubbed.count > 0) {
    counts.secretsScrubbed += mnemonicScrubbed.count
    text = mnemonicScrubbed.text
  }

  const localUser = os.userInfo().username
  if (localUser && localUser.length >= 3) {
    const homeDir = os.homedir()
    if (homeDir && text.includes(homeDir)) {
      counts.pathsScrubbed += 1
      text = text.split(homeDir).join("/workspace")
    }
  }
  text = text.replace(UNIX_USER_PATH_RE, () => {
    counts.pathsScrubbed += 1
    return "/workspace"
  })
  text = text.replace(WIN_USER_PATH_RE, () => {
    counts.pathsScrubbed += 1
    return "/workspace"
  })

  if (visibility === "public") {
    text = text.replace(GIT_SSH_REMOTE_RE, () => {
      counts.pathsScrubbed += 1
      return "[REDACTED:git_remote]"
    })
    text = text.replace(PRIVATE_HOST_RE, () => {
      counts.pathsScrubbed += 1
      return "https://internal.redacted"
    })
  }

  text = text.replace(EMAIL_RE, (email) => {
    if (email.endsWith("@openagents.com") || email.endsWith("@noreply.github.com") || email.endsWith("@google.com")) {
      return email
    }
    counts.emailsScrubbed += 1
    return "[REDACTED:email]"
  })

  // Co-resident 7-tag BIO (`Zealot-Redact`) span pass before Tripwires #1 & #2
  const bioSpans = detectZealotBioRedactionSpans(text, visibility)
  if (bioSpans.length > 0) {
    let cursor = 0
    let out = ""
    for (const sp of bioSpans) {
      out += text.slice(cursor, sp.startChar)
      const matched = text.slice(sp.startChar, sp.endChar)
      if (sp.category === "SECRET") {
        counts.tokensScrubbed += 1
        counts.zealotBioSpansScrubbed = (counts.zealotBioSpansScrubbed ?? 0) + 1
        out += matched.includes("://:")
          ? `${matched.slice(0, matched.indexOf("://:") + 3)}[REDACTED:zealot_secret]@`
          : "[REDACTED:zealot_secret]"
      } else if (sp.category === "PII") {
        counts.emailsScrubbed += 1
        counts.zealotBioSpansScrubbed = (counts.zealotBioSpansScrubbed ?? 0) + 1
        out += "[REDACTED:zealot_pii]"
      } else {
        counts.pathsScrubbed += 1
        counts.zealotBioSpansScrubbed = (counts.zealotBioSpansScrubbed ?? 0) + 1
        out += "[REDACTED:zealot_corp]"
      }
      cursor = sp.endChar
    }
    out += text.slice(cursor)
    text = out
  }

  return text
}

const scrubJsonValueDeep = (
  value: unknown,
  visibility: TraceVisibility,
  counts: MutableRedactionCounts,
  parentKey?: string
): unknown => {
  if (typeof value === "string") {
    return scrubStringValue(value, visibility, counts)
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubJsonValueDeep(item, visibility, counts, parentKey))
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rec)) {
      if (
        visibility === "public" &&
        (k === "cwd" ||
          k === "git_branch" ||
          k === "gitBranch" ||
          (parentKey === "vcs" && k === "branch"))
      ) {
        counts.pathsScrubbed += 1
        out[k] = k === "cwd" ? "/workspace" : "main"
      } else {
        out[k] = scrubJsonValueDeep(v, visibility, counts, k)
      }
    }
    return out
  }
  return value
}

export interface PrepareTraceOptions {
  readonly filePath: string
  readonly sessionId?: string | undefined
  readonly visibility: TraceVisibility
  readonly traceSellerDir?: string | undefined
  /**
   * Testing escape hatch to verify fail-closed tripwire rejection when a custom unredacted
   * token is injected after scrubbing. Never used in production.
   */
  readonly unsafeSkipLocalSecretReplacementForTestOnly?: boolean | undefined
}

export const prepareTraceForSale = Effect.fn("TraceSeller.prepareTraceForSale")(
  function* (
    options: PrepareTraceOptions
  ): Effect.fn.Return<PreparedTraceBundle, TraceSellerRedactionTripwireError> {
    const rawFile = yield* Effect.tryPromise({
      try: () => fsp.readFile(options.filePath, "utf8"),
      catch: (err) =>
        new TraceSellerRedactionTripwireError({
          trajectoryId: options.sessionId ?? "unknown",
          rule: "file_unreadable",
          line: 0,
          message: `Cannot read session file ${options.filePath}: ${err instanceof Error ? err.message : String(err)}`
        })
    })

    const sessionId =
      options.sessionId ??
      path.basename(options.filePath).replace(/\.(?:atif-e\.jsonl|atif\.jsonl|atif\.json|jsonl)$/i, "")
    const canonicalInput = coerceSessionFileToAtifString(rawFile, sessionId)
    if (!canonicalInput) {
      return yield* new TraceSellerRedactionTripwireError({
        trajectoryId: sessionId,
        rule: "invalid_atif_input",
        line: 0,
        message: `Session file ${options.filePath} could not be parsed as ATIF-v2.0 (or upgradable ATIF-v1.x / session JSONL).`
      })
    }

    const counts: MutableRedactionCounts = {
      secretsScrubbed: 0,
      emailsScrubbed: 0,
      headersScrubbed: 0,
      tokensScrubbed: 0,
      pathsScrubbed: 0
    }

    const parsedScrubbedObjects: Array<Record<string, unknown>> = options.unsafeSkipLocalSecretReplacementForTestOnly
      ? canonicalInput
          .split("\n")
          .filter((l) => l.trim().length > 0)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : canonicalInput
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
          .map((line) => {
            const parsed = JSON.parse(line) as unknown
            return scrubJsonValueDeep(parsed, options.visibility, counts) as Record<string, unknown>
          })

    const secretHits = counts.secretsScrubbed + counts.tokensScrubbed + counts.headersScrubbed
    const piiHits = counts.emailsScrubbed + counts.pathsScrubbed
    if (secretHits > 0 || piiHits > 0) {
      const redactions: Array<Record<string, unknown>> = []
      if (secretHits > 0) {
        redactions.push({
          strategy: "masked",
          reason: "secret",
          code: "trace_seller_prepare",
          count: secretHits
        })
      }
      if (piiHits > 0) {
        redactions.push({
          strategy: "masked",
          reason: "pii",
          code: `trace_seller_prepare:${options.visibility}`,
          count: piiHits
        })
      }
      if ((counts.zealotBioSpansScrubbed ?? 0) > 0) {
        redactions.push({
          strategy: "masked",
          reason: "bio_span",
          code: "zealot_redact_bio_v1",
          count: counts.zealotBioSpansScrubbed
        })
      }
      for (let i = 0; i < parsedScrubbedObjects.length; i += 1) {
        const rec = parsedScrubbedObjects[i]!
        if (rec["type"] === "trajectory" && typeof rec["trajectory"] === "object" && rec["trajectory"] !== null) {
          const traj = rec["trajectory"] as Record<string, unknown>
          const prevMod =
            typeof traj["modified_fields"] === "object" && traj["modified_fields"] !== null
              ? (traj["modified_fields"] as Record<string, unknown>)
              : {}
          parsedScrubbedObjects[i] = {
            ...rec,
            trajectory: {
              ...traj,
              modified_fields: {
                ...prevMod,
                steps: { redactions }
              }
            }
          }
        }
      }
    }

    const scrubbedAtif = `${parsedScrubbedObjects.map((o) => JSON.stringify(o)).join("\n")}\n`

    // Fail-closed Tripwire #1: explicit `scanAtifForSecrets`
    const secretCheck = scanAtifForSecrets(scrubbedAtif)
    if (!secretCheck.ok) {
      return yield* new TraceSellerRedactionTripwireError({
        trajectoryId: sessionId,
        rule: secretCheck.rule,
        line: secretCheck.line,
        message: `Fail-closed secret tripwire triggered (${secretCheck.rule} on line ${secretCheck.line}): ${secretCheck.reason}`
      })
    }

    // Fail-closed Tripwire #2: full `parseAndValidateAtif` with secret scan active
    const validated = parseAndValidateAtif(scrubbedAtif, { skipSecretScan: false })
    if (!validated.ok) {
      return yield* new TraceSellerRedactionTripwireError({
        trajectoryId: sessionId,
        rule: validated.rule ?? validated.code,
        line: 0,
        message: `Prepared ATIF validation failed (${validated.code}): ${validated.message}`
      })
    }

    const canonicalPrepared = validated.parsed.canonicalAtifJsonl
    const valuation = extractAtifValuationFeatures(canonicalPrepared)
    const redactionSummary: AtifRedactionSummary = {
      secretsScrubbed: counts.secretsScrubbed,
      emailsScrubbed: counts.emailsScrubbed,
      headersScrubbed: counts.headersScrubbed,
      tokensScrubbed: counts.tokensScrubbed,
      pathsScrubbed: counts.pathsScrubbed
    }

    const dir = resolveTraceSellerDir(options.traceSellerDir)
    const stagingDir = path.join(dir, "staging")
    const safeTraj = valuation.trajectoryId.replace(/[^A-Za-z0-9._-]/g, "_")
    const stagedAtifPath = path.join(stagingDir, `${safeTraj}.${options.visibility}.atif.jsonl`)
    yield* Effect.tryPromise({
      try: async () => {
        await fsp.mkdir(stagingDir, { recursive: true, mode: 0o700 })
        await fsp.writeFile(
          stagedAtifPath,
          canonicalPrepared.endsWith("\n") ? canonicalPrepared : `${canonicalPrepared}\n`,
          {
            encoding: "utf8",
            mode: 0o600
          }
        )
      },
      catch: (err) =>
        new TraceSellerRedactionTripwireError({
          trajectoryId: sessionId,
          rule: "staging_write_failed",
          line: 0,
          message: `Failed to write staged ATIF file ${stagedAtifPath}: ${err instanceof Error ? err.message : String(err)}`
        })
    })

    const descriptor: TraceValuationDescriptorV1 = {
      trajectoryId: valuation.trajectoryId,
      stepsDigest: valuation.stepsDigest,
      artifactSha256: valuation.artifactSha256,
      byteLength: valuation.byteLength,
      sourceHarness: validated.parsed.sourceHarness,
      modelNames: [...valuation.modelNames],
      toolNames: [...valuation.toolNames],
      cloudRequestIds: [...valuation.cloudRequestIds],
      features: valuation.features,
      redactionSummary,
      samplePreviews: [...valuation.samplePreviews]
    }

    const bundle: PreparedTraceBundle = {
      sessionId,
      sourceFilePath: options.filePath,
      stagedAtifPath,
      visibility: options.visibility,
      canonicalAtifJsonl: canonicalPrepared,
      valuation,
      redactionSummary,
      descriptor
    }
    return bundle
  }
)

export const prepareTraceForSaleAsync = (
  options: PrepareTraceOptions
): Promise<PreparedTraceBundle> => Effect.runPromise(prepareTraceForSale(options))
