/**
 * Per-turn skill catalog digest snapshot, incremental delta renderer, and
 * compaction-aware session tracker (#14870 CS-01).
 *
 * Preserves 100% prompt-cache stability across steady-state turns by emitting
 * `""` (`0` bytes) when eligible skills are unchanged, compact bounded deltas
 * when skills are added, modified, disabled, or removed, and a fresh bounded
 * catalog on initial turn or after context compaction.
 */
import { createHash } from "node:crypto"
import {
  collapseSkillText,
  computeSkillCatalogBudget,
  filterEligibleCatalogSkills,
  formatPathWithHomeTilde,
  renderSkillCatalog,
  resolveEffectiveSkillDescription,
  resolveSkillPrecedenceTier,
  type CatalogSkillInput,
  type SkillCatalogRenderOptions,
  type SkillPrecedenceTier,
  type SkillRenderReport
} from "./catalogBudget.ts"

export type CatalogDeltaKind = "initial" | "post_compaction" | "unchanged" | "delta"

export interface SkillCatalogDigest {
  readonly key: string
  readonly name: string
  readonly digest: string
  readonly effectiveDescription: string
  readonly skillPath: string
  readonly precedenceTier: SkillPrecedenceTier
  readonly context: "inline" | "fork"
  readonly paths: ReadonlyArray<string>
}

export interface CatalogSnapshot {
  readonly entriesByKey: ReadonlyMap<string, SkillCatalogDigest>
  readonly orderedKeys: ReadonlyArray<string>
  readonly aggregateDigest: string
  readonly turnIndex: number
}

export interface CatalogDeltaOptions extends SkillCatalogRenderOptions {
  readonly postCompaction?: boolean | undefined
}

export interface CatalogDeltaResult<TSkill extends CatalogSkillInput = CatalogSkillInput> {
  readonly text: string
  readonly kind: CatalogDeltaKind
  readonly isFullCatalog: boolean
  readonly changed: boolean
  readonly addedOrUpdated: ReadonlyArray<TSkill>
  readonly added: ReadonlyArray<TSkill>
  readonly updated: ReadonlyArray<TSkill>
  readonly removed: ReadonlyArray<string>
  readonly report: SkillRenderReport<TSkill> | undefined
  readonly nextSnapshot: CatalogSnapshot
}

function sha256HexPrefix(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 32)
}

/**
 * Compute a deterministic digest for a single catalog-eligible skill.
 * `key` is the normalized lowercase skill name; `digest` covers `name`,
 * effective description, display name, formatted `skillPath`, `source`/`scope`
 * precedence metadata, `context`, and conditional `paths`.
 */
export function computeSkillCatalogDigest(
  skill: CatalogSkillInput,
  options: { readonly homeDir?: string | undefined } = {}
): SkillCatalogDigest {
  const trimmedName = skill.name.trim()
  const key = trimmedName.toLowerCase()
  const effectiveDescription = resolveEffectiveSkillDescription(skill)
  const displayName = collapseSkillText(skill.sidecar?.interface?.displayName)
  const formattedSkillPath = formatPathWithHomeTilde(skill.skillPath, options.homeDir)
  const precedenceTier = resolveSkillPrecedenceTier(skill)
  const context: "inline" | "fork" = skill.context === "fork" ? "fork" : "inline"
  const normalizedPaths = (skill.paths ?? [])
    .map((p) => collapseSkillText(p))
    .filter((p) => p.length > 0)

  const canonicalPayload = JSON.stringify([
    trimmedName,
    effectiveDescription,
    displayName,
    formattedSkillPath,
    precedenceTier,
    skill.source?.trim().toLowerCase() ?? "",
    skill.scope?.trim().toLowerCase() ?? "",
    skill.sourceDir?.trim() ?? "",
    context,
    normalizedPaths
  ])

  return {
    key,
    name: trimmedName,
    digest: sha256HexPrefix(canonicalPayload),
    effectiveDescription,
    skillPath: formattedSkillPath,
    precedenceTier,
    context,
    paths: normalizedPaths
  }
}

/**
 * Build an immutable `CatalogSnapshot` from a raw skill list after applying
 * precedence deduplication and model-invocation eligibility filtering.
 */
