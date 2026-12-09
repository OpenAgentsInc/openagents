# 02 · Darklit Model Mesh UX Specification (The GPUtopia Reboot)

This specification translates the best UX loops of 2023 **GPUtopia** (`Buy` + `Sell` + live network pulse + instant API/Fine-Tune/Playground) into **OpenAgents' Darklit Design System (`v2`)**, backed by our 2026 **Model Mesh** stack (Psionic, PirateFace BEP-52 swarms, 5-class `Earn Mode` / `NIP-XP`, `RFC-002` Confidential Inference, `RFC-003` Sovereign Rooms, Behavioral Surgery LoRAs, and air-gapped LAN tensor-delta meshes).

> [!IMPORTANT]
> **Mandatory Contracts Enforced Across Every Screen Below:**
> 1. **Darklit Design Bible (`docs/design/DESIGN-BIBLE.md` & `.agents/rules/01-darklit-ui.md`):** `#000000` void ground, Inter Variable only (`12 px` minimum, no bold > 500, no uppercase eyebrows), Ring primitive (`○` / `◠` / `●`), **zero descriptions at rest** (all explanations move to hover/focus `HintTriad`, ≤ 12 words), **never strand a label on the far left and its value on the far right across a wide pane** (use `InlinePair` or constrain to ≤ 640 px centered measure / tight ≤ 480 px cards), max 1 mid-dot (`·`) per line, max 1 inverted primary button per view, and semantic colour only on rings/6 px dots/icon strokes.
> 2. **v1.0 USD-Only UI (`AGENTS.md`):** Every Web, Desktop, iOS, and Android screen displays **USD credits only** (`$12.40`) plus non-spendable **`NIP-XP`** reputation/levels. Never show `sats`, `Bitcoin`, `Lightning`, or `Wallet` in v1.0 UI (Bitcoin/Spark settlement remains strictly on headless CLI / `openagents pylon settle` / `NIP-X402` rails).

---

## 1. Information Architecture: Grown From the Ring

GPUtopia's clarity came from splitting the marketplace cleanly into **Buy** (consume compute) and **Sell** (supply compute) plus a live **Mesh** pulse. In Darklit, we preserve that exact mental model without nested shadcn dropdown clutter or competing chrome:

```mermaid
flowchart LR
    RING["Ring Nav (OpenAgents Shell)"]
    RING --> BUY["Buy Compute"]
    RING --> SELL["Earn (Sell Compute)"]
    RING --> MESH["Model Mesh"]

    BUY --> B1["Chat (@private / @tier)"]
    BUY --> B2["Playground (Live Mesh)"]
    BUY --> B3["Forge (Fine-Tune & LoRAs)"]
    BUY --> B4["API Keys (OpenAI Gateway)"]
    BUY --> B5["Credits (USD Billing)"]

    SELL --> S1["Earn Mode (On by Default, Owner-First)"]
    SELL --> S2["Swarm (PirateFace BEP-52 Seeding)"]
    SELL --> S3["Pylon (Inference & Split Stages)"]
    SELL --> S4["XP & Payouts (Ledger 1 + Ledger 2)"]

    MESH --> M1["Topology Graph (Pylons, Seeders, Pools)"]
    MESH --> M2["Private / Air-Gapped LAN Fleets"]
    MESH --> M3["Privacy & Attestation Inspector (RFC-002/003)"]
```

### Layer 0 vs. Layer 1 Discipline
- **Layer 0 (visible immediately, zero prose):** Live Ring status (`◠` earning / `●` connected / `○` idle), single primary action, `InlinePair` metrics (`Earned $18.40` · `Level 7`), and live graph or compact activity rail.
- **Layer 1 (one click / `···` / inspector sheet):** Raw model hashes, `openagents.att.v2` attestation quotes, `RFC-003` CBOM family masks, `earn.toml` resource governors, per-tensor `.psig` manifest diffs, and copyable `curl`/SDK snippets.

---

## 2. Screen-by-Screen UX Blueprint

### 2.1 Earn Mode (`Sell` Home — Reboot of `gputopia-laravel` + `gputopia` Seller Loop)

**What we keep from GPUtopia:** The irresistible 1-click "turn my machine on and watch it earn" loop (`Load Model` → `Listening for jobs` → live activity rail of verified payouts + online peers).

**What we add for 2026:**
- **Enabled by default (`both_me_first`)** per `runtime/local/earn-policy.coax` (`24d270d88a`) with an explicit **Owner-First** posture badge (`LOCAL > TRUSTED > MESH`) so users trust immediately that selling never lags their own chat or IDE.
- **Header Strip (≤ 640 px centered measure, or balanced 3-tile grid):**
  - Left: Active Ring glyph (`◠` rotating while serving/seeding, `●` ready, `○` paused) + **1 inverted primary button** (`Pause` or `Start earning`; secondary `Claim $X.XX` when claimable credits exist).
  - Compact `InlinePair` summary line (max 1 mid-dot): `Tier 2 · 1.5×` | `Earned $14.20` | `Level 6` (hover `HintTriad` explains the tier multiplier in ≤ 12 words).
