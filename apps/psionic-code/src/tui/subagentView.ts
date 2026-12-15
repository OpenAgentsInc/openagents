/**
 * Layer 7 — Claude Code-style under-input subagent panel (`CoordinatorTaskPanel`)
 * and live subagent chat transcript viewer for Psionic Code.
 */
import {
  BoxRenderable,
  TextAttributes,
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
import {
  PSIONIC_GLYPHS,
  formatElapsedSeconds,
  formatMainPanelLine,
  formatPanelDuration,
  formatSubagentPanelLine
} from "./layout.ts"
import { createPsionicMarkdownRenderable } from "./markdown.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface RenderSubagentPanelOptions {
  readonly records: ReadonlyArray<SubagentRecord>
  readonly selectedIndex: number | undefined
  readonly viewingSubagentId: string | undefined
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

  // Rows 1..N: AgentLine (`❯ ○ explore: Read package.json ▶ 2.5s · ↓ 2,559 tokens · x to stop`)
  for (let i = 0; i < options.records.length; i += 1) {
    const record = options.records[i]
    if (!record) continue
    const isSelected = options.selectedIndex === i + 1
    const isViewed = options.viewingSubagentId === record.id
    const isRunning = record.status === "running"
    const elapsedMs = isRunning
      ? Math.max(0, now - record.startTime)
      : Math.max(0, (record.endTime ?? record.startTime) - record.startTime)

    const displayDesc =
      isRunning && record.progressSummary.length > 0 ? record.progressSummary : record.description

    const parts = formatSubagentPanelLine({
      subagentType: record.subagentType,
      description: displayDesc,
      isRunning,
      elapsedMs,
      tokenCount: record.tokenCount,
      isSelected,
      isViewed,
      maxWidth: options.maxWidth
    })

    const prefixColor = isSelected ? theme.text.accent : theme.text.muted
    let bulletColor = theme.text.muted
    if (isViewed || isSelected) {
      bulletColor = theme.text.primary
    } else if (isRunning) {
      bulletColor = theme.text.accent
    }
    const textColor = isSelected || isViewed ? theme.text.primary : theme.text.muted
    const nameStyled =
      isSelected || isViewed
        ? bold(fg(theme.text.primary)(parts.namePart))
        : bold(fg(theme.text.secondary)(parts.namePart))
    const descStyled = isViewed
      ? bold(fg(textColor)(parts.description))
      : fg(textColor)(parts.description)
    const suffixColor = isRunning ? theme.text.accent : theme.text.muted

    const row = new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexDirection: "row",
      onMouseDown: () => {
        options.onSelectSubagent(record.id)
      }
    })
    row.add(
      new TextRenderable(renderer, {
        content: t`${fg(prefixColor)(parts.prefix)}${fg(bulletColor)(`${parts.bullet} `)}${nameStyled}${descStyled}${fg(suffixColor)(parts.suffix)}${fg(theme.text.muted)(parts.hint)}`,
        width: "100%",
        height: 1,
        truncate: true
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
  record: SubagentRecord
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
  headerBox.add(
    new TextRenderable(renderer, {
      content: t`${fg(badge.color)(`${PSIONIC_GLYPHS.bullet} `)}${bold(fg(theme.text.primary)(`${record.subagentType} › ${record.description}`))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  headerBox.add(
    new TextRenderable(renderer, {
      content: t`  ${fg(badge.color)(badge.label)}${fg(theme.text.muted)(` · ${meta} · esc to return to main`)}`,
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
      const thinkingBox = new BoxRenderable(renderer, {
        width: "100%",
        marginTop: 1,
        flexDirection: "column",
        paddingLeft: 1,
        paddingRight: 1
      })
      const headerLabel = entry.finalized
        ? `${PSIONIC_GLYPHS.thinking} Thought for ${formatElapsedSeconds(entry.elapsedMs ?? 100)}`
        : `${PSIONIC_GLYPHS.thinking} Thinking…`
      thinkingBox.add(
        new TextRenderable(renderer, {
          content: headerLabel,
          fg: theme.text.muted,
          attributes: TextAttributes.ITALIC,
          width: "100%",
          height: 1
        })
      )
      const bodyWrap = new BoxRenderable(renderer, {
        width: "100%",
        paddingLeft: 2
      })
      bodyWrap.add(
        new TextRenderable(renderer, {
          content: entry.text,
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
      thinkingBox.add(bodyWrap)
      scrollBox.add(thinkingBox)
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
