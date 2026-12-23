/**
 * Self-contained Darklit v2 banner & live `catalog.updated` tail reducer for
 * inspecting, watching (`observed_active`), resuming (`native_resume`), or
 * forking (`psionic_fork`) external terminal transcripts on `Psionic Code Mobile` (Issue 15038).
 *
 * Zero hex color literals, zero raw HTML buttons, `<= 12` visible words, `Button <= 3w`.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeArwesButton,
  ArcadeButton,
  RingGlyph
} from "@openagentsinc/ui"
import {
  extractAntigravityToolDurationMs,
  extractMobileFileDiffFromEvent,
  truncateToolOutputMiddle,
  type MobileFileDiff
} from "./workbenchHelpers.ts"

export type ExternalControlMode = "observed_active" | "handoff_ready"
export type CatalogContinuationMode = "native_resume" | "psionic_fork"

export interface CatalogLiveTailUpdate {
  readonly catalogId: string
  readonly harness: string
  readonly externalSessionId: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly controlMode: ExternalControlMode
  readonly updatedAtMs: number
  readonly turnCount: number
  readonly messageCount: number
  readonly deltaEvents: ReadonlyArray<Record<string, unknown>>
}

export interface ExternalBannerTranscriptItem {
  readonly id: string
  readonly kind: "user" | "assistant" | "tool" | "error" | "thinking" | "system"
  readonly text: string
  readonly createdAtMs?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly toolOutput?: string | undefined
  readonly toolStatus?: "running" | "ok" | "error" | undefined
  readonly fileDiff?: MobileFileDiff | undefined
  readonly systemKind?: "compaction" | "notice" | undefined
  readonly detailText?: string | undefined
}

export function normalizeExternalControlMode(value: unknown): ExternalControlMode {
  return value === "observed_active" || value === "observed"
    ? "observed_active"
    : "handoff_ready"
}

export function parseCatalogUpdatedSsePayload(rawData: string): CatalogLiveTailUpdate | undefined {
  if (!rawData) return undefined
  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>
    const eventType = typeof parsed["type"] === "string" ? parsed["type"] : ""
    const payload =
      eventType === "catalog.updated" &&
      typeof parsed["data"] === "object" &&
      parsed["data"] !== null
        ? (parsed["data"] as Record<string, unknown>)
        : parsed

    const catalogId = typeof payload["catalogId"] === "string" ? payload["catalogId"].trim() : ""
    if (!catalogId) return undefined

    const rawDeltas = Array.isArray(payload["deltaEvents"])
      ? payload["deltaEvents"].filter(
          (d): d is Record<string, unknown> => typeof d === "object" && d !== null
        )
      : []

    return {
      catalogId,
      harness: String(payload["harness"] ?? "psionic-code"),
      externalSessionId: String(payload["externalSessionId"] ?? ""),
      title: String(payload["title"] ?? "Session"),
      cwd: String(payload["cwd"] ?? ""),
      model: String(payload["model"] ?? ""),
      controlMode: normalizeExternalControlMode(payload["controlMode"]),
      updatedAtMs: Number(payload["updatedAtMs"] ?? Date.now()),
      turnCount: Number(payload["turnCount"] ?? 0),
      messageCount: Number(payload["messageCount"] ?? 0),
      deltaEvents: rawDeltas
    }
  } catch {
    return undefined
  }
}

export function appendCatalogDeltaEvents(
  existingItems: ReadonlyArray<ExternalBannerTranscriptItem>,
  deltaEvents: ReadonlyArray<Record<string, unknown>>
): ReadonlyArray<ExternalBannerTranscriptItem> {
  if (deltaEvents.length === 0) return existingItems
  const next = [...existingItems]
  const baseIdx = next.length
  for (const [idx, ev] of deltaEvents.entries()) {
    const kind = String(ev["kind"] ?? "")
    const text = String(ev["text"] ?? "")
    const rawCreatedAt = ev["createdAtMs"]
    const createdAtMs =
      typeof rawCreatedAt === "number" && Number.isFinite(rawCreatedAt) && rawCreatedAt > 0
        ? rawCreatedAt
        : undefined
    const rawDuration = ev["durationMs"]
    const explicitDurationMs =
      typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0
        ? rawDuration
        : undefined
    const itemIdx = baseIdx + idx
    if (kind === "compaction" || kind === "system") {
      const cleanText = text.trim()
      const isCompaction = kind === "compaction" || /compact/i.test(cleanText)
      next.push({
        id: `cat_live_sys_${itemIdx}`,
        kind: "system",
        systemKind: isCompaction ? "compaction" : "notice",
        text: isCompaction ? "Context compacted" : cleanText || "System note",
        ...(cleanText && isCompaction && cleanText !== "Context compacted"
          ? { detailText: cleanText }
          : {}),
        ...(createdAtMs !== undefined ? { createdAtMs } : {})
      })
    } else if (kind === "user_message" && text.trim()) {
      const trimmed = text.trim()
      if (
        trimmed.toLowerCase() !== "imported conversation context" &&
        !trimmed.startsWith("The following is a <SYSTEM_MESSAGE>") &&
        !trimmed.startsWith("<SYSTEM_MESSAGE>")
      ) {
        next.push({
          id: `cat_live_u_${itemIdx}`,
          kind: "user",
          text,
          ...(createdAtMs !== undefined ? { createdAtMs } : {})
        })
      }
    } else if (kind === "thinking_delta" && text.trim()) {
      const prev = next[next.length - 1]
      if (prev && prev.kind === "thinking") {
        next[next.length - 1] = { ...prev, text: `${prev.text}${text}` }
      } else {
        next.push({
          id: `cat_live_th_${itemIdx}`,
          kind: "thinking",
          text,
          ...(createdAtMs !== undefined ? { createdAtMs } : {})
        })
      }
    } else if (kind === "text_delta" && text.trim()) {
      const prev = next[next.length - 1]
      if (prev && prev.kind === "assistant") {
        next[next.length - 1] = { ...prev, text: `${prev.text}${text}` }
      } else {
        next.push({
          id: `cat_live_a_${itemIdx}`,
          kind: "assistant",
          text,
          ...(createdAtMs !== undefined ? { createdAtMs } : {})
        })
      }
    } else if (kind === "tool_call") {
      const toolName = String(ev["toolName"] ?? "tool")
      const fileDiff = extractMobileFileDiffFromEvent(ev)
      const startedAt = createdAtMs ?? Date.now()
      next.push({
        id: `cat_live_tc_${itemIdx}`,
        kind: "tool",
        text: toolName,
        toolName,
        toolArgs: String(ev["toolArgs"] ?? ""),
        toolStatus: "running",
        startedAtMs: startedAt,
        ...(createdAtMs !== undefined ? { createdAtMs } : {}),
        ...(explicitDurationMs !== undefined ? { durationMs: explicitDurationMs } : {}),
        ...(fileDiff ? { fileDiff } : {})
      })
    } else if (kind === "tool_result") {
      const toolName = String(ev["toolName"] ?? "result")
      const fileDiff = extractMobileFileDiffFromEvent(ev)
      const parsedDur = explicitDurationMs ?? extractAntigravityToolDurationMs(text)
      const prevIdx = next.length - 1
      const prevItem = prevIdx >= 0 ? next[prevIdx] : undefined
      if (
        prevItem &&
        prevItem.kind === "tool" &&
        !prevItem.toolOutput &&
        (prevItem.toolName === toolName ||
          toolName.trim().toLowerCase() === "tool" ||
          toolName.trim().toLowerCase() === "result")
      ) {
        next[prevIdx] = {
          ...prevItem,
          ...(text.trim() ? { toolOutput: truncateToolOutputMiddle(text, 2_000) } : {}),
          ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
          ...(fileDiff ? { fileDiff } : {}),
          toolStatus: ev["failed"] === true ? "error" : "ok"
        }
      } else if (text.trim() || fileDiff) {
        next.push({
          id: `cat_live_tr_${itemIdx}`,
          kind: "tool",
          text: toolName,
          toolName,
          ...(createdAtMs !== undefined ? { createdAtMs } : {}),
          ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
          ...(text.trim() ? { toolOutput: truncateToolOutputMiddle(text, 2_000) } : {}),
          ...(fileDiff ? { fileDiff } : {}),
          toolStatus: ev["failed"] === true ? "error" : "ok"
        })
      }
    }
  }
  return next
}

export interface ExternalSessionBannerProps<Msg> {
  readonly controlMode: ExternalControlMode
  readonly harnessLabel: string
  readonly loading?: boolean | undefined
  readonly suppressPrimary?: boolean | undefined
  readonly onResumeNative: Msg
  readonly onForkPsionic: Msg
}

export function renderExternalSessionBanner<Msg>(
  h: Html.H<Msg>,
  props: ExternalSessionBannerProps<Msg>
) {
  const isActive = props.controlMode === "observed_active"
  const statusLabel = isActive ? "Active in terminal" : "Idle on computer"
  const allowPrimary = props.suppressPrimary !== true

  return h.div
    .attrs({
      "data-testid": "external-session-banner",
      "data-control-mode": props.controlMode
    })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      padding: "10px 16px",
      borderBottom: "1px solid var(--oa-hairline-subtle)",
      background: "var(--oa-void-elevated)"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          gap: "8px",
          minWidth: "0"
        })
        .children(
          RingGlyph(h, {
            state: isActive ? "working" : "semantic",
            tone: isActive ? "warn" : "ok",
            decorative: true
          }),
          h.span
            .attrs({ "data-testid": "external-session-status" })
            .style({
              fontSize: "13px",
              lineHeight: "18px",
              color: "var(--oa-ink-primary)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis"
            })
            .children(`${props.harnessLabel} · ${statusLabel}`)
        ),
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          gap: "8px",
          flexShrink: "0"
        })
        .children(
          isActive
            ? ArcadeButton(h, {
                preset: "hud",
                size: "sm",
                disabled: true,
                testId: "external-resume-btn",
                attrs: { "data-variant": "ghost" },
                text: "Resume"
              })
            : allowPrimary
              ? ArcadeArwesButton(h, {
                  size: "sm",
                  loading: props.loading,
                  onClick: props.onResumeNative,
                  testId: "external-resume-btn",
                  internalSquareSize: 8,
                  attrs: { "data-variant": "solid" },
                  label: "Resume"
                })
              : ArcadeButton(h, {
                  preset: "hud",
                  size: "sm",
                  loading: props.loading,
                  onClick: props.onResumeNative,
                  testId: "external-resume-btn",
                  attrs: { "data-variant": "ghost" },
                  text: "Resume"
                }),
          isActive && allowPrimary
            ? ArcadeArwesButton(h, {
                size: "sm",
                loading: props.loading,
                onClick: props.onForkPsionic,
                testId: "external-fork-btn",
                internalSquareSize: 8,
                attrs: { "data-variant": "solid" },
                label: "Fork"
              })
            : ArcadeButton(h, {
                preset: "hud",
                size: "sm",
                loading: props.loading,
                onClick: props.onForkPsionic,
                testId: "external-fork-btn",
                attrs: { "data-variant": "ghost" },
                text: "Fork"
              })
        )
    )
}