export function createCatalogSnapshot(
  skills: ReadonlyArray<CatalogSkillInput>,
  options: {
    readonly homeDir?: string | undefined
    readonly turnIndex?: number | undefined
  } = {}
): CatalogSnapshot {
  const eligible = filterEligibleCatalogSkills(skills)
  const entriesByKey = new Map<string, SkillCatalogDigest>()
  const orderedKeys: Array<string> = []

  for (const skill of eligible) {
    const item = computeSkillCatalogDigest(skill, { homeDir: options.homeDir })
    entriesByKey.set(item.key, item)
    orderedKeys.push(item.key)
  }

  const aggregatePairs: Array<readonly [string, string]> = []
  for (const key of orderedKeys) {
    const entry = entriesByKey.get(key)
    if (entry) {
      aggregatePairs.push([entry.key, entry.digest])
    }
  }
  const aggregatePayload = JSON.stringify(aggregatePairs)

  return {
    entriesByKey,
    orderedKeys,
    aggregateDigest: sha256HexPrefix(aggregatePayload),
    turnIndex: options.turnIndex ?? 0
  }
}

function formatRemovedSkillsSection(
  removedNames: ReadonlyArray<string>,
  maxChars: number
): string {
  if (removedNames.length === 0 || maxChars <= 0) return ""

  const header = "### Removed or disabled skills"
  const withdrawalNotice =
    "Implicit model-invocation grant withdrawn; do not invoke removed or disabled skills via `skill({ name })`."

  const fullList = removedNames.map((n) => `\`${n}\``).join(", ")
  const fullCandidate = `${header}\n- Withdrawn: ${fullList}\n${withdrawalNotice}`
  if (fullCandidate.length <= maxChars) {
    return fullCandidate
  }

  // Fit as many withdrawn skill names as budget allows, then advertise remaining count
  const included: Array<string> = []
  let usedLen = 0
  const baseOverhead = header.length + withdrawalNotice.length + 48
  const listBudget = Math.max(0, maxChars - baseOverhead)

  for (const removedName of removedNames) {
    const token = `\`${removedName}\``
    const sepLen = included.length > 0 ? 2 : 0
    if (included.length > 0 && usedLen + sepLen + token.length > listBudget) {
      break
    }
    if (included.length === 0 && token.length > listBudget && listBudget < 24) {
      break
    }
    included.push(token)
    usedLen += sepLen + token.length
  }

  const remaining = removedNames.length - included.length
  const summaryLine =
    included.length > 0
      ? `- Withdrawn: ${included.join(", ")}${remaining > 0 ? ` (+${remaining} more)` : ""}`
      : `- Withdrawn: ${removedNames.length} skill${removedNames.length === 1 ? "" : "s"}`

  const mediumCandidate = `${header}\n${summaryLine}\n${withdrawalNotice}`
  if (mediumCandidate.length <= maxChars) {
    return mediumCandidate
  }

  const compactCandidate = `${header}: ${removedNames.length} withdrawn (grant revoked).`
  if (compactCandidate.length <= maxChars) {
    return compactCandidate
  }

  return compactCandidate.slice(0, maxChars)
}

/**
 * Pure turn-by-turn skill catalog differ and bounded renderer:
 * - When `prevSnapshot === undefined`: renders the full bounded skill catalog (`kind: "initial"`
 *   or `"post_compaction"` when `options.postCompaction === true`).
 * - When eligible skills match `prevSnapshot`: returns `""` (`0` bytes), `kind: "unchanged"`,
 *   `changed: false` so upstream prompt caches hit 100%.
 * - When skills are added, modified, disabled, or removed: renders a compact bounded delta
 *   (`kind: "delta"`) with `### Added or updated skills` and/or `### Removed or disabled skills`.
 */
