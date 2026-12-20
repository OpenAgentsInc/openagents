import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbKbd,
  wbStageStyle,
  wbTopChromeStyle,
  wbTrafficLights
} from "./workbenchStyles.ts"

export const FloatingShellFocusSchema = Schema.Literals([
  "companion",
  "voice-hud",
  "mcp-pip",
  "browser-inspector"
])
export type FloatingShellFocus = typeof FloatingShellFocusSchema.Type

export const ScreenShareSourceSchema = Schema.Literals([
  "Entire Display",
  "Zed — openagents",
  "Simulator — iPhone 17"
])
export type ScreenShareSource = typeof ScreenShareSourceSchema.Type

export const BrowserTabIdSchema = Schema.Literals(["storybook", "linear", "docs"])
export type BrowserTabId = typeof BrowserTabIdSchema.Type

interface CompanionMessageItem {
  readonly id: string
  readonly role: "user" | "agent"
  readonly text: string
}

const CompanionMessageSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "agent"]),
  text: Schema.String
})

export const FloatingShellsProps = Schema.Struct({
  activeShell: FloatingShellFocusSchema,
  companionExpanded: Schema.Boolean,
  attachScreenshot: Schema.Boolean,
  micMuted: Schema.Boolean,
  screenShareSource: ScreenShareSourceSchema,
  regionHighlight: Schema.Boolean,
  pipPaused: Schema.Boolean,
  pipExpandedToPane: Schema.Boolean,
  manualBrowserControl: Schema.Boolean
})
export type FloatingShellsProps = typeof FloatingShellsProps.Type

const FloatingShellsModel = Schema.Struct({
  activeShell: FloatingShellFocusSchema,
  tickPhase: Schema.Number,

  // 1) Option+Space Floating Companion
  companionExpanded: Schema.Boolean,
  companionContextAttached: Schema.Boolean,
  companionScreenshot: Schema.Boolean,
  companionDraft: Schema.String,
  companionMessages: Schema.Array(CompanionMessageSchema),

  // 2) macOS Notch / Floating Voice & Screen-Share HUD
  micMuted: Schema.Boolean,
  screenShareSource: ScreenShareSourceSchema,
  sourcePickerOpen: Schema.Boolean,
  regionHighlight: Schema.Boolean,
  callEnded: Schema.Boolean,

  // 3) MCP Picture-in-Picture (PiP) Floating Card
  pipPaused: Schema.Boolean,
  pipExpandedToPane: Schema.Boolean,
  pipDismissed: Schema.Boolean,

  // 4) Embedded Browser / Computer-Use Inspector Bar
  browserTab: BrowserTabIdSchema,
  browserHistoryIdx: Schema.Number,
  browserReloadCount: Schema.Number,
  browserUrlDraft: Schema.String,
  agentPointerX: Schema.Number,
  agentPointerY: Schema.Number,
  manualControl: Schema.Boolean
})

const FloatingShellsMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  Ticked: {},
  SelectedShell: { shell: FloatingShellFocusSchema },

  // Companion
  ToggledCompanionExpanded: {},
  ToggledCompanionContext: {},
  ToggledCompanionScreenshot: {},
  UpdatedCompanionDraft: { value: Schema.String },
  SubmittedCompanionPrompt: {},

  // Voice & Screen-Share HUD
  ToggledMicMute: {},
  ToggledSourcePicker: {},
  PickedScreenShareSource: { source: ScreenShareSourceSchema },
  ToggledRegionHighlight: {},
  ToggledCallActive: {},

  // MCP PiP
  ToggledPipPause: {},
  ToggledPipExpandPane: {},
  DismissedPip: {},
  RestoredPip: {},

  // Browser Computer-Use Inspector
  SelectedBrowserTab: { tab: BrowserTabIdSchema },
  NavigatedBrowserHistory: { delta: Schema.Number },
  ReloadedBrowser: {},
  UpdatedBrowserUrl: { value: Schema.String },
  ToggledManualControl: {},
  SteppedAgentPointer: { x: Schema.Number, y: Schema.Number }
})

const BROWSER_TABS: Record<
  BrowserTabId,
  {
    readonly label: string
    readonly url: string
    readonly secure: boolean
    readonly title: string
    readonly subtitle: string
    readonly defaultPointer: readonly [number, number]
  }
> = {
  storybook: {
    label: "localhost:6006",
    url: "http://localhost:6006/?path=/story/workbench-chrome--split",
    secure: true,
    title: "Darklit v2 Effect UI Workbench · Canvas",
    subtitle: "Inspecting <div role='separator' aria-valuenow='50'> (16px sash)",
    defaultPointer: [642, 318]
  },
  linear: {
    label: "Linear #14935",
    url: "https://linear.app/openagents/issue/OA-14935/bucket-3-workbench-organisms",
    secure: true,
    title: "OA-14935 · Desktop Workbench & Agentic Organisms",
    subtitle: "Status: In Progress · Assigned: Workbench Builder · 5/5 suites",
    defaultPointer: [488, 224]
  },
  docs: {
    label: "Docs",
    url: "https://docs.openagents.com/effect-ui/html-components",
    secure: true,
    title: "Effect UI HTML Components & Subscriptions",
    subtitle: "Pure MVU architecture with deterministic event streams",
    defaultPointer: [716, 392]
  }
}

const INITIAL_COMPANION_MESSAGES: ReadonlyArray<CompanionMessageItem> = [
  {
    id: "m1",
    role: "user",
    text: "Why does Surface.renderFrame allocate on resize in Ghostty · main.zig?"
  },
  {
    id: "m2",
    role: "agent",
    text: "In src/main.zig:98, glyph_atlas.ensureTotalCapacity runs before checking same_dimensions. Guarding on (new_px == self.px) skips the realloc."
  }
]

