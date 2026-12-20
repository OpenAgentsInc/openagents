/**
 * Layer 7 — Claude Code-style under-input subagent panel (`CoordinatorTaskPanel`)
 * and live subagent chat transcript viewer for Psionic Code.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type Renderable,
  type ScrollBoxRenderable,
  type SyntaxStyle
} from "@opentui/core"
import * as Match from "effect/Match"
import {
  condensePurposeSummary,
  type SubagentRecordView as SubagentRecord,
  type SubagentStatus,
  type SubagentTranscriptEntry
} from "../contracts/sessionView.ts"
import {
  PSIONIC_GLYPHS,
  formatElapsedSeconds,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentModelBadge,
  formatSubagentPanelLine,
  getSubagentIdleMs,
  isSubagentStalled
} from "./layout.ts"
import { createPsionicMarkdownRenderable } from "./markdown.ts"
import { createPsionicThinkingBlock } from "./thinkingBlock.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const SUBAGENT_FADE_DURATION_MS = 10_000
export const SUBAGENT_FADE_TICK_MS = 200

function parseHexColor(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex
  if (clean.length !== 6) return [255, 255, 255]
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0
  ]
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0")
}

/**
 * Blend a foreground hex color toward a background hex color by `opacity` (`0..1`)
 * for truecolor terminal text opacity fade-outs.
 */
export function blendHexOpacity(fgHex: string, bgHex: string, opacity: number): string {
  const alpha = Math.max(0, Math.min(1, opacity))
  if (alpha >= 0.999) return fgHex
  if (alpha <= 0.001) return bgHex
  const [fr, fgC, fb] = parseHexColor(fgHex)
  const [br, bgC, bb] = parseHexColor(bgHex)
  return `#${toHexByte(br + (fr - br) * alpha)}${toHexByte(bgC + (fgC - bgC) * alpha)}${toHexByte(bb + (fb - bb) * alpha)}`
}

export interface SubagentFadeEvaluation {
  readonly opacities: ReadonlyMap<string, number>
  readonly expiredIds: ReadonlyArray<string>
  readonly hasFading: boolean
}

/**
 * Tracks per-subagent 10-second (10%/sec) completion fade-out timers:
 * - Completed subagents begin fading immediately (`100% -> 0%` over 10s), then auto-dismiss.
 * - While a subagent is selected (`selectedIndex`) or viewed (`viewingSubagentId`), its opacity
 *   stays pinned at `100%` and it never dismisses.
 * - Moving/clicking away restarts a fresh 10-second fade-out from `100%`.
 */
export class SubagentFadeTracker {
  private readonly fadeStartedAt = new Map<string, number>()
  private readonly engagedCompletedIds = new Set<string>()

  reset(): void {
    this.fadeStartedAt.clear()
    this.engagedCompletedIds.clear()
  }

  evaluate(
    records: ReadonlyArray<{
      readonly id: string
      readonly status: SubagentRecord["status"]
      readonly endTime?: number | undefined
    }>,
    selection: {
      readonly viewingSubagentId: string | undefined
      readonly selectedIndex: number | undefined
    },
    now: number = Date.now()
  ): SubagentFadeEvaluation {
    const activeIds = new Set<string>(records.map((r) => r.id))
    for (const id of this.fadeStartedAt.keys()) {
      if (!activeIds.has(id)) this.fadeStartedAt.delete(id)
    }
    for (const id of this.engagedCompletedIds) {
      if (!activeIds.has(id)) this.engagedCompletedIds.delete(id)
    }

    const opacities = new Map<string, number>()
    const expiredIds: Array<string> = []
    let hasFading = false

    for (let i = 0; i < records.length; i += 1) {
      const record = records[i]!
      const isRunning = record.status === "running"
      const isSelected = selection.selectedIndex === i + 1
      const isViewed = selection.viewingSubagentId === record.id
      const isEngaged = isSelected || isViewed

      if (isRunning) {
        this.fadeStartedAt.delete(record.id)
        this.engagedCompletedIds.delete(record.id)
        opacities.set(record.id, 1)
        continue
      }

      if (isEngaged) {
        this.fadeStartedAt.delete(record.id)
        this.engagedCompletedIds.add(record.id)
        opacities.set(record.id, 1)
        continue
      }

      let startAt = this.fadeStartedAt.get(record.id)
      if (this.engagedCompletedIds.has(record.id)) {
        // User just clicked/arrowed away from this completed subagent: restart fresh 10s fade.
        this.engagedCompletedIds.delete(record.id)
        startAt = now
        this.fadeStartedAt.set(record.id, startAt)
      } else if (startAt === undefined) {
        startAt = record.endTime ?? now
        this.fadeStartedAt.set(record.id, startAt)
      }

      const elapsedMs = Math.max(0, now - startAt)
      if (elapsedMs >= SUBAGENT_FADE_DURATION_MS) {
        this.fadeStartedAt.delete(record.id)
        opacities.set(record.id, 0)
        expiredIds.push(record.id)
      } else {
        const opacity = Math.max(0, Math.min(1, 1 - elapsedMs / SUBAGENT_FADE_DURATION_MS))
        opacities.set(record.id, opacity)
        hasFading = true
      }
    }

    return { opacities, expiredIds, hasFading }
  }
}

