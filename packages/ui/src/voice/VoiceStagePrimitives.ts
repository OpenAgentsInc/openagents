import type { Html } from "effect/ui/html"
import { Icon } from "../icons/index.ts"
import { Button, Input, LoadingIndicator } from "../primitives/index.ts"
import { RingGlyph } from "../RingGlyph.ts"

/**
 * Shared `@effect/ui` voice stage primitives consumed by both OpenAgents
 * Desktop/Workspace (`AppVoiceScreen.ts`) and public `openagents.com/sarah`
 * (`SarahPage.ts`).
 */

export interface VoiceUiTranscriptEntry {
  readonly id: string
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly final: boolean
  readonly timestampMs: number
}

export interface VoiceUiActionEntry {
  readonly id: string
  readonly toolName: string
  readonly title: string
  readonly summary: string
  readonly status: "running" | "done" | "error" | "cancelled" | "needs_approval"
  readonly targetView: string | null
  readonly targetProjectId: string | null
  readonly targetConversationId: string | null
}

export interface VoiceStageOrbProps {
  readonly orbState: string
  readonly inputLevel: number
  readonly outputLevel: number
  readonly isConnecting: boolean
  readonly muted: boolean
  readonly isSpeaking: boolean
  readonly heading: string
  readonly subtitle: string
  readonly testId?: string | undefined
}

export const VoiceStageOrb = <Msg>(h: Html.H<Msg>, props: VoiceStageOrbProps) => {
  const energy = Math.max(props.inputLevel, props.outputLevel)
  const orbStyle = `--oa-voice-level: ${energy.toFixed(3)}; --oa-voice-in-level: ${props.inputLevel.toFixed(3)}; --oa-voice-out-level: ${props.outputLevel.toFixed(3)};`

  return h.div
    .class("oa-voice-orb-section")
    .attrs({
      "data-voice-state": props.orbState,
      ...(props.testId ? { "data-testid": props.testId } : {}),
      style: orbStyle
    })
    .children(
      h.div.class("oa-voice-orb-wrap").children(
        h.div.class("oa-voice-orb-ring oa-voice-orb-ring-outer"),
        h.div.class("oa-voice-orb-ring oa-voice-orb-ring-inner"),
        h.div.class("oa-voice-orb").children(
          props.isConnecting
            ? LoadingIndicator(h, { size: 22 })
            : Icon(h, {
                name: props.muted ? "mic-off" : props.isSpeaking ? "volume-2" : "radio",
                size: 20
              })
        )
      ),
      h.div.class("oa-voice-orb-caption").children(
        h.div.class("oa-voice-orb-heading").children(props.heading),
        h.div.class("oa-voice-orb-subtitle").children(props.subtitle)
      )
    )
}

export interface VoiceActionRailProps<Msg> {
  readonly actions: ReadonlyArray<VoiceUiActionEntry>
  readonly maxVisible?: number | undefined
  readonly testIdPrefix?: string | undefined
  readonly onOpenTarget?:
    | ((target: {
        readonly view: string | null
        readonly projectId: string | null
        readonly conversationId: string | null
      }) => Msg)
    | undefined
}

export const VoiceActionRail = <Msg>(h: Html.H<Msg>, props: VoiceActionRailProps<Msg>) => {
  if (props.actions.length === 0) return null
  const prefix = props.testIdPrefix ?? "app-voice"
  const maxVisible = props.maxVisible ?? 6

  return h.div
    .class("oa-voice-actions")
    .attrs({ "data-testid": `${prefix}-actions` })
    .children(
      ...props.actions.slice(0, maxVisible).map((action) => {
        const hasTarget =
          Boolean(props.onOpenTarget) &&
          Boolean(action.targetProjectId || action.targetConversationId || action.targetView)
        return h.div
          .key(action.id)
          .class("oa-voice-action-card")
          .attrs({
            "data-testid": `${prefix}-action-${action.id}`,
            "data-status": action.status
          })
          .children(
            h.span.class("oa-voice-action-icon").children(
              RingGlyph(
                h,
                action.status === "running"
                  ? { state: "working", label: "Running" }
                  : action.status === "done"
                    ? { state: "semantic", tone: "ok", label: "Done" }
                    : action.status === "needs_approval"
                      ? { state: "semantic", tone: "warn", label: "Needs approval" }
                      : { state: "semantic", tone: "alert", label: "Stopped" }
              )
            ),
            h.div.class("oa-voice-action-copy").children(
              h.span.class("oa-voice-action-title").children(action.title),
              h.span.class("oa-voice-action-summary").children(action.summary)
            ),
            hasTarget && props.onOpenTarget
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  attrs: { "data-testid": `${prefix}-action-open-${action.id}` },
                  onClick: () =>
                    props.onOpenTarget!({
                      view: action.targetView,
                      projectId: action.targetProjectId,
                      conversationId: action.targetConversationId
                    }),
                  children: [h.span("Open"), Icon(h, { name: "arrow-right", size: 14 })]
                })
              : null
          )
      })
    )
}

export interface VoiceQuickPromptChip {
  readonly label: string
  readonly text: string
}

export interface LiveVoiceTranscriptProps<Msg> {
  readonly transcripts: ReadonlyArray<VoiceUiTranscriptEntry>
  readonly assistantSpeakerName: string
  readonly emptyLabel: string
  readonly showQuickChips?: boolean | undefined
  readonly quickChips?: ReadonlyArray<VoiceQuickPromptChip> | undefined
  readonly testIdPrefix?: string | undefined
  readonly onQuickPrompt?: ((text: string) => Msg) | undefined
}

