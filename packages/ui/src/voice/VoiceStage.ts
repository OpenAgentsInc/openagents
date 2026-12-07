import type { Html } from "effect/ui/html"
import { GlyphTile } from "../GlyphTile.ts"
import type { IconName } from "../Icon.ts"
import { OpenAgentsMark } from "../icons/brand-marks.ts"
import { PanelHeader } from "../PanelHeader.ts"
import { PresenceOrb, type PresenceOrbState } from "../PresenceOrb.ts"
import type { UiSlot } from "../types.ts"

/**
 * The in-app voice stage (docs/design/DESIGN-SYSTEM.md §5.2).
 *
 * At rest it shows no words: the mark at the top left, the `PresenceOrb`, the
 * voice tile and `···`. Presets, the transcript and every other control live
 * in the panel that `···` opens. The orb announces its state to screen
 * readers.
 */
export interface VoiceStageTile<Msg> {
  readonly icon: IconName
  /** The accessible name: `Start voice`, `Mute`, `Unmute`. */
  readonly label: string
  readonly onPress?: Msg | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
}

export interface VoiceStageOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly state: PresenceOrbState
  /** 0 to 1: the input level while listening, the output level while speaking. */
  readonly level?: number | undefined
  /** What a screen reader hears for the current state. */
  readonly stateLabel?: string | undefined
  /** The voice tile: starts voice, then mutes and unmutes. */
  readonly voiceTile: VoiceStageTile<Msg>
  readonly moreOpen: boolean
  readonly onToggleMore: Msg
  /** One line under the orb for an error or a notice. Usually an `Alert`. */
  readonly notice?: UiSlot<Msg, R> | undefined
  /** The `···` panel. Shown while `moreOpen`. */
  readonly panel?: UiSlot<Msg, R> | undefined
  readonly testIdPrefix?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
}

export const VoiceStage = <Msg, R = never>(h: Html.H<Msg>, options: VoiceStageOptions<Msg, R>) => {
  const prefix = options.testIdPrefix ?? "app-voice"
  const section = h.section
    .class("oa-voice-stage-screen")
    .attrs({
      "aria-label": "Voice",
      "data-more-open": options.moreOpen ? "true" : "false",
      "data-testid": `${prefix}-screen`,
      ...options.attrs
    })
    .children(
      h.div
        .class("oa-voice-stage-mark")
        .children(OpenAgentsMark(h, { variant: "glyph", size: 20, className: "oa-voice-stage-mark-glyph" })),
      h.div.class("oa-voice-stage-center").children(
        PresenceOrb(h, {
          state: options.state,
          level: options.level,
          dimmed: options.moreOpen,
          size: 220,
          labels: options.stateLabel !== undefined ? { [options.state]: options.stateLabel } : undefined,
          testId: `${prefix}-orb`
        }),
        options.notice !== undefined && options.notice !== null
          ? h.div.class("oa-voice-stage-notice").children(options.notice)
          : null
      ),
      options.moreOpen && options.panel !== undefined ? options.panel : null,
      h.div.class("oa-voice-stage-tiles").children(
        GlyphTile(h, {
          icon: options.voiceTile.icon,
          label: options.voiceTile.label,
          activeAs: "current",
          disabled: options.voiceTile.disabled,
          onPress: options.voiceTile.onPress,
          className: "oa-voice-stage-voice-tile",
          testId: options.voiceTile.testId
        }),
        GlyphTile(h, {
          icon: "more-horizontal",
          label: "More",
          active: options.moreOpen,
          onPress: options.onToggleMore,
          className: "oa-voice-stage-more-tile",
          testId: `${prefix}-more-btn`
        })
      )
    )
  return options.key !== undefined ? section.key(options.key) : section
}

export interface VoicePanelOptions<Msg, R = never> {
  readonly onClose: Msg
  readonly testId?: string | undefined
  readonly children: ReadonlyArray<UiSlot<Msg, R>>
}

/** The `···` panel of the voice stage: glyph, one word, `×`, then rows. */
export const VoicePanel = <Msg, R = never>(h: Html.H<Msg>, options: VoicePanelOptions<Msg, R>) =>
  h.aside
    .class("oa-voice-panel")
    .attrs({ "aria-labelledby": "oa-voice-panel-title", "data-testid": options.testId })
    .children(
      PanelHeader(h, {
        icon: "audio-lines",
        title: "Voice",
        titleId: "oa-voice-panel-title",
        onClose: options.onClose
      }),
      h.div.class("oa-voice-panel-body").children(...options.children)
    )
