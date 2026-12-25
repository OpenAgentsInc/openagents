# Tier 3 Pure-GPU 3D Scenes

For cold-boot pairing screens, full-screen `120 Hz` voice call HUDs, and focused 3D surfaces, Coalesce Tier 3 (`mode: "pure-gpu"`) mounts the single-source Coax 4-phase 3D `Slab` engine (`coax/lib/ui_core/backend/gpu.coax` + `coax/lib/ui3d/*`) directly on Metal (`coax metal`), Vulkan SPIR-V (`coax spirv`), and WebGPU (`coax wgsl` via `@openagentsinc/ui/gpu/PureGpuSceneWebHost`).

On iOS and Android, Tier 3 boots in native Metal/Vulkan with `0` WebView processes (`~46 MiB` RAM saved on cold launch); on Web and Desktop showcase pages, `PureGpuSceneWebHost` runs the identical shaders and interaction laws in-browser.

## The 4-Phase Zero-Allocation `Slab` Pipeline

Every Tier 3 scene executes four deterministic phases per frame with `#budget(heap_allocs = 0)` (`0` warm-frame heap allocations):

1. **Phase 1 — Retained Scene State:** Updates typed `Store(UiNode3d)` state (`Handle(UiNode3d)`, focus target, `isFollowingTail` scroll intent, and `16`-band `voiceBars` / `voiceRms` audio signals).
2. **Phase 2 — 3D Layout & Exact `1:1` Camera Projection (`ui3d/camera.coax`):** Computes world-space rounded-box slabs (`DEFAULT_CAMERA_POS_FOCAL = [0, 0, 5.45, 1.92]`) and projects exact screen-space hit rectangles (`projectWorldRect`, `hitTestScreenRect`) shared `1:1` between CPU pointer hit-testing and GPU vertex/SDF shaders.
3. **Phase 3 — Analytical Springs, Subpixel Atlas & Native Airlocks:** Steps analytical 1D Z-depression springs (`stepSpring1D`, `isSpringSettled`), rasterizes missing glyphs into the shelf-packed `1024x1024` `PureGpuGlyphAtlas` with subpixel `quantizeShift` (`TextRun.shifted`), and reconciles native text/accessibility airlocks.
4. **Phase 4 — `@repr(C)` Draw-List Slab & Multi-Target Shaders:** Packs `GpuDrawSlabSnapshot` (`GPU_DRAW_SLAB_HEADER_BYTES`, `Ui3dInstance`, `GlyphQuadInstance`, `ThemeGpuGlobals`) into pre-allocated typed arrays and submits instanced draws across `pair_slab.wgsl`, `glyph_quad.wgsl`, `voice_orb.wgsl`, and `dot_scope.wgsl` (with automatic Canvas2D `paintFallbackSlabAndAtlas2D` when WebGPU is absent).

## The Native Input & Accessibility Airlock Law

Custom GPU UI engines historically broke CJK composition IME, mobile selection loupes, password AutoFill, and screen readers when attempting to re-implement text editing in shaders. Tier 3 solves this with two surgical `1:1` airlocks:

- **`InputAirlock` (`InputAirlockRect`):** Positions a single transparent native text control (`UITextField` on iOS, `EditText` on Android, `<textarea>` in `PureGpuSceneWebHost`) directly over the projected 3D input slab rectangle, preserving full UTF-16/CJK marked-text IME composition, paste menus, and dictation while the 3D bevelled obsidian slab renders underneath.
- **`A11yAirlock` (`A11yNodeRect`):** Reconciles semantic ARIA / `UIAccessibilityElement` nodes (`GPU_A11Y_ROLE_HEADING`, `GPU_A11Y_ROLE_BUTTON`, `GPU_A11Y_ROLE_TEXTFIELD`, `GPU_A11Y_ROLE_STATIC_TEXT`) in-place by stable `nodeId` so VoiceOver, TalkBack, and `Tab` focus never drop during `120 Hz` animations.

## Mounting `PureGpuSceneWebHost` on Web & Desktop

Import `PureGpuSceneWebHost` from its dedicated subpath `@openagentsinc/ui/gpu/PureGpuSceneWebHost` so non-3D pages pay zero shader bytes:

```ts
import {
  PureGpuPairSceneController,
  PureGpuGlyphAtlas,
  DEFAULT_CAMERA_POS_FOCAL
} from "@openagentsinc/ui/gpu/PureGpuSceneWebHost"

export function createPairHudController(): PureGpuPairSceneController {
  const atlas = new PureGpuGlyphAtlas()
  const controller = new PureGpuPairSceneController({
    isModal: false,
    glyphAtlas: atlas,
    onCopyCommand: (cmd) => {
      void navigator.clipboard?.writeText(cmd)
    },
    onSubmitPairInput: async (rawInput) => {
      if (!rawInput.startsWith("pss1.")) return null
      return {
        hostName: "mac-studio.local",
        confirmationCode: "849-201",
        rawInput
      }
    },
    onRedeemPair: async (_rawInput) => {
      // Completes OA3E pairing via CoalesceHostPort
    },
    onDiscoverLan: async () => [
      {
        hostName: "mac-studio.local",
        host: "192.168.1.42",
        port: 7788,
        url: "http://192.168.1.42:7788"
      }
    ]
  })
  void DEFAULT_CAMERA_POS_FOCAL
  return controller
}
```

## Triggering Native Tier 3 Pair HUD on Mobile

On iOS and Android shells, invoke `CoalesceSurfacePort.openNativePair` (`pair.openNative` RPC) to present the native Metal/Vulkan Tier 3 scene directly:

```ts
import { Effect } from "effect"
import { CoalesceSurfacePort } from "@openagentsinc/coalesce"

export const launchNativePairFlow = Effect.gen(function* () {
  const surface = yield* CoalesceSurfacePort
  const receipt = yield* surface.openNativePair()
  return receipt.ok ? receipt.host : undefined
})
```

## Stationary Sculpted 3D Geometry Invariant

Tier 3 HUD slabs never wobble, tilt, or orbit idly. Depth comes strictly from bevelled obsidian SDF lighting, Fresnel `#6bc3d8` ice-cyan rim highlights on `#000000` ground, analytical Z-axis press depression (`UI3D_HIT_PRESS_PAD_PT`, `UI3D_HIT_RELEASE_MARGIN_PT`), and `0`-watt static-frame loop suspension (`GPU_DIRTY_STATIC_PAUSE_ELIGIBLE`) once all springs settle.

See [Tier 1 & Tier 2 `<GpuCanvas>`](./gpu-canvas.md) for in-DOM WebGPU surfaces and [Coalesce GPU & 3D Integration (`gpu-and-3d.md`)](../../coalesce/docs/gpu-and-3d.md) for compiling `.coax` shaders across targets.
