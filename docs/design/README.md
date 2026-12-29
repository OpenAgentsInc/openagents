# OpenAgents Design System (`docs/design/`)

Canonical design rules, token spec, component library plan, and transition plan for OpenAgents Desktop, Web, Mobile, Shared UI (`@openagentsinc/ui`), and `openagents.com`.

Start with the bible. It states every rule once and links to the rest.

## The system

- **[DESIGN-BIBLE.md](DESIGN-BIBLE.md)**: every rule in one place: the idea, 12 principles, foundations, words, screens, components, accessibility, platforms, review checklist, governance.
- **[DESIGN-THEORY.md](DESIGN-THEORY.md)**: UI in the limit: the 7 axioms extracted from `OA-Device.png` and `OpenAgents-Deck.pdf`, the 5 corollaries from the reference study, and before-and-after transformations for our 5 worst panels.
- **[DESIGN-SYSTEM.md](DESIGN-SYSTEM.md)**: full Darklit (`Psionic Sans` on `#000000`) specification: type scale, surface and ink ladders, Ring grammar, icon and feature glyph vocabulary, 11 screen blueprints, and `@openagentsinc/ui` contracts.
- **[COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md)**: field guide: the 5-second deletion test, text-to-icon substitutions, slot and screen budgets (`pnpm audit:wordiness`), and PR review rules.
- **[COMPONENT-LIBRARY.md](COMPONENT-LIBRARY.md)**: the decision to build our own library instead of Storybook, its architecture, the full component catalogue, and the specification of every component.
- **[MARK.md](MARK.md)**: the power symbol: exact geometry, the generator (`scripts/generate-mark.mjs`), the generated set in `mark/`, and usage rules.
- **[PSIONIC-TYPEFACE.md](PSIONIC-TYPEFACE.md)**: research, design specification, and initial `v0.1` variable font build (`psionic-typeface/fonts/`) for `Psionic Sans` and `Psionic Mono`. Run `python3 -m http.server 4178 --directory docs/design/psionic-typeface` and open `http://localhost:4178` to view the interactive banner and specimen studio.
- **[tokens.limit.css](tokens.limit.css)**: reference CSS tokens and primitives for `packages/ui/styles/`.

## Where we are and how we get there

- **[2026-12-07-GAP-ANALYSIS.md](2026-12-07-GAP-ANALYSIS.md)**: audit of about 160 user-facing surfaces against the system, with scores, evidence, defects found, and 8 decisions, all settled.
- **[2026-12-07-TRANSITION-ROADMAP.md](2026-12-07-TRANSITION-ROADMAP.md)**: the 10-phase plan from about 25% to 100% compliance, with work items, exit tests, word ceilings, gates and risks.
- **[gap/](gap/index.html)**: the gap analysis as a visual page with side-by-side comparisons. Run `python3 -m http.server 4173 --directory docs/design/gap` and open `http://localhost:4173`.

## Reference

- **[REFERENCE-INTERFACE-STUDY.md](REFERENCE-INTERFACE-STUDY.md)**: frame-by-frame study of 13 interface concept videos: what each shows, 20 repeating patterns, and what we adopt, adapt or decline.
- **[Episode Video Production Runbook](../video/episode-production-runbook.md)**: end-to-end runbook for recording and shipping Darklit v2 / Zeron Psionic episode videos (Loom trim + `30×` time-lapse, live mainnet Sovereign Agent consultation, Zeron/Storybook & WebGL Psionic Code TUI capture, **`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts` ONLY** Sarah/multi-voice TTS on Vertex `locations/global`, 4-worker parallel compositing, and QA gates).
