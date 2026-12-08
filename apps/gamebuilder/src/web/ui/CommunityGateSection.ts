/**
 * Concise Darklit UI controls for community & classroom world access gating.
 * Uses only existing `.gb-*` Darklit classes and `@openagentsinc/ui` primitives.
 */

import type { Html } from "effect/ui/html"
import { GlyphTile, RingGlyph } from "@openagentsinc/ui"
import type {
  AccessGateMode,
  AccessGatePolicy,
  CommunityProvider
} from "@openagentsinc/worlds"

const MODE_OPTIONS: ReadonlyArray<{ readonly mode: AccessGateMode; readonly label: string }> = [
  { mode: "open", label: "Open" },
  { mode: "invite_only", label: "Invite" },
  { mode: "allowlist", label: "Allowlist" },
  { mode: "community_role", label: "Community" },
  { mode: "classroom_roster", label: "Classroom" }
]

const PROVIDER_OPTIONS: ReadonlyArray<{ readonly provider: CommunityProvider; readonly label: string }> = [
  { provider: "twitch", label: "Twitch" },
  { provider: "youtube", label: "YouTube" },
  { provider: "patreon", label: "Patreon" },
  { provider: "google_classroom", label: "Classroom" }
]

export interface CommunityGateSectionProps<Msg> {
  readonly policy: AccessGatePolicy
  readonly targetInput: string
  readonly tierInput: string
  readonly handlesInput: string
  readonly onSelectMode: (mode: AccessGateMode) => Msg
  readonly onSelectProvider: (provider: CommunityProvider) => Msg
  readonly onTargetInput: (value: string) => Msg
  readonly onTierInput: (value: string) => Msg
  readonly onHandlesInput: (value: string) => Msg
  readonly onSaveGate: () => Msg
  readonly onRotateClassCode: () => Msg
  readonly onEndClass: () => Msg
  readonly onCopyClassCode: (code: string) => Msg
}

export const renderCommunityGateSection = <Msg>(
  h: Html.H<Msg>,
  props: CommunityGateSectionProps<Msg>
) => {
  const { policy } = props
  const showProvider = policy.mode === "community_role" || policy.mode === "classroom_roster"
  const showHandles = policy.mode === "allowlist" || policy.mode === "classroom_roster"
  const isClassroom = policy.mode === "classroom_roster"

  const modeBtn = (label: string, active: boolean, msg: Msg) =>
    h.button
      .class("gb-btn")
      .attrs({
        type: "button",
        "aria-pressed": active ? "true" : "false"
      })
      .on("click", msg)
      .children(label)

  return h.section.class("gb-section").children(
    h.h3.class("gb-section-title").children("Access gate"),
    h.div.class("gb-fields").children(
      MODE_OPTIONS.map((opt) =>
        modeBtn(opt.label, policy.mode === opt.mode, props.onSelectMode(opt.mode))
      )
    ),
    showProvider
      ? h.div.class("gb-fields").children(
          PROVIDER_OPTIONS.map((opt) =>
            modeBtn(opt.label, policy.provider === opt.provider, props.onSelectProvider(opt.provider))
          )
        )
      : null,
    showProvider
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "Channel or course", "aria-label": "Channel or course" })
            .value(props.targetInput)
            .on("input", ({ value }) => props.onTargetInput(value)),
          policy.mode === "community_role"
            ? h.input
                .class("gb-input")
                .attrs({ placeholder: "Tier", "aria-label": "Required tier" })
                .value(props.tierInput)
                .on("input", ({ value }) => props.onTierInput(value))
            : null
        )
      : null,
    showHandles
      ? h.div.class("gb-fields").children(
          h.input
            .class("gb-input")
            .attrs({ placeholder: "Handles", "aria-label": "Allowed handles" })
            .value(props.handlesInput)
            .on("input", ({ value }) => props.onHandlesInput(value))
        )
      : null,
    showProvider || showHandles
      ? h.div.class("gb-fields").children(
          h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onSaveGate())
            .children("Save gate")
        )
      : null,
    isClassroom
      ? h.div.class("gb-fields").children(
          policy.classCode
            ? h.div.class("gb-row").children(
                RingGlyph(h, { state: "semantic", tone: "ok", label: "Active" }),
                h.span.class("gb-row-label").children(policy.classCode),
                GlyphTile(h, {
                  icon: "copy",
                  label: "Copy code",
                  onPress: props.onCopyClassCode(policy.classCode)
                }) as unknown as Html.Element<Msg, never>
              )
            : null,
          h.button
            .class("gb-btn")
            .attrs({ type: "button" })
            .on("click", props.onRotateClassCode())
            .children("New code"),
          policy.classCode
            ? h.button
                .class("gb-btn")
                .attrs({ type: "button" })
                .on("click", props.onEndClass())
                .children("End class")
            : null
        )
      : null
  )
}