export const FloatingShells = Html.component({
  name: "FloatingShells",
  props: FloatingShellsProps,
  model: FloatingShellsModel,
  message: FloatingShellsMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    activeShell: props.activeShell,
    tickPhase: 0,
    companionExpanded: props.companionExpanded,
    companionContextAttached: true,
    companionScreenshot: props.attachScreenshot,
    companionDraft: "",
    companionMessages: [...INITIAL_COMPANION_MESSAGES],
    micMuted: props.micMuted,
    screenShareSource: props.screenShareSource,
    sourcePickerOpen: false,
    regionHighlight: props.regionHighlight,
    callEnded: false,
    pipPaused: props.pipPaused,
    pipExpandedToPane: props.pipExpandedToPane,
    pipDismissed: false,
    browserTab: "storybook",
    browserHistoryIdx: 2,
    browserReloadCount: 0,
    browserUrlDraft: BROWSER_TABS.storybook.url,
    agentPointerX: 642,
    agentPointerY: 318,
    manualControl: props.manualBrowserControl
  }),
  subscriptions: ({ model, props }) => {
    const subs: Array<Subscription.Subscription<typeof FloatingShellsMessage.Type>> = [
      Subscription.make(
        "sync-floating-shells-props",
        [
          props.activeShell,
          props.companionExpanded,
          props.attachScreenshot,
          props.micMuted,
          props.screenShareSource,
          props.regionHighlight,
          props.pipPaused,
          props.pipExpandedToPane,
          props.manualBrowserControl
        ],
        () => Stream.make(FloatingShellsMessage.SyncedFromProps())
      )
    ]
    const needsLiveTick =
      (model.activeShell === "voice-hud" && !model.micMuted && !model.callEnded) ||
      (model.activeShell === "mcp-pip" && !model.pipPaused && !model.pipDismissed)
    if (needsLiveTick) {
      subs.push(
        Subscription.make(
          "live-hud-pip-tick",
          Stream.tick("350 millis").pipe(Stream.as(FloatingShellsMessage.Ticked()))
        )
      )
    }
    return subs
  },
  update: {
    SyncedFromProps: ($) =>
      $.evolve({
        activeShell: $.props.activeShell,
        companionExpanded: $.props.companionExpanded,
        companionScreenshot: $.props.attachScreenshot,
        micMuted: $.props.micMuted,
        screenShareSource: $.props.screenShareSource,
        regionHighlight: $.props.regionHighlight,
        pipPaused: $.props.pipPaused,
        pipExpandedToPane: $.props.pipExpandedToPane,
        manualControl: $.props.manualBrowserControl
      }),
    Ticked: ($) => $.evolve({ tickPhase: ($.model.tickPhase + 1) % 1000 }),
    SelectedShell: ($, { shell }) => $.evolve({ activeShell: shell }),

    ToggledCompanionExpanded: ($) =>
      $.evolve({ companionExpanded: !$.model.companionExpanded }),
    ToggledCompanionContext: ($) =>
      $.evolve({ companionContextAttached: !$.model.companionContextAttached }),
    ToggledCompanionScreenshot: ($) =>
      $.evolve({
        companionScreenshot: !$.model.companionScreenshot,
        companionExpanded: true
      }),
    UpdatedCompanionDraft: ($, { value }) => $.evolve({ companionDraft: value }),
    SubmittedCompanionPrompt: ($) => {
      const prompt = $.model.companionDraft.trim()
      if (prompt.length === 0) {
        return $.evolve({ companionExpanded: true })
      }
      const nextCount = $.model.companionMessages.length + 1
      const ctxNote = $.model.companionContextAttached ? "Ghostty · main.zig" : "no window chip"
      const shotNote = $.model.companionScreenshot ? " + 1440×900 capture" : ""
      return $.evolve({
        companionExpanded: true,
        companionDraft: "",
        companionMessages: [
          ...$.model.companionMessages,
          { id: `u-${nextCount}`, role: "user", text: prompt },
          {
            id: `a-${nextCount}`,
            role: "agent",
            text: `Inspected [${ctxNote}${shotNote}]: patched frame resize guard in 14ms with zero heap churn.`
          }
        ]
      })
    },

    ToggledMicMute: ($) => $.evolve({ micMuted: !$.model.micMuted }),
    ToggledSourcePicker: ($) => $.evolve({ sourcePickerOpen: !$.model.sourcePickerOpen }),
    PickedScreenShareSource: ($, { source }) =>
      $.evolve({ screenShareSource: source, sourcePickerOpen: false }),
    ToggledRegionHighlight: ($) =>
      $.evolve({ regionHighlight: !$.model.regionHighlight }),
    ToggledCallActive: ($) =>
      $.evolve({ callEnded: !$.model.callEnded, sourcePickerOpen: false }),

    ToggledPipPause: ($) => $.evolve({ pipPaused: !$.model.pipPaused }),
    ToggledPipExpandPane: ($) =>
      $.evolve({ pipExpandedToPane: !$.model.pipExpandedToPane, pipDismissed: false }),
    DismissedPip: ($) => $.evolve({ pipDismissed: true, pipExpandedToPane: false }),
    RestoredPip: ($) => $.evolve({ pipDismissed: false }),

    SelectedBrowserTab: ($, { tab }) => {
      const spec = BROWSER_TABS[tab]
      return $.evolve({
        browserTab: tab,
        browserUrlDraft: spec.url,
        agentPointerX: spec.defaultPointer[0],
        agentPointerY: spec.defaultPointer[1]
      })
    },
    NavigatedBrowserHistory: ($, { delta }) =>
      $.evolve({
        browserHistoryIdx: Math.max(1, Math.min(6, $.model.browserHistoryIdx + delta))
      }),
    ReloadedBrowser: ($) =>
      $.evolve({ browserReloadCount: $.model.browserReloadCount + 1 }),
    UpdatedBrowserUrl: ($, { value }) => $.evolve({ browserUrlDraft: value }),
    ToggledManualControl: ($) => $.evolve({ manualControl: !$.model.manualControl }),
    SteppedAgentPointer: ($, { x, y }) =>
      $.evolve({ agentPointerX: x, agentPointerY: y })
  },
  view: (h, model) =>
    h.div
      .attrs({ "data-testid": "floating-shells-root" })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "12px"
      })
      .children(
        // Top Shell Switcher Bar
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: "10px",
            backgroundColor: WB_COLORS.surface0,
            border: `1px solid ${WB_COLORS.hairline}`
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
              wbBadge(h, {
                label: "Floating Companion · Notch HUD · MCP PiP · Browser Handoff",
                tone: "info",
                ring: { state: "working" }
              })
            ),
            h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
              (
                [
                  { id: "companion", label: "⌥Space Companion", icon: "command" },
                  { id: "voice-hud", label: "Notch Voice & Share HUD", icon: "mic" },
                  { id: "mcp-pip", label: "MCP PiP Telemetry", icon: "picture-in-picture" },
                  { id: "browser-inspector", label: "Browser Take Control", icon: "mouse-pointer" }
                ] as const
              ).map((tab) =>
                h.button
                  .key(tab.id)
                  .attrs({
                    type: "button",
                    "data-testid": `shell-tab-${tab.id}`,
                    "aria-pressed": `${model.activeShell === tab.id}`
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.activeShell === tab.id ? "primary" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", FloatingShellsMessage.SelectedShell({ shell: tab.id }))
                  .children(Icon(h, { name: tab.icon, size: 14 }), tab.label)
              )
            )
          ),

        // Render active shell stage
        model.activeShell === "companion"
          ? renderOptionSpaceCompanionStage(h, model)
          : model.activeShell === "voice-hud"
            ? renderFloatingVoiceHudStage(h, model)
            : model.activeShell === "mcp-pip"
              ? renderMcpPipStage(h, model)
              : renderBrowserInspectorStage(h, model)
      )
})