- **Five-Class Toggle Rows (Extending `packages/ui/src/desktop-kit/EarnModeView.ts`):**
  - Compact 640 px list — each row shows `InlinePair` (`Pirate` / `Level 4 · 23 seeded`) on the left and a quiet `Switch` on the right (never static text stranded on the right):
    1. **Pirate** — Model seeding (BEP-52) *(Live today)*
    2. **Pylon** — Private inference & pooled split stages *(Tier 1–4 verified)*
    3. **Wizard** — Fine-tuning & Behavioral Surgery LoRAs
    4. **Rogue** — Sandboxed security audits
    5. **Builder** — Deterministic rebuild proofs
- **Live Activity Rail (Reboot of `activity-feed.blade.php`):**
  - Vertical hairline rail with 6 px semantic dots (`--oa-sem-ok` verified payout/challenge, `--oa-sem-info` active job, `--oa-sem-warn` posture notice):
    - `Verified inference · +$0.04` — `2m`
    - `Seeding challenge passed · +40 XP` — `6m`
    - `Split stage 1/2 completed · +$0.09` — `11m`
  - Clicking any tick opens the Layer 1 inspector drawer (signed `blind_usage` receipt, IR7 audit verdict, `NIP-XP` event proof — zero technical jargon on Layer 0).

---

### 2.2 Live Model Mesh Graph (`Mesh` Home — Reboot of `/stats` + `OnlineUsers`)

**Darklit Principle 7:** *"Teams, machines, projects and swarms are graphs, not tables."*

- Replaces GPUtopia's scaffolded `/stats` page and 4 generic shadcn KPI cards with an interactive **Darklit Topology Graph** on `#000000` void (extending `PirateFaceSwarmPyramid.ts` and `SwarmScreen.stories.ts`):
  - **Mode Switcher (`List` | `Graph` | `Rewards` | `Fleets`):**
    - **`Graph`:** Live force/ring topology showing your local node (`●`), connected seeders, active Pylons, and pooled multi-stage pipelines (`dense_split` / `sparse_expert`) joined by hairline splines. Hovering a node dims unrelated nodes to 15% (Principle 12) and shows a compact ≤ 320 px inspector card (`Model`, `Tier 1–4`, `Latency`, `Mode`).
    - **`List`:** Clean 640 px catalog of pinned open-weight models + Surgical LoRAs with transfer progress and one-click `Seed` / `Load` ghost actions.
    - **`Rewards`:** Mounted `SwarmRewardsView` + multi-class `NIP-XP` progression bar (`trainer-curve-v1`) and USD credit claim flow.
    - **`Fleets` (New — Private & Air-Gapped Meshes):** Manage personal/enterprise `@private` node allowlists, `--airgapped` LAN-only sync status, and signed per-tensor `.psig` manifest versions (`psionic#1216`, `openagents#14624`).

---

### 2.3 Buy Compute Surfaces (Reboot of `gputopia`'s `Buy` Menu)

Every GPUtopia buyer workflow maps cleanly into Darklit with zero demo stubs:

1. **AI Chat (`Buy > Chat`) — Existing OpenAgents Chat + Privacy Tier Picker:**
   - Adds a compact Layer-0 model/privacy selector in the composer bar:
     - `Auto` (fast mesh)
     - `Private` (`@private` — your own machines only, fail-closed)
     - `Confidential` (`@tier:hardened` / `@tier:bare-metal` / `@tier:tee` — verified client-side with zero `.wasm` `att-verifier.ts`)
   - Subtle 6 px green dot next to verified confidential endpoints; clicking opens Layer 1 attestation proof (`openagents.att.v2` `model_merkle_root` + `lora_sha256` + `RFC-003` CBOM mask).