export function diffAndRenderCatalogTurn<TSkill extends CatalogSkillInput = CatalogSkillInput>(
  prevSnapshot: CatalogSnapshot | undefined,
  skills: ReadonlyArray<TSkill>,
  options: CatalogDeltaOptions = {}
): CatalogDeltaResult<TSkill> {
  const eligible = filterEligibleCatalogSkills(skills)
  const nextTurnIndex = prevSnapshot === undefined ? 0 : prevSnapshot.turnIndex + 1
  const nextSnapshot = createCatalogSnapshot(eligible, {
    homeDir: options.homeDir,
    turnIndex: nextTurnIndex
  })

  // Initial turn or post-compaction re-anchor: emit full bounded catalog
  if (prevSnapshot === undefined) {
    const report = renderSkillCatalog(eligible, options)
    const kind: CatalogDeltaKind = options.postCompaction === true ? "post_compaction" : "initial"
    return {
      text: report.text,
      kind,
      isFullCatalog: true,
      changed: true,
      addedOrUpdated: eligible,
      added: eligible,
      updated: [],
      removed: [],
      report,
      nextSnapshot
    }
  }

  // Diff current eligible skills against previous snapshot
  const added: Array<TSkill> = []
  const updated: Array<TSkill> = []
  const addedOrUpdated: Array<TSkill> = []

  for (const skill of eligible) {
    const key = skill.name.trim().toLowerCase()
    const currDigest = nextSnapshot.entriesByKey.get(key)
    const prevDigest = prevSnapshot.entriesByKey.get(key)
    if (!prevDigest) {
      added.push(skill)
      addedOrUpdated.push(skill)
    } else if (!currDigest || prevDigest.digest !== currDigest.digest) {
      updated.push(skill)
      addedOrUpdated.push(skill)
    }
  }

  const removed: Array<string> = []
  for (const prevKey of prevSnapshot.orderedKeys) {
    if (!nextSnapshot.entriesByKey.has(prevKey)) {
      const prevEntry = prevSnapshot.entriesByKey.get(prevKey)
      if (prevEntry) {
        removed.push(prevEntry.name)
      }
    }
  }

  // Fast path: zero changes -> emit 0 bytes for 100% prompt-cache preservation
  if (addedOrUpdated.length === 0 && removed.length === 0) {
    return {
      text: "",
      kind: "unchanged",
      isFullCatalog: false,
      changed: false,
      addedOrUpdated: [],
      added: [],
      updated: [],
      removed: [],
      report: undefined,
      nextSnapshot
    }
  }

  const budget = computeSkillCatalogBudget(options)
  const budgetChars = budget.budgetChars
  const topHeader = "## Skill catalog update"

  if (budgetChars <= 0) {
    return {
      text: "",
      kind: "delta",
      isFullCatalog: false,
      changed: true,
      addedOrUpdated,
      added,
      updated,
      removed,
      report: undefined,
      nextSnapshot
    }
  }

  // Case 1: Only removals / disablements
  if (addedOrUpdated.length === 0) {
    const availForRemoved = Math.max(0, budgetChars - (topHeader.length + 1))
    const removedBlock = formatRemovedSkillsSection(removed, availForRemoved)
    const fullRemovedText =
      removedBlock.length > 0 && topHeader.length + 1 + removedBlock.length <= budgetChars
        ? `${topHeader}\n${removedBlock}`
        : formatRemovedSkillsSection(removed, budgetChars)
    return {
      text: fullRemovedText.slice(0, budgetChars),
      kind: "delta",
      isFullCatalog: false,
      changed: true,
      addedOrUpdated: [],
      added: [],
      updated: [],
      removed,
      report: undefined,
      nextSnapshot
    }
  }

  // Case 2: Only additions / updates
  if (removed.length === 0) {
    const wrapperPrefix = `${topHeader}\n`
    const subBudget = Math.max(0, budgetChars - wrapperPrefix.length)
    const subReport = renderSkillCatalog(addedOrUpdated, {
      ...options,
      budgetChars: subBudget,
      headerTitle: "### Added or updated skills",
      includeInvokeHint: true
    })
    const combined = `${wrapperPrefix}${subReport.text}`
    const boundedText =
      combined.length <= budgetChars ? combined : subReport.text.slice(0, budgetChars)
    return {
      text: boundedText,
      kind: "delta",
      isFullCatalog: false,
      changed: true,
      addedOrUpdated,
      added,
      updated,
      removed: [],
      report: subReport,
      nextSnapshot
    }
  }

  // Case 3: Both additions/updates AND removals/disablements
  const wrapperPrefix = `${topHeader}\n`
  const afterTopHeader = Math.max(0, budgetChars - wrapperPrefix.length)
  // Reserve up to 35% of remaining budget (or exact size if smaller) for removed notice
  const idealRemovedMax = Math.max(1, Math.floor(afterTopHeader * 0.35))
  const unclippedRemoved = formatRemovedSkillsSection(removed, afterTopHeader)
  const removedMaxChars =
    unclippedRemoved.length <= idealRemovedMax ? unclippedRemoved.length : idealRemovedMax
  const removedSection = formatRemovedSkillsSection(removed, removedMaxChars)
  const separatorLen = removedSection.length > 0 ? 1 : 0
  const addedSubBudget = Math.max(0, afterTopHeader - removedSection.length - separatorLen)

  const subReport = renderSkillCatalog(addedOrUpdated, {
    ...options,
    budgetChars: addedSubBudget,
    headerTitle: "### Added or updated skills",
    includeInvokeHint: true
  })

  const parts = [topHeader]
  if (subReport.text.length > 0) parts.push(subReport.text)
  if (removedSection.length > 0) parts.push(removedSection)
  const combined = parts.join("\n")

  const finalText =
    combined.length <= budgetChars
      ? combined
      : `${topHeader}: +${addedOrUpdated.length} updated, -${removed.length} withdrawn.`.slice(
          0,
          budgetChars
        )

  return {
    text: finalText,
    kind: "delta",
    isFullCatalog: false,
    changed: true,
    addedOrUpdated,
    added,
    updated,
    removed,
    report: subReport,
    nextSnapshot
  }
}