const renderOptionSpaceCompanionStage = (
  h: Html.H<typeof FloatingShellsMessage.Type>,
  model: typeof FloatingShellsModel.Type
) =>
  h.div
    .attrs({ "data-testid": "option-space-companion-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "560px",
      position: "relative",
      background:
        "radial-gradient(circle at 50% 18%, rgba(122, 162, 196, 0.08), rgba(0, 0, 0, 0) 56%), #000000"
    })
    .children(
      // Simulated background macOS active window (Ghostty · main.zig)
      h.div
        .style({
          margin: "24px",
          padding: "16px",
          borderRadius: "10px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${WB_COLORS.hairline}`,
          opacity: model.companionExpanded ? "0.52" : "0.82",
          transition: "opacity 180ms ease",
          fontFamily: WB_FONTS.mono,
          fontSize: "12px",
          color: WB_COLORS.inkMuted
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "10px"
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                wbTrafficLights(h),
                h.span.style({ color: WB_COLORS.inkBody }).children("Ghostty — src/main.zig (Active macOS Window)")
              ),
              wbBadge(h, { label: "PID 48219 · Metal 120Hz", mono: true })
            ),
          h.pre
            .style({ margin: "0", lineHeight: "1.6", overflowX: "auto" })
            .children(
              [
                "96 │ pub fn renderFrame(self: *Surface, new_px: Size) !void {",
                "97 │     // Active selection attached via Accessibility / CGWindowList",
                "98 │     try self.glyph_atlas.ensureTotalCapacity(new_px.area());",
                "99 │     try self.metal_pass.encode(self.command_queue);",
                "100│ }"
              ].join("\n")
            )
        ),

      // Floating Spotlight-style Option+Space Companion Overlay
      h.div
        .style({
          position: "relative",
          margin: "8px auto 28px",
          width: model.companionExpanded ? "660px" : "520px",
          maxWidth: "calc(100% - 32px)",
          borderRadius: model.companionExpanded ? "14px" : "999px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${WB_COLORS.hairlineStrong}`,
          padding: model.companionExpanded ? "12px 14px" : "8px 14px",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
          transition: "all 180ms cubic-bezier(0.22, 1, 0.36, 1)"
        })
        .children(
          // Top Spotlight Input Pill Row
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "10px"
            })
            .children(
              RingGlyph(h, {
                state: model.companionExpanded ? "working" : "mark",
                size: 14,
                decorative: true
              }),
              h.input
                .attrs({
                  type: "text",
                  "aria-label": "Ask anything about Ghostty · main.zig",
                  placeholder: "Ask anything about Ghostty · main.zig",
                  "data-testid": "companion-spotlight-input"
                })
                .style({
                  flex: "1",
                  backgroundColor: "transparent",
                  border: "none",
                  outline: "none",
                  color: WB_COLORS.inkPrimary,
                  fontFamily: WB_FONTS.sans,
                  fontSize: "14px"
                })
                .value(model.companionDraft)
                .on("focus", () =>
                  !model.companionExpanded
                    ? FloatingShellsMessage.ToggledCompanionExpanded()
                    : undefined
                )
                .on("input", ({ value }) =>
                  FloatingShellsMessage.UpdatedCompanionDraft({ value })
                )
                .on(
                  "keydown",
                  ({ key, composing }) => {
                    if (composing) return undefined
                    if (key === "Enter") return FloatingShellsMessage.SubmittedCompanionPrompt()
                    if (key === "Escape" && model.companionExpanded) {
                      return FloatingShellsMessage.ToggledCompanionExpanded()
                    }
                    return undefined
                  },
                  { preventDefault: true }
                ),
              wbKbd(h, "⌥ Space"),
              h.button
                .attrs({
                  type: "button",
                  "data-testid": "companion-expand-toggle"
                })
                .style(wbButtonStyle({ variant: "subtle", compact: true }))
                .on("click", FloatingShellsMessage.ToggledCompanionExpanded())
                .children(
                  Icon(h, {
                    name: model.companionExpanded ? "minimize-2" : "maximize-2",
                    size: 14
                  }),
                  model.companionExpanded ? "Collapse" : "Expand"
                )
            ),

          // Context Chip & Screenshot Toggle Row
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              flexWrap: "wrap",
              paddingTop: "6px",
              borderTop: `1px solid ${WB_COLORS.hairline}`
            })
            .children(
              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                h.button
                  .attrs({
                    type: "button",
                    "data-testid": "companion-window-chip"
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.companionContextAttached ? "ok" : "subtle",
                      compact: true,
                      mono: true
                    })
                  )
                  .on("click", FloatingShellsMessage.ToggledCompanionContext())
                  .children(
                    Icon(h, { name: "terminal", size: 14 }),
                    model.companionContextAttached
                      ? "Ghostty · main.zig:96-100 ×"
                      : "+ Attach Ghostty · main.zig"
                  ),
                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": `${model.companionScreenshot}`,
                    "data-testid": "companion-screenshot-toggle"
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.companionScreenshot ? "ultra" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", FloatingShellsMessage.ToggledCompanionScreenshot())
                  .children(
                    Icon(h, { name: "camera", size: 14 }),
                    model.companionScreenshot ? "Window Screenshot: ON" : "Attach Screenshot"
                  )
              ),
              h.button
                .attrs({ type: "button", "data-testid": "companion-send-btn" })
                .style(wbButtonStyle({ variant: "primary", compact: true }))
                .on("click", FloatingShellsMessage.SubmittedCompanionPrompt())
                .children(Icon(h, { name: "corner-down-left", size: 14 }), "Ask")
            ),

          // Expanded Mini-Conversation + Live Screenshot Preview
          model.companionExpanded
            ? h.div
                .attrs({ "data-testid": "companion-mini-conversation" })
                .style({
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  paddingTop: "6px",
                  borderTop: `1px solid ${WB_COLORS.hairline}`
                })
                .children(
                  model.companionScreenshot
                    ? h.div
                        .style({
                          padding: "8px 10px",
                          borderRadius: "8px",
                          backgroundColor: WB_COLORS.surface1,
                          border: `1px solid ${WB_COLORS.ultraBorder}`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px"
                        })
                        .children(
                          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                            Icon(h, { name: "image", size: 16 }),
                            h.div.children(
                              h.div
                                .style({ fontSize: "12px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                                .children("Captured CGWindow #419 · Ghostty (1440×900 Retina)"),
                              h.div
                                .style({ fontSize: "11px", color: WB_COLORS.inkMuted })
                                .children("Vision tokens: 760 · Cropped to active split pane")
                            )
                          ),
                          wbBadge(h, { label: "PNG · 142 KB", tone: "ultra", mono: true })
                        )
                    : null,

                  h.div
                    .style({
                      maxHeight: "220px",
                      overflowY: "auto",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px"
                    })
                    .children(
                      model.companionMessages.map((msg) =>
                        h.div
                          .key(msg.id)
                          .style({
                            alignSelf: msg.role === "user" ? "flex-end" : "stretch",
                            maxWidth: msg.role === "user" ? "84%" : "100%",
                            padding: "8px 11px",
                            borderRadius: "9px",
                            backgroundColor:
                              msg.role === "user" ? WB_COLORS.surface2 : WB_COLORS.surface1,
                            border: `1px solid ${WB_COLORS.hairline}`,
                            color: msg.role === "user" ? WB_COLORS.inkPrimary : WB_COLORS.inkBody,
                            fontSize: "12.5px"
                          })
                          .children(msg.text)
                      )
                    )
                )
            : null
        )
    )

