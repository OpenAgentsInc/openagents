// Firm reason: 2 (Server-side GitHub repository PQC scanner, durable text + WAV audio archiver, and SessionEventStore account sync for /sarah).
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import type { SessionEventStoreApi } from "./SessionEventStore.ts"
import { effectFetchBytes, effectUploadConvexBlob } from "./http/effectHttp.ts"

export const MAX_SARAH_AUDIO_WAV_BYTES = 12 * 1024 * 1024

export interface SarahAudioRecordingMeta {
  readonly audioId: string
  readonly role: "user" | "assistant"
  readonly sampleRateHz: number
  readonly durationMs: number
  readonly byteLength: number
  readonly transcriptText: string
  readonly storageId: string | null
  readonly atIso: string
  readonly audioUrl: string
}

export interface SarahGitHubRepoEntry {
  readonly fullName: string
  readonly defaultBranch: string
  readonly private: boolean
  readonly language: string | null
  readonly pushedAt: string | null
  readonly htmlUrl: string
}

export interface SarahRepoFinding {
  readonly severity: "urgent" | "action_needed" | "watch" | "safe"
  readonly surface: string
  readonly file: string
  readonly detail: string
  readonly remediation: string
}

export interface SarahRepoAuditReceipt {
  readonly repoSlug: string
  readonly branch: string
  readonly privateRepo: boolean
  readonly focusNotes: string | null
  readonly scannedAtIso: string
  readonly totalTreeFiles: number
  readonly filesInspected: ReadonlyArray<string>
  readonly detectedLanguages: ReadonlyArray<string>
  readonly pqcReadySignals: ReadonlyArray<string>
  readonly findings: ReadonlyArray<SarahRepoFinding>
  readonly summaryMarkdown: string
}

export interface SarahRepoCodeView {
  readonly repoSlug: string
  readonly branch: string
  readonly query: string | null
  readonly matchedPaths: ReadonlyArray<string>
  readonly activeFilePath: string | null
  readonly activeFileContent: string | null
  readonly activeFileTruncated: boolean
  readonly fetchedAtIso: string
  readonly lastCommitSha?: string | null | undefined
  readonly lastCommitUrl?: string | null | undefined
  readonly lastCommitMessage?: string | null | undefined
  readonly lastCommitPatch?: string | null | undefined
  readonly lastCommitAdditions?: number | null | undefined
  readonly lastCommitDeletions?: number | null | undefined
  readonly lastPrNumber?: number | null | undefined
  readonly lastPrUrl?: string | null | undefined
  readonly lastPrState?: "open" | "merged" | null | undefined
}

export interface SyncedWorkspaceMessage {
  readonly id: string
  readonly role: "user" | "assistant" | "tool"
  readonly text: string
  readonly toolName?: string | undefined
  readonly atIso: string
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96) || "default"
}

export function normalizeGitHubRepoSlug(
  raw: string
): { readonly ok: true; readonly owner: string; readonly repo: string; readonly slug: string } | { readonly ok: false; readonly error: string } {
  let cleaned = raw.trim()
  if (!cleaned) {
    return { ok: false, error: "Enter a GitHub repository (e.g. owner/repo or https://github.com/owner/repo)." }
  }
  cleaned = cleaned
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "")
  const parts = cleaned.split("/").filter(Boolean)
  if (parts.length < 2) {
    return { ok: false, error: "Repository must be formatted as owner/repo." }
  }
  const owner = parts[0]!
  const repo = parts[1]!
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(owner) || !/^[a-zA-Z0-9._-]{1,100}$/.test(repo)) {
    return { ok: false, error: "Invalid GitHub owner/repository characters." }
  }
  return { ok: true, owner, repo, slug: `${owner}/${repo}` }
}

export function isValidRiffWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  )
}

