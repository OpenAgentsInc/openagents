# Pure-GPU Native iOS Pair HUD Specification

**Status:** Active phased spec (`2026-12-24`) — Phase 1 shipped in this commit  
**Target:** `apps/psionic-mobile/ios/` (iOS `18.0+`, Metal `MTKView`, zero `WKWebView` / zero `WebContent` RAM on unpaired cold boot)  
**Design Tokens:** `[data-color-theme="psionic"]` (`--oa-void: #000000`, `--oa-ink-primary: #f5f5f7`, ice-blue `--oa-arcade-tint: #6bc3d8` → `[0.420, 0.765, 0.847]`)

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
| **Phase 1** | **Pure-GPU 3D `"Pair"` button + Psionic `#6bc3d8` 3D horizon grid backdrop** (`PureGpuPairViewController.swift`, `PureGpuPairShaders.metal`), lazy `WKWebView` handoff on tap, `0` `WebContent` on unpaired cold boot | `Metal`, `MetalKit`, `CoreMotion`, `CoreText`, `UIKit` (`UIAccessibilityElement`, `UIImpactFeedbackGenerator`) | Build green, `0` `WebContent` processes while idle on Pair screen, animated 3D tilt + spring press shockwave + clean cross-fade into `MobileWebViewController`, visually verified on iOS Simulator | **Shipped (this commit)** |
| **Phase 2** | **Pure-GPU `$ psi pair` command strip + tactile copy button** | CoreText glyph/label texture cache (`PsionicMono-Variable.ttf` `MTLTexture`), SDF copy→checkmark morph shader, `UIPasteboard`, shimmer sweep | Tap copies `psi pair` with haptic + spring confirmation; VoiceOver announces copied state; still `0` `WebContent` | **Shipped (this commit)** |
| **Phase 3** | **Pure-GPU `Scan QR` primary button + zero-copy live camera scanner** | `AVCaptureSession`, `CVMetalTextureCache` (zero-copy `BGRA` → `MTLTexture`), `AVCaptureMetadataOutput` QR, animated `#6bc3d8` scanning reticle & laser scanline, Simulator fallback | Live camera renders inside Metal rounded-rect frame; scans & validates QR via `#authority` `pmc_bridge_admit_candidate_url`; stationary flat-facing widgets (zero rotation/bob) & exact projected hit-testing | **Shipped (this commit)** |
| **Phase 4** | **Pure-GPU `Paste pair link` text input + `Connect` button** | Transparent native `UITextField` overlaid 1:1 on the Metal input rect (full iOS paste, selection loupe, AutoFill, dictation, CJK IME, keyboard) + dynamic CoreText overlay texture & blinking caret | Native IME/paste/edit works seamlessly with zero dropped chars; stationary 3D input box lights up on focus; `Connect` runs `ServerLinkManager.previewPairInput()` | **Shipped (this commit)** |
| **Phase 5** | **Pure-GPU LAN discovery list + Host confirmation card + full redeem + in-app switchover** | `ServerLinkManager.discoverLanHosts()`, `previewPairInput()`, `redeemPair()`, `#authority` `pmc_bridge_verify_host_proof`, `pair.openNative` RPC wired from in-app `"Pair new Mac"` | Complete cold-boot & modal `"Pair new Mac"` flow runs 100% in Metal with `0` `WebContent` processes until opening a paired chat | **Shipped (this commit)** |
| **Phase 6** | **Workbench handoff + optional shared Coax shader source** | Lazy `MobileWebViewController` warm/teardown lifecycle; optional `.coax → coax metal` shader unification + Android Vulkan/`SurfaceView` parity study | Measure cold-start time, peak RAM, and GPU frame time (`<= 1.5 ms` @ 120 Hz) on physical iPhone before deciding whether to expand Pure-GPU beyond Pair/Splash/Voice | Pending |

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
- `PSIONIC_PURE_GPU_PAIR=1`: Forces the Phase 1 Pure-GPU Pair screen even on a simulator with an existing paired host (without wiping Keychain).
- `PSIONIC_CLEAR_KEYCHAIN_ON_BOOT=1`: Clears Keychain before evaluating cold-boot routing so the app enters Pure-GPU Pair naturally as a brand-new user.
