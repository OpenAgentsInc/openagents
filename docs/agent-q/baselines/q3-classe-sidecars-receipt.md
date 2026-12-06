# Agent Q — Phase Q3 Tassadar Class-E Native Modules & Olmicro Sidecar Receipt

- **Recorded At:** `2026-12-06T12:16:25.612Z`
- **Digest-Pinned `exec-vm-v1` Class-E Modules Verified:** **`13/13`** (`10` W2.2 + `3` Wave 3 coding cores: `oa-exec-regex-nfa`, `oa-exec-conf-lint`, `oa-exec-edit-anchor`) — **`100.0%` Ch 234 exact replay**
- **Installed `Olmicro` Checkpoint Audit:** `exists=true`, `format=bf16_safetensors` (`525.5 MiB`), `admitStatus="base_model_chat_refused"` *(honestly refuses base-model chat until post-trained sidecar head is attached; deterministic calibrated Step-0 scorer active).*

## 1. All 13 Class-E `binary64` Safetensors Modules (Weight µs Alongside Native CPU µs)

| Module | Weight SHA-256 | Layers × Width | Exact Replay | Ch 234 Receipt | Dense F64 Weight (µs) | Native CPU Ref (µs) |
| :--- | :--- | :---: | :---: | :--- | ---: | ---: |
| `oa-exec-diff-verify` | `606049b83f17…` | `3 × 11` | **PASS** | `7ed1c1d43357…` | `10.36` | `0.05` |
| `oa-exec-json-schema` | `5293cf7460be…` | `4 × 12` | **PASS** | `a23221b4628e…` | `5.52` | `0.05` |
| `oa-exec-dep-sched` | `7a821819a3ad…` | `3 × 9` | **PASS** | `12934bf0b1fb…` | `3.75` | `0.05` |
| `oa-exec-arith-budget` | `a93a4b53a4a5…` | `4 × 11` | **PASS** | `79b40c57fe58…` | `3.73` | `0.05` |
| `oa-exec-patch-rebase` | `685c0985c26c…` | `3 × 15` | **PASS** | `70c25f098d8e…` | `4.49` | `0.05` |
| `oa-exec-glob-match` | `89390b81bbb3…` | `4 × 15` | **PASS** | `34430da206e0…` | `7.54` | `0.05` |
| `oa-exec-semver-solve` | `46ee51db7c48…` | `4 × 17` | **PASS** | `d021ed1edea5…` | `7.56` | `0.05` |
| `oa-exec-wire-bounds` | `efb92240bd4e…` | `3 × 13` | **PASS** | `b510ccb86623…` | `2.64` | `0.05` |
| `oa-exec-regex-nfa` | `45f200857f0b…` | `4 × 12` | **PASS** | `2f8786d50f97…` | `2.8` | `0.05` |
| `oa-exec-conf-lint` | `acb8d7f1dd3c…` | `2 × 15` | **PASS** | `ec7e651d743e…` | `2.87` | `0.05` |
| `oa-exec-edit-anchor` | `5f23d84593a9…` | `7 × 24` | **PASS** | `c1e00d6630b7…` | `4.61` | `0.05` |
| `oa-exec-schema-diff-linked` | `f595062a4577…` | `7 × 21` | **PASS** | `4d100075ecad…` | `4.04` | `0.05` |
| `oa-exec-wire-patch-linked` | `b0ddf2fa352c…` | `7 × 25` | **PASS** | `04127326f824…` | `4.74` | `0.05` |

## 2. Live Qwen4 + Calibrated Olmicro Step-0 + Class-E Verification Slice

| Probe ID | Pass@1 | Tool Steps | Step-0 (ms) | Class-E Receipts | `T_agent` (s) | Cost ($ USD) |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: |
| `p_ei_01_fast_json_py_edit` | **PASS** | 6 | `23.99` | 1 | **13.29** | `$0.00` |
| `p_fc_02_post_test_edit_trap` | **PASS** | 5 | `14.77` | 0 | **26.33** | `$0.00` |
