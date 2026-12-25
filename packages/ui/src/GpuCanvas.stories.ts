import { GpuCanvas } from "./GpuCanvas.ts"
import { packPresenceOrbUniforms, PRESENCE_ORB_SHADER } from "./gpu/OrbShader.ts"
import { InlinePair } from "./InlinePair.ts"
import { control, defineStories } from "./library/story.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { SciFiFrame } from "./SciFiFrame.ts"
import { ThemeProvider } from "./Theme.ts"

export default defineStories({
  group: "Primitives",
  title: "GpuCanvas",
  covers: ["GpuCanvas"],
  spec: "docs/mobile/coalesce-spec.md#44-concrete-typescript--coax-gpucanvas-api-contract",
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-arcade-tint",
    "--oa-frame-line",
    "--oa-sem-warn"
  ],
  args: {
    theme: control.select(["darklit", "arcade", "psionic"], "darklit"),
    redraw: control.select(["animated", "on-change"], "animated"),
    state: control.select(["idle", "listening", "thinking", "speaking", "muted"], "speaking"),
    level: control.number(0.75, { min: 0, max: 1, step: 0.05 })
  },
  render: (h, args) =>
    ThemeProvider(h, { theme: "dark", colorTheme: args.theme })
      .style({
        position: "relative",
        width: "240px",
        height: "240px",
        padding: "16px",
        background: "var(--oa-void)"
      })
      .children(
        args.theme === "darklit" ? null : SciFiFrame(h, { variant: "corners", animated: false }),
        GpuCanvas(h, {
          label: "Agent presence surface",
          mode: "webgpu",
          redraw: args.redraw,
          maxFps: 120,
          shader: PRESENCE_ORB_SHADER,
          uniforms: {
            state: args.state,
            level: args.level,
            dimmed: false,
            sizePx: 200
          },
          packUniforms: packPresenceOrbUniforms,
          testId: "story-gpu-canvas",
          fallback: RingGlyph(h, { state: "working", label: "Active" }),
          overlay: h.div
            .style({ position: "absolute", left: "12px", bottom: "12px" })
            .children(InlinePair(h, { primary: "Presence", muted: "Active" }))
        })
      ),
  stories: {
    Darklit: {
      args: { theme: "darklit", state: "speaking", level: 0.75 },
      play: ({ play, Locator }) =>
        play
          .expect(Locator.className("oa-gpu-canvas-stage"))
          .toHaveAttribute("aria-label", "Agent presence surface")
    },
    Arcade: {
      args: { theme: "arcade", state: "speaking", level: 0.85 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-gpu-canvas")).toHaveAttribute("data-gpu-mode", "webgpu")
    },
    Psionic: {
      args: { theme: "psionic", state: "listening", level: 0.7 }
    },
    OnChangeStatic: {
      args: { theme: "darklit", redraw: "on-change", state: "idle", level: 0 },
      play: ({ play, Locator }) =>
        play
          .expect(Locator.testId("story-gpu-canvas"))
          .toHaveAttribute("data-gpu-redraw", "on-change")
    }
  },
  budget: { words: 4 }
})