const renderFloatingVoiceHudStage = (
  h: Html.H<typeof FloatingShellsMessage.Type>,
  model: typeof FloatingShellsModel.Type
) => {
  const barSeeds = [0.35, 0.72, 0.95, 0.58, 0.84, 0.44, 0.91, 0.62, 0.38]
  const barHeights = barSeeds.map((seed, idx) => {
    if (model.micMuted || model.callEnded) return 4
    const wave = Math.sin((model.tickPhase + idx * 1.3) * 0.85)
    return Math.round(6 + (seed * 12 + (wave + 1) * 4))
  })

  return h.div
    .attrs({ "data-testid": "floating-voice-hud-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "540px",
      position: "relative",
      alignItems: "center",
      padding: "0 20px 24px"
    })
    .children(
      // macOS Notch / Dynamic Island Floating Voice & Screen-Share HUD
      h.div
        .attrs({ "data-testid": "macos-notch-voice-hud" })
        .style({
          marginTop: "0",
          width: "680px",
          maxWidth: "100%",
          borderBottomLeftRadius: "18px",
          borderBottomRightRadius: "18px",
          backgroundColor: WB_COLORS.surface0,
          borderLeft: `1px solid ${WB_COLORS.hairlineStrong}`,
          borderRight: `1px solid ${WB_COLORS.hairlineStrong}`,
          borderBottom: `1px solid ${WB_COLORS.hairlineStrong}`,
          padding: "10px 16px 12px",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
          zIndex: "30"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap"
            })
            .children(
              // Left: Live animated audio level bars + voice status
              h.div.style({ display: "flex", alignItems: "center", gap: "10px" }).children(
                RingGlyph(h, {
                  state: model.callEnded ? "idle" : model.micMuted ? "semantic" : "working",
                  tone: model.micMuted ? "warn" : "ok",
                  size: 12
                }),
                h.div
                  .attrs({
                    "aria-label": model.micMuted ? "Microphone muted" : "Live audio level bars",
                    "data-testid": "voice-hud-audio-bars"
                  })
                  .style({
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "3px",
                    height: "24px",
                    padding: "0 6px",
                    borderRadius: "6px",
                    backgroundColor: WB_COLORS.void,
                    border: `1px solid ${WB_COLORS.hairline}`
                  })
                  .children(
                    barHeights.map((px, idx) =>
                      h.span
                        .key(`bar-${idx}`)
                        .style({
                          width: "3px",
                          height: `${px}px`,
                          borderRadius: "999px",
                          backgroundColor: model.micMuted
                            ? WB_COLORS.inkFaint
                            : idx % 3 === 0
                              ? WB_COLORS.ok
                              : WB_COLORS.inkPrimary,
                          transition: "height 220ms ease"
                        })
                    )
                  ),
                h.div.children(
                  h.div
                    .style({ fontSize: "12.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                    .children(
                      model.callEnded
                        ? "Voice Pair Session Ended"
                        : model.micMuted
                          ? "Mic Muted · Agent Listening Paused"
                          : "Live Voice · Psionic Realtime 24kHz"
                    ),
                  h.div
                    .style({ fontSize: "11px", color: WB_COLORS.inkMuted, fontFamily: WB_FONTS.mono })
                    .children(`Sharing: ${model.screenShareSource}`)
                )
              ),

              // Right: Mic mute, Source selector, Region highlight toggle, End-call pill
              h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": `${model.micMuted}`,
                    "data-testid": "voice-hud-mute-btn"
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.micMuted ? "warn" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", FloatingShellsMessage.ToggledMicMute())
                  .children(
                    Icon(h, { name: model.micMuted ? "mic-off" : "mic", size: 14 }),
                    model.micMuted ? "Unmute" : "Mute"
                  ),

                h.button
                  .attrs({
                    type: "button",
                    "aria-expanded": `${model.sourcePickerOpen}`,
                    "data-testid": "voice-hud-source-btn"
                  })
                  .style(
                    wbButtonStyle({
                      variant: "subtle",
                      compact: true,
                      active: model.sourcePickerOpen
                    })
                  )
                  .on("click", FloatingShellsMessage.ToggledSourcePicker())
                  .children(
                    Icon(h, { name: "monitor", size: 14 }),
                    model.screenShareSource,
                    Icon(h, { name: "chevron-down", size: 14 })
                  ),

                h.button
                  .attrs({
                    type: "button",
                    "aria-pressed": `${model.regionHighlight}`,
                    "data-testid": "voice-hud-region-btn"
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.regionHighlight ? "ok" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", FloatingShellsMessage.ToggledRegionHighlight())
                  .children(
                    Icon(h, { name: "crosshair", size: 14 }),
                    model.regionHighlight ? "Region: ON" : "Region"
                  ),

                h.button
                  .attrs({
                    type: "button",
                    "data-testid": "voice-hud-end-call-pill"
                  })
                  .style({
                    ...wbButtonStyle({
                      variant: model.callEnded ? "ok" : "alert",
                      compact: true
                    }),
                    borderRadius: "999px",
                    padding: "4px 11px"
                  })
                  .on("click", FloatingShellsMessage.ToggledCallActive())
                  .children(
                    Icon(h, { name: model.callEnded ? "play" : "stop", size: 14 }),
                    model.callEnded ? "Reconnect Voice" : "End Call"
                  )
              )
            ),

          // Screen-share source picker tray
          model.sourcePickerOpen
            ? h.div
                .attrs({ "data-testid": "screen-share-source-picker" })
                .style({
                  display: "grid",
                  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                  gap: "8px",
                  paddingTop: "8px",
                  borderTop: `1px solid ${WB_COLORS.hairline}`
                })
                .children(
                  (
                    [
                      {
                        source: "Entire Display" as const,
                        res: "3456×2234 · Display 1",
                        icon: "monitor" as const
                      },
                      {
                        source: "Zed — openagents" as const,
                        res: "1720×1140 · Window #812",
                        icon: "code" as const
                      },
                      {
                        source: "Simulator — iPhone 17" as const,
                        res: "402×874 · iOS 19.2",
                        icon: "smartphone" as const
                      }
                    ]
                  ).map((item) => {
                    const selected = model.screenShareSource === item.source
                    return h.button
                      .key(item.source)
                      .attrs({ type: "button" })
                      .style({
                        padding: "8px 10px",
                        borderRadius: "8px",
                        backgroundColor: selected ? WB_COLORS.surface2 : WB_COLORS.surface1,
                        border: `1px solid ${
                          selected ? WB_COLORS.okBorder : WB_COLORS.hairline
                        }`,
                        color: WB_COLORS.inkPrimary,
                        textAlign: "left",
                        cursor: "pointer",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px"
                      })
                      .on("click", () =>
                        FloatingShellsMessage.PickedScreenShareSource({ source: item.source })
                      )
                      .children(
                        h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                          Icon(h, { name: item.icon, size: 14 }),
                          h.span.style({ fontSize: "12px", fontWeight: "600" }).children(item.source)
                        ),
                        h.span
                          .style({ fontSize: "10.5px", fontFamily: WB_FONTS.mono, color: WB_COLORS.inkMuted })
                          .children(item.res)
                      )
                  })
                )
            : null
        ),

      // Simulated Shared Screen Canvas with Region-Highlight Overlay
      h.div
        .style({
          marginTop: "24px",
          width: "100%",
          maxWidth: "880px",
          flex: "1",
          borderRadius: "12px",
          backgroundColor: WB_COLORS.surface0,
          border: `1px solid ${WB_COLORS.hairline}`,
          padding: "20px",
          position: "relative",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between"
            })
            .children(
              wbBadge(h, {
                label: `Live Capture · ${model.screenShareSource}`,
                tone: "ok",
                icon: "eye"
              }),
              wbBadge(h, {
                label: model.regionHighlight ? "Bounding Region 640×420 Locked" : "Full Frame Stream",
                tone: model.regionHighlight ? "ok" : "neutral",
                mono: true
              })
            ),

          // Region highlight dashed box
          h.div
            .style({
              margin: "18px auto",
              width: "82%",
              padding: "20px",
              borderRadius: "10px",
              backgroundColor: WB_COLORS.surface1,
              border: model.regionHighlight
                ? `1.5px dashed ${WB_COLORS.ok}`
                : `1px solid ${WB_COLORS.hairline}`,
              position: "relative"
            })
            .children(
              model.regionHighlight
                ? h.span
                    .style({
                      position: "absolute",
                      top: "-10px",
                      left: "12px",
                      padding: "1px 7px",
                      borderRadius: "4px",
                      backgroundColor: WB_COLORS.void,
                      border: `1px solid ${WB_COLORS.okBorder}`,
                      color: WB_COLORS.ok,
                      fontFamily: WB_FONTS.mono,
                      fontSize: "10.5px"
                    })
                    .children("Agent Vision Crop · (180, 112) → 640×420 @ 2fps")
                : null,
              h.div
                .style({ fontFamily: WB_FONTS.mono, fontSize: "12px", color: WB_COLORS.inkPrimary })
                .children(
                  model.screenShareSource === "Simulator — iPhone 17"
                    ? "iOS Simulator · VoiceOrbView.swift — FrameTime 4.1ms (ProMotion 120Hz)"
                    : model.screenShareSource === "Zed — openagents"
                      ? "packages/agent/src/VoiceSession.ts:204 — WebRTC Opus + ScreenRegionTrack"
                      : "macOS Desktop · Display 1 — Zed + Ghostty + iOS Simulator visible"
                )
            ),

          h.div
            .style({ fontSize: "12px", color: WB_COLORS.inkMuted, textAlign: "center" })
            .children(
              "Toggle Mute, switch between Entire Display / Zed / Simulator, or toggle Region Highlight to inspect live HUD state."
            )
        )
    )
}

