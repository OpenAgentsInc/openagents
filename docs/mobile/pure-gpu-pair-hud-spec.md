# Pure-GPU Native iOS Pair HUD Specification

**Status:** Phases 1–5 shipped on `origin/main` (`7d5f006725`) & uploaded to TestFlight (`0.7.0` build `12`, `2026-12-24`); Phase 6 cross-platform GPUI-style generalization pending  
**Target:** Initially shipped in `apps/psionic-mobile/ios/` (iOS `18.0+`, Metal `MTKView`, `0` `WKWebView` / `0` `WebContent` RAM on unpaired cold boot & modal `"Pair new Mac"`). **Architecture is cross-platform (§4) — NOT iOS-only.**  
**Design Tokens:** `[data-color-theme="psionic"]` (`--oa-void: #000000`, `--oa-ink-primary: #f5f5f7`, ice-blue `--oa-arcade-tint: #6bc3d8` → `[0.420, 0.765, 0.847]`, `PsionicSans-Variable.ttf` + `PsionicMono-Variable.ttf`)  
**Parent Framework Spec:** [Coalesce — Unified Effect + Coax + Psionic Framework](coalesce-spec.md) (§4 Tier 3 Pure-GPU / GPUI-Style HUD)

---

## 1. Goal & Why

On unpaired cold boot (and whenever launching straight into pairing), instantiating `WKWebView` spins up a separate `com.apple.WebKit.WebContent` process (~46 MiB observed on Simulator immediately post-load) plus JS/CSS parsing and layout before the user even pairs a computer.

This spec converts the **Pair / Login flow** piecemeal into a **pure native Metal (`MTKView`) 3D HUD** backed directly by Swift's existing `KeychainHostVault` and `ServerLinkManager` — deferring `WKWebView` creation until a session/workbench actually needs prose, code diffs, markdown, or the composer.

**Hard architectural invariants:**
1. **`0` `WebContent` processes while on Pure-GPU Pair:** `MobileWebViewController` is instantiated lazily *only* after the user taps `Pair` (Phase 1 handoff) or once pairing succeeds (Phases 2–5).
2. **Real `CoreMotion` + touch physics at up to `120 Hz` ProMotion:** Spring-damped tilt, analytic SDF specular/Fresnel shading, crisp 3×-Retina CoreText label textures mapped onto 3D geometry, and haptic feedback.
3. **Full accessibility & thermal safety:** Every interactive GPU widget exposes a mirrored `UIAccessibilityElement` matching its projected screen rect; `MTKView` pauses automatically on backgrounding, and honors `UIAccessibility.isReduceMotionEnabled`.
4. **No `#authority` bypass:** All pairing validation, URL checks, QR decoding, and host proofs continue calling the existing `#authority` Coax C11 bridge (`pmc_bridge_*`) and `ServerLinkManager`.

---

## 2. Phased Build Order (Piecemeal Delivery)