export async function listGitHubReposForToken(options: {
  readonly accessToken: string
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<ReadonlyArray<SarahGitHubRepoEntry>> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  try {
    const res = await fetchFn("https://api.github.com/user/repos?sort=pushed&per_page=30&affiliation=owner,collaborator,organization_member", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${options.accessToken}`,
        "User-Agent": "OpenAgents-Sarah-PQC/1.0"
      },
      signal: controller.signal
    })
    if (!res.ok) return []
    const raw = (await res.json()) as unknown
    if (!Array.isArray(raw)) return []
    const out: Array<SarahGitHubRepoEntry> = []
    for (const item of raw) {
      if (!item || typeof item !== "object") continue
      const r = item as Record<string, unknown>
      const fullName = typeof r["full_name"] === "string" ? r["full_name"] : ""
      if (!fullName) continue
      out.push({
        fullName,
        defaultBranch: typeof r["default_branch"] === "string" ? r["default_branch"] : "main",
        private: Boolean(r["private"]),
        language: typeof r["language"] === "string" ? r["language"] : null,
        pushedAt: typeof r["pushed_at"] === "string" ? r["pushed_at"] : null,
        htmlUrl: typeof r["html_url"] === "string" ? r["html_url"] : `https://github.com/${fullName}`
      })
    }
    return out
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

const PRIORITY_MANIFEST_NAMES = new Set([
  "package.json",
  "go.mod",
  "cargo.toml",
  "pyproject.toml",
  "requirements.txt",
  "dockerfile",
  "caddyfile",
  "nginx.conf"
])

const CRYPTO_PATH_RE =
  /(?:^|\/)(?:auth|jwt|session|cookie|tls|ssl|crypto|cert|sign|key|token|nostr|secp|wallet|custod|schema|migration|envoy|nginx|ingress)[^/]*\.(?:ts|tsx|js|mjs|go|rs|py|sql|prisma|conf|yaml|yml|toml|json)$/i

function scoreCandidateRepoFile(filePath: string, focusNotes: string | null): number {
  const lower = filePath.toLowerCase()
  const base = path.posix.basename(lower)
  if (lower.includes("node_modules/") || lower.includes("vendor/") || lower.includes("dist/") || lower.endsWith(".lock")) {
    return -1
  }
  let score = 0
  if (focusNotes) {
    const focusLower = focusNotes.toLowerCase()
    if (focusLower.includes(base) || focusLower.includes(lower)) {
      score += 100
    }
  }
  if (PRIORITY_MANIFEST_NAMES.has(base)) score += 60
  if (CRYPTO_PATH_RE.test(lower)) score += 45
  if (/\.(sql|prisma)$/.test(lower)) score += 20
  return score
}

export async function scanGitHubRepositoryForPqc(options: {
  readonly repoSlug: string
  readonly branch?: string | null | undefined
  readonly focusNotes?: string | null | undefined
  readonly githubAccessToken?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<
  | {
      readonly ok: true
      readonly receipt: SarahRepoAuditReceipt
      readonly profilePatch: Partial<{
        readonly languagesAndRuntimes: ReadonlyArray<string>
        readonly authAndTokens: ReadonlyArray<string>
        readonly databasesAndSchemas: ReadonlyArray<string>
        readonly cloudAndEdge: ReadonlyArray<string>
        readonly signedArtifacts: ReadonlyArray<string>
        readonly atRestAndCustody: ReadonlyArray<string>
        readonly tlsPosture: "pq_hybrid_verified" | "classical_only"
      }>
    }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  const parsedSlug = normalizeGitHubRepoSlug(options.repoSlug)
  if (!parsedSlug.ok) {
    return { ok: false, status: 400, error: parsedSlug.error }
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "OpenAgents-Sarah-PQC/1.0",
    ...(options.githubAccessToken ? { Authorization: `Bearer ${options.githubAccessToken}` } : {})
  }

  const fetchJsonBounded = async (url: string): Promise<{ status: number; data: Record<string, unknown> | null }> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 9_000)
    try {
      const res = await fetchFn(url, { headers, signal: controller.signal })
      if (!res.ok) return { status: res.status, data: null }
      const json = (await res.json()) as Record<string, unknown>
      return { status: res.status, data: json }
    } catch {
      return { status: 504, data: null }
    } finally {
      clearTimeout(timer)
    }
  }

  const repoMeta = await fetchJsonBounded(
    `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}`
  )
  if (!repoMeta.data) {
    const hint =
      repoMeta.status === 404
        ? `Repository "${parsedSlug.slug}" was not found (or is private — click Connect GitHub first so Sarah can read private repos).`
        : `GitHub API returned HTTP ${repoMeta.status} reading "${parsedSlug.slug}".`
    return { ok: false, status: repoMeta.status === 404 ? 404 : 502, error: hint }
  }

  const resolvedBranch =
    (options.branch && options.branch.trim()) ||
    (typeof repoMeta.data["default_branch"] === "string" ? repoMeta.data["default_branch"] : "main")
  const privateRepo = Boolean(repoMeta.data["private"])
  const primaryLanguage =
    typeof repoMeta.data["language"] === "string" ? repoMeta.data["language"] : null

  const treeRes = await fetchJsonBounded(
    `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/git/trees/${encodeURIComponent(resolvedBranch)}?recursive=1`
  )
  const rawTree = Array.isArray(treeRes.data?.["tree"]) ? (treeRes.data!["tree"] as Array<Record<string, unknown>>) : []
  const blobPaths = rawTree
    .filter((entry) => entry["type"] === "blob" && typeof entry["path"] === "string" && (typeof entry["size"] !== "number" || (entry["size"] as number) <= 96_000))
    .map((entry) => entry["path"] as string)

  const focusNotes = options.focusNotes?.trim() || null
  const rankedPaths = blobPaths
    .map((p) => ({ path: p, score: scoreCandidateRepoFile(p, focusNotes) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((x) => x.path)

  const fileContents = new Map<string, string>()
  await Promise.all(
    rankedPaths.map(async (filePath) => {
      const encodedPath = filePath.split("/").map(encodeURIComponent).join("/")
      const res = await fetchJsonBounded(
        `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(resolvedBranch)}`
      )
      const contentB64 = typeof res.data?.["content"] === "string" ? (res.data["content"] as string) : ""
      if (contentB64) {
        try {
          const decoded = Buffer.from(contentB64.replace(/\s+/g, ""), "base64").toString("utf8").slice(0, 48_000)
          fileContents.set(filePath, decoded)
        } catch {
          // skip unreadable binary
        }
      }
    })
  )

  const languages = new Set<string>()
  if (primaryLanguage) languages.add(primaryLanguage)
  if (blobPaths.some((p) => p.endsWith(".ts") || p.endsWith(".tsx"))) languages.add("TypeScript / Node")
  if (blobPaths.some((p) => p.endsWith(".go"))) languages.add("Go")
  if (blobPaths.some((p) => p.endsWith(".rs"))) languages.add("Rust")
  if (blobPaths.some((p) => p.endsWith(".py"))) languages.add("Python")

  const findings: Array<SarahRepoFinding> = []
  const pqcReadySignals: Array<string> = []
  const authSignals: Array<string> = []
  const dbSignals: Array<string> = []
  const edgeSignals: Array<string> = []
  const artifactSignals: Array<string> = []
  const restSignals: Array<string> = []

  for (const [file, text] of fileContents.entries()) {
    if (/X25519MLKEM768|crypto\/mlkem|ml-kem|ml_kem|@noble\/post-quantum|liboqs|aws-lc/i.test(text)) {
      pqcReadySignals.push(`${file}: Hybrid/NIST PQC primitive reference detected`)
    }
    if (/jsonwebtoken|\bjose\b|RS256|ES256|PS256|signJwt|jwt\.sign/i.test(text)) {
      authSignals.push("RS256/ES256 JWT")
      const inCookie = /cookie|set-cookie/i.test(text)
      if (inCookie) authSignals.push("RS256/ES256 JWT in cookies")
      findings.push({
        severity: "action_needed",
        surface: "Auth & JWT Tokens",
        file,
        detail: `Classical JWT/JWS signing (${inCookie ? "with cookie transport" : "header/token"}) detected.`,
        remediation:
          "Keep browser cookies opaque/HMAC-SHA256 (<128 B) so 4,096 B cookie caps cannot break on 3,309 B ML-DSA-65 signatures; move federated assertions to hybrid P-256/Ed25519 + ML-DSA-65."
      })
    }
    if (/VARCHAR\s*\(\s*(?:32|64|128|255|512)\s*\)|\[32\]byte|\[64\]byte|\[u8;\s*(?:32|64)\]/i.test(text)) {
      dbSignals.push("Postgres VARCHAR key columns")
      findings.push({
        severity: "action_needed",
        surface: "Schemas & Fixed-Width Keys",
        file,
        detail: "Fixed-width key/signature buffer or narrow VARCHAR column detected.",
        remediation:
          "Widen public-key/signature columns (>=8 KB for ML-DSA-65, >=64 KB for SLH-DSA), index SHA-256 key fingerprints, and adopt versioned algorithm-tagged envelopes."
      })
    }
    if (/ssl_protocols|ssl_ciphers|tls\.Config|MinVersion|createSecureServer|rustls/i.test(text)) {
      edgeSignals.push("Custom TLS terminator")
      const hasPqCurve = /X25519MLKEM768|CurveP256.*X25519MLKEM768|mlkem/i.test(text)
      if (!hasPqCurve) {
        findings.push({
          severity: "urgent",
          surface: "Data-in-Transit TLS",
          file,
          detail: "TLS configuration detected without explicit X25519MLKEM768 hybrid key-share enforcement.",
          remediation:
            "Upgrade runtime/terminator (Go 1.24+ crypto/tls, OpenSSL 3.5+, AWS-LC, or BoringSSL) to negotiate hybrid X25519MLKEM768 and gate deploys with tls-check --strict."
        })
      }
    }
    if (/secp256k1|schnorr|bip340|nostr-tools|bitcoinjs/i.test(text)) {
      restSignals.push("Bitcoin / secp256k1")
      findings.push({
        severity: "watch",
        surface: "Protocol-Pinned secp256k1",
        file,
        detail: "secp256k1 / Schnorr key operations detected.",
        remediation:
          "Avoid Taproot/P2PK pubkey exposure on unspent UTXOs, wrap off-chain API/relay transport in hybrid X25519MLKEM768, and tag L1 protocol boundaries in your CycloneDX 1.6 CBOM."
      })
    }
    if (/aes-256-gcm|chacha20-poly1305|argon2|scrypt/i.test(text)) {
      restSignals.push("AES-256-GCM")
      pqcReadySignals.push(`${file}: Quantum-resilient symmetric/KDF primitives (AES-256/ChaCha20/Argon2)`)
    }
  }

  if (blobPaths.some((p) => /dockerfile|\.github\/workflows|electron-builder/i.test(p))) {
    artifactSignals.push("Container images")
  }

  if (findings.length === 0) {
    findings.push({
      severity: "watch",
      surface: "Cryptographic Bill of Materials (CBOM)",
      file: rankedPaths[0] ?? "(repository root)",
      detail: `Inspected ${fileContents.size} priority manifest/config file(s) across ${blobPaths.length} tracked files; transitive TLS & signing dependencies still require a full CycloneDX 1.6 CBOM sweep.`,
      remediation:
        "Generate a full CycloneDX 1.6 CBOM across lockfiles and ingress configs, verify live X25519MLKEM768 TLS on staging/prod endpoints, and add CI regression checks."
    })
  }

  const summaryLines: Array<string> = [
    `### Sarah PQC Repository Audit · \`${parsedSlug.slug}\` (\`${resolvedBranch}\`)`,
    `- **Scope:** ${blobPaths.length} tracked files in tree · ${fileContents.size} manifest/crypto file(s) inspected (${Array.from(languages).join(", ") || "polyglot"})`,
    ...(focusNotes ? [`- **Focus Notes:** ${focusNotes}`] : []),
    ...(pqcReadySignals.length > 0
      ? [`- **Already Quantum-Safe / PQ-Ready Signals:** ${pqcReadySignals.join(" · ")}`]
      : []),
    "",
    "#### Actionable Findings",
    ...findings.map(
      (f, i) =>
        `${i + 1}. **[${f.severity.toUpperCase()}] ${f.surface}** (\`${f.file}\`) — ${f.detail} *Fix:* ${f.remediation}`
    )
  ]

  const receipt: SarahRepoAuditReceipt = {
    repoSlug: parsedSlug.slug,
    branch: resolvedBranch,
    privateRepo,
    focusNotes,
    scannedAtIso: new Date().toISOString(),
    totalTreeFiles: blobPaths.length,
    filesInspected: Array.from(fileContents.keys()),
    detectedLanguages: Array.from(languages),
    pqcReadySignals,
    findings,
    summaryMarkdown: summaryLines.join("\n")
  }

  return {
    ok: true,
    receipt,
    profilePatch: {
      ...(languages.size > 0 ? { languagesAndRuntimes: Array.from(languages) } : {}),
      ...(authSignals.length > 0 ? { authAndTokens: authSignals } : {}),
      ...(dbSignals.length > 0 ? { databasesAndSchemas: dbSignals } : {}),
      ...(edgeSignals.length > 0 ? { cloudAndEdge: edgeSignals } : {}),
      ...(artifactSignals.length > 0 ? { signedArtifacts: artifactSignals } : {}),
      ...(restSignals.length > 0 ? { atRestAndCustody: restSignals } : {}),
      ...(pqcReadySignals.some((s) => s.includes("Hybrid/NIST PQC"))
        ? { tlsPosture: "pq_hybrid_verified" as const }
        : edgeSignals.length > 0
          ? { tlsPosture: "classical_only" as const }
          : {})
    }
  }
}

export function buildSarahProspectAccountId(prospectRef: string): string {
  return `acct_sarah_${prospectRef.replace(/[^a-zA-Z0-9]/g, "").slice(0, 48)}`
}

interface CachedRepoTree {
  readonly branch: string
  readonly paths: ReadonlyArray<string>
  readonly cachedAtMs: number
}

const REPO_TREE_CACHE = new Map<string, CachedRepoTree>()
const REPO_TREE_TTL_MS = 5 * 60_000

const CODE_EXT_RE = /\.(?:ts|tsx|js|mjs|cjs|css|md|json|py|go|rs|swift|coax|sh|sql|yaml|yml|toml)$/i

function scoreCodeSearchPath(filePath: string, query: string | null): number {
  const lower = filePath.toLowerCase()
  if (
    lower.includes("node_modules/") ||
    lower.includes("/dist/") ||
    lower.startsWith("dist/") ||
    lower.includes("/.git/") ||
    lower.endsWith(".lock") ||
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".woff2")
  ) {
    return -1
  }
  const base = path.posix.basename(lower)
  let score = 0
  if (query && query.trim().length > 0) {
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 2)
    if (tokens.length === 0) return -1
    let matchedTokens = 0
    for (const tok of tokens) {
      if (base === tok || base.startsWith(`${tok}.`)) {
        score += 120
        matchedTokens += 1
      } else if (base.includes(tok)) {
        score += 75
        matchedTokens += 1
      } else if (lower.includes(tok)) {
        score += 40
        matchedTokens += 1
      }
    }
    if (matchedTokens === 0) return -1
    if (matchedTokens === tokens.length) score += 35
  } else {
    if (base === "readme.md" || base === "package.json") score += 40
    else if (CODE_EXT_RE.test(lower)) score += 10
    else return -1
  }

  if (lower.startsWith("apps/web/src/client/pages/")) score += 24
  else if (lower.startsWith("packages/voice/src/")) score += 24
  else if (lower.startsWith("apps/web/src/server/")) score += 18
  else if (lower.startsWith("packages/ui/src/")) score += 16
  const lowerQuery = (query ?? "").toLowerCase()
  if (lower.includes("sarahep289page.ts")) score += 45
  else if (lower.includes("sarahep289clientcontroller.ts") || lower.includes("sarahgeneral.ts")) score += 35
  else if (lower.includes("sarahep289routes.ts") || lower.includes("sarahep289service.ts") || lower.includes("sarahrepogithubwrite.ts")) score += 25
  if (!lowerQuery.includes("quantum") && (base === "sarahpage.ts" || base === "sarahquantum.ts" || base === "sarahclientcontroller.ts")) {
    score -= 35
  }
  if (lower.includes(".test.") || lower.includes(".stories.")) score -= 18
  if (lower.startsWith("docs/transcripts/")) score -= 12
  if (CODE_EXT_RE.test(lower)) score += 8
  return score
}

export async function inspectGitHubRepoCode(options: {
  readonly repoSlug?: string | null | undefined
  readonly query?: string | null | undefined
  readonly filePath?: string | null | undefined
  readonly branch?: string | null | undefined
  readonly githubAccessToken?: string | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<
  | { readonly ok: true; readonly view: SarahRepoCodeView }
  | { readonly ok: false; readonly error: string }
> {
  const rawSlug = options.repoSlug?.trim() || "OpenAgentsInc/openagents"
  const parsedSlug = normalizeGitHubRepoSlug(rawSlug)
  if (!parsedSlug.ok) {
    return { ok: false, error: parsedSlug.error }
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "OpenAgents-Sarah-Code/1.0",
    ...(options.githubAccessToken ? { Authorization: `Bearer ${options.githubAccessToken}` } : {})
  }

  const fetchJson = async (url: string): Promise<Record<string, unknown> | null> => {
    try {
      const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(6_000) })
      if (!res.ok) return null
      const json = (await res.json()) as unknown
      return json && typeof json === "object" && !Array.isArray(json)
        ? (json as Record<string, unknown>)
        : null
    } catch (err) {
      recordNonFatalError("web/sarah-repo-code", err, "github-json-fetch")
      return null
    }
  }

  const cacheKey = `${parsedSlug.slug.toLowerCase()}@${(options.branch?.trim() || "default").toLowerCase()}`
  const cached = REPO_TREE_CACHE.get(cacheKey)
  let resolvedBranch = options.branch?.trim() || cached?.branch || "main"
  let blobPaths: ReadonlyArray<string> = cached?.paths ?? []

  if (!cached || Date.now() - cached.cachedAtMs > REPO_TREE_TTL_MS) {
    if (!options.branch?.trim()) {
      const meta = await fetchJson(
        `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}`
      )
      if (meta && typeof meta["default_branch"] === "string" && meta["default_branch"].trim()) {
        resolvedBranch = meta["default_branch"].trim()
      }
    }
    const treeJson = await fetchJson(
      `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/git/trees/${encodeURIComponent(resolvedBranch)}?recursive=1`
    )
    const rawTree = Array.isArray(treeJson?.["tree"])
      ? (treeJson!["tree"] as Array<Record<string, unknown>>)
      : []
    blobPaths = rawTree
      .filter((e) => e["type"] === "blob" && typeof e["path"] === "string")
      .map((e) => e["path"] as string)
    if (blobPaths.length > 0) {
      REPO_TREE_CACHE.set(cacheKey, {
        branch: resolvedBranch,
        paths: blobPaths,
        cachedAtMs: Date.now()
      })
    }
  }

  const cleanQuery = options.query?.trim() || null
  const requestedPath = options.filePath?.trim().replace(/^\/+/, "") || null
  const requestedDir = requestedPath ? path.posix.dirname(requestedPath) : null
  let matchedPaths =
    !cleanQuery && requestedDir && requestedDir !== "."
      ? blobPaths
          .filter(
            (p) =>
              path.posix.dirname(p) === requestedDir &&
              CODE_EXT_RE.test(p) &&
              !p.includes(".test.") &&
              !p.includes(".stories.")
          )
          .sort((a, b) => a.localeCompare(b))
          .slice(0, 10)
      : blobPaths
          .map((p) => ({ p, score: scoreCodeSearchPath(p, cleanQuery) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || a.p.localeCompare(b.p))
          .slice(0, 10)
          .map((x) => x.p)

  if (requestedPath && !matchedPaths.includes(requestedPath)) {
    matchedPaths = [requestedPath, ...matchedPaths].slice(0, 10)
  }

  // If the recursive tree API was truncated/empty and we opened a specific file, list its directory via Contents API.
  if (matchedPaths.length <= 1 && requestedDir && requestedDir !== ".") {
    try {
      const encodedDir = requestedDir.split("/").map(encodeURIComponent).join("/")
      const dirRes = await fetchFn(
        `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/contents/${encodedDir}?ref=${encodeURIComponent(resolvedBranch)}`,
        { headers, signal: AbortSignal.timeout(5_000) }
      )
      if (dirRes.ok) {
        const entries = (await dirRes.json()) as unknown
        if (Array.isArray(entries)) {
          const siblings = entries
            .filter(
              (e): e is Record<string, unknown> =>
                Boolean(e) &&
                typeof e === "object" &&
                (e as Record<string, unknown>)["type"] === "file" &&
                typeof (e as Record<string, unknown>)["path"] === "string"
            )
            .map((e) => e["path"] as string)
            .filter((p) => CODE_EXT_RE.test(p) && !p.includes(".test.") && !p.includes(".stories."))
            .sort((a, b) => a.localeCompare(b))
          if (siblings.length > 0) {
            const ordered = requestedPath && siblings.includes(requestedPath)
              ? [requestedPath, ...siblings.filter((p) => p !== requestedPath)]
              : siblings
            matchedPaths = ordered.slice(0, 10)
          }
        }
      }
    } catch (err) {
      recordNonFatalError("web/sarah-repo-code", err, "github-dir-siblings")
    }
  }

  // Fallback well-known Sarah entrypoints if GitHub unauthenticated tree API is rate-limited
  if (
    matchedPaths.length === 0 &&
    parsedSlug.slug.toLowerCase() === "openagentsinc/openagents"
  ) {
    matchedPaths = [
      "apps/web/src/client/pages/SarahEp289Page.ts",
      "apps/web/src/client/pages/sarahEp289ClientController.ts",
      "packages/voice/src/sarahGeneral.ts",
      "apps/web/src/server/SarahEp289Service.ts",
      "apps/web/src/server/routes/sarahEp289Routes.ts"
    ]
  }

  const activeFilePath = requestedPath ?? matchedPaths[0] ?? null
  let activeFileContent: string | null = null
  let activeFileTruncated = false

  if (activeFilePath) {
    const encodedPath = activeFilePath.split("/").map(encodeURIComponent).join("/")
    if (options.githubAccessToken) {
      const contentJson = await fetchJson(
        `https://api.github.com/repos/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(resolvedBranch)}`
      )
      const b64 = typeof contentJson?.["content"] === "string" ? contentJson["content"] : ""
      if (b64) {
        try {
          activeFileContent = Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8")
        } catch (err) {
          recordNonFatalError("web/sarah-repo-code", err, "decode-base64-file")
          activeFileContent = null
        }
      }
    } else {
      try {
        const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(parsedSlug.owner)}/${encodeURIComponent(parsedSlug.repo)}/${encodeURIComponent(resolvedBranch)}/${encodedPath}`
        const res = await fetchFn(rawUrl, {
          headers: { "User-Agent": "OpenAgents-Sarah-Code/1.0" },
          signal: AbortSignal.timeout(6_000)
        })
        if (res.ok) {
          activeFileContent = await res.text()
        }
      } catch (err) {
        recordNonFatalError("web/sarah-repo-code", err, "fetch-raw-file")
        activeFileContent = null
      }
    }

    if (activeFileContent !== null) {
      const lines = activeFileContent.split(/\r?\n/)
      if (lines.length > 140) {
        activeFileContent = lines.slice(0, 140).join("\n")
        activeFileTruncated = true
      } else if (activeFileContent.length > 9_000) {
        activeFileContent = activeFileContent.slice(0, 9_000)
        activeFileTruncated = true
      }
    }
  }

  return {
    ok: true,
    view: {
      repoSlug: parsedSlug.slug,
      branch: resolvedBranch,
      query: cleanQuery,
      matchedPaths,
      activeFilePath,
      activeFileContent,
      activeFileTruncated,
      fetchedAtIso: new Date().toISOString()
    }
  }
}

export class SarahArchiveAndSyncHelper {
  private readonly archiveRoot: string
  private readonly eventStore: SessionEventStoreApi | null
  private readonly convexAdmin: ConvexAdminClientApi | null

  constructor(opts?: {
    readonly archiveRoot?: string | undefined
    readonly eventStore?: SessionEventStoreApi | null | undefined
    readonly convexAdmin?: ConvexAdminClientApi | null | undefined
  }) {
    this.archiveRoot =
      opts?.archiveRoot ?? path.join(os.tmpdir(), "openagents-sarah-recordings")
    this.eventStore = opts?.eventStore ?? null
    this.convexAdmin = opts?.convexAdmin ?? null
  }

  private prospectTenant(prospectRef: string): string {
    return buildSarahProspectAccountId(prospectRef)
  }

  persistProspectTextTurn(options: {
    readonly prospectRef: string
    readonly userText: string
    readonly assistantText: string
    readonly linkedAccountId?: string | null | undefined
    readonly linkedConversationId?: string | null | undefined
  }): Effect.Effect<void> {
    const store = this.eventStore
    const tenant = this.prospectTenant(options.prospectRef)
    const archiveDir = path.join(this.archiveRoot, sanitizeSegment(options.prospectRef))
    return Effect.gen(function*() {
      const turnId = makeTurnId()
      const atIso = new Date().toISOString()

      // 1. Local JSONL append outside git tree
      yield* Effect.tryPromise({
        try: async () => {
          await fs.mkdir(archiveDir, { recursive: true, mode: 0o700 })
          const line =
            JSON.stringify({
              turnId,
              atIso,
              userText: options.userText,
              assistantText: options.assistantText
            }) + "\n"
          await fs.appendFile(path.join(archiveDir, "transcript.jsonl"), line, { mode: 0o600 })
        },
        catch: () => undefined
      }).pipe(Effect.orElseSucceed(() => undefined))

      // 2. Durable Convex / SessionEventStore persistence
      if (store) {
        yield* store
          .ensureConversation(tenant, options.prospectRef, {
            title: "Sarah Quantum Risk Session",
            sourceDevice: "sarah-web"
          })
          .pipe(Effect.orElseSucceed(() => null))
        if (options.userText) {
          yield* store
            .appendEvent(tenant, {
              conversation: options.prospectRef,
              turn: turnId,
              event: { kind: "user_message", text: options.userText },
              sourceDevice: "sarah-web"
            })
            .pipe(Effect.orElseSucceed(() => null))
        }
        if (options.assistantText) {
          yield* store
            .appendEvent(tenant, {
              conversation: options.prospectRef,
              turn: turnId,
              event: { kind: "text_delta", text: options.assistantText },
              sourceDevice: "sarah-web"
            })
            .pipe(Effect.orElseSucceed(() => null))
          yield* store
            .appendEvent(tenant, {
              conversation: options.prospectRef,
              turn: turnId,
              event: { kind: "completed", text: "", stopReason: "finished" },
              sourceDevice: "sarah-web"
            })
            .pipe(Effect.orElseSucceed(() => null))
        }

        // Mirror into the user's real OpenAgents Web UI conversation if already linked
        if (options.linkedAccountId && options.linkedConversationId) {
          if (options.userText) {
            yield* store
              .appendEvent(options.linkedAccountId, {
                conversation: options.linkedConversationId,
                turn: turnId,
                event: { kind: "user_message", text: options.userText },
                sourceDevice: "sarah-web"
              })
              .pipe(Effect.orElseSucceed(() => null))
          }
          if (options.assistantText) {
            yield* store
              .appendEvent(options.linkedAccountId, {
                conversation: options.linkedConversationId,
                turn: turnId,
                event: { kind: "text_delta", text: options.assistantText },
                sourceDevice: "sarah-web"
              })
              .pipe(Effect.orElseSucceed(() => null))
            yield* store
              .appendEvent(options.linkedAccountId, {
                conversation: options.linkedConversationId,
                turn: turnId,
                event: { kind: "completed", text: "", stopReason: "finished" },
                sourceDevice: "sarah-web"
              })
              .pipe(Effect.orElseSucceed(() => null))
          }
        }
      }
    })
  }

  persistAudioWavTurn(options: {
    readonly prospectRef: string
    readonly sessionToken: string
    readonly role: "user" | "assistant"
    readonly wavBytes: Uint8Array
    readonly sampleRateHz: number
    readonly durationMs: number
    readonly transcriptText: string
    readonly audioUrlPrefix?: string | undefined
  }): Effect.Effect<SarahAudioRecordingMeta> {
    const store = this.eventStore
    const convex = this.convexAdmin
    const tenant = this.prospectTenant(options.prospectRef)
    const archiveDir = path.join(this.archiveRoot, sanitizeSegment(options.prospectRef))
    return Effect.gen(function*() {
      const audioId = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`
      const atIso = new Date().toISOString()

      // 1. Save raw .wav file to outside-git-tree disk archive
      yield* Effect.tryPromise({
        try: async () => {
          await fs.mkdir(archiveDir, { recursive: true, mode: 0o700 })
          await fs.writeFile(path.join(archiveDir, `${audioId}.wav`), options.wavBytes, {
            mode: 0o600
          })
        },
        catch: () => undefined
      }).pipe(Effect.orElseSucceed(() => undefined))

      // 2. Upload .wav blob to durable Convex File Storage when configured in production
      let storageId: string | null = null
      if (convex) {
        storageId = yield* convex
          .mutation<string>("events:generateUploadUrl", {}, { actingAsAccountId: tenant })
          .pipe(
            Effect.flatMap((uploadUrl) =>
              effectUploadConvexBlob(uploadUrl, options.wavBytes, "audio/wav").pipe(
                Effect.map((res) => (res.ok ? res.storageId : null))
              )
            ),
            Effect.catch(() => Effect.succeed(null))
          )
      }

      const urlPrefix = (options.audioUrlPrefix ?? "/api/public/sarah/audio").replace(/\/+$/, "")
      const meta: SarahAudioRecordingMeta = {
        audioId,
        role: options.role,
        sampleRateHz: options.sampleRateHz,
        durationMs: options.durationMs,
        byteLength: options.wavBytes.byteLength,
        transcriptText: options.transcriptText,
        storageId,
        atIso,
        audioUrl: `${urlPrefix}/${encodeURIComponent(options.sessionToken)}/${encodeURIComponent(audioId)}`
      }

      // 3. Record durable audio metadata event in SessionEventStore
      if (store) {
        yield* store
          .ensureConversation(tenant, options.prospectRef, {
            title: "Sarah Quantum Risk Session",
            sourceDevice: "sarah-web"
          })
          .pipe(Effect.orElseSucceed(() => null))
        yield* store
          .appendEvent(tenant, {
            conversation: options.prospectRef,
            turn: makeTurnId(),
            event: {
              kind: "tool_call",
              toolId: audioId,
              toolName: "sarah_audio_recording",
              toolArgs: JSON.stringify(meta),
              text: `[${options.role} audio · ${options.durationMs}ms · ${options.sampleRateHz}Hz WAV]`
            },
            sourceDevice: "sarah-web"
          })
          .pipe(Effect.orElseSucceed(() => null))
      }

      return meta
    })
  }

  readAudioWavBytes(options: {
    readonly prospectRef: string
    readonly audioId: string
    readonly knownStorageId?: string | null | undefined
  }): Effect.Effect<Uint8Array | null> {
    const store = this.eventStore
    const convex = this.convexAdmin
    const cleanAudioId = sanitizeSegment(options.audioId)
    const diskPath = path.join(
      this.archiveRoot,
      sanitizeSegment(options.prospectRef),
      `${cleanAudioId}.wav`
    )
    const tenant = this.prospectTenant(options.prospectRef)

    return Effect.gen(function*() {
      const fromDisk = yield* Effect.tryPromise({
        try: () => fs.readFile(diskPath),
        catch: () => null
      }).pipe(Effect.orElseSucceed(() => null))
      if (fromDisk) return new Uint8Array(fromDisk)

      let storageId = options.knownStorageId ?? null
      if (!storageId && store) {
        const events = yield* store
          .listEvents(tenant, options.prospectRef, 0, 200)
          .pipe(Effect.orElseSucceed(() => []))
        for (const ev of events) {
          if (ev.toolName === "sarah_audio_recording" && ev.toolId === options.audioId) {
            try {
              const parsed = JSON.parse(ev.toolArgs) as { storageId?: string | null }
              if (parsed.storageId) storageId = parsed.storageId
            } catch {
              // ignore
            }
          }
        }
      }

      if (storageId && convex) {
        const blobUrl = yield* convex
          .query<string | null>(
            "events:getBlobUrl",
            { storageId },
            { actingAsAccountId: tenant }
          )
          .pipe(Effect.orElseSucceed(() => null))
        if (blobUrl) {
          const fetched = yield* effectFetchBytes(blobUrl).pipe(
            Effect.map((r) => (r.ok ? r.bytes : null)),
            Effect.orElseSucceed(() => null)
          )
          if (fetched) return fetched
        }
      }

      return null
    })
  }

  readProspectArchive(prospectRef: string): Effect.Effect<{
    readonly transcripts: ReadonlyArray<{
      readonly role: "user" | "assistant"
      readonly text: string
      readonly atIso: string
    }>
    readonly audioRecordings: ReadonlyArray<SarahAudioRecordingMeta>
  }> {
    const store = this.eventStore
    const tenant = this.prospectTenant(prospectRef)
    if (!store) {
      return Effect.succeed({ transcripts: [], audioRecordings: [] })
    }
    return store.listEvents(tenant, prospectRef, 0, 200).pipe(
      Effect.map((events) => {
        const transcripts: Array<{
          readonly role: "user" | "assistant"
          readonly text: string
          readonly atIso: string
        }> = []
        const audioRecordings: Array<SarahAudioRecordingMeta> = []
        for (const ev of events) {
          const atIso = new Date(ev.createdAtMs || Date.now()).toISOString()
          if (ev.kind === "user_message" && ev.text.trim()) {
            transcripts.push({ role: "user", text: ev.text, atIso })
          } else if (ev.kind === "text_delta" && ev.text.trim()) {
            transcripts.push({ role: "assistant", text: ev.text, atIso })
          } else if (ev.kind === "tool_call" && ev.toolName === "sarah_audio_recording") {
            try {
              const parsed = JSON.parse(ev.toolArgs) as SarahAudioRecordingMeta
              if (parsed && typeof parsed.audioId === "string") {
                audioRecordings.push(parsed)
              }
            } catch {
              // ignore malformed
            }
          }
        }
        return { transcripts, audioRecordings }
      }),
      Effect.orElseSucceed(() => ({ transcripts: [], audioRecordings: [] }))
    )
  }

  syncRepoAuditToAccountConversation(options: {
    readonly accountId: string
    readonly existingConversationId: string | null
    readonly receipt: SarahRepoAuditReceipt
    readonly priorTranscripts: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>
    readonly scorecardTier: string
    readonly briefMarkdown: string
  }): Effect.Effect<{
    readonly conversationId: string
    readonly messages: ReadonlyArray<SyncedWorkspaceMessage>
  }> {
    const store = this.eventStore
    return Effect.gen(function*() {
      const conversationId = options.existingConversationId ?? crypto.randomUUID()
      const title = `Sarah PQC Audit · ${options.receipt.repoSlug}`
      const turnId = makeTurnId()
      const promptText = `Attach repository \`${options.receipt.repoSlug}\` (branch \`${options.receipt.branch}\`)${options.receipt.focusNotes ? ` — focus: ${options.receipt.focusNotes}` : ""} and run a Post-Quantum Cryptography (NIST FIPS 203/204/205) exposure audit.`
      const replyText = `${options.receipt.summaryMarkdown}\n\n---\n*Overall Exposure Tier: \`${options.scorecardTier.toUpperCase()}\`. Ask follow-up questions about any file in \`${options.receipt.repoSlug}\` right here or open this synced thread in the full OpenAgents Web UI at \`/chat/${conversationId}\`.*`

      if (!store) {
        const nowIso = new Date().toISOString()
        return {
          conversationId,
          messages: [
            { id: `${turnId}-u`, role: "user", text: promptText, atIso: nowIso },
            {
              id: `${turnId}-t`,
              role: "tool",
              toolName: "sarah_repo_pqc_scan",
              text: `Scanned ${options.receipt.filesInspected.length} priority files in ${options.receipt.repoSlug}`,
              atIso: nowIso
            },
            { id: `${turnId}-a`, role: "assistant", text: replyText, atIso: nowIso }
          ]
        }
      }

      yield* store
        .ensureConversation(options.accountId, conversationId, {
          title,
          workspace: options.receipt.repoSlug,
          branchName: options.receipt.branch,
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      // If brand-new conversation and prior /sarah turns exist, seed them first
      if (!options.existingConversationId && options.priorTranscripts.length > 0) {
        const seedTurnId = makeTurnId()
        const recap = options.priorTranscripts
          .slice(-6)
          .map((t) => `**${t.role === "user" ? "You" : "Sarah"}:** ${t.text}`)
          .join("\n\n")
        yield* store
          .appendEvent(options.accountId, {
            conversation: conversationId,
            turn: seedTurnId,
            event: {
              kind: "text_delta",
              text: `### Prior Sarah Assessment Context\n\n${recap}`
            },
            workspace: options.receipt.repoSlug,
            sourceDevice: "sarah-web"
          })
          .pipe(Effect.orElseSucceed(() => null))
        yield* store
          .appendEvent(options.accountId, {
            conversation: conversationId,
            turn: seedTurnId,
            event: { kind: "completed", text: "", stopReason: "finished" },
            workspace: options.receipt.repoSlug,
            sourceDevice: "sarah-web"
          })
          .pipe(Effect.orElseSucceed(() => null))
      }

      yield* store
        .appendEvent(options.accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "user_message", text: promptText },
          workspace: options.receipt.repoSlug,
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      yield* store
        .appendEvent(options.accountId, {
          conversation: conversationId,
          turn: turnId,
          event: {
            kind: "tool_call",
            toolId: `scan_${Date.now()}`,
            toolName: "sarah_repo_pqc_scan",
            toolArgs: JSON.stringify({
              repoSlug: options.receipt.repoSlug,
              branch: options.receipt.branch,
              filesInspected: options.receipt.filesInspected,
              findingCount: options.receipt.findings.length
            }),
            text: `Scanned ${options.receipt.filesInspected.length} manifest & crypto files across ${options.receipt.totalTreeFiles} tracked files in ${options.receipt.repoSlug}`
          },
          workspace: options.receipt.repoSlug,
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      yield* store
        .appendEvent(options.accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: replyText },
          workspace: options.receipt.repoSlug,
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      yield* store
        .appendEvent(options.accountId, {
          conversation: conversationId,
          turn: turnId,
          event: { kind: "completed", text: "", stopReason: "finished" },
          workspace: options.receipt.repoSlug,
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      const messages = yield* readSyncedConversationMessages(store, options.accountId, conversationId)
      return { conversationId, messages }
    })
  }

  appendAccountWorkspaceChatTurn(options: {
    readonly accountId: string
    readonly conversationId: string
    readonly workspace: string | null
    readonly userMessage: string
    readonly assistantReply: string
  }): Effect.Effect<ReadonlyArray<SyncedWorkspaceMessage>> {
    const store = this.eventStore
    return Effect.gen(function*() {
      const turnId = makeTurnId()
      const nowIso = new Date().toISOString()
      if (!store) {
        return [
          { id: `${turnId}-u`, role: "user", text: options.userMessage, atIso: nowIso },
          { id: `${turnId}-a`, role: "assistant", text: options.assistantReply, atIso: nowIso }
        ]
      }
      yield* store
        .ensureConversation(options.accountId, options.conversationId, {
          title: options.workspace ? `Sarah PQC Audit · ${options.workspace}` : "Sarah PQC Audit",
          ...(options.workspace ? { workspace: options.workspace } : {}),
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))
      yield* store
        .appendEvent(options.accountId, {
          conversation: options.conversationId,
          turn: turnId,
          event: { kind: "user_message", text: options.userMessage },
          ...(options.workspace ? { workspace: options.workspace } : {}),
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))
      yield* store
        .appendEvent(options.accountId, {
          conversation: options.conversationId,
          turn: turnId,
          event: { kind: "text_delta", text: options.assistantReply },
          ...(options.workspace ? { workspace: options.workspace } : {}),
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))
      yield* store
        .appendEvent(options.accountId, {
          conversation: options.conversationId,
          turn: turnId,
          event: { kind: "completed", text: "", stopReason: "finished" },
          ...(options.workspace ? { workspace: options.workspace } : {}),
          sourceDevice: "sarah-web"
        })
        .pipe(Effect.orElseSucceed(() => null))

      return yield* readSyncedConversationMessages(store, options.accountId, options.conversationId)
    })
  }

  readAccountConversationMessages(
    accountId: string,
    conversationId: string
  ): Effect.Effect<ReadonlyArray<SyncedWorkspaceMessage>> {
    if (!this.eventStore) return Effect.succeed([])
    return readSyncedConversationMessages(this.eventStore, accountId, conversationId)
  }
}

function readSyncedConversationMessages(
  store: SessionEventStoreApi,
  accountId: string,
  conversationId: string
): Effect.Effect<ReadonlyArray<SyncedWorkspaceMessage>> {
  return store
    .listEvents(accountId, conversationId, 0, 200)
    .pipe(
      Effect.map((events) => {
        const out: Array<SyncedWorkspaceMessage> = []
        for (const ev of events) {
          const atIso = new Date(ev.createdAtMs || Date.now()).toISOString()
          if (ev.kind === "user_message" && ev.text.trim().length > 0) {
            out.push({ id: `ev-${ev.eventId}`, role: "user", text: ev.text, atIso })
          } else if (ev.kind === "tool_call" && ev.toolName) {
            out.push({
              id: `ev-${ev.eventId}`,
              role: "tool",
              toolName: ev.toolName,
              text: ev.text || ev.toolName,
              atIso
            })
          } else if (ev.kind === "text_delta" && ev.text.trim().length > 0) {
            out.push({ id: `ev-${ev.eventId}`, role: "assistant", text: ev.text, atIso })
          }
        }
        return out
      }),
      Effect.orElseSucceed(() => [])
    )
}

export class SarahArchiveAndSyncService extends Context.Service<
  SarahArchiveAndSyncService,
  SarahArchiveAndSyncHelper
>()("@openagentsinc/web/SarahArchiveAndSyncService") {}

export const makeSarahArchiveAndSyncLayer = (opts?: {
  readonly archiveRoot?: string | undefined
  readonly eventStore?: SessionEventStoreApi | null | undefined
  readonly convexAdmin?: ConvexAdminClientApi | null | undefined
}): Layer.Layer<SarahArchiveAndSyncService> =>
  Layer.effect(
    SarahArchiveAndSyncService,
    Effect.sync(() => new SarahArchiveAndSyncHelper(opts))
  )
