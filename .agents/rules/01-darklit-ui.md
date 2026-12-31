# Darklit UI Contract (Mandatory for Every Surface)

Before designing, building, or modifying ANY OpenAgents UI (`apps/web/`, `apps/desktop/`, `apps/mobile/`, `packages/ui-kit/`, `packages/ui/`), read [`docs/design/DESIGN-BIBLE.md`](../../docs/design/DESIGN-BIBLE.md) and [`docs/design/COPY-AND-ICON-PLAYBOOK.md`](../../docs/design/COPY-AND-ICON-PLAYBOOK.md).

## Hard Bans (Zero Exceptions)

1. **NEVER strand a label on the far left side of a wide screen/pane with its info on the far right side (`Label ...................... Value`).**
   - Full-width key-value rows stretched across a wide desktop pane (where the eye has to cross 600–1200 px of empty black space to connect a label to its value) are **strictly forbidden**.
   - Label-left / value-right rows are fine **only when they stay close together** inside a tight container (e.g., an inspector card or compact column ≤ ~480 px).
   - On wider surfaces, either keep label and value right beside each other with `InlinePair` (`pair: { primary, muted }`) or constrain the layout to a balanced, centered column (`max-width: 640px`) / multi-column grid so controls and values never float across the screen from their labels.
2. **Respect Darklit's readable measure (`max-width: 640px` centered or balanced multi-column grid).**
   - Never leave a narrow left-aligned stump with a dead right-side black hole, and never stretch flat settings/info rows across an unconstrained 1100–1440 px pane.
3. **Zero descriptions at rest (`0` words).**
   - Never render explanatory paragraphs or `SettingsNote` manuals under a heading or row at rest.
   - Move explanations into a `HintTriad` (`Row.hint`, ≤ 12 words, shown only on hover/focus).
4. **Strict copy & chrome discipline:**
   - At most **1 mid-dot** (`·`) per line — never cram 2+ mid-dots onto one line.
   - Alerts/toasts: **≤ 10 words, 1 sentence, zero exclamation marks, zero internals** (no `BEP 52`, `NIP-XP`, `AES-256-GCM`, hashes, or env var names on Layer 0).
   - At most **1 inverted primary button** per view; secondary row actions use quiet `variant: "ghost"`.
   - Use **`Log in` / `Log out`** (never `Sign in`).
   - v1.0 UI is **USD credits only** (`$5.00`) — never display `sats`, `Bitcoin`, `Lightning`, or `Wallet`.
5. **Visually inspect real rendered screenshots before shipping UI changes.**
   - Never declare a UI task done from unit tests or code inspection alone; capture and inspect the real Darklit screenshot.
