---
trigger: glob
globs: "apps/psionic-desktop/**, apps/psionic-mobile/**, apps/web/**, packages/**, runtime/local/ui/**, runtime/local/coalesce/**, runtime/local/mobile/**"
description: Cross-Platform Coalesce & Coax-First Desktop, Mobile, and Web architecture rules (ZERO fat Swift / Kotlin / C++ feature code).
---

# Cross-Platform Coalesce & Coax-First UI Rules (NO Fat Swift / Kotlin / C++)

OpenAgents ships **one cross-platform stack** across **macOS, Linux, Windows, iOS, Android, and Web**. Every feature or UI rule written in `.swift`, `.kt`, or `.cpp` strands every other OS and violates Coalesce (`#15083`).

## 1. Where Every Line of Code MUST Live

| Layer | Canonical Language & Location | What Belongs Here |
| :--- | :--- | :--- |
| **Domain, Daemon, Plugins, Web & DOM UI** | **Effect `4.2.0` TypeScript** (`packages/@openagentsinc/*`, `apps/psionic-code/`, `apps/web/`, `apps/psionic-mobile/src/`) | Agent runtime (`Zeratul`/`PsionicEngine`), daemon HTTP/SSE/ACP APIs, plugin manifests/registries/catalogs, slash commands, budget ledgers, auth/billing, `CoalescePage`/`@openagentsinc/ui` Web & Mobile DOM views. |
| **Pure-GPU Cross-Platform UI, FSMs & Shaders** | **Single-source Coax** (`runtime/local/ui/ui3d/*.coax`, `runtime/local/coalesce/*.coax`, `runtime/local/mobile/*.coax`) | ALL Desktop & Mobile Pure-GPU layout, geometry, popover/clip math, hit-testing, theme tokens, composer chrome, sidebar, activity tree, diff viewer, command palette, approval/profile/budget/onboarding FSMs, `#authority` admission kernels, and multi-target GPU shaders (`.wgsl`, `.metal`, `.spv`). |
| **Thin OS Host Shell (`<= 3,000` LOC/OS target)** | **`.swift` / `.kt` / `.c` / `.cpp`** (`apps/psionic-desktop/{macos,linux}`, `apps/psionic-mobile/{ios,android}`) | **Hardware & OS syscall plumbing ONLY:** window creation/lifecycle (`NSWindow`/SDL3/UIKit/Activity), Metal/OpenGL/Vulkan swapchain & 3-pass draw submission of Coax-emitted instance buffers, CoreText/FreeType2 glyph rasterization into the `R8` atlas, 1:1 native IME `InputAirlock`/clipboard/`A11yAirlock`, Keychain/Secure Enclave/StrongBox, Passkeys, Audio/Camera/Push/BLE. |

## 2. Hard Bans (Zero Exceptions)

- **NEVER author net-new product screens, layout/popover/clip math, hit-testing, UI state machines (budget, profile, routing, approval, sidebar, onboarding, tabs), plugin registries, slash-command parsers, markdown/diff/activity-tree layout engines, or daemon JSON/SSE business reducers in `.swift`, `.kt`, or `.cpp`.**
- **NEVER copy the pattern of existing fat native files!** Current native LOC (`apps/psionic-desktop/macos/Sources/*.swift` `22.1k` LOC, `apps/psionic-desktop/linux/src/*.cpp` `7.3k` LOC, `apps/psionic-mobile/ios/Sources/*.swift` `35.4k` LOC, `apps/psionic-mobile/android/.../*.kt` `22.3k` LOC) is **legacy extraction debt** slated to shrink toward `<= 3,000` LOC/OS. When modifying any Desktop or Mobile screen/feature, author or extract the logic into **Coax (`runtime/local/ui/ui3d/*.coax`)** or **Effect (`packages/*` / `apps/psionic-code/`)** first, and keep native edits to thin C-ABI call-throughs.
- **Zero WebKit / Electron / React on Desktop:** `apps/psionic-desktop/` must maintain `0` Electron, `0` WebKit/JSC linkage (`otool -L` gate), and `0.0%` idle CPU/GPU.
- **USD credits only in v1 buyer UI & zero third-party branding leaks:** Show USD credits only (`$10.00`); never show `sats`/`Bitcoin`/`Wallet` in v1 buyer UI or mismatched vendor logos.

## 3. Canonical Verification Commands

- Shared packages: `pnpm check:packages && pnpm test:packages`
- Coax UI3D & `#authority` kernels: `./vendor/coax/coax/bin/coax test runtime/local/ui/ui3d/<file>.coax --library` + `coax mutate <file>.coax --changed origin/main --jobs 4`
- Pure-GPU Desktop: `pnpm --dir apps/psionic-desktop build && pnpm --dir apps/psionic-desktop self-test`
- Web & Coalesce gates: `pnpm --dir apps/web verify`, `node scripts/check-coalesce-bridge.mjs`, `pnpm perf:psionic:check`
- Always set `SSH_CONNECTION=1` on diagnostic `agy`/OAuth CLI probes.
