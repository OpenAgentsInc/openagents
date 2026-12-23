# Stackable 2MB AI Skill Cartridges: Running 4 Coding-Agent Reflexes in One 2ms Pass

**Date:** `2026-12-23`
**Full Technical Benchmark & Raw Receipts:** [`2026-12-23-wave1-zealot-cartridges-live-experiments.md`](./2026-12-23-wave1-zealot-cartridges-live-experiments.md)

---

## The Plain-English Idea

Every time a coding agent takes a step, there are half a dozen split-second judgment calls that determine whether the agent is fast, accurate, and safe — or slow, expensive, and broken.

Normally, you face an ugly choice:
- **Skip the checks** — so the agent burns tokens on useless log boilerplate, misses security bugs, or claims *"all tests passed!"* when it never actually ran them.
- **Pay a slow cloud LLM** to double-check every single step — adding seconds of latency and burning API budget on routine housekeeping.
- **Run 5 separate small local models** — paying `5×` the RAM and `5×` the latency, or retraining one monolithic model from scratch every time you want to add a new skill.

Today we tested a fourth option on real code and logs from `OpenAgentsInc/openagents`: **one frozen 95MB base model (`zealot-base-96m-v1`) plus five tiny 2MB specialist "skill cartridges" (`ZCT1` LoRAs)** trained independently on Ironwood TPU7x.

When we stacked **all five cartridges onto the exact same frozen base model at the exact same time** and ran **one single ~2ms pass on a Mac**, four of the five worked simultaneously with almost zero interference.

---

## What Questions It Actually Answers (All at Once, in ~2 Milliseconds)

In **one single ~2ms forward pass on your laptop (for \$0, before the slow cloud LLM ever runs)**, the stacked cartridges answer four real coding-agent questions simultaneously:

| Cartridge (`~2 MB` each) | Plain-English Question It Answers | Live Result (Solo vs. Stacked Together) |
|---|---|---|
| **`Zealot-Route`** | *"Does this task actually need a slow frontier model, or can a fast cheap local model handle it?"* | **`3 / 3` exact match** when stacked — and confidence actually *increased* (`DEEP_FRONTIER`: `0.700 → 0.785`, `MEDIUM_EDIT`: `0.746 → 0.779`). |
| **`Zealot-Flag-Sec`** | *"Looking line-by-line at this code, which exact line has a SQL injection, shell injection, path traversal, or auth bypass bug?"* | **`5 / 5` exact line match** when stacked (`["CLEAN", "CLEAN", "SQLI", "CLEAN", "CLEAN"]`); passed `6/8` adversarial security boundary probes (`SQLI`, `CMDI`, `PATH_TRAV`, `AUTH_BYPASS` caught; safe `execFileSync` arrays and `process.env` lookups left `CLEAN`). |
| **`Zealot-MetaAttn`** | *"In this noisy test/build log, which lines are useless boilerplate we can delete, and which exact error lines must stay verbatim?"* | **`5 / 6` exact match** when stacked (the single flip improved noise dropping); deleted **`6 / 6` (`100%`)** passing Vitest lines on an unseen CI log while keeping every stack-trace failure line `VERBATIM`. |
| **`Zealot-Verify`** | *"Did the agent actually prove the tests passed — or did it mask a failure (`\|\| true`), skip tests, or edit a README and claim 'done'?"* | **`3 / 3` exact match** when stacked; **`0%` false-verified (`0/4` bad claims let through)** across masked `\|\| true`, TS `exit=2`, README-only, and skipped 0-test runs. |

*(Alongside that single 2ms fused pass, two companion passes cover the remaining surfaces: **`Zealot-Evidence`** runs a ~5ms KV-shared candidate pass to answer "which 3 files in this repo actually matter for this bug?", and **`Zealot-Gate`** runs live Metal 4 W8A8 safety checks in ~5ms to block `rm -rf`, SSH-key exfiltration, and secrets.)*

---

## Why They Don't Step on Each Other (Without the Math Jargon)

Normally, if you jam 5 separately trained AI add-ons onto the same base model at the exact same time, they step on each other's toes — like 5 people talking over each other at the exact same pitch until it turns into garbled noise. That's why most systems have to run them one at a time.

Think of the frozen 96M base model like a large room, and each 2MB cartridge like a small set of tweaks trained for one specific job (projected into the nullspace `Null(U_benign)` so benign behavior doesn't drift).

When we measured where each of our 5 cartridges actually changed the model's weights across all 10 possible pairs, their overlap (cosine similarity) was **`-0.0008` to `+0.0169`** — sitting **`89°–90°` apart**.

In plain English: **they operate like 5 radio stations broadcasting on completely separate frequencies.** Because their changes barely overlap at all, you can literally add their weights straight onto the same frozen trunk and run one forward pass instead of five.

---

## Why This Matters

1. **Zero speed tax for adding new agent reflexes.** Adding a new check no longer means loading another model into RAM or multiplying latency. You keep one shared 95MB trunk in memory and snap on 2MB skill cartridges that all fire together in ~2 milliseconds.
2. **Faster, cheaper, harder-to-fool coding agents.** Routine triage, line-level security screening, noisy log stripping, and fake-completion blocking all run locally for \$0 before a single frontier API token is spent.
3. **Composable, open-ecosystem AI ("Lego bricks" for models).** Because independently trained cartridges don't collide, different developers, teams, or community contributors can train their own 2MB cartridges (custom security rules, language-specific linters, internal routing policies) and snap them onto the exact same frozen base model — no monolithic retraining required.

---

## What Still Needs Fixing (Honest Engineering Takeaways)

Actually running the models live on real repo files also caught four concrete issues we are fixing in v1.2 (detailed in the [full experiment report](./2026-12-23-wave1-zealot-cartridges-live-experiments.md)):

- **`Zealot-Evidence` "Root-File Gravity":** Raw byte-0 file previews bias toward `AGENTS.md`/`package.json` over source files that start with `import` lines → fix by feeding **exported symbol skeletons** instead of line-1 imports.
- **`Zealot-Flag-Sec` Parameterized SQL Contrast:** Caught string-concat SQLi (`0.855`) and safe `execFileSync` arrays (`CLEAN`), but still flagged parameterized `$1` SQL (`0.726`) → fix with 50/50 balanced safe-vs-unsafe SQL pairs.
- **`Zealot-Verify` Post-Projection Head Calibration:** `Null(U_benign)` projection achieved `0%` false-verified, but shifted the `VERIFIED` threshold too conservatively on genuine passing runs → fix with 30 steps of head-only recalibration after projection.
- **`Zealot-MetaAttn` Neighborhood Context:** Add a deterministic `±1` line window around `VERBATIM` errors plus `pnpm` install-progress boilerplate so enclosing failure headers are never dropped.