export const LiveVoiceTranscript = <Msg>(h: Html.H<Msg>, props: LiveVoiceTranscriptProps<Msg>) => {
  const prefix = props.testIdPrefix ?? "app-voice"
  const chips = props.quickChips ?? []

  return h.div
    .class("oa-voice-transcript")
    .attrs({ "data-testid": `${prefix}-transcript` })
    .children(
      props.transcripts.length === 0
        ? h.div.class("oa-voice-transcript-empty").children(
            props.emptyLabel.trim().length > 0
              ? h.div.class("oa-voice-transcript-empty-label").children(props.emptyLabel)
              : null,
            props.showQuickChips && chips.length > 0 && props.onQuickPrompt
              ? h.div.class("oa-voice-chips").children(
                  ...chips.map((item, idx) =>
                    Button(h, {
                      key: `${prefix}-demo-chip-${idx}`,
                      size: "xs",
                      variant: "outline",
                      color: "secondary",
                      pill: true,
                      attrs: { "data-testid": `${prefix}-demo-chip-${idx}` },
                      onClick: () => props.onQuickPrompt!(item.text),
                      children: item.label
                    })
                  )
                )
              : null
          )
        : h.div.class("oa-voice-transcript-list").children(
            ...props.transcripts.map((entry) =>
              h.div
                .key(entry.id)
                .class(`oa-voice-turn oa-voice-turn-${entry.role}`)
                .attrs({
                  "data-role": entry.role,
                  "data-final": entry.final ? "true" : "false"
                })
                .children(
                  h.span.class("oa-voice-turn-speaker").children(
                    entry.role === "user"
                      ? "You"
                      : entry.role === "assistant"
                        ? props.assistantSpeakerName
                        : "Session"
                  ),
                  h.p.class("oa-voice-turn-text").children(entry.text)
                )
            )
          )
    )
}

export interface VoiceControlDockProps<Msg> {
  readonly isConnected: boolean
  readonly isConnecting: boolean
  readonly isSpeaking: boolean
  readonly muted: boolean
  readonly connectLabel: string
  readonly disconnectLabel?: string | undefined
  readonly promptDraft: string
  readonly promptPlaceholder: string
  readonly allowTextWhenDisconnected?: boolean | undefined
  readonly textBusy?: boolean | undefined
  readonly testIdPrefix?: string | undefined
  readonly onConnect: () => Msg
  readonly onDisconnect: () => Msg
  readonly onToggleMute: () => Msg
  readonly onInterrupt: () => Msg
  readonly onChangePromptDraft: (value: string) => Msg
  readonly onSendPrompt: () => Msg
}

export const VoiceControlDock = <Msg>(h: Html.H<Msg>, props: VoiceControlDockProps<Msg>) => {
  const prefix = props.testIdPrefix ?? "app-voice"
  const canType = Boolean(props.isConnected || props.allowTextWhenDisconnected)
  const canSend = canType && !props.textBusy && props.promptDraft.trim().length > 0

  return h.div.class("oa-voice-dock").children(
    h.div.class("oa-voice-dock-controls").children(
      props.isConnected
        ? Button(h, {
            size: "md",
            pill: true,
            variant: props.muted ? "solid" : "outline",
            color: props.muted ? "warning" : "secondary",
            attrs: { "data-testid": `${prefix}-mute-btn` },
            onClick: props.onToggleMute,
            children: [
              Icon(h, { name: props.muted ? "mic-off" : "mic", size: 16 }),
              h.span(props.muted ? "Unmute" : "Mute")
            ]
          })
        : null,
      props.isConnected && props.isSpeaking
        ? Button(h, {
            size: "md",
            pill: true,
            variant: "outline",
            color: "secondary",
            attrs: { "data-testid": `${prefix}-interrupt-btn` },
            onClick: props.onInterrupt,
            children: [Icon(h, { name: "stop", size: 14 }), h.span("Interrupt")]
          })
        : null,
      props.isConnected || props.isConnecting
        ? Button(h, {
            size: "md",
            pill: true,
            color: "danger",
            variant: "solid",
            attrs: { "data-testid": `${prefix}-disconnect-btn` },
            onClick: props.onDisconnect,
            children: [
              Icon(h, { name: "stop", size: 14 }),
              h.span(props.disconnectLabel ?? "End")
            ]
          })
        : Button(h, {
            size: "md",
            pill: true,
            color: "primary",
            variant: "solid",
            attrs: { "data-testid": `${prefix}-connect-btn` },
            onClick: props.onConnect,
            children: [Icon(h, { name: "mic", size: 16 }), h.span(props.connectLabel)]
          })
    ),
    h.div.class("oa-voice-dock-prompt").children(
      h.div.class("min-w-0 flex-1").children(
        Input(h, {
          size: "sm",
          pill: true,
          value: props.promptDraft,
          placeholder: props.promptPlaceholder,
          ariaLabel: "Send a message to Sarah",
          testId: `${prefix}-prompt-input`,
          disabled: !canType || Boolean(props.textBusy),
          onInput: (value) => props.onChangePromptDraft(value),
          onKeyDown: (ev) =>
            ev.key === "Enter" && !ev.composing && canSend ? props.onSendPrompt() : undefined
        })
      ),
      Button(h, {
        size: "sm",
        pill: true,
        color: "primary",
        loading: Boolean(props.textBusy),
        disabled: !canSend,
        attrs: { "data-testid": `${prefix}-prompt-send` },
        onClick: props.onSendPrompt,
        children: [Icon(h, { name: "arrow-up", size: 14 }), h.span("Send")]
      })
    )
  )
}