/**
 * Stateful per-session tracker wrapping `diffAndRenderCatalogTurn` with
 * compaction reset (`resetOnCompaction()`), complementing `formatInvokedSkillsBlock` /
 * `buildInvokedSkillsCompactionAttachment`.
 */
export class SkillCatalogSessionTracker {
  #snapshot: CatalogSnapshot | undefined = undefined
  #postCompactionPending = false
  readonly #defaultOptions: SkillCatalogRenderOptions

  constructor(defaultOptions: SkillCatalogRenderOptions = {}) {
    this.#defaultOptions = defaultOptions
  }

  getSnapshot(): CatalogSnapshot | undefined {
    return this.#snapshot
  }

  isPostCompactionPending(): boolean {
    return this.#postCompactionPending
  }

  /**
   * Preview the next turn's catalog output without mutating tracker state.
   */
  peekTurn<TSkill extends CatalogSkillInput = CatalogSkillInput>(
    skills: ReadonlyArray<TSkill>,
    options: SkillCatalogRenderOptions = {}
  ): CatalogDeltaResult<TSkill> {
    return diffAndRenderCatalogTurn(this.#snapshot, skills, {
      ...this.#defaultOptions,
      ...options,
      postCompaction: this.#postCompactionPending
    })
  }

  /**
   * Advance the session by one turn, returning the full catalog on initial/post-compaction
   * turns, `""` (`0` bytes) when unchanged, or a compact bounded delta when skills changed.
   */
  nextTurn<TSkill extends CatalogSkillInput = CatalogSkillInput>(
    skills: ReadonlyArray<TSkill>,
    options: SkillCatalogRenderOptions = {}
  ): CatalogDeltaResult<TSkill> {
    const result = this.peekTurn(skills, options)
    this.#snapshot = result.nextSnapshot
    this.#postCompactionPending = false
    return result
  }

  /**
   * Clear stored snapshot on context compaction so the next turn re-emits
   * a fresh bounded skill catalog (`kind: "post_compaction"`).
   */
  resetOnCompaction(): void {
    this.#snapshot = undefined
    this.#postCompactionPending = true
  }

  /**
   * Synchronize stored snapshot with already-restored conversation history
   * (e.g. `initialHistory`, `restoreLoadedSession`, or partial `rewind`) so
   * unchanged follow-up turns remain 0-byte silent while subsequent edits emit deltas.
   */
  syncSnapshot(
    skills: ReadonlyArray<CatalogSkillInput>,
    options: { readonly homeDir?: string | undefined; readonly turnIndex?: number | undefined } = {}
  ): CatalogSnapshot {
    const snap = createCatalogSnapshot(skills, {
      homeDir: options.homeDir ?? this.#defaultOptions.homeDir,
      turnIndex: options.turnIndex ?? (this.#snapshot ? this.#snapshot.turnIndex : 1)
    })
    this.#snapshot = snap
    this.#postCompactionPending = false
    return snap
  }
}

export function createSkillCatalogSessionTracker(
  defaultOptions: SkillCatalogRenderOptions = {}
): SkillCatalogSessionTracker {
  return new SkillCatalogSessionTracker(defaultOptions)
}
