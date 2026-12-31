---
trigger: glob
globs: "apps/desktop/**, apps/mobile/**, apps/web/**, packages/**, runtime/local/ui/**, runtime/local/coalesce/**, runtime/local/mobile/**"
description: Cross-Platform Coalesce & Coax-First Desktop, Mobile, and Web architecture rules (ZERO fat Swift / Kotlin / C++ feature code).
---

# Cross-Platform Coalesce & Coax-First UI Rules (NO Fat Swift / Kotlin / C++)

OpenAgents ships **one cross-platform stack** across **macOS, Linux, Windows, iOS, Android, and Web**. Every feature or UI rule written in `.swift`, `.kt`, or `.cpp` strands every other OS and violates Coalesce (`#15083`).

## 1. Where Every Line of Code MUST Live

| Layer | Canonical Language & Location | What Belongs Here |
| :--- | :--- | :--- |
| **Domain, Daemon, Plugins, Desktop, Mobile & Web UI** | **Effect `4.2.0` TypeScript** (`packages/@openagentsinc/*`, `apps/psionic-code/`, `apps/desktop/`, `apps/mobile/src/`, `apps/web/`) | Agent runtime (`Zeratul`/`PsionicEngine`), daemon HTTP/SSE/ACP APIs, plugin manifests/registries/catalogs, slash commands, budget ledgers, auth/billing, `@openagentsinc/ui-kit` (`/dom` StyleX + `/native` Nitro UI), and `CoalescePage`/`@openagentsinc/ui` Web views. |
| **Pure-GPU Cross-Platform UI, FSMs & Shaders** | **Single-source Coax** (`runtime/local/ui/ui3d/*.coax`, `runtime/local/coalesce/*.coax`, `runtime/local/mobile/*.coax`) | Pure-GPU layout, geometry, `#authority` admission kernels, and multi-target GPU shaders (`.wgsl`, `.metal`, `.spv`). |
| **Thin OS Host Shell (`<= 3,000` LOC/OS target)** | **`.swift` / `.kt` / `.c` / `.cpp`** (`apps/mobile/{ios,android}`, `apps/mobile/Modules/OA*`) | **Hardware & OS syscall plumbing ONLY:** UIKit/Activity lifecycle, Keychain/Secure Enclave/StrongBox, Passkeys, Audio/Camera/Push/BLE, and thin Nitrogen module bridges. |

## 2. Hard Bans (Zero Exceptions)

- **NEVER author net-new product screens, layout/popover/clip math, hit-testing, UI state machines (budget, profile, routing, approval, sidebar, onboarding, tabs), plugin registries, slash-command parsers, or daemon JSON/SSE business reducers in `.swift`, `.kt`, or `.cpp`.**
- **Keep `apps/mobile/{ios,android}` strictly under the `<= 3,000` LOC/OS ceiling** enforced by `pnpm run check:thin-shells`. Author shared UI in `@openagentsinc/ui-kit` and shared domain logic in `packages/*`.
- **USD credits only in v1 buyer UI & zero third-party branding leaks:** Show USD credits only (`$10.00`); never show `sats`/`Bitcoin`/`Wallet` in v1 buyer UI or mismatched vendor logos.

## 3. Canonical Verification Commands

- Shared packages: `pnpm check:packages && pnpm test:packages`
- Desktop & Mobile gates: `pnpm run desktop:check && pnpm run desktop:test && pnpm run desktop:build`, `pnpm run mobile:check && pnpm run mobile:test`, `pnpm run verify:ui-kit && pnpm run verify:design && pnpm run verify:cleanroom`
- Thin native shells & Web gates: `pnpm run check:thin-shells`, `pnpm --dir apps/web verify`, `pnpm perf:psionic:check`
- Always set `SSH_CONNECTION=1` on diagnostic `agy`/OAuth CLI probes.
