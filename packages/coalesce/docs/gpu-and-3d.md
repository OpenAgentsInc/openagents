# GPU & 3D Architecture

Coalesce unifies WebGPU browser surfaces, zero-copy native mobile/desktop GPU underlays, and zero-WebView `120 Hz` 3D HUDs over a single **Coax shader & draw-list toolchain** (`vendor/coax/coax/lib/gpu/*` + `ui3d/*`) and `@openagentsinc/ui`.

## Choosing the Right Rendering Tier

| Tier | Component / Entrypoint | WebView Cost | When to Use |
| --- | --- | --- | --- |
| **Tier 1 (`mode: "webgpu"`)** | `<GpuCanvas>` (`@openagentsinc/ui`) + `GpuDeviceService` | Shared app DOM | `PresenceOrb`, `VoiceWaveformCanvas`, `GpuGraphLayer` (`200`–`50,000` nodes), inline telemetry shaders, and `< 50 ms` `coax wgsl` HMR. |
| **Tier 2 (`mode: "native-underlay"`)** | `<GpuCanvas mode="native-underlay">` + `CoalesceSurfacePort.setSurface` (`gpu.surface.set`) | Shared app DOM (`transparent` cutout) | Zero-copy native `CAMetalLayer` (`IOSurface`) / Android Vulkan `SurfaceView` (`AHardwareBuffer`) camera QR scanners, live Psionic vision tensors, and `120 Hz` audio underlays behind HTML `InspectorCard` / `SciFiFrame` chrome. |
| **Tier 3 (`mode: "pure-gpu"`)** | Native `PureGpuPair*` (`pair.openNative`) & `@openagentsinc/ui/gpu/PureGpuSceneWebHost` | **`0` WebView processes on mobile cold boot (`~46 MiB` saved)** | Cold-boot pairing screens, full-screen `120 Hz` voice call HUDs, and Zeratul pure-GPU 3D surfaces paired with `1:1` native text input airlocks. |

For detailed `@openagentsinc/ui` component props, see [Tier 1 & Tier 2 `<GpuCanvas>`](../../ui/docs/gpu-canvas.md) and [Tier 3 Pure-GPU 3D Scenes](../../ui/docs/pure-gpu-3d.md).

## Single-Source Coax Shaders (`.wgsl`, `.metal`, `.spv`)

Instead of hand-maintaining diverging WGSL, Metal Shading Language, and SPIR-V files, author visual and compute shaders once in checked Coax (`#load "@coax/gpu/shader.coax";`):

1. **CPU `#test` & `#forall` Verification First:** Every shader math function is pure Coax (`#pure`), allowing `./vendor/coax/coax/bin/coax test` to prove finite `[0..1]` premultiplied alpha bounds, zero `NaN` propagation, and `1:1` CPU/GPU camera projection parity (`ui3d/camera.coax`) before emitting GPU code.
2. **Struct ABI Parity Gate:** Coax rejects `bool` fields in GPU uniform/storage structs (`E0707`) and verifies identical byte size and field offsets for the `192`-byte `ThemeGpuGlobals` (`12 x V4`) across C11, WGSL, MSL, and SPIR-V.
3. **Multi-Target Emission:**
   - `./vendor/coax/coax/bin/coax wgsl shader.coax` -> WebGPU `.wgsl` (`CoaxWgslArtifact`)
   - `./vendor/coax/coax/bin/coax metal shader.coax` -> Apple Metal `.metal`
   - `./vendor/coax/coax/bin/coax spirv shader.coax` -> Android/Linux Vulkan `.spv`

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

hud_rim_alpha :: (ndc_r: f32, rim_width: f32) -> f32 #pure {
  d := abs(clamp_f32(ndc_r, 0.0, 2.0) - 0.8);
  return 1.0 - smoothstep_f32(0.0, max_f32(rim_width, 0.001), d);
}

#test "hud_rim_alpha stays bounded in [0, 1]" {
  a_on := hud_rim_alpha(0.8, 0.02);
  a_far := hud_rim_alpha(0.1, 0.02);
  #assert a_on >= 0.99 && a_on <= 1.0;
  #assert a_far >= 0.0 && a_far <= 0.01;
}
```

## Controlling Tier 2 Underlays & Tier 3 Scenes via `CoalesceSurfacePort`

```ts
import { CoalesceSurfacePort } from "@openagentsinc/coalesce"
import { Effect } from "effect"

export const syncNativeVoiceUnderlay = (rect: {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly dpr: number
}) =>
  Effect.gen(function* () {
    const surface = yield* CoalesceSurfacePort
    return yield* surface.setSurface({
      surfaceId: "voice-call-orb",
      scene: "voice_orb",
      visible: true,
      intensity: 0.85,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      dpr: rect.dpr
    })
  })
```

## Background GPU Drain & `PMU1` Bad-Shader Rollback

- **iOS `0xdead10cc` / Background GPU Immunity:** On `willResignActive` / `onStop`, Coalesce closes `gpuSubmissionGate` and drains active Metal/Vulkan work within `MHP_MAX_BG_DRAIN_MS` (`150` ms), enforced at boot via `CoalesceApp.define({ gpu: { maxBgDrainMs: 150 } })`.
- **`PMU1` Shader Compilation Health Gate:** When an OTA update swaps a `.wgsl` shader, `GpuDeviceService` inspects `shaderModule.getCompilationInfo()` within the `30,000` ms `OTA_HEALTH_WINDOW_MS`. Any WGSL compilation error records a `PMU1` strike and rolls back automatically on the second strike (`OTA_MAX_QUARANTINE_STRIKES = 2`).

See [Native Host Bridge](./native-bridge.md) for `CSHM` zero-copy binary slots and [`PMU1` Signed OTA](./ota-pmu1.md) for shader rollback supervision.