| Phase | Deliverable | Native Dependencies | Exit Gate | Status |
| --- | --- | --- | --- | --- |
| **Phase 1** | **Pure-GPU 3D `"Pair"` button + Psionic `#6bc3d8` 3D horizon grid backdrop** (`PureGpuPairViewController.swift`, `PureGpuPairShaders.metal`), lazy `WKWebView` handoff on tap, `0` `WebContent` on unpaired cold boot | `Metal`, `MetalKit`, `CoreText`, `UIKit` (`UIAccessibilityElement`, `UIImpactFeedbackGenerator`) | Build green, `0` `WebContent` processes while idle on Pair screen, `PsionicSans-Variable.ttf` label (`a5a02beaeb`), spring press shockwave + clean cross-fade into `MobileWebViewController`, visually verified on iOS Simulator | **Shipped (`30fc1e8e02`, `a5a02beaeb`)** |
| **Phase 2** | **Pure-GPU `$ psi pair` command strip + tactile copy button** | CoreText glyph/label texture cache (`PsionicMono-Variable.ttf` `MTLTexture`), SDF copy→checkmark morph shader, `UIPasteboard`, shimmer sweep | Tap anywhere on strip copies `psi pair` with haptic + spring confirmation; VoiceOver announces copied state; still `0` `WebContent` | **Shipped (`ca4235ff5d`, `0ba6840b1a`)** |
| **Phase 3** | **Pure-GPU `Scan QR` primary button + zero-copy live camera scanner** | `AVCaptureSession`, `CVMetalTextureCache` (zero-copy `BGRA` → `MTLTexture`), `AVCaptureMetadataOutput` QR, animated `#6bc3d8` scanning reticle & laser scanline, Simulator fallback | Live camera renders inside Metal rounded-rect frame; scans & validates QR via `#authority` `pmc_bridge_admit_candidate_url`; stationary flat-facing widgets (zero rotation/bob) & exact 1:1 projected hit-testing | **Shipped (`0ba6840b1a`)** |
| **Phase 4** | **Pure-GPU `Paste pair link` text input + `Connect` button** | Transparent native `UITextField` overlaid 1:1 on the Metal input rect (full iOS paste, selection loupe, AutoFill, dictation, CJK IME, keyboard) + dynamic CoreText overlay texture & blinking caret | Native IME/paste/edit works seamlessly with zero dropped chars; stationary 3D input box lights up on focus; `Connect` runs `ServerLinkManager.previewPairInput()` | **Shipped (`7d5f006725`)** |
| **Phase 5** | **Pure-GPU LAN discovery list + Host confirmation card + full redeem + in-app switchover** | `ServerLinkManager.discoverLanHosts()`, `previewPairInput()`, `redeemPair()`, `#authority` `pmc_bridge_verify_host_proof`, `pair.openNative` RPC wired from in-app `"Pair new Mac"` (**42/42 locked RPCs**) | Complete cold-boot & modal `"Pair new Mac"` flow runs 100% in Metal with `0` `WebContent` processes until opening a paired chat; uploaded to TestFlight `0.7.0 (12)` (`a7c3df8f4d`, `3b98424649`) | **Shipped (`7d5f006725`, TF `0.7.0 (12)`)** |
| **Phase 6** | **Cross-platform Coax GPUI-style generalization + tiled glyph atlas** | Single-source Coax UI/draw-list & shader IR (`coax/lib/ui_core/backend/gpu.coax` + `coax/lib/gpu/*`) lowered via `coax metal` / `coax spirv` / `coax wgsl`; Android Vulkan/`StaticLayout`, Desktop Vulkan/Metal, Web WebGPU/WebGL2 backends; tiled glyph atlas + instanced quad batcher; Effect-in-Coax command contracts (`coalesce-spec.md` §4.6) | Physical-device `<= 1.5 ms` GPU frame time @ `120 Hz`; `0` WebView RAM on Pair & full-screen Voice Call (`#15077`); native IME overlay parity across iOS (`UITextField`), Android (`EditText`), and Web (`<textarea>`) | Pending |

---

## 3. Phase 1 Architecture (Shipped)

```text
PsionicMobileApp (@main)
  └─ PsionicRootContainerViewController
       ├─ [unpaired cold boot OR PSIONIC_PURE_GPU_PAIR=1]
       │    └─ PureGpuPairViewController (MTKView + PureGpuPairShaders.metal)
       │         ├─ Zero WKWebView / Zero WebContent process
       │         ├─ Receding 3D Psionic #6bc3d8 perspective horizon grid + radial waves
       │         ├─ Raymarched 3D bevelled obsidian/glass "Pair" button (sdRoundBox)
       │         ├─ 3×-Retina CoreText "Pair" MTLTexture (PsionicSans-Variable.ttf) mapped in 3D onto the front face
       │         ├─ Spring press physics (Z-depress + edge flare + grid shockwave + haptic)
       │         ├─ CoreMotion tilt + touch-drag 3D parallax
       │         └─ Mirrored UIAccessibilityElement for VoiceOver activation
       │         └─ onPairTapped ──▶ lazy cross-dissolve + unmount PureGpuPairViewController
       └─ [paired OR deep link OR post-tap]
            └─ MobileWebViewController (WKWebView + CoalesceGpuCompositor underlay)
```

