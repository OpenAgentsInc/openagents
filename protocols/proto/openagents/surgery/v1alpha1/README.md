# `openagents.surgery.v1alpha1` (`behavioral-surgery-v1`)

Canonical protobuf schema for the **Open Behavioral Surgery** marketplace primitive ([OpenAgentsInc/openagents#14548](https://github.com/OpenAgentsInc/openagents/issues/14548), [research specification](../../../../docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md)).

## Messages

| Message | Contract / Data Class | Role |
| --- | --- | --- |
| `SurgeryJobSpec` | `behavioral-surgery-v1` / `DATA_CLASS_INTENT` | Buyer or community bounty job specification posted on `NIP-MKT` (`3192`/`30192`) targeting Pylon post-training nodes (`zerosft-bounded-ipo-nullspace-v1` or `zerosft-colleague-grpo-nullspace-v1`, `NIP-PYLON` `30200`/`3201`, `NIP-CJ` `25920`/`26920`). Pins `base_model_sha256`, `model_family`, `objective_profile`, `target_allowlist`, `var_keep`, `max_rank`, `max_rel_delta`, `max_kl_nats`, `rubric_sha256`, `eval_suite_sha256s`, `reviewer_pubkeys`, `price_msat`, and `deadline_unix_s`. |
| `Gate7ColleagueAlignment` | `DATA_CLASS_EVIDENCE` | Sovereign Company-Alignment / Colleague Communication Gate (`zerosft-colleague-grpo-nullspace-v1`, `#14567`): held-out question count (`>= 100`), Bradley-Terry `base_elo` / `trained_elo` / `elo_gain` (`>= +100`), `surface_equalized_win_rate` (`>= 0.60`), `stripped_prompt_win_rate` (`>= 0.55`), `assistant_habit_reduction_rate` (`>= 0.40`), `teammate_idea_coverage_gain_pp` (`>= 5.0`), and `judge_human_agreement_rate` (`>= 0.70`). |
| `SurgeryGateScorecard` | `DATA_CLASS_EVIDENCE` | Structured Gate 1–7 `NIP-EVAL` (`3189`) scorecard mirroring `psionic/lib/post-train/quarantine-gate.coax`: Gate 1 (`P1`–`P6` runtime qualify + zero leaked markup), Gate 2 (MTP accept rate `>= 0.72`, speedup `>= 1.0`, exact parity), Gate 3 (forward KL nats + top-1 agreement), Gate 4 (target reach vs baseline + paired non-regression), Gate 5 (`ExposureLedger` clean + attention-only surface verification + 3-digest eval pins), Gate 6 (`ReasonParity`, `VoiceParity`, `SimpleQA`, `AgentDojo`, `WordLoopWatch == 0`), and optional `gate7_colleague_alignment` (required fail-closed for `zerosft-colleague-grpo-nullspace-v1`). |
| `SurgeryAdapterManifest` | `behavioral-surgery-v1` / `DATA_CLASS_RELEASE` | Immutable release manifest published via `NIP-EXT` (`3184`/`30184`, revocable via `3185`) and seeded on Option C2 PirateFace BEP 52 per-file swarms (`#14370`). Cryptographically binds `(base_model_sha256, adapter_sha256)` alongside format (`peft_safetensors` or `gguf_lora_v3`), module/rank/delta bounds, `ExposureLedger` clean status, `NIP-EVAL` event references, BEP 52 locators, optional protocol-level `fee_msat` / `payout_address`, and the Gate 1–7 `scorecard`. |

## Consumers & Fail-Closed Admission

- **Effect/TypeScript schemas & fail-closed admission validator:** [`packages/shared/src/behavioral-surgery.ts`](../../../../packages/shared/src/behavioral-surgery.ts)
- **OpenAgents Desktop `--lora` verification & `psionic-qwen4-serve` wiring:** [`apps/desktop/src/main/psionic/qwen4-server-args.ts`](../../../../apps/desktop/src/main/psionic/qwen4-server-args.ts) and [`apps/desktop/src/main/psionic/qwen4-local.ts`](../../../../apps/desktop/src/main/psionic/qwen4-local.ts)
- **Sovereign Company Alignment LoRA control plane:** [`apps/web/src/server/CompanyAlignmentLoraService.ts`](../../../../apps/web/src/server/CompanyAlignmentLoraService.ts)
- **Registry row:** `openagents.surgery.v1alpha1` in [`protocols/proto/registry.json`](../../../registry.json) (checked by `./vendor/coax/coax/web/tool.sh wire-check`).
- **UI boundary (`AGENTS.md`):** Protocol-level settlement fields (`price_msat`, `fee_msat`, `payout_address`) stay strictly inside protocol/wire payloads; OpenAgents v1.0 Desktop/Web UI displays USD credits only and renders only the technical Gate 1–7 scorecard summary.
