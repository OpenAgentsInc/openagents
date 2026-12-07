# OpenAgents Copy & Icon-Centric Playbook

A practical field guide for engineers and agents implementing [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md) and hitting the **−50% wordiness target** (`17,372 → ≤ 8,686` words via `pnpm audit:wordiness`).

---

## 1. The Five-Second Deletion Test

Before shipping any UI string, run it through this filter in order:

1. **Can an icon replace it?** (`<`, `>`, `+`, `···`, `waveform`, `↑`, `○`, `✓`, `sliders`) → **Delete the text; keep `aria-label`.**
2. **Does the control next to it already say this?** (e.g. `"General"` + `"Manage your account, appearance, and settings."`) → **Delete the subtitle.**
3. **Is it a second sentence in chrome?** → **Delete sentence #2** (or move behind `···` / docs link).
4. **Does it name internal protocols/crypto/classes?** (`BEP 52`, `AES-256-GCM`, `PKCE S256`, `JSONL`, `Cloud Run min=0`, `RFC 9457`) → **Cut from Layer 0.** Show only in Layer 1 diagnostics/advanced drawer.
5. **Can a bright lead + muted tail say it on one line?** (`Local Inkling` `$0/turn`) → **Collapse into `InlinePair`.**

---

## 2. Hard Per-Slot Budgets (Enforced by `pnpm audit:wordiness`)

| Slot | Max Words | Bad (Current) | Good (Limit State) |
|---|---:|---|---|
| **Action / Button** | **≤ 3** | `Connect GitHub to claim $100` (6w) | `Connect GitHub` (2w) |
| **Action / Button** | **≤ 3** | `1. Open Slack App Builder (From Manifest)` (7w) | `Open Slack` (2w) |
| **Heading** | **≤ 4** | `Step 2 — Pair Workspace Tokens (AES-256-GCM Encrypted, Write-Only)` (9w) | `Pair workspace` (2w) |
| **Heading** | **≤ 4** | `Configure your Psionic Ergo 1.1T server URL to chat` (9w) | `Set Ergo URL` (3w) |
| **Label / Tab / Badge** | **≤ 4** | `Agent Q Sidecar Offline (Cloud Fallback)` (6w) | `○` amber ring + `Cloud` (1w) |
| **Placeholder** | **≤ 5** | `What are you building or shipping in this project? The coordinator...` (20w) | `Ask anything` (2w) / `Project goal` (2w) |
| **Status / Alert** | **≤ 10** | `Your GPU has enough total capacity, but free VRAM is currently occupied...` (20w) | `Low free VRAM. Close GPU apps and retry.` (8w) |
| **Description** | **0–12** | `Manage your account, workspace appearance, thread hygiene, timeline display...` (14w) | *(delete — 0w)* |
| **Marketing block** | **≤ 16** | `Software engineering agents should not be trapped inside a single browser tab...` (58w) | `One coding workspace across cloud and desktop, synced live.` (9w) |

*Accessibility rule:* `aria-label` and `alt` are **protected** and excluded from the word-cut target. Cut *visual* noise, never screen-reader clarity.

---

## 3. Text-to-Icon Substitution Table

| Verbose Pattern Found in Audit | Replace With |
|---|---|
| `Back to workspace` / `Close sidebar` | `<` chevron icon (`aria-label="Back"`) |
| `Open sidebar` / `Show navigation` | `>` chevron icon (`aria-label="Open sidebar"`) |
| `Start a new conversation` | `+ New` (sidebar) or `+` icon (header) |
| `More options` / `Advanced configuration` | `···` overflow icon |
| `Start voice dictation` / `Speak to agent` | `waveform` icon inside composer |
| `Send message` / `Submit prompt` | `↑` icon inside composer |
| `Connected` + `Cloud + Local` + `Managed Credits` *(3 badges)* | Single `10px` emerald ring `○` + muted `Cloud` |
| `Not Paired` + `Agent Q Sidecar Offline (Cloud Fallback)` | Single `10px` dim ring `○` + muted `Offline` |
| `Local Inkling 2 Mini runs on your GPU at $0.00 per turn. Cloud credits apply only to OpenAgents Cloud models.` | `Inkling 2 Mini` *(primary)* `· Local $0` *(muted)* |
| `No saved browser sessions. When an agent needs an authenticated web app, you will sign in once via Take control and approve every write action.` | `○ No sessions` |
| `No consumer apps connected yet. Ask your agent in chat to connect Google Workspace (Gmail · Calendar · Drive), Slack, or Notion.` | `○ No apps connected` + `+` button |
| `I connected GitHub — Refresh` | `refresh` icon button (`aria-label="Refresh"`) |

---

## 4. Forbidden Anti-Patterns in Code Review

Reject UI PRs that introduce any of these:
- **Mandatory card/section descriptions:** Every `SettingsSectionHeader` or `Item` should default to title + control only.
- **Badge stacks (> 1 badge on one row):** Use a single `RingGlyph` semantic stroke instead.
- **Multi-sentence product chrome:** Zero 2-sentence tooltips, alerts, empty states, or card descriptions.
- **Instructional placeholders (> 5 words):** Placeholders show an example (`xoxb-...`, `Ask anything`), never a manual.
- **Long parentheticals (`>= 5` words inside `(...)`):** Move conditions to a hover/footnote or delete them.
- **Mid-dot cramming (`>= 2` `·` separators in one line):** Keep rows to at most 1 separator (`Primary · Muted`).
- **Retired/non-v1 terminology:** Never display `Wallet`, `sats`, `Bitcoin`, or `Lightning` in v1.0 product UI (USD credits only).

---

## 5. Verification Before Merging Any UI Change

```sh
# 1. Check wordiness delta against the 2026-12-07 baseline
pnpm audit:wordiness --baseline docs/audits/2026-12-07-ui-wordiness-baseline.json

# 2. Check the specific surface you edited
pnpm audit:wordiness --surface web-app --top 15
pnpm audit:wordiness --surface website --top 15
```
