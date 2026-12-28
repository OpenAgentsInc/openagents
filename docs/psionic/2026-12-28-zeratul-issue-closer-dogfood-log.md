# Zeratul Day-to-Day Issue-Closer Dogfood Friction Log (`2026-12-28`)

- **Date:** `2026-12-28`
- **Baseline Head:** `7dc77ed830` (`feat(psionic-code,psionic-desktop): Day-to-Day Zeratul Dev Plugins suite (Waves DD-1..DD-4)`)
- **Final Hardened Head:** `f0d51e2c6a+` (incorporating `df57fd69ea`, `#15155` `f9f05f1820`, `#15153` `58fa1ceca6`, `#15156` `OpenAgentsInc/psionic@fce1d49a` + `677d029727`, `#15154` `8ee0b8005f`, `#15071` `97a5a741ad`, and `#15158` `OpenAgentsInc/psionic@933ae000` + `f2f0b63b46`)
- **Active Suite:** `psionic/oa-daytoday-dev`, `psionic/oa-issue-closer`, `psionic/oa-chat-forensics`, `psionic/oa-fleet-ops` (`profile=balanced`, `budgetUsd=100` clamped to session policy cap `$25.00`, `artifactDigest=ed7904bb2445c090a87a4362d9ebaf9913eb173f37a95fd72248150ea816c464`)
- **Pricing Policy:** 100% published vendor GA On-Demand list rates (`google/gemini-4-neon`: `$3.00` in / `$0.15` cached / `$15.00` out per `1M`; local `PQ4A`/`Zealot`/`Dragoon` = `$0.00`).

---

## 1. Per-Session Zeratul Telemetry Ledger

All ATIF-E & sidechain traces live under `~/.openagents/psionic-code/sessions/<sessionId>/`.

| Session ID | Issue / Task | Stack Rev | Profile | S1 → S2 Escalation | Tools (S2) | Mid-Turn Compacts | Cache Hit % | Published GA Spend | Outcome |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: | :---: | :--- |
| `2026-12-28_12-20-56-c9784710` | Wave DAG (`issue_plan_dag`) | `7dc77ed830` | `balanced` | `proactive_daytoday_neon` (`deterministic_fallback`, `pS2=0.85`) | `5` | `0` | *untracked* | `$0.084417` | Produced exact 3-wave DAG (`#15072` → `#15070` → `#15071`), but had to grep & read `mods/index.js` (fixed in `#15155`). |
| `2026-12-28_12-23-24-e7ed53a2` | `#15072` diagnosis (run 1) | `7dc77ed830` | `balanced` | `proactive_daytoday_neon` (`deterministic_fallback`) | `77` | **`4`** (`93K`, `93K`, `106K`, `86K`) | *untracked* | *timeout @ 5m* | Exposed cloud `83.2K` mid-turn compaction KV-cache thrashing + read-only prompt misclassification (`df57fd69ea`). |
| `2026-12-28_12-32-00-3bec96fb` | `#15072` diagnosis (run 2) | `7dc77ed830` | `balanced` | `proactive_daytoday_neon` (`deterministic_fallback`) | `77` | **`3`** (`94K`, `92K`, `89K`) | *untracked* | *timeout @ 8m* | Confirmed repeated cloud KV-cache busting at `< 10%` of Gemini window; triggered immediate `df57fd69ea` fix. |
| `2026-12-28_12-47-25-9048aa7c` | `#15070` Mira `tb41_dev` paired `ABBA` launch | `df57fd69ea` | `balanced` | `zero_edit_stagnation` → `google/gemini-4-neon` | `43` | **`0`** | *pre-#15154* | `$0.680442` | Created isolated Mira worktree, launched ephemeral `:18094` (`cartridges-v3.5-active8`), started detached `oa-gpu-lease run-high` `tb41_dev_canary8` paired `ABBA` (`9/16` trials completed before sibling cleanroom `3a0503b5ce` replaced it with `exp-20261228-cleanroom-15070-tb41-abba-v35`). |
| `2026-12-28_13-04-04-8d5e266f` | `#15071` M5 Max `96M → 350M v5` cascade discovery | `df57fd69ea` | `balanced` | `proactive_daytoday_neon` | `40` | **`0`** | *pre-#15154* | *timeout @ 8m* | Downloaded `zealot-large-350m-gate-q8-v5.zq8`, spun up `:18294`, diagnosed degenerate-temperature `allow_stop` saturation collapse, and proved zero-heuristic `0.6591 → 0.8864` @ `4.456 ms`. |
| `2026-12-28_13-12-52-6405684e` | `#15071` cascade implementation + live receipt | `df57fd69ea` | `balanced` | `proactive_daytoday_neon` | `27` | **`0`** | *pre-#15154* | `$0.645744` | Authored `zealotCascadePolicy.ts` + `14/14` Vitest tests, verified live `3/3` suites `cascadeBeats96m: true` (`4.415 ms`), cleaned up `:18294`. Shipped in `97a5a741ad`. |
| `2026-12-28_13-18-14-d662061f` | `#15072` final deep audit (post-hardening) | `8ee0b8005f` | `balanced` | `proactive_daytoday_neon` | `113` (`22` rounds = **`5.14` tools/round**) | `2` (near `170K` tier cliff) | **`73.6%`** (`1,071,333` cached tok) | `$1.556750` | Streamed live `subagent_progress` frames (`#15153`), proved `0` offset mismatches across 266 DQ8 tensors + missing Metal 4 / missing GCS `v4.5` blockers, and flagged `zealot-gate-cartridge.h:1011` (`#15158`). |
| `2026-12-28_13-25-11-b20784f1` | Post-`#15155` live `daytoday_status` + `issue_plan_dag` | `8ee0b8005f` | `balanced` | **None (`0` S2 calls — S1 local only!)** | `2` local (`18 ms`, `14 ms`) | `0` | N/A (local) | **`$0.000000`** | Direct local S1 parallel invocation of both Day-to-Day Tier-2 mod tools (`$0.084417 → $0.000000`, `-100%` cost!). |