2. **Playground (`Buy > Playground`) — Making GPUtopia's Demo Real:**
   - Clean 2-column Darklit layout: prompt/response canvas on left (`#000000`), tight ≤ 320 px parameter rail on right (`Model`, `Privacy tier`, `Temperature`, `Max tokens`, `Top P`, `Preset`).
   - Top bar: Preset switcher + ghost **`Code`** button (opens Layer 1 sheet with drop-in `curl` / TypeScript / Python OpenAI SDK snippet pointing to OpenAgents' gateway) + **1 inverted `Run` button**.
   - Live streaming output footer (`InlinePair`): `48 tok/s · $0.002` + verified tier dot.

3. **Forge / Fine-Tune (`Buy > Forge`) — Reboot of `/finetune` + Wizard Surgical LoRAs:**
   - Preserves GPUtopia's intuitive 2-pane split: compact job list on left (filter tabs: `All`, `Running`, `Done`, `Failed`) + job inspector on right (`Base model`, `Status`, `Tokens`, `Epochs`, `Artifacts`, live event rail).
   - **`New job` (1 inverted button):** Clean modal choosing **LoRA Fine-Tune** (JSONL train + validation upload, honoring GPUtopia's `/finetune` flow) **or Behavioral Surgery** (`#14548` — target capability/refusal delta producing a signed ~30–100 MiB Surgical LoRA).
   - Completed adapters automatically get a `.psig` manifest, optional one-click **Publish to Swarm** (creating fresh Pirate XP quests), and instant **`Test in Playground`** / **`Use in Chat`**.

4. **API Keys (`Buy > API Keys`) — Reboot of `/api-key`:**
   - Centered 640 px Darklit settings column.
   - Single-row endpoint display (`InlinePair` + copy ghost button): `Base URL` `https://openagents.com/api/v1` (OpenAI-compatible `/v1/chat/completions`, `/v1/embeddings`, `/v1/fine_tuning/jobs`, plus `/v1/systemone`).
   - Active key list with masked monospace value (`oa_live_••••`), reveal/copy ghost buttons, optional per-key privacy floor (`min_tier`), and `Create key` (1 inverted button) / `Revoke` destructive action.

5. **Credits (`Buy > Credits`) — Reboot of `/billing` (Strictly USD-Only in v1.0 UI):**
   - Centered 640 px layout: `Balance` `$24.50` + `Add credits` (1 inverted Stripe top-up button) + saved cards + chronological credit ledger (top-ups, inference spend, promo quest grants, metered Earn Mode payouts).
   - Zero crypto jargon, zero sats/Bitcoin/Wallet references in v1.0 UI.

---

## 3. Darklit Compliance & Component Library Reuse Map

Reuse and extend existing `@openagentsinc/ui` primitives rather than inventing new widget chrome:

| Surface | Existing `@openagentsinc/ui` Building Blocks | New / Extended Work Needed |
| :--- | :--- | :--- |
| **Earn Mode (`Sell`)** | `EarnModeView.ts` (already exists in `packages/ui/src/desktop-kit/`!), `RingGlyph.ts`, `Switch.ts`, `SettingsSection.ts`, `InlinePair.ts` | Mount `/earn` route in `apps/web` & `apps/desktop`; wire live `openagents earn` supervisor state + live activity rail; audit all rows against `01-darklit-ui.md` (no wide label-left/static-value-right spans). |
| **Swarm & Pirate XP** | `SwarmScreen.stories.ts`, `SwarmRewardsView.ts`, `PirateFaceSwarmPyramid.ts`, `PirateFaceSheets.ts`, `SwarmTransferList.stories.ts` | Add `Mesh` topology overlay (Pylons + pooled stages) and `Fleets` tab (`--airgapped` LAN sync + `.psig` tensor-delta status). |
| **Forge (Fine-Tune)** | `SettingsSection.ts`, `InlinePair.ts`, `Alert.ts`, `Button.ts`, `Badge.ts` | Build `ForgeScreen` + `ForgeJobInspector` + `CreateForgeJobModal` in `packages/ui/src/desktop-kit/` with stories in `/library/screens/forge`. |
| **Playground & API Keys** | `InlinePair.ts`, `Button.ts`, `Switch.ts`, composer primitives | Build `PlaygroundScreen` (live mesh streaming + `Code` export sheet) and `ApiKeysSection` in `@openagentsinc/ui`, backed by existing OpenAgents API gateway + Convex `CreditLedgerService`. |

---

## 4. Recommended Phased Build Order

1. **Phase G1 — Mount Earn Mode + Live Activity Rail (`/earn`):** Wire existing `EarnModeView.ts` into `apps/web` and `apps/desktop`, connect to `openagents earn` / Pylon XP backend (`#14555`), add the live Ring pulse & activity rail, register screen inventory in `docs/design/screens/`, and verify with `pnpm --dir apps/web check:ui` + `pnpm --dir apps/web shots`.
2. **Phase G2 — Unified Mesh & Swarm Screen (`/mesh` / `/swarm`):** Upgrade Swarm into the unified **Model Mesh** screen (`Graph` | `List` | `Rewards` | `Fleets`), showing live Pylons, 4 pooled product modes, `RFC-002` tier dots, and `--airgapped` LAN tensor-delta status (`openagents#14624`).
3. **Phase G3 — Buyer Marketplace Surfaces (`API Keys` → `Playground` → `Forge`):** Ship `/api-keys` (OpenAI-compatible gateway), live `/playground` (real Pylon streaming + `@tier` picker + code snippet sheet), and `/forge` (fine-tuning + Behavioral Surgery Surgical LoRA workflow).
4. **Phase G4 — Visual & Darklit Gate Across All Screens:** Run `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/web verify`, `pnpm --dir apps/web check:ui`, and `pnpm --dir apps/web shots`, visually inspecting every rendered Darklit screenshot for void balance, readable measure, zero resting prose, and strict USD-only v1 compliance.
