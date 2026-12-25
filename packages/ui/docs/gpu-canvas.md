# Tier 1 & Tier 2 `<GpuCanvas>`

`@openagentsinc/ui` ships a declarative, Effect `Scope`-managed `<GpuCanvas>` primitive (`packages/ui/src/GpuCanvas.ts`) for high-frame-rate shaders, audio waveforms, presence orbs, and `50,000`-node topologies without sacrificing HTML accessibility or blowing browser WebGPU adapter limits.

## Rendering Modes

| Tier & Mode | Backing Surface | Primary Use Cases |
| --- | --- | --- |
| **Tier 1 (`mode: "webgpu"`, default)** | In-DOM `<canvas>` sharing one window-singleton `GPUDevice` (`GpuDeviceService`) | `PresenceOrb`, `VoiceWaveformCanvas`, `GpuGraphLayer` (`200`–`50,000` nodes), custom `coax wgsl` shaders with `< 50 ms` Vite HMR and `device.lost` recovery. |
| **Tier 2 (`mode: "native-underlay"`)** | Transparent DOM cutout syncing bounding/scissor rects via `CoalesceSurfacePort` (`gpu.surface.set`) | Zero-copy native `CAMetalLayer` (`IOSurface`) and Android `SurfaceView` (`AHardwareBuffer` Vulkan) camera/tensor viewports behind crisp HTML overlays. |

For zero-WebView native boot and `120 Hz` 3D HUD scenes, see [Tier 3 Pure-GPU 3D Scenes](./pure-gpu-3d.md).

## `GpuDeviceService` & Lifecycle Safety

Opening one `GPUDevice` per widget exhausts browser and `WKWebView` GPU adapters. `GpuDeviceService` acquires at most one shared `WebGpuDevice` per window, caches compiled `GPUShaderModule` and `GPURenderPipeline` objects by `moduleId` + `shaderSha256`, and automatically re-hydrates pipelines upon:
- OS sleep/wake or GPU driver reset (`device.lost`)
- Live shader hot-swap events (`"oa:coax-wgsl-hmr"` and `PMU1` OTA updates)

`<GpuCanvas>` pauses rendering (`0` FPS / `0` watts) whenever `IntersectionObserver` reports the element off-screen, `document.visibilityState === "hidden"`, or `redraw: "on-change"` has no dirty uniform updates. Under `prefers-reduced-motion: reduce` or when WebGPU is unavailable, `<GpuCanvas>` renders its mandatory `fallback` DOM slot cleanly.

## `192`-Byte `ThemeGpuGlobals` Uniform ABI

Every Coax UI shader receives a standardized `192`-byte (`12 x V4` = `48 x f32`) uniform block at `@group(0) @binding(0)` (`packages/ui/src/gpu/ThemeUniforms.ts`). `resolveThemeGpuGlobals` and `packThemeGpuGlobals` read live `--oa-*` and `--oa-frame-*` CSS tokens (`0 = darklit`, `1 = arcade`, `2 = psionic`) and flush `NaN`, `±Infinity`, `-0`, and IEEE-754 `f32` subnormals to `+0.0` via `sanitizeGpuF32`:

```coax
#load "@coax/gpu/shader.coax";

ThemeGpuGlobals :: struct {
  viewport_and_dpr: V4;
  timing_and_theme: V4;
  camera_pos_focal: V4;
  canvas_ground: V4;
  ink_primary: V4;
  ink_muted: V4;
  accent_tint: V4;
  frame_line: V4;
  sem_ok: V4;
  sem_alert: V4;
  sem_warn: V4;
  sem_info: V4;
}

pulse_tint :: (g: ThemeGpuGlobals, energy: f32) -> V4 #pure {
  gain := clamp_f32(energy, 0.0, 1.0);
  return v4_lerp(g.canvas_ground, g.accent_tint, gain);
}
```

## Mounting `<GpuCanvas>` with Custom Uniforms or `psionic://shm/` Slots

Bind typed uniforms via `packUniforms`, or stream zero-JSON shared-memory tensors straight from native Coax/Psionic memory into `@binding(2)` via `binarySlotId`:

```ts
import type { Html } from "effect/ui/html"
import {
  GpuCanvas,
  RingGlyph,
  SciFiFrame,
  type CoaxWgslArtifact,
  type ThemeGpuGlobals
} from "@openagentsinc/ui"

export interface SpectrogramUniforms {
  readonly gain: number
  readonly binCount: number
}

const SPECTROGRAM_ARTIFACT: CoaxWgslArtifact = {
  kind: "coax-wgsl-v1",
  moduleId: "oa.ui.spectrogram.v1",
  wgsl: "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); } @fragment fn fs() -> @location(0) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }",
  vertexEntry: "vs",
  fragmentEntry: "fs",
  uniformBytes: 16
}

const packSpectrogram = (
  u: SpectrogramUniforms,
  globals: ThemeGpuGlobals,
  out: DataView
): void => {
  out.setFloat32(0, u.gain, true)
  out.setFloat32(4, u.binCount, true)
  out.setFloat32(8, globals.themeCode, true)
  out.setFloat32(12, 0, true)
}

export const renderSpectrogramCard = <Msg>(
  h: Html.H<Msg>,
  uniforms: SpectrogramUniforms
) =>
  GpuCanvas(h, {
    label: "Live audio spectrogram",
    mode: "webgpu",
    redraw: "animated",
    maxFps: 60,
    shader: SPECTROGRAM_ARTIFACT,
    uniforms,
    packUniforms: packSpectrogram,
    binarySlotId: "voice.pcm.bins",
    fallback: RingGlyph(h, { state: "working", label: "Audio active" }),
    overlay: SciFiFrame(h, { variant: "lines" })
  })
```

## Built-In GPU Primitives

- **`PresenceOrb`:** `160px`–`240px` liquid-obsidian 3D SDF sphere (`"idle" | "listening" | "thinking" | "speaking" | "muted"`) driven by `presence-orb.coax` at up to `120 Hz` with polite `role="status"` screen-reader announcements and automatic still-ring reduced-motion fallback.
- **`VoiceWaveformCanvas`:** Anti-aliased `4`–`128` capsule bar visualizer driven by `voice-waveform.coax`, accepting either a `Float32Array` `samples` buffer or a `binarySlotId` (`psionic://shm/<slot>`).
- **`GpuGraphLayer`:** Activates automatically in `SplineGraph` and `DataflowGraph` above `GPU_GRAPH_LAYER_THRESHOLD` (`200` nodes), rendering up to `50,000` hardware frustum-culled Bezier edges and node rings (`< 0.5 ms` GPU/frame at `10,000` nodes) while preserving full keyboard graph traversal and `15%` neighborhood focus dimming.

```ts
import type { Html } from "effect/ui/html"
import { PresenceOrb, VoiceWaveformCanvas } from "@openagentsinc/ui"

export const renderVoiceHud = <Msg>(
  h: Html.H<Msg>,
  state: "idle" | "listening" | "thinking" | "speaking" | "muted",
  level: number
) =>
  h.div.class("oa-voice-stack").children(
    PresenceOrb(h, { state, level, size: 200 }),
    VoiceWaveformCanvas(h, {
      state,
      level,
      barCount: 32,
      height: 48,
      binarySlotId: "voice.vad.bars",
      decorative: true
    })
  )
```

See [Coalesce Native Bridge (`native-bridge.md`)](../../coalesce/docs/native-bridge.md) for `CSHM` binary slot framing and [Tier 3 Pure-GPU 3D Scenes](./pure-gpu-3d.md) for full-scene 3D rendering.