**Observed completed-session published GA spend:** `$2.967353` across completed turns (well under `$25.00` session cap / `$100.00` sprint budget).

---

## 2. Concrete Friction Points Discovered & Fixed Live

| # | Friction / Bug Encountered in Live Dogfooding | Resolution / Commit | Verified Before → After |
| :-: | :--- | :--- | :--- |
| **1** | **Cloud KV-cache mid-turn compaction thrashing:** `DEFAULT_CLOUD_MID_TURN_SOFT_BUDGET_TOKENS = 128_000` × `0.65` forced mid-turn shake compaction at `83.2K` tokens on 200K/1M Gemini models (`3–4` compactions per turn), busting the KV prefix cache and erasing S2's own audit findings mid-turn. | **`df57fd69ea`** (`packages/agent/src/psionic-engine/compaction/{types,coordinator}.ts`) | `3–4` compactions @ `86K–106K` → **`0` compactions** across 40–43 tool turns; emergency-only at `>= 85%` (`170K`). |
| **2** | **Blind headless S2 subagents (`0` live progress for 5–15 min):** Parent `--json` / SSE / Desktop streams froze at `tool_call_start (agent)` until subagent exit. | **`#15153` CLOSED (`58fa1ceca6`)** | Zero live events → bounded 1-line `subagent_progress` streamed live over `--json`, daemon SSE, and ACP (`d662061f`). |
| **3** | **First-party Day-to-Day Tier-2 mod tools missing from S1 tool surface:** Asking Zeratul to call `issue_plan_dag` in `--standalone` caused S1 to `grep` the repo and escalate to Neon (`$0.0844`). | **`#15155` CLOSED (`f9f05f1820`)** | `$0.084417` + 40s S2 escalation → **`$0.000000`** direct local S1 call (`daytoday_status` `18 ms` + `issue_plan_dag` `14 ms`). |
| **4** | **Day-to-Day routing stuck on `src=deterministic_fallback`:** Local `:8094` capped at `ZG_MAX_CARTRIDGES=8`, preventing `oa.zealot.route-agy.v2.zct1` (`c72d86f6...`) from mounting alongside the 8 coding cartridges. | **`#15156` CLOSED (`psionic@fce1d49a` + `677d029727`)** | `src=deterministic_fallback` → **`src=zealot_neural`** on Metal 4 (`n=280`: `s1VsS2=82.14%`, `heavyS2Recall=91.89%`, `p50=1.50 ms`). |
| **5** | **Invisible S2 KV-cache hits, zero headless S2 spend rollup, & sequential single-tool rounds:** Subagent JSONLs logged `0` per-round `cachedInputTokens`, headless `result.estimatedCostUsd` showed `0`, and S2 ran sequential single-shot commands. | **`df57fd69ea` + `#15154` CLOSED (`8ee0b8005f`)** | Unmeasured cache / `$0` reported → **`73.6%` cache hit (`1,071,333` cached tok)**, exact `$1.556750` reported, **`5.14` tools/round** batched (`d662061f`). |
| **6** | **Read-only audit prompts misclassified as TB-4.1 coding tasks:** Negated phrases (`"do NOT modify"`, `"fix plan"`) triggered the mutation Execution Contract (`isWorkspaceMutationGoal`). | **`df57fd69ea`** (`systemOneClient.ts`) | Read-only audits now receive the concise read-only contract cleanly. |
| **7** | **Stale `zealot-gate-cartridge.h:1011` comment + `verify.v3.4` raw-CLI domain mismatch:** Zeratul flagged `32754` vs comment `32756`. Empirical Metal 4 + NEON sweep proved `32754` is the true trained token (avoiding a `-19.85 pp` regression) and isolated `verify.v3.4`'s `state_summary`-only training domain. | **`#15158` (`psionic@933ae000` + `f2f0b63b46`, kept `OPEN` on Box 2)** | Extracted `zg_cls_query_token()`, fixed stale comments, added ASan+UBSan contract tests (`6/6`). |
| **8** | **Remaining minor friction noted for follow-up:** (a) `--no-web` strict bearer-only daemon (`POST /api/plugins/daytoday`) requires `Authorization: Bearer <token>` from `~/.openagents/psionic-code/service.json` (should be shown in docs/spec CLI examples); (b) `PromptGate` scrapes ephemeral port URLs from cleanup instructions (`"stop ONLY the ephemeral :18094 afterward"`) into a contradictory liveness requirement. | Documented here for follow-up. | — |

