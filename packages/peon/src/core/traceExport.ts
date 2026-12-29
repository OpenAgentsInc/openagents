// Private client-only `/trace` JSONL exporter for Peon (never auto-uploaded).
// Applies `#authority` `peon-core.wasm` secret scrubbing + split-fragment re-masking
// (`maskSecretsAndPieces`, learned from vercel-labs/fx) and omits `web_fetch` URLs/bodies.

import type { PeonCoreWasm } from "./peonCoreWasm.ts"
import type { PeonJournalEntry } from "./opfsJournal.ts"

const FALLBACK_SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\boa_[A-Za-z0-9._-]{12,}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g,
  /\bnsec1[0-9a-z]{40,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi
]

export function maskSecretsAndPieces(
  text: string,
  core: PeonCoreWasm,
  knownSecrets: ReadonlySet<string>
): string {
  let out = core.scrubSecrets(text).scrubbed
  for (const re of FALLBACK_SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]")
  }
  for (const sec of knownSecrets) {
    if (sec.length >= 8) {
      out = out.split(sec).join("[REDACTED]")
      // Also catch display-truncated prefixes (`prefix...`)
      const prefix = sec.slice(0, Math.min(12, sec.length))
      if (prefix.length >= 8) {
        out = out.split(`${prefix}...`).join("[REDACTED]")
        out = out.split(`${prefix}…`).join("[REDACTED]")
      }
    }
  }
  // Unified strict RFC 3986 / WHATWG intersection URL redaction (FX-A8)
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (m) => core.redactUrl(m))
  // RULES S8 control-char sanitization
  return core.escapeS8(out)
}

function collectSecretValues(text: string, out: Set<string>): void {
  for (const re of FALLBACK_SECRET_PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (m[0] && out.size < 256) out.add(m[0])
    }
  }
}

export interface PeonTraceExportOptions {
  readonly sessionId: string
  readonly mode: string
  readonly repoSummary: string
  readonly wasmBytes: number
  readonly entries: ReadonlyArray<PeonJournalEntry>
}

function scrubUnknownValue(
  val: unknown,
  core: PeonCoreWasm,
  knownSecrets: ReadonlySet<string>
): unknown {
  if (typeof val === "string") {
    return maskSecretsAndPieces(val, core, knownSecrets)
  }
  if (Array.isArray(val)) {
    return val.map((item) => scrubUnknownValue(item, core, knownSecrets))
  }
  if (val !== null && typeof val === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[maskSecretsAndPieces(k, core, knownSecrets)] = scrubUnknownValue(v, core, knownSecrets)
    }
    return out
  }
  return val
}

export function buildSanitizedPeonTraceJsonl(
  core: PeonCoreWasm,
  opts: PeonTraceExportOptions
): string {
  const knownSecrets = new Set<string>()
  for (const e of opts.entries) {
    collectSecretValues(JSON.stringify(e.data), knownSecrets)
  }

  const lines: string[] = []
  lines.push(
    JSON.stringify({
      type: "peon_trace",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      sessionId: opts.sessionId,
      mode: opts.mode,
      repo: maskSecretsAndPieces(opts.repoSummary, core, knownSecrets),
      wasmBytes: opts.wasmBytes
    })
  )

  for (const e of opts.entries) {
    const toolName = String(e.data["toolName"] ?? "")
    let safeData: Record<string, unknown>
    if (toolName === "web_fetch") {
      // Never leak fetched URLs or raw response bodies into exported traces.
      safeData = {
        toolName: "web_fetch",
        omitted: "web_fetch args and body omitted from /trace for privacy",
        ok: e.data["ok"] ?? true
      }
    } else {
      safeData = scrubUnknownValue(e.data, core, knownSecrets) as Record<string, unknown>
    }
    lines.push(
      JSON.stringify({
        type: "event",
        seq: e.seq,
        ts: e.ts,
        kind: e.kind,
        turnId: e.turnId,
        data: safeData
      })
    )
  }

  lines.push(JSON.stringify({ type: "end", totalEvents: opts.entries.length }))
  return `${lines.join("\n")}\n`
}