export interface RenderSubagentPanelOptions {
  readonly records: ReadonlyArray<SubagentRecord>
  readonly selectedIndex: number | undefined
  readonly viewingSubagentId: string | undefined
  readonly opacities?: ReadonlyMap<string, number> | undefined
  readonly maxWidth: number
  readonly nowMs?: number | undefined
  readonly onSelectMain: () => void
  readonly onSelectSubagent: (id: string) => void
}

function clearBoxChildren(box: BoxRenderable | ScrollBoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

export function renderSubagentPanel(
  renderer: CliRenderer,
  panelBox: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderSubagentPanelOptions
): void {
  clearBoxChildren(panelBox)
  if (options.records.length === 0) {
    panelBox.marginTop = 0
    return
  }

  panelBox.marginTop = 1
  const now = options.nowMs ?? Date.now()

  // Row 0: MainLine (`  ⏺ main` / `❯ ○ main`)
  const mainSelected = options.selectedIndex === 0
  const mainViewed = options.viewingSubagentId === undefined
  const mainText = formatMainPanelLine({ isSelected: mainSelected, isViewed: mainViewed })
  const mainColor = mainSelected || mainViewed ? theme.text.primary : theme.text.muted

  const mainRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexDirection: "row",
    onMouseDown: () => {
      options.onSelectMain()
    }
  })
  mainRow.add(
    new TextRenderable(renderer, {
      content: mainViewed ? t`${bold(fg(mainColor)(mainText))}` : t`${fg(mainColor)(mainText)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  panelBox.add(mainRow)

  // Rows 1..N: Left = persistent <=5-word purpose + live side-inference summary;
  // Right = right-aligned timing, token count & selection hint.
  for (let i = 0; i < options.records.length; i += 1) {
    const record = options.records[i]
    if (!record) continue
    const isSelected = options.selectedIndex === i + 1
    const isViewed = options.viewingSubagentId === record.id
    const isRunning = record.status === "running"
    const elapsedMs = isRunning
      ? Math.max(0, now - record.startTime)
      : Math.max(0, (record.endTime ?? record.startTime) - record.startTime)

    const persistentPurpose =
      record.purposeSummary && record.purposeSummary.trim().length > 0
        ? record.purposeSummary
        : condensePurposeSummary(record.description, record.prompt)
    const liveActivity = isRunning
      ? record.activitySummary && record.activitySummary.trim().length > 0
        ? record.activitySummary
        : record.progressSummary
      : undefined

    const idleMs = getSubagentIdleMs(record, now)
    const isStalled = isSubagentStalled(record, now)
    const parts = formatSubagentPanelLine({
      subagentType: record.subagentType,
      description: persistentPurpose,
      activity: liveActivity,
      model: record.model,
      harness: record.harness,
      estimatedUsd: record.estimatedUsd,
      reasoningEffort: record.reasoningEffort,
      isRunning,
      isStalled,
      idleMs,
      elapsedMs,
      tokenCount: record.tokenCount,
      isSelected,
      isViewed,
      maxWidth: options.maxWidth
    })

    const opacity = options.opacities?.get(record.id) ?? 1
    const fade = (hex: string): string => blendHexOpacity(hex, theme.surface.ground, opacity)

    const prefixColor = fade(isSelected ? theme.text.accent : theme.text.muted)
    let rawBulletColor = theme.text.muted
    if (isStalled) {
      rawBulletColor = theme.feedback.warning
    } else if (isViewed || isSelected) {
      rawBulletColor = theme.text.primary
    } else if (isRunning) {
      rawBulletColor = theme.text.accent
    }
    const bulletColor = fade(rawBulletColor)
    const nameColor = fade(isSelected || isViewed ? theme.text.primary : theme.text.secondary)
    const purposeColor = fade(
      isSelected || isViewed || isRunning ? theme.text.primary : theme.text.secondary
    )
    const activitySepColor = fade(theme.text.subtle)
    const activityColor = fade(
      isStalled
        ? theme.feedback.warning
        : isSelected || isViewed
          ? theme.text.secondary
          : theme.text.muted
    )
    const nameStyled = bold(fg(nameColor)(parts.namePart))
    const purposeStyled = isViewed
      ? bold(fg(purposeColor)(parts.purpose))
      : fg(purposeColor)(parts.purpose)
    const modelColor = fade(isSelected || isViewed ? theme.text.primary : theme.text.secondary)
    const modelSepColor = fade(theme.text.subtle)
    const suffixColor = fade(
      isStalled ? theme.feedback.warning : isRunning ? theme.text.accent : theme.text.muted
    )
    const hintColor = fade(theme.text.muted)

    const row = new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 2,
      onMouseDown: () => {
        options.onSelectSubagent(record.id)
      }
    })
    row.add(
      new TextRenderable(renderer, {
        content: t`${fg(prefixColor)(parts.prefix)}${fg(bulletColor)(`${parts.bullet} `)}${nameStyled}${purposeStyled}${fg(activitySepColor)(parts.activitySeparator)}${fg(activityColor)(parts.activity)}`,
        flexGrow: 1,
        flexShrink: 1,
        height: 1,
        truncate: true
      })
    )
    const rightContent =
      parts.rightModel.length > 0
        ? t`${fg(modelColor)(parts.rightModel)}${fg(modelSepColor)(" · ")}${fg(suffixColor)(parts.rightMetrics)}${fg(hintColor)(parts.hint)}`
        : t`${fg(suffixColor)(parts.rightMetrics)}${fg(hintColor)(parts.hint)}`
    row.add(
      new TextRenderable(renderer, {
        content: rightContent,
        flexShrink: 0,
        height: 1
      })
    )
    panelBox.add(row)
  }
}

function statusBadgeForSubagent(
  status: SubagentStatus,
  theme: PsionicThemeTokens
): { readonly label: string; readonly color: string } {
  return Match.value(status).pipe(
    Match.when("running", () => ({ label: "Running", color: theme.text.accent })),
    Match.when("completed", () => ({ label: "Completed", color: theme.feedback.success })),
    Match.when("failed", () => ({ label: "Failed", color: theme.feedback.error })),
    Match.when("stopped", () => ({ label: "Stopped", color: theme.feedback.warning })),
    Match.exhaustive
  )
}

export interface SubagentContainerAdapter<TNode> {
  readonly add: (node: TNode) => void
  readonly remove: (node: TNode) => void
  readonly getChildren?: (() => ReadonlyArray<TNode>) | undefined
}

export interface MountedSubagentHeader<TNode> {
  readonly node: TNode
  readonly update: (record: SubagentRecord, now: number) => void
  readonly dispose?: (() => void) | undefined
}

export interface MountedSubagentEntry<TNode> {
  readonly kind: SubagentTranscriptEntry["kind"]
  readonly key: string
  readonly node: TNode
  readonly patch: (entry: SubagentTranscriptEntry) => boolean
  readonly dispose?: (() => void) | undefined
}

export interface SubagentNodeFactory<TNode> {
  readonly createHeader: (record: SubagentRecord, now: number) => MountedSubagentHeader<TNode>
  readonly createEntry: (
    entry: SubagentTranscriptEntry,
    index: number
  ) => MountedSubagentEntry<TNode>
}

export interface SubagentViewMetrics {
  readonly fullRebuilds: number
  readonly incrementalTicks: number
  readonly nodesCreated: number
  readonly inPlacePatches: number
  readonly nodesDestroyed: number
  readonly mountedEntries: number
  readonly activeSubagentId: string | undefined
}

export function computeSubagentEntryKey(entry: SubagentTranscriptEntry, index: number): string {
  if (entry.kind === "tool") {
    return `tool:${entry.id}`
  }
  return `${entry.kind}:${index}`
}

/**
 * Incremental view controller for a live subagent transcript.
 *
 * Tracks mounted entry renderables by index/key so streaming ticks update the
 * header and latest streaming/running entries in-place and append new entries
 * without tearing down or rebuilding the renderable tree. Performs a full swap
 * only when switching subagent ID, when entries shrink/shift, or when theme
 * styling changes.
 */
export class SubagentViewController<TNode = Renderable> {
  private readonly container: SubagentContainerAdapter<TNode>
  private activeSubagentId: string | undefined
  private lastDroppedEntriesCount = 0
  private lastContextKey: unknown
  private header: MountedSubagentHeader<TNode> | undefined
  private readonly mountedEntries: Array<MountedSubagentEntry<TNode>> = []

  private fullRebuilds = 0
  private incrementalTicks = 0
  private nodesCreated = 0
  private inPlacePatches = 0
  private nodesDestroyed = 0

  constructor(container: SubagentContainerAdapter<TNode>) {
    this.container = container
  }

  getMetrics(): SubagentViewMetrics {
    return {
      fullRebuilds: this.fullRebuilds,
      incrementalTicks: this.incrementalTicks,
      nodesCreated: this.nodesCreated,
      inPlacePatches: this.inPlacePatches,
      nodesDestroyed: this.nodesDestroyed,
      mountedEntries: this.mountedEntries.length,
      activeSubagentId: this.activeSubagentId
    }
  }

  private teardownMounted(): void {
    for (const slot of this.mountedEntries) {
      this.container.remove(slot.node)
      try {
        slot.dispose?.()
      } catch {
        // Isolate cleanup errors during teardown
      }
      this.nodesDestroyed += 1
    }
    this.mountedEntries.length = 0

    if (this.header !== undefined) {
      const oldHeader = this.header
      this.header = undefined
      this.container.remove(oldHeader.node)
      try {
        oldHeader.dispose?.()
      } catch {
        // Isolate cleanup errors during teardown
      }
    }
  }

  private canUpdateIncrementally(record: SubagentRecord, contextKey: unknown): boolean {
    if (this.activeSubagentId === undefined || this.header === undefined) {
      return false
    }
    if (this.activeSubagentId !== record.id) {
      return false
    }
    if (contextKey !== this.lastContextKey) {
      return false
    }
    if ((record.droppedEntriesCount ?? 0) !== this.lastDroppedEntriesCount) {
      return false
    }
    if (record.entries.length < this.mountedEntries.length) {
      return false
    }
    for (let i = 0; i < this.mountedEntries.length; i += 1) {
      const slot = this.mountedEntries[i]!
      const entry = record.entries[i]
      if (!entry || entry.kind !== slot.kind || computeSubagentEntryKey(entry, i) !== slot.key) {
        return false
      }
    }
    return true
  }

  sync(
    record: SubagentRecord,
    factory: SubagentNodeFactory<TNode>,
    options: { readonly now?: number | undefined; readonly contextKey?: unknown } = {}
  ): SubagentViewMetrics {
    const now = options.now ?? Date.now()
    const contextKey = options.contextKey

    if (this.canUpdateIncrementally(record, contextKey)) {
      this.header!.update(record, now)

      for (let i = 0; i < this.mountedEntries.length; i += 1) {
        const slot = this.mountedEntries[i]!
        const entry = record.entries[i]!
        if (slot.patch(entry)) {
          this.inPlacePatches += 1
        }
      }

      for (let i = this.mountedEntries.length; i < record.entries.length; i += 1) {
        const entry = record.entries[i]
        if (!entry) continue
        const slot = factory.createEntry(entry, i)
        this.container.add(slot.node)
        this.mountedEntries.push(slot)
        this.nodesCreated += 1
      }

      this.incrementalTicks += 1
      return this.getMetrics()
    }

    const hadExistingMount = this.activeSubagentId !== undefined || this.header !== undefined
    if (hadExistingMount) {
      this.teardownMounted()
      this.fullRebuilds += 1
    } else if (this.container.getChildren) {
      for (const child of [...this.container.getChildren()]) {
        this.container.remove(child)
      }
    }

    const nextHeader = factory.createHeader(record, now)
    this.header = nextHeader
    this.container.add(nextHeader.node)

    for (let i = 0; i < record.entries.length; i += 1) {
      const entry = record.entries[i]
      if (!entry) continue
      const slot = factory.createEntry(entry, i)
      this.container.add(slot.node)
      this.mountedEntries.push(slot)
      this.nodesCreated += 1
    }

    this.activeSubagentId = record.id
    this.lastDroppedEntriesCount = record.droppedEntriesCount ?? 0
    this.lastContextKey = contextKey
    return this.getMetrics()
  }

  dispose(): void {
    this.teardownMounted()
    this.activeSubagentId = undefined
    this.lastDroppedEntriesCount = 0
    this.lastContextKey = undefined
  }
}

function formatToolResultLabel(entry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }>): string {
  if (entry.durationMs === undefined) return entry.preview
  const timing =
    entry.durationMs >= 1000 ? formatElapsedSeconds(entry.durationMs) : `${entry.durationMs}ms`
  return `${entry.preview} · ${timing}`
}

function toolColorsForStatus(
  status: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }>["status"],
  theme: PsionicThemeTokens
): { readonly dotColor: string; readonly resultColor: string } {
  const dotColor = Match.value(status).pipe(
    Match.when("running", () => theme.text.accent),
    Match.when("ok", () => theme.feedback.success),
    Match.when("error", () => theme.feedback.error),
    Match.exhaustive
  )
  const resultColor = Match.value(status).pipe(
    Match.when("running", () => theme.text.muted),
    Match.when("ok", () => theme.text.secondary),
    Match.when("error", () => theme.feedback.error),
    Match.exhaustive
  )
  return { dotColor, resultColor }
}

function createOpenTuiSubagentNodeFactory(
  renderer: CliRenderer,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  thinkingSyntaxStyle: SyntaxStyle
): SubagentNodeFactory<Renderable> {
  return {
    createHeader: (initialRecord, initialNow) => {
      const headerBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        paddingLeft: 1,
        paddingRight: 1,
        marginBottom: 1,
        border: ["bottom"],
        borderStyle: "single",
        borderColor: theme.border.subtle
      })
      const titleText = new TextRenderable(renderer, {
        content: "",
        width: "100%",
        height: 1,
        truncate: true
      })
      const metaText = new TextRenderable(renderer, {
        content: "",
        width: "100%",
        height: 1,
        truncate: true
      })
      headerBox.add(titleText)
      headerBox.add(metaText)

      const update = (record: SubagentRecord, now: number): void => {
        const stalled = isSubagentStalled(record, now)
        const idleMs = getSubagentIdleMs(record, now)
        const badge = stalled
          ? { label: `Stalled (idle ${formatPanelDuration(idleMs)})`, color: theme.feedback.warning }
          : statusBadgeForSubagent(record.status, theme)
        const elapsedMs =
          record.status === "running"
            ? Math.max(0, now - record.startTime)
            : Math.max(0, (record.endTime ?? record.startTime) - record.startTime)
        const toolLabel = record.toolCount === 1 ? "1 tool" : `${record.toolCount} tools`
        const tokenPart =
          record.tokenCount > 0 ? ` · ${record.tokenCount.toLocaleString("en-US")} tok` : ""
        const modelMeta = formatSubagentModelBadge(record.model, record.reasoningEffort)
        const meta = `${formatPanelDuration(elapsedMs)} · ${toolLabel}${tokenPart} · ${modelMeta}`
        const headerPurpose =
          record.purposeSummary && record.purposeSummary.trim().length > 0
            ? record.purposeSummary
            : condensePurposeSummary(record.description, record.prompt)
        const headerActivity =
          record.status === "running" &&
          record.activitySummary &&
          record.activitySummary.trim().length > 0
            ? ` · ${record.activitySummary}`
            : ""

        titleText.content = t`${fg(badge.color)(`${PSIONIC_GLYPHS.bullet} `)}${bold(fg(theme.text.primary)(`${record.subagentType} › ${headerPurpose}`))}`
        metaText.content = t`  ${fg(badge.color)(badge.label)}${fg(theme.text.secondary)(headerActivity)}${fg(theme.text.muted)(` · ${meta} · esc to return to main`)}`
      }

      update(initialRecord, initialNow)
      return {
        node: headerBox,
        update,
        dispose: () => {
          headerBox.destroyRecursively()
        }
      }
    },

    createEntry: (entry, index) => {
      const key = computeSubagentEntryKey(entry, index)

      if (entry.kind === "prompt") {
        let lastText = entry.text
        const row = new BoxRenderable(renderer, {
          width: "100%",
          marginTop: index === 0 ? 0 : 1,
          backgroundColor: theme.surface.userMessage,
          paddingLeft: 1,
          paddingRight: 1,
          flexDirection: "row",
          alignItems: "flex-start"
        })
        row.add(
          new TextRenderable(renderer, {
            content: PSIONIC_GLYPHS.pointer,
            fg: theme.text.subtle,
            width: 2,
            flexShrink: 0,
            height: 1
          })
        )
        const body = new TextRenderable(renderer, {
          content: lastText,
          fg: theme.text.userPrompt,
          flexGrow: 1,
          wrapMode: "word"
        })
        row.add(body)
        return {
          kind: "prompt",
          key,
          node: row,
          patch: (next) => {
            if (next.kind !== "prompt" || next.text === lastText) return false
            lastText = next.text
            body.content = lastText
            return true
          },
          dispose: () => {
            row.destroyRecursively()
          }
        }
      }

      if (entry.kind === "thinking") {
        let lastText = entry.text.trim()
        let lastFinalized = entry.finalized
        const block = createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
          content: lastText,
          streaming: !lastFinalized,
          finalized: lastFinalized,
          elapsedMs: entry.elapsedMs ?? 100,
          initialOpen: false,
          marginTop: 1
        })
        return {
          kind: "thinking",
          key,
          node: block.box,
          patch: (next) => {
            if (next.kind !== "thinking") return false
            const nextTrimmed = next.text.trim()
            let changed = false
            if (nextTrimmed !== lastText) {
              lastText = nextTrimmed
              block.setContent(lastText)
              changed = true
            }
            if (next.finalized && !lastFinalized) {
              lastFinalized = true
              block.finalize(next.elapsedMs ?? 100, lastText)
              changed = true
            }
            return changed
          },
          dispose: () => {
            block.dispose()
            block.box.destroyRecursively()
          }
        }
      }

      if (entry.kind === "tool") {
        let lastStatus = entry.status
        let lastPreview = entry.preview
        let lastDurationMs = entry.durationMs
        const colors = toolColorsForStatus(entry.status, theme)

        const toolBox = new BoxRenderable(renderer, {
          width: "100%",
          marginTop: 1,
          flexDirection: "column",
          paddingLeft: 1,
          paddingRight: 1
        })
        const headerRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        const dot = new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: colors.dotColor,
          width: 2,
          flexShrink: 0,
          height: 1
        })
        headerRow.add(dot)
        const argsPart = entry.summary.length > 0 ? `(${entry.summary})` : "()"
        headerRow.add(
          new TextRenderable(renderer, {
            content: t`${bold(fg(theme.text.primary)(entry.name))}${fg(theme.text.secondary)(argsPart)}`,
            flexGrow: 1,
            wrapMode: "word"
          })
        )
        const resultRow = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "row",
          alignItems: "flex-start"
        })
        resultRow.add(
          new TextRenderable(renderer, {
            content: PSIONIC_GLYPHS.resultConnector,
            fg: theme.text.subtle,
            width: 5,
            flexShrink: 0,
            height: 1
          })
        )
        const resultText = new TextRenderable(renderer, {
          content: formatToolResultLabel(entry),
          fg: colors.resultColor,
          flexGrow: 1,
          wrapMode: "word"
        })
        resultRow.add(resultText)
        toolBox.add(headerRow)
        toolBox.add(resultRow)
        return {
          kind: "tool",
          key,
          node: toolBox,
          patch: (next) => {
            if (next.kind !== "tool") return false
            if (
              next.status === lastStatus &&
              next.preview === lastPreview &&
              next.durationMs === lastDurationMs
            ) {
              return false
            }
            lastStatus = next.status
            lastPreview = next.preview
            lastDurationMs = next.durationMs
            const nextColors = toolColorsForStatus(next.status, theme)
            dot.fg = nextColors.dotColor
            resultText.fg = nextColors.resultColor
            resultText.content = formatToolResultLabel(next)
            return true
          },
          dispose: () => {
            toolBox.destroyRecursively()
          }
        }
      }

      if (entry.kind === "reply") {
        let lastText = entry.text
        let lastStreaming = entry.streaming
        const replyRow = new BoxRenderable(renderer, {
          width: "100%",
          marginTop: 1,
          flexDirection: "row",
          alignItems: "flex-start",
          paddingLeft: 1,
          paddingRight: 1
        })
        replyRow.add(
          new TextRenderable(renderer, {
            content: PSIONIC_GLYPHS.bullet,
            fg: theme.text.primary,
            width: 2,
            flexShrink: 0,
            height: 1
          })
        )
        const bodyCol = new BoxRenderable(renderer, {
          flexGrow: 1,
          flexDirection: "column"
        })
        const markdown = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
          content: lastText,
          streaming: lastStreaming
        })
        bodyCol.add(markdown)
        replyRow.add(bodyCol)
        return {
          kind: "reply",
          key,
          node: replyRow,
          patch: (next) => {
            if (next.kind !== "reply") return false
            let changed = false
            if (next.text !== lastText) {
              lastText = next.text
              markdown.content = lastText
              changed = true
            }
            if (next.streaming !== lastStreaming) {
              lastStreaming = next.streaming
              markdown.streaming = lastStreaming
              changed = true
            }
            return changed
          },
          dispose: () => {
            replyRow.destroyRecursively()
          }
        }
      }

      let lastErrText = entry.text
      const errBox = new BoxRenderable(renderer, {
        width: "100%",
        marginTop: 1,
        paddingLeft: 3,
        paddingRight: 1
      })
      const errText = new TextRenderable(renderer, {
        content: `Error: ${lastErrText}`,
        fg: theme.feedback.error,
        width: "100%",
        wrapMode: "word"
      })
      errBox.add(errText)
      return {
        kind: "error",
        key,
        node: errBox,
        patch: (next) => {
          if (next.kind !== "error" || next.text === lastErrText) return false
          lastErrText = next.text
          errText.content = `Error: ${lastErrText}`
          return true
        },
        dispose: () => {
          errBox.destroyRecursively()
        }
      }
    }
  }
}

const subagentScrollControllers = new WeakMap<
  ScrollBoxRenderable,
  SubagentViewController<Renderable>
>()

export function getOrCreateSubagentViewController(
  scrollBox: ScrollBoxRenderable
): SubagentViewController<Renderable> {
  let controller = subagentScrollControllers.get(scrollBox)
  if (!controller) {
    controller = new SubagentViewController<Renderable>({
      add: (node) => {
        scrollBox.add(node)
      },
      remove: (node) => {
        scrollBox.remove(node)
      },
      getChildren: () => scrollBox.getChildren()
    })
    subagentScrollControllers.set(scrollBox, controller)
  }
  return controller
}

export function renderSubagentChat(
  renderer: CliRenderer,
  scrollBox: ScrollBoxRenderable,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  record: SubagentRecord,
  thinkingSyntaxStyle: SyntaxStyle = syntaxStyle,
  controller?: SubagentViewController<Renderable>
): SubagentViewMetrics {
  const activeController = controller ?? getOrCreateSubagentViewController(scrollBox)
  const factory = createOpenTuiSubagentNodeFactory(renderer, syntaxStyle, theme, thinkingSyntaxStyle)
  return activeController.sync(record, factory, { contextKey: theme })
}