---

## 3. Target Issue Closure & Truthful Blocker Table

| Issue | Status | Action Taken & Truthful Verification State |
| :--- | :---: | :--- |
| **`#15153`** | **CLOSED** | Shipped live S2 `subagent_progress` streaming (`58fa1ceca6`). |
| **`#15154`** | **CLOSED** | Shipped per-round KV-cache forensics, S2 batching, & `oa-chat-forensics` upgrade (`8ee0b8005f`). |
| **`#15155`** | **CLOSED** | Shipped direct S1/S2 Tier-2 Day-to-Day plugin mod tool mounting (`f9f05f1820`). |
| **`#15156`** | **CLOSED** | Shipped `ZG_MAX_CARTRIDGES=16` & live `oa.zealot.route-agy.v2` `src=zealot_neural` routing (`psionic@fce1d49a` + `677d029727`). |
| **`#15158`** | **OPEN (2/3)** | Fixed `zg_cls_query_token()` comment/contract (`psionic@933ae000` + `f2f0b63b46`); Box 2 kept truthfully `OPEN` pending unified CLI+Zeratul verify weights. |
| **`#15077`** | **OPEN (2/4)** | Checked off Wave V3 (`#15075`, closed). `#15074` / `#15076` / `#15077` remain truthfully `OPEN` pending physical Android `adb` + AirPods/CallKit sign-off (`NEEDS_OWNER.md`). |
| **`#15071`** | **OPEN (3/4+)** | Zeratul shipped heuristic-free M5 Max conformal cascade (`97a5a741ad`: `0.6591 → 0.8864` @ `4.415 ms`, `3/3` suites `cascadeBeats96m: true`, `14/14` tests). Kept `OPEN` strictly pending live Mira `tb41_dev` paired `ABBA` once sibling cleanroom run clears Mira. |
| **`#15070`** | **OPEN (3/4)** | Zeratul launched `wave3-15070` paired `ABBA` on Mira (`9/16` trials completed); at `14:29` sibling cleanroom session (`3a0503b5ce` `DEAD-TB-022`) took over Mira with `exp-20261228-cleanroom-15070-tb41-abba-v35` (`PID 2112873`). Preserved coexistence cleanly without interfering. |
| **`#15072`** | **OPEN (2/4)** | Zeratul proved zero loader/prompt bugs (`0` mismatches across 266 DQ8 tensors) and documented exact weight/kernel blockers (`0` Metal 4 Dragoon sources, missing GCS `dragoon-apply-300m-v4.5-2048ctx`, `Compact v6.2` dropped paths). Kept truthfully `OPEN`. |
| **`#15036`, `#14985`** | **OPEN (Owner-Blocked)** | Untouched per `NEEDS_OWNER.md`. |
| **`#15120–#15128`, `#15138–#15140`, `#15160`** | **OPEN (Sibling-Owned)** | Untouched per coexistence locks (`git worktree list` & `gh issue list` confirmed active sibling work). |
