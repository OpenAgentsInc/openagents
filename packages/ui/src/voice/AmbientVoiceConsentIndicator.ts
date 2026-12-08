import type { Html } from "effect/ui/html"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"

export type AmbientVoiceUiLifecycleState =
  | "dormant"
  | "ambient_local_buffer"
  | "duplex_active"
  | "async_tool_handoff"

export interface AmbientVoiceConsentIndicatorProps<Msg> {
  readonly state: AmbientVoiceUiLifecycleState
  readonly roomConsentGranted: boolean
  readonly ringBufferChunkCount: number
  readonly cloudAudioBytesSentInTier1?: number | undefined
  readonly pendingToolActionCount?: number | undefined
  readonly operatorName?: string | undefined
  readonly onConfirmConsent?: Msg | undefined
  readonly onMuteAndPurge?: Msg | undefined
  readonly onEscalateDuplex?: Msg | undefined
  readonly className?: string | undefined
  readonly testIdPrefix?: string | undefined
}

/**
 * Ambient Room Voice Consent & Status Indicator (Operators Phase O6 — #14568).
 *
 * - Enforces explicit room consent confirmation before Tier-1 listening starts.
 * - Renders an unmistakable live Tier-1 Local vs. Tier-2 Duplex status indicator.
 * - Provides a 1-click Mute & Purge control that closes active sockets/mic and
 *   purges the in-memory rolling ring buffer.
 */
export const AmbientVoiceConsentIndicator = <Msg>(
  h: Html.H<Msg>,
  props: AmbientVoiceConsentIndicatorProps<Msg>
) => {
  const prefix = props.testIdPrefix ?? "ambient-voice"
  const rootClass = props.className
    ? `oa-ambient-voice-indicator ${props.className}`
    : "oa-ambient-voice-indicator"

  if (props.state === "dormant" || !props.roomConsentGranted) {
    return h.section
      .class(rootClass)
      .attrs({
        "aria-label": "Room voice consent",
        "data-ambient-state": "dormant",
        "data-room-consent": "false",
        "data-testid": `${prefix}-consent-banner`
      })
      .children(
        Alert(h, {
          color: "warning",
          title: "Room voice consent",
          description: "Confirm everyone in the room consents before local listening.",
          actions: Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            onClick: props.onConfirmConsent,
            attrs: { "data-testid": `${prefix}-confirm-consent-btn` },
            children: "Confirm consent"
          })
        })
      )
  }

  const isTier1 = props.state === "ambient_local_buffer"
  const isTools = props.state === "async_tool_handoff"
  const tierLabel = isTier1
    ? "Tier 1 · Local"
    : isTools
      ? "Tier 2 · Tools"
      : "Tier 2 · Duplex"
  const badgeColor = isTier1 ? "success" : isTools ? "warning" : "info"
  const cloudBytes = props.cloudAudioBytesSentInTier1 ?? 0
  const pendingTools = props.pendingToolActionCount ?? 0

  const detailText = isTier1
    ? `${cloudBytes} cloud bytes, ${props.ringBufferChunkCount} buffered`
    : isTools
      ? `${pendingTools} running`
      : "Live cloud voice"

  const prefixLabel =
    props.operatorName && props.operatorName.trim().length > 0
      ? `${props.operatorName.trim()} · ${detailText}`
      : detailText

  return h.section
    .class(rootClass)
    .attrs({
      role: "status",
      "aria-live": "polite",
      "aria-label": `${tierLabel} room voice active`,
      "data-ambient-state": props.state,
      "data-room-consent": "true",
      "data-testid": `${prefix}-status-banner`
    })
    .children(
      h.div.class("oa-ambient-voice-status").children(
        RingGlyph(
          h,
          isTier1
            ? { state: "semantic", tone: "ok", size: 12, label: "Tier 1 local listening" }
            : { state: "working", size: 12, label: tierLabel }
        ),
        Badge(h, {
          color: badgeColor,
          size: "sm",
          attrs: { "data-testid": `${prefix}-tier-badge` },
          children: tierLabel
        }),
        h.span
          .class("oa-ambient-voice-detail")
          .attrs({ "data-testid": `${prefix}-detail` })
          .children(prefixLabel)
      ),
      h.div.class("oa-ambient-voice-actions").children(
        isTier1 && props.onEscalateDuplex !== undefined
          ? Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              onClick: props.onEscalateDuplex,
              attrs: { "data-testid": `${prefix}-escalate-btn` },
              children: "Speak"
            })
          : null,
        Button(h, {
          color: "danger",
          variant: "outline",
          size: "sm",
          onClick: props.onMuteAndPurge,
          attrs: {
            "data-testid": `${prefix}-mute-purge-btn`,
            "aria-label": "Mute and purge voice buffer"
          },
          children: h.span
            .class("oa-ambient-voice-btn-label")
            .children(Icon(h, { name: "mic-off", size: 14 }), "Mute & purge")
        })
      )
    )
}