const renderMcpPipStage = (
  h: Html.H<typeof FloatingShellsMessage.Type>,
  model: typeof FloatingShellsModel.Type
) => {
  const throughput = 142 + ((model.tickPhase * 7) % 24)
  const edgeLatency = 18 + ((model.tickPhase * 3) % 9)
  const passedChecks = Math.min(12, 9 + (model.tickPhase % 4))

  return h.div
    .attrs({ "data-testid": "mcp-pip-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "540px",
      position: "relative"
    })
    .children(
      h.header.style(wbTopChromeStyle).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
          wbTrafficLights(h),
          h.span
            .style({ color: WB_COLORS.inkPrimary, fontWeight: "600" })
            .children("Workspace Main Thread · Coding Session"),
          wbBadge(h, { label: "mcp://psionic-deploy/prod-412", tone: "info", mono: true })
        ),
        model.pipDismissed
          ? h.button
              .attrs({ type: "button", "data-testid": "restore-pip-btn" })
              .style(wbButtonStyle({ variant: "primary", compact: true }))
              .on("click", FloatingShellsMessage.RestoredPip())
              .children(Icon(h, { name: "picture-in-picture", size: 14 }), "Restore PiP Widget")
          : wbBadge(h, {
              label: model.pipExpandedToPane ? "Docked Full Pane" : "Pinned Floating PiP",
              tone: model.pipPaused ? "warn" : "ok"
            })
      ),

      h.div
        .style({
          flex: "1",
          display: "flex",
          position: "relative",
          padding: "20px",
          gap: "16px"
        })
        .children(
          // Underlying coding workspace
          h.div
            .style({
              flex: "1",
              padding: "16px",
              borderRadius: "10px",
              backgroundColor: WB_COLORS.surface0,
              border: `1px solid ${WB_COLORS.hairline}`,
              display: "flex",
              flexDirection: "column",
              gap: "10px"
            })
            .children(
              h.div
                .style({ fontSize: "13px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                .children("Agent continues editing while MCP Telemetry stays pinned in PiP"),
              h.div
                .style({ fontSize: "12.5px", color: WB_COLORS.inkBody })
                .children(
                  "MCP Apps can project a compact Picture-in-Picture telemetry card above workspace chrome so long deployments, GPU eval runs, and canary rollouts remain visible without stealing editor width."
                )
            ),

          // MCP PiP Card (either Floating Bottom-Right OR Expanded to Docked Pane)
          !model.pipDismissed
            ? h.aside
                .attrs({
                  "aria-label": "MCP Picture-in-Picture Telemetry",
                  "data-testid": "mcp-pip-card",
                  "data-mode": model.pipExpandedToPane ? "pane" : "floating"
                })
                .style(
                  model.pipExpandedToPane
                    ? {
                        width: "440px",
                        borderRadius: "10px",
                        backgroundColor: WB_COLORS.surface1,
                        border: `1px solid ${WB_COLORS.hairlineStrong}`,
                        padding: "14px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "12px"
                      }
                    : {
                        position: "absolute",
                        right: "28px",
                        bottom: "28px",
                        width: "360px",
                        borderRadius: "12px",
                        backgroundColor: WB_COLORS.surface0,
                        border: `1px solid ${WB_COLORS.hairlineStrong}`,
                        padding: "12px 14px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px",
                        zIndex: "25"
                      }
                )
                .children(
                  // PiP Header + Controls
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px"
                    })
                    .children(
                      h.div.style({ display: "flex", alignItems: "center", gap: "7px" }).children(
                        RingGlyph(h, {
                          state: model.pipPaused ? "semantic" : "working",
                          tone: model.pipPaused ? "warn" : "ok",
                          size: 10
                        }),
                        h.span
                          .style({
                            fontSize: "12.5px",
                            fontWeight: "600",
                            color: WB_COLORS.inkPrimary
                          })
                          .children("Prod Canary #412 · MCP PiP")
                      ),
                      wbBadge(h, {
                        label: model.pipPaused ? "Feed Paused" : "LIVE",
                        tone: model.pipPaused ? "warn" : "ok",
                        mono: true
                      })
                    ),

                  // Live Telemetry Metrics Grid
                  h.div
                    .style({
                      display: "grid",
                      gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                      gap: "8px"
                    })
                    .children(
                      (
                        [
                          { label: "CI Checks", val: `${passedChecks}/12`, color: WB_COLORS.ok },
                          { label: "KV Decode", val: `${throughput} tok/s`, color: WB_COLORS.inkPrimary },
                          { label: "Edge p95", val: `${edgeLatency}ms`, color: WB_COLORS.info }
                        ] as const
                      ).map((metric) =>
                        h.div
                          .key(metric.label)
                          .style({
                            padding: "7px 8px",
                            borderRadius: "7px",
                            backgroundColor: WB_COLORS.void,
                            border: `1px solid ${WB_COLORS.hairline}`
                          })
                          .children(
                            h.div
                              .style({ fontSize: "10.5px", color: WB_COLORS.inkMuted })
                              .children(metric.label),
                            h.div
                              .style({
                                fontFamily: WB_FONTS.mono,
                                fontSize: "12.5px",
                                fontWeight: "600",
                                color: metric.color,
                                marginTop: "2px"
                              })
                              .children(metric.val)
                          )
                      )
                    ),

                  // Tail log
                  h.div
                    .style({
                      padding: "8px 10px",
                      borderRadius: "7px",
                      backgroundColor: WB_COLORS.void,
                      border: `1px solid ${WB_COLORS.hairline}`,
                      fontFamily: WB_FONTS.mono,
                      fontSize: "11px",
                      color: WB_COLORS.inkBody
                    })
                    .children(
                      `[tick ${model.tickPhase}] region=iad-1 · traffic_shift=25% · 0 errors`
                    ),

                  // Action Bar: Expand to pane | Pause live feed | Dismiss
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      flexWrap: "wrap"
                    })
                    .children(
                      h.button
                        .attrs({
                          type: "button",
                          "data-testid": "pip-expand-pane-btn"
                        })
                        .style(wbButtonStyle({ variant: "subtle", compact: true }))
                        .on("click", FloatingShellsMessage.ToggledPipExpandPane())
                        .children(
                          Icon(h, {
                            name: model.pipExpandedToPane ? "minimize-2" : "maximize-2",
                            size: 14
                          }),
                          model.pipExpandedToPane ? "Float as PiP" : "Expand to pane"
                        ),
                      h.div.style({ display: "flex", gap: "6px" }).children(
                        h.button
                          .attrs({
                            type: "button",
                            "data-testid": "pip-pause-feed-btn"
                          })
                          .style(
                            wbButtonStyle({
                              variant: model.pipPaused ? "ok" : "subtle",
                              compact: true
                            })
                          )
                          .on("click", FloatingShellsMessage.ToggledPipPause())
                          .children(
                            model.pipPaused ? "Resume live feed" : "Pause live feed"
                          ),
                        h.button
                          .attrs({
                            type: "button",
                            "data-testid": "pip-dismiss-btn"
                          })
                          .style(wbButtonStyle({ variant: "ghost", compact: true }))
                          .on("click", FloatingShellsMessage.DismissedPip())
                          .children(Icon(h, { name: "x", size: 14 }), "Dismiss")
                      )
                    )
                )
            : null
        )
    )
}

