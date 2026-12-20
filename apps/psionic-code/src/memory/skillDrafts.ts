/**
 * Recurring Multi-Session Workflow Pattern Detection -> Candidate Skill Drafts
 * (`<homeDir>/.psionic/plugin-studio/drafts/<slug>/SKILL.md`, `#14949` / `ARC-06`).
 *
 * Hard safety invariant: candidate drafts are written strictly into the inert
 * `/plugin-studio` scratch drafts directory with `enabled: false` and
 * `requiresUserReview: true` — NEVER auto-enabled without explicit user review.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { VerifiedMemoryFact } from "@openagentsinc/agent/verifiedMemory.ts"
import {
  makeMetadataRecordKey,
  scanForSecretPatterns,
  type MemoryFactMetadataRecord
} from "./extraction.ts"

const WORKFLOW_STOPWORDS = new Set([
  "always", "never", "dont", "please", "make", "sure", "when", "with", "from", "into",
  "this", "that", "these", "those", "repo", "project", "user", "prefer", "prefers",
  "before", "after", "using", "should", "must", "only", "every", "each", "have", "been",
  "avoid", "remember", "rule", "fact", "topic", "files", "file", "code", "run", "running"
])

const WORKFLOW_CUE_RE =
  /\b(?:always|never|before|after|run|verify|check|test|tests|vitest|pytest|cargo|pnpm|build|lint|migration|schema|deploy|commit|workflow|avoid|fix|step)\b/i

export interface SynthesizedSkillDraft {
  readonly slug: string
  readonly skillPath: string
  readonly provenancePath: string
  readonly title: string
  readonly description: string
  readonly sourceSessionIds: ReadonlyArray<string>
  readonly sourceFactKeys: ReadonlyArray<string>
  readonly enabled: false
  readonly requiresUserReview: true
}

export interface DetectRecurringWorkflowDraftsInput {
  readonly facts: ReadonlyArray<VerifiedMemoryFact>
  readonly metadataMap: Readonly<Record<string, MemoryFactMetadataRecord>>
  readonly observedSessionIds?: ReadonlyArray<string> | undefined
  readonly memoryDir: string
  readonly homeDir?: string | undefined
  readonly draftsRootDir?: string | undefined
  readonly minPatternSessions?: number | undefined
  readonly maxDraftsPerRun?: number | undefined
  readonly nowMs?: number | undefined
}

export function resolvePluginStudioDraftsDir(options: {
  readonly memoryDir: string
  readonly homeDir?: string | undefined
  readonly draftsRootDir?: string | undefined
}): string {
  if (options.draftsRootDir && options.draftsRootDir.trim().length > 0) {
    return path.resolve(options.draftsRootDir.trim())
  }
  if (options.homeDir && options.homeDir.trim().length > 0) {
    return path.join(path.resolve(options.homeDir.trim()), ".psionic", "plugin-studio", "drafts")
  }
  const absMem = path.resolve(options.memoryDir)
  const normSuffix = path.join(".openagents", "psionic-code", "memory")
  if (absMem.endsWith(normSuffix)) {
    const derivedHome = path.resolve(absMem, "..", "..", "..")
    return path.join(derivedHome, ".psionic", "plugin-studio", "drafts")
  }
  return path.join(absMem, "plugin-studio-drafts")
}

function extractDomainKeywords(fact: VerifiedMemoryFact): ReadonlyArray<string> {
  const raw = `${fact.key.replace(/^(?:feedback|project|user|reference|gotchas)_/, "")} ${fact.value}`
    .toLowerCase()
    .replace(/\[topic\/[a-z0-9_-]+\]/gi, " ")
    .replace(/[^a-z0-9-]+/g, " ")
  const out: Array<string> = []
  for (const tok of raw.split(/\s+/)) {
    if (tok.length < 4 || WORKFLOW_STOPWORDS.has(tok) || /^\d+$/.test(tok)) continue
    if (!out.includes(tok)) out.push(tok)
  }
  return out.slice(0, 8)
}

function sanitizeDraftSlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return slug.length >= 3 ? slug : `workflow-${slug || "draft"}`
}

export function detectAndWriteRecurringWorkflowSkillDrafts(
  input: DetectRecurringWorkflowDraftsInput
): ReadonlyArray<SynthesizedSkillDraft> {
  const minSessions = Math.max(2, Math.floor(input.minPatternSessions ?? 2))
  const maxDrafts = Math.max(1, Math.floor(input.maxDraftsPerRun ?? 4))
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString()
  const draftsRoot = resolvePluginStudioDraftsDir({
    memoryDir: input.memoryDir,
    homeDir: input.homeDir,
    draftsRootDir: input.draftsRootDir
  })

  const buckets = new Map<
    string,
    {
      readonly token: string
      readonly facts: Array<VerifiedMemoryFact>
      readonly sessions: Set<string>
    }
  >()

  for (const fact of input.facts) {
    if (!WORKFLOW_CUE_RE.test(`${fact.key} ${fact.value}`)) continue
    if (!scanForSecretPatterns(`${fact.key} ${fact.value}`).ok) continue
    const meta = input.metadataMap[makeMetadataRecordKey(fact.scope, fact.key)]
    const sessionId = (meta?.sourceSessionId ?? fact.sessionId ?? "").trim()
    const keywords = extractDomainKeywords(fact)
    for (const kw of keywords.slice(0, 4)) {
      let bucket = buckets.get(kw)
      if (!bucket) {
        bucket = { token: kw, facts: [], sessions: new Set<string>() }
        buckets.set(kw, bucket)
      }
      if (!bucket.facts.some((f) => f.scope === fact.scope && f.key === fact.key)) {
        bucket.facts.push(fact)
      }
      if (sessionId.length > 0) bucket.sessions.add(sessionId)
      if (fact.version >= 2 && input.observedSessionIds) {
        for (const obs of input.observedSessionIds.slice(0, 4)) {
          if (obs.trim().length > 0) bucket.sessions.add(obs.trim())
        }
      }
    }
  }

  const eligible = [...buckets.values()]
    .filter((b) => b.sessions.size >= minSessions && (b.facts.length >= 2 || b.facts[0]!.version >= 2))
    .sort((a, b) => b.sessions.size - a.sessions.size || b.facts.length - a.facts.length)

  const written: Array<SynthesizedSkillDraft> = []
  const coveredFactSets = new Set<string>()

  for (const candidate of eligible) {
    if (written.length >= maxDrafts) break
    const factSig = candidate.facts.map((f) => `${f.scope}:${f.key}`).sort().join("|")
    if (coveredFactSets.has(factSig)) continue
    coveredFactSets.add(factSig)

    const slug = sanitizeDraftSlug(`${candidate.token}-workflow`)
    const draftDir = path.join(draftsRoot, slug)
    fs.mkdirSync(draftDir, { recursive: true, mode: 0o700 })

    const title = `${candidate.token.charAt(0).toUpperCase()}${candidate.token.slice(1)} Workflow Checklist`
    const description = `Candidate reusable workflow synthesized from ${candidate.sessions.size} sessions around '${candidate.token}' (draft — requires user review in /plugin-studio).`
    const bulletLines = candidate.facts.map(
      (f) => `- **${f.key}**: ${f.value.replace(/\s+/g, " ").trim()}`
    )
    const skillBody = [
      "---",
      `name: ${slug}`,
      `description: "${description.replace(/"/g, "'")}"`,
      "status: draft",
      "enabled: false",
      "requires_review: true",
      "---",
      "",
      `# ${title}`,
      "",
      "> Candidate draft generated during cross-session memory consolidation. Review and promote via `/plugin-studio` before enabling.",
      "",
      "## Recurring Workflow Rules",
      ...bulletLines,
      ""
    ].join("\n")
    if (!scanForSecretPatterns(skillBody).ok) continue

    const skillPath = path.join(draftDir, "SKILL.md")
    const provenancePath = path.join(draftDir, "provenance.json")
    const provenance = {
      schemaVersion: 1,
      slug,
      title,
      description,
      status: "draft" as const,
      enabled: false as const,
      requiresUserReview: true as const,
      synthesizedAt: nowIso,
      patternToken: candidate.token,
      sourceSessionIds: [...candidate.sessions].sort(),
      sourceFactKeys: candidate.facts.map((f) => `${f.scope}:${f.key}`),
      reviewCommand: `/plugin-studio ${slug}`
    }

    const tmpSkill = `${skillPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
    fs.writeFileSync(tmpSkill, skillBody, { encoding: "utf8", mode: 0o600 })
    fs.renameSync(tmpSkill, skillPath)

    const tmpProv = `${provenancePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
    fs.writeFileSync(tmpProv, `${JSON.stringify(provenance, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600
    })
    fs.renameSync(tmpProv, provenancePath)

    written.push({
      slug,
      skillPath,
      provenancePath,
      title,
      description,
      sourceSessionIds: provenance.sourceSessionIds,
      sourceFactKeys: provenance.sourceFactKeys,
      enabled: false,
      requiresUserReview: true
    })
  }

  return written
}