### Env Flags (Debug / Simulator)
- `PSIONIC_PURE_GPU_PAIR=1`: Forces the Pure-GPU Pair screen even on a simulator with an existing paired host (without wiping Keychain).
- `PSIONIC_CLEAR_KEYCHAIN_ON_BOOT=1`: Clears Keychain before evaluating cold-boot routing so the app enters Pure-GPU Pair naturally as a brand-new user.

---

## 4. Cross-Platform GPUI-Style Architecture (Why This Is Not iOS-Only)

Only the initial Swift + `.metal` implementation (`apps/psionic-mobile/ios/Sources/PureGpuPair*`) is iOS-specific. The **Coalesce Pure-GPU architecture** follows the same cross-platform design as **Zed's GPUI**, **Ghostty**, and **Flutter Impeller** — **one shared Coax UI/draw-list & shader IR** lowered to thin per-OS swapchain, glyph-atlas, and native text-input backends:

| Platform | Shader / Compute Target | Glyph Atlas & Text Shaping | Transparent Native Text-Input Overlay |
| :--- | :--- | :--- | :--- |
| **iOS / macOS** | Metal (`coax metal`) | CoreText (`PsionicSans-Variable.ttf`, `PsionicMono-Variable.ttf`) | `UITextField` / `UITextView` (`NSTextField` / `NSTextInputClient` on macOS) |
| **Android** | Vulkan (`coax spirv`) | `StaticLayout` / HarfBuzz | `EditText` / `InputConnection` |
| **Linux / Windows** | Vulkan (`coax spirv`) / D3D12 | HarfBuzz + FreeType / DirectWrite | Native IME edit bridge |
| **Web** | WebGPU (`coax wgsl`) / WebGL2 | Canvas2D glyph atlas | Transparent `<textarea>` |

### Key Design Rules Learned from Shipping Phases 1–5
1. **Keep OS text input native, not the whole WebView:** A transparent native text control overlaid 1:1 on the GPU input rect preserves CJK/marked-text IME, dictation, AutoFill, selection loupes, and paste menus at zero WebKit/Blink/Electron RAM cost — avoiding the failure mode of `Coax Native #13645`.
2. **Stationary flat-facing HUD geometry:** Do **not** add unsolicited rotation, tilt, or bobbing to interactive HUD controls. Use crisp `#6bc3d8` lighting, bevels, and Z-depress feedback with **exact 1:1 shader-camera projection** for hit-testing (plus generous press padding and release margins).
3. **Scaling past focused HUDs (tiled glyph atlas):** Phases 1–5 rasterize crisp full-screen CoreText label overlays for a low-text HUD. Expanding to scrolling chat transcripts or code diffs (if warranted in Phase 6) requires a **tiled glyph atlas + instanced quad batcher** so text, borders, and rounded rects render in minimal draw calls with zero per-frame full-screen texture re-uploads.
4. **Effect-in-Coax + Voice alignment:** Phase 6 keeps Pure-GPU HUD commands under Coax's `#authority` and Effect-inspired capability/layer contracts ([coalesce-spec.md §4.6](coalesce-spec.md#46-absorbing-the-best-of-effect-into-coax-guided-by-blood-without-bloods-pre-alpha-traps) and [2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md](../architecture/2026-12-24-effect-in-coax-and-coalesce-3d-ui-spec.md)), sharing the same GPU compositor and `120 Hz` visual tokens with Coalesce Native Voice calls ([../voice/psionic-mobile-native-voice-spec.md](../voice/psionic-mobile-native-voice-spec.md), Epic `#15077`).
