# Darklit UI Contract (Mandatory for Every Surface)

Before designing, building, or modifying ANY OpenAgents UI (`apps/web/`, `apps/desktop/`, `apps/ios/`, `apps/android/`, `packages/ui/`), read [`docs/design/DESIGN-BIBLE.md`](../../docs/design/DESIGN-BIBLE.md) and [`docs/design/COPY-AND-ICON-PLAYBOOK.md`](../../docs/design/COPY-AND-ICON-PLAYBOOK.md).

## Hard Bans (Zero Exceptions)

1. **NEVER put a label on the left and static read-only info on the far right (`Label ........... Value`).**
   - That split key-value layout across an empty void is **strictly forbidden**.
   - Put the label and its value **together on the left** using `InlinePair` (`pair: { primary, muted }` — bright `#F5F5F7` beside muted `#78787E`).
   - Reserve `Row.control` / `SettingsRow.control` **exclusively for ONE interactive control** (`Switch`, `Select`, `ValueChip`, `Button`, or `···` `MoreMenu`). Never place passive readouts, raw strings, or status labels in `control`.
2. **Respect Darklit's `640px` readable measure for row/settings lists.**
   - Never stretch flat row lists or `SettingsSection`s across an unconstrained 1100–1440 px desktop pane where controls float a kilometer away from their `InlinePair`.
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