const renderBrowserInspectorStage = (
  h: Html.H<typeof FloatingShellsMessage.Type>,
  model: typeof FloatingShellsModel.Type
) => {
  const tabSpec = BROWSER_TABS[model.browserTab]
  const agentDriving = !model.manualControl

  return h.div
    .attrs({ "data-testid": "browser-computer-use-stage" })
    .style({
      ...wbStageStyle,
      minHeight: "560px",
      border: `1px solid ${agentDriving ? WB_COLORS.infoBorder : WB_COLORS.okBorder}`
    })
    .children(
      // 1) Multi-tab Browser Strip
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          padding: "8px 12px 0",
          backgroundColor: WB_COLORS.surface0,
          borderBottom: `1px solid ${WB_COLORS.hairline}`
        })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
            wbTrafficLights(h),
            (["storybook", "linear", "docs"] as const).map((tabId) => {
              const spec = BROWSER_TABS[tabId]
              const active = model.browserTab === tabId
              return h.button
                .key(tabId)
                .attrs({
                  type: "button",
                  role: "tab",
                  "aria-selected": `${active}`,
                  "data-testid": `browser-tab-${tabId}`
                })
                .style({
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "7px 12px",
                  borderTopLeftRadius: "8px",
                  borderTopRightRadius: "8px",
                  border: `1px solid ${active ? WB_COLORS.hairlineStrong : "transparent"}`,
                  borderBottom: "none",
                  backgroundColor: active ? WB_COLORS.surface1 : "transparent",
                  color: active ? WB_COLORS.inkPrimary : WB_COLORS.inkMuted,
                  fontFamily: WB_FONTS.sans,
                  fontSize: "12px",
                  fontWeight: active ? "600" : "400",
                  cursor: "pointer"
                })
                .on("click", FloatingShellsMessage.SelectedBrowserTab({ tab: tabId }))
                .children(Icon(h, { name: "globe", size: 14 }), spec.label)
            })
          ),

          // Live Agent Pointer Coordinate Badge
          h.div
            .attrs({ "data-testid": "agent-pointer-coord-badge" })
            .style({
              marginBottom: "6px",
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "3px 9px",
              borderRadius: "999px",
              backgroundColor: agentDriving ? WB_COLORS.infoBg : WB_COLORS.surface1,
              border: `1px solid ${agentDriving ? WB_COLORS.infoBorder : WB_COLORS.hairline}`,
              color: agentDriving ? WB_COLORS.info : WB_COLORS.inkMuted,
              fontFamily: WB_FONTS.mono,
              fontSize: "11px"
            })
            .children(
              Icon(h, { name: "mouse-pointer", size: 14 }),
              `(${model.agentPointerX}, ${model.agentPointerY})`
            )
        ),

      // 2) Navigation Controls + Security Lock + URL Bar
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          gap: "8px",
          padding: "8px 12px",
          backgroundColor: WB_COLORS.surface1,
          borderBottom: `1px solid ${WB_COLORS.hairline}`
        })
        .children(
          h.button
            .attrs({ type: "button", "aria-label": "Back" })
            .style(wbButtonStyle({ variant: "ghost", compact: true }))
            .on("click", FloatingShellsMessage.NavigatedBrowserHistory({ delta: -1 }))
            .children(Icon(h, { name: "arrow-left", size: 14 })),
          h.button
            .attrs({ type: "button", "aria-label": "Forward" })
            .style(wbButtonStyle({ variant: "ghost", compact: true }))
            .on("click", FloatingShellsMessage.NavigatedBrowserHistory({ delta: 1 }))
            .children(Icon(h, { name: "arrow-right", size: 14 })),
          h.button
            .attrs({ type: "button", "aria-label": "Reload page" })
            .style(wbButtonStyle({ variant: "ghost", compact: true }))
            .on("click", FloatingShellsMessage.ReloadedBrowser())
            .children(Icon(h, { name: "rotate-cw", size: 14 })),

          // Security lock + URL Bar
          h.div
            .style({
              flex: "1",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "5px 10px",
              borderRadius: "7px",
              backgroundColor: WB_COLORS.void,
              border: `1px solid ${WB_COLORS.hairline}`
            })
            .children(
              Icon(h, { name: "lock", size: 14 }),
              h.input
                .attrs({
                  type: "text",
                  "aria-label": "Browser URL bar",
                  "data-testid": "browser-url-input"
                })
                .style({
                  flex: "1",
                  backgroundColor: "transparent",
                  border: "none",
                  outline: "none",
                  color: WB_COLORS.inkPrimary,
                  fontFamily: WB_FONTS.mono,
                  fontSize: "12px"
                })
                .value(model.browserUrlDraft)
                .on("input", ({ value }) =>
                  FloatingShellsMessage.UpdatedBrowserUrl({ value })
                ),
              wbBadge(h, {
                label: `Hist #${model.browserHistoryIdx} · Reloads ${model.browserReloadCount}`,
                mono: true
              })
            )
        ),

      // 3) Interactive Handoff Banner ("Agent is interacting · Take Control" <-> "Manual Control · Resume Agent")
      h.div
        .attrs({ "data-testid": "browser-handoff-banner" })
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "9px 14px",
          backgroundColor: agentDriving ? WB_COLORS.infoBg : WB_COLORS.okBg,
          borderBottom: `1px solid ${agentDriving ? WB_COLORS.infoBorder : WB_COLORS.okBorder}`,
          flexWrap: "wrap"
        })
        .children(
          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
            RingGlyph(h, {
              state: agentDriving ? "working" : "semantic",
              tone: agentDriving ? "info" : "ok",
              size: 12
            }),
            h.span
              .style({
                fontSize: "12.5px",
                fontWeight: "600",
                color: WB_COLORS.inkPrimary
              })
              .children(
                agentDriving
                  ? "Agent is interacting · Computer-Use CDP session active"
                  : "Manual Control · Agent input paused while you interact"
              )
          ),
          h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
            agentDriving
              ? h.button
                  .attrs({ type: "button" })
                  .style(wbButtonStyle({ variant: "subtle", compact: true, mono: true }))
                  .on(
                    "click",
                    FloatingShellsMessage.SteppedAgentPointer({
                      x: ((model.agentPointerX + 137) % 820) + 120,
                      y: ((model.agentPointerY + 89) % 320) + 110
                    })
                  )
                  .children("Step Agent Click")
              : null,
            h.button
              .attrs({
                type: "button",
                "data-testid": "browser-take-control-btn"
              })
              .style(
                wbButtonStyle({
                  variant: agentDriving ? "primary" : "ok",
                  compact: true
                })
              )
              .on("click", FloatingShellsMessage.ToggledManualControl())
              .children(
                Icon(h, { name: agentDriving ? "hand" : "play", size: 14 }),
                agentDriving
                  ? "Agent is interacting · Take Control"
                  : "Manual Control · Resume Agent"
              )
          )
        ),

      // 4) Embedded Webview Viewport Canvas with Live Pointer Reticle
      h.div
        .style({
          flex: "1",
          position: "relative",
          padding: "24px",
          backgroundColor: WB_COLORS.void,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          cursor: agentDriving ? "not-allowed" : "crosshair"
        })
        .on("click", (ev) =>
          FloatingShellsMessage.SteppedAgentPointer({
            x: Math.max(80, Math.min(980, Math.round(ev.x))),
            y: Math.max(90, Math.min(480, Math.round(ev.y)))
          })
        )
        .children(
          h.div
            .style({
              padding: "18px",
              borderRadius: "10px",
              backgroundColor: WB_COLORS.surface0,
              border: `1px solid ${WB_COLORS.hairline}`,
              maxWidth: "740px"
            })
            .children(
              h.div
                .style({ fontSize: "15px", fontWeight: "600", color: WB_COLORS.inkPrimary })
                .children(tabSpec.title),
              h.div
                .style({
                  fontSize: "12.5px",
                  fontFamily: WB_FONTS.mono,
                  color: WB_COLORS.inkMuted,
                  marginTop: "6px"
                })
                .children(tabSpec.subtitle)
            ),

          // Visual Agent Cursor Indicator
          h.div
            .style({
              alignSelf: "flex-start",
              padding: "8px 12px",
              borderRadius: "999px",
              backgroundColor: WB_COLORS.surface1,
              border: `1px solid ${
                agentDriving ? WB_COLORS.infoBorder : WB_COLORS.okBorder
              }`,
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              fontFamily: WB_FONTS.mono,
              fontSize: "11.5px",
              color: WB_COLORS.inkPrimary
            })
            .children(
              Icon(h, {
                name: agentDriving ? "crosshair" : "hand",
                size: 14
              }),
              agentDriving
                ? `Agent Pointer Target @ (${model.agentPointerX}, ${model.agentPointerY})`
                : `User Manual Cursor Active @ (${model.agentPointerX}, ${model.agentPointerY})`
            )
        )
    )
}
