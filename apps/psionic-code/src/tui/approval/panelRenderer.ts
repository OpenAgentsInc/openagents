/**
 * OpenTUI `<PermissionApprovalPanel>` renderer for `ApprovalQueueController`.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { createDiffBlockRenderable } from "../diff.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import { formatRuleScopeLabel, TYPING_GUARD_HINT_TEXT } from "./previewAndAnalysis.ts"
import type { ApprovalQueueController } from "./queueController.ts"

/**
 * Render the multi-line bordered `<PermissionApprovalPanel>` modal above the composer
 * when an approval request is pending, or collapse it cleanly when the queue is empty.
 */
export function renderApprovalPanel(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  controller: ApprovalQueueController,
  options?: { readonly composerText?: string | undefined; readonly nowMs?: number | undefined }
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const preview = controller.getCurrentPreview()
  if (!preview) {
    container.border = false
    container.paddingLeft = 0
    container.paddingRight = 0
    return
  }

  const guardActive = controller.isTypingGuardActive(options?.nowMs, options?.composerText)
  const selectedIdx = controller.getSelectedChoiceIndex()
  const hasHighSeverityWarning = preview.destructiveWarnings.some((w) => w.severity === "high")

  container.border = true
  container.borderStyle = "single"
  container.borderColor = hasHighSeverityWarning ? theme.feedback.error : theme.feedback.warning
  container.paddingLeft = 1
  container.paddingRight = 1

  const renderStructuredDiff =
    preview.structuredDiff !== undefined && preview.structuredDiff.lines.length > 0

  for (const line of preview.lines) {
    // When rendering a syntax-tinted Myers diff block below, skip raw duplicate diff lines
    if (
      renderStructuredDiff &&
      (line.kind === "diff-add" ||
        line.kind === "diff-del" ||
        line.kind === "diff-hunk" ||
        line.kind === "diff-context")
    ) {
      continue
    }

    if (line.kind === "header") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(hasHighSeverityWarning ? theme.feedback.error : theme.feedback.warning)(line.text))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    } else if (line.kind === "warning") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.feedback.error)(line.text))}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "command") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.text.primary,
          width: "100%",
          flexShrink: 0,
          wrapMode: "word"
        })
      )
    } else if (line.kind === "subcommand") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.syntax.code,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
    } else if (line.kind === "diff-file") {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(line.text))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    } else if (line.kind === "diff-add") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.feedback.success,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "diff-del") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (line.kind === "diff-hunk") {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.syntax.type,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      container.add(
        new TextRenderable(renderer, {
          content: line.text,
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  }

  if (renderStructuredDiff && preview.structuredDiff) {
    container.add(
      createDiffBlockRenderable(renderer, theme, preview.structuredDiff.lines, {
        indentLeft: 1,
        showLineNumbers: true,
        showSummary: false,
        language: preview.structuredDiff.language,
        filePath: preview.structuredDiff.filePath
      })
    )
  }

  if (controller.isExplainerOpen()) {
    const explainerBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      flexShrink: 0,
      border: true,
      borderStyle: "single",
      borderColor: theme.feedback.info,
      paddingLeft: 1,
      paddingRight: 1
    })
    explainerBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.feedback.info)("Risk Explainer (Ctrl+E to hide)"))}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
    for (const line of controller.getCurrentExplainerLines()) {
      explainerBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          flexShrink: 0,
          truncate: true
        })
      )
    }
    container.add(explainerBox)
  }

  if (controller.isDebugOpen()) {
    const debugBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1
    })
    debugBox.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.muted)("Permission Debug (Ctrl+D to hide)"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    for (const line of controller.getCurrentDebugLines(options)) {
      debugBox.add(
        new TextRenderable(renderer, {
          content: line,
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    container.add(debugBox)
  }

  for (let i = 0; i < preview.choices.length; i += 1) {
    const choice = preview.choices[i]!
    const isSelected = i === selectedIdx
    const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const keyPart = `[${choice.keyHint}] `
    const labelColor = choice.disabled
      ? theme.text.subtle
      : isSelected
        ? theme.text.primary
        : theme.text.secondary
    const prefixColor = isSelected ? theme.text.accent : theme.text.muted

    container.add(
      new TextRenderable(renderer, {
        content: isSelected
          ? t`${fg(prefixColor)(prefix)}${bold(fg(theme.text.accent)(keyPart))}${bold(fg(labelColor)(choice.label))}`
          : t`${fg(prefixColor)(prefix)}${fg(theme.text.muted)(keyPart)}${fg(labelColor)(choice.label)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  if (controller.isRuleEditMode()) {
    const scopeLabel = formatRuleScopeLabel(controller.getRuleScope())
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)("Allow rule: "))}${fg(theme.text.primary)(`${controller.getRuleEditBuffer()}▌`)} ${fg(theme.text.muted)(`[${scopeLabel}] (Tab scope · Enter save · Esc cancel)`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else if (controller.isFeedbackMode()) {
    const target = controller.getFeedbackTarget()
    const isDeny = target === "deny"
    const promptTitle = isDeny ? "Deny feedback: " : "Approve with feedback: "
    const confirmLabel = isDeny ? "Enter to deny" : "Enter to approve"
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)(promptTitle))}${fg(theme.text.primary)(`${controller.getFeedbackBuffer()}▌`)} ${fg(theme.text.muted)(`(${confirmLabel} · Esc cancel)`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else {
    const defaultHint = preview.supportsAutoAcceptEdits
      ? "1-4/Enter confirm · Tab amend · Shift+Tab auto-edits · e rule · ^E explain · ^D debug · Esc deny"
      : "1-4/Enter confirm · Tab amend · e rule · ^E explain · ^D debug · Esc deny"
    const hintText = guardActive ? TYPING_GUARD_HINT_TEXT : (controller.getLastNotice() ?? defaultHint)
    const hintColor = guardActive ? theme.feedback.warning : theme.text.muted
    container.add(
      new TextRenderable(renderer, {
        content: hintText,
        fg: hintColor,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
