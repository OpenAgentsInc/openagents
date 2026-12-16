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
  type ScrollBoxRenderable,
  type SyntaxStyle
} from "@opentui/core"
import * as Match from "effect/Match"
import type { SubagentRecord, SubagentStatus } from "../chat/subagent.ts"
import { condensePurposeSummary } from "../chat/subagentSummary.ts"
import {
  PSIONIC_GLYPHS,
  formatElapsedSeconds,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentPanelLine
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
  const now = Date.now()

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

    const parts = formatSubagentPanelLine({
      subagentType: record.subagentType,
      description: persistentPurpose,
      activity: liveActivity,
      isRunning,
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
    if (isViewed || isSelected) {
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
    const activityColor = fade(isSelected || isViewed ? theme.text.secondary : theme.text.muted)
    const nameStyled = bold(fg(nameColor)(parts.namePart))
    const purposeStyled = isViewed
      ? bold(fg(purposeColor)(parts.purpose))
      : fg(purposeColor)(parts.purpose)
    const suffixColor = fade(isRunning ? theme.text.accent : theme.text.muted)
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
    row.add(
      new TextRenderable(renderer, {
        content: t`${fg(suffixColor)(parts.rightMetrics)}${fg(hintColor)(parts.hint)}`,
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

export function renderSubagentChat(
  renderer: CliRenderer,
  scrollBox: ScrollBoxRenderable,
  syntaxStyle: SyntaxStyle,
  theme: PsionicThemeTokens,
  record: SubagentRecord,
  thinkingSyntaxStyle: SyntaxStyle = syntaxStyle
): void {
  clearBoxChildren(scrollBox)

  // Header banner (AsyncAgentDetailDialog.tsx-inspired on Darklit v2)
  const badge = statusBadgeForSubagent(record.status, theme)
  const elapsedMs =
    record.status === "running"
      ? Math.max(0, Date.now() - record.startTime)
      : Math.max(0, (record.endTime ?? record.startTime) - record.startTime)
  const toolLabel = record.toolCount === 1 ? "1 tool" : `${record.toolCount} tools`
  const tokenPart =
    record.tokenCount > 0 ? ` · ${record.tokenCount.toLocaleString("en-US")} tok` : ""
  const meta = `${formatPanelDuration(elapsedMs)} · ${toolLabel}${tokenPart} · ${record.model}`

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
  const headerPurpose =
    record.purposeSummary && record.purposeSummary.trim().length > 0
      ? record.purposeSummary
      : condensePurposeSummary(record.description, record.prompt)
  const headerActivity =
    record.status === "running" && record.activitySummary && record.activitySummary.trim().length > 0
      ? ` · ${record.activitySummary}`
      : ""

  headerBox.add(
    new TextRenderable(renderer, {
      content: t`${fg(badge.color)(`${PSIONIC_GLYPHS.bullet} `)}${bold(fg(theme.text.primary)(`${record.subagentType} › ${headerPurpose}`))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  headerBox.add(
    new TextRenderable(renderer, {
      content: t`  ${fg(badge.color)(badge.label)}${fg(theme.text.secondary)(headerActivity)}${fg(theme.text.muted)(` · ${meta} · esc to return to main`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  scrollBox.add(headerBox)

  for (let i = 0; i < record.entries.length; i += 1) {
    const entry = record.entries[i]
    if (!entry) continue

    if (entry.kind === "prompt") {
      const row = new BoxRenderable(renderer, {
        width: "100%",
        marginTop: i === 0 ? 0 : 1,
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
      row.add(
        new TextRenderable(renderer, {
          content: entry.text,
          fg: theme.text.userPrompt,
          flexGrow: 1,
          wrapMode: "word"
        })
      )
      scrollBox.add(row)
      continue
    }

    if (entry.kind === "thinking") {
      const block = createPsionicThinkingBlock(renderer, thinkingSyntaxStyle, theme, {
        content: entry.text.trim(),
        streaming: !entry.finalized,
        finalized: entry.finalized,
        elapsedMs: entry.elapsedMs ?? 100,
        initialOpen: !entry.finalized,
        marginTop: 1
      })
      scrollBox.add(block.box)
      continue
    }

    if (entry.kind === "tool") {
      const dotColor = Match.value(entry.status).pipe(
        Match.when("running", () => theme.text.accent),
        Match.when("ok", () => theme.feedback.success),
        Match.when("error", () => theme.feedback.error),
        Match.exhaustive
      )
      const resultColor = Match.value(entry.status).pipe(
        Match.when("running", () => theme.text.muted),
        Match.when("ok", () => theme.text.secondary),
        Match.when("error", () => theme.feedback.error),
        Match.exhaustive
      )
      let resultLabel = entry.preview
      if (entry.durationMs !== undefined) {
        const timing =
          entry.durationMs >= 1000
            ? formatElapsedSeconds(entry.durationMs)
            : `${entry.durationMs}ms`
        resultLabel = `${entry.preview} · ${timing}`
      }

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
      headerRow.add(
        new TextRenderable(renderer, {
          content: PSIONIC_GLYPHS.bullet,
          fg: dotColor,
          width: 2,
          flexShrink: 0,
          height: 1
        })
      )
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
      resultRow.add(
        new TextRenderable(renderer, {
          content: resultLabel,
          fg: resultColor,
          flexGrow: 1,
          wrapMode: "word"
        })
      )
      toolBox.add(headerRow)
      toolBox.add(resultRow)
      scrollBox.add(toolBox)
      continue
    }

    if (entry.kind === "reply") {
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
      bodyCol.add(
        createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
          content: entry.text,
          streaming: entry.streaming
        })
      )
      replyRow.add(bodyCol)
      scrollBox.add(replyRow)
      continue
    }

    if (entry.kind === "error") {
      const errBox = new BoxRenderable(renderer, {
        width: "100%",
        marginTop: 1,
        paddingLeft: 3,
        paddingRight: 1
      })
      errBox.add(
        new TextRenderable(renderer, {
          content: `Error: ${entry.text}`,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
      scrollBox.add(errBox)
    }
  }
}
