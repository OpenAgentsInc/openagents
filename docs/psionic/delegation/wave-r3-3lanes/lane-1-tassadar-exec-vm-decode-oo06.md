# Wave R3 · Lane 1 Delegation Brief — In-Engine Deterministic `exec-vm-v1` `<exec_call>` Decode Loop & Ch 234 Receipt Spans (`psionic#1241` / `OO-06` Non-TPU Core)

You are **Lane R3-L1** of the **Non-TPU Wave R3** push, running concurrently alongside IE Lane 1 (`convo 35ba13b3` on Cloud TPU) and sibling non-TPU lanes `R3-L2`, `R3-L3`, and `R5-L3`. To avoid any file or VM collision with `35ba13b3` (`qwen4-tpu-serve.cc`, `oa-serve-us`, `oa-serve-asia`), your mission ships the **complete backend-agnostic `#authority` + C11/C++ runtime + `qwen4-serve.c` (Metal/CUDA/CPU) implementation** of **`OO-06`** ([`OpenAgentsInc/psionic#1241`](https://github.com/OpenAgentsInc/psionic/issues/1241)), immediately unblocking `OO-15` (`openagents#14662`):
1. **`#authority` `<exec_call>` Interception, Budget & Ch 234 Span Policy (`psionic/lib/exec-call-decode-policy.coax`):** Reuse existing `psionic/lib/exec-vm{,-core,-sched}.coax` (never hand-roll a second VM!) and enforce deterministic `<exec_call>...</exec_call>` decode pause, fuel/memory/step caps (`fuel_max`, `mem_pages_max`, `max_calls_per_turn <= 8`), bit-exact `<exec_result>...</exec_result>` KV injection (`loss_mask = 0` span tagging for Ch 234 training traces), and `pa_verify_exec_span_digest`-compatible cryptographic span commitments (`SHA-256(bytecode || stdin || stdout || exit_code || fuel_used)` from `psionic@e709db5c`).
2. **Backend-Agnostic C11/C++ Host Driver (`psionic/platform/psionic-exec-call.{h,c}`) + Live Per-Slot `<exec_call>` Execution in `qwen4-serve.c`:** Package the slot scanner, worker-thread `exec-vm-v1` runner, and `exec_spans[]` JSON serializer cleanly in `extern "C"`-compatible `psionic-exec-call.{h,c}`, wire it live into `qwen4-serve.c` (pausing **only** the requesting batch slot on `</exec_call>` so sibling decode slots suffer `0.0 ms` ITL stall!), and leave `qwen4-tpu-serve.cc` untouched so `R2-L1` can plug `psionic-exec-call.{h,c}` into `qwen4-tpu-serve.cc` in ~25 lines once `35ba13b3` finishes!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r3-lane1-execvm origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/{exec-vm,exec-vm-core,exec-vm-sched}.coax` and new `#authority` `psionic/lib/exec-call-decode-policy.coax`
  - `psionic/check.sh` *(sole writer in this wave)*
  - New `psionic/platform/{psionic-exec-call.h,psionic-exec-call.c}` (clean C11 + `extern "C"` C++ header so `qwen4-tpu-serve.cc` can include it directly in `R2-L1`), plus `psionic/platform/{qwen4-serve.c,qwen4-build.sh}` and `psionic/tests/exec_call_decode_test.c`
- **STRICTLY FORBIDDEN Files & Hardware:**
  - Do **NOT** edit `qwen4-tpu-serve.cc`, `qwen4-tpu-train.cc`, or `qwen4-full40-driver.h`, and do **NOT** SSH into `oa-serve-us` or `oa-serve-asia` (owned by active `convo 35ba13b3`!).
  - Do **NOT** edit `qwen4-cuda.c`, `qwen4-cuda-build.sh`, or `inkling-cuda.c` (owned by **Lane R3-L2** — if `qwen4-cuda-build.sh` links `qwen4-serve.c`, expose weak symbols in `qwen4-serve.c` just like `PI-01` `8cf5ac56` did so `qwen4-cuda-build.sh` builds untouched, or link `psionic-exec-call.c` via `#include` guard / weak hook!).
  - Do **NOT** edit `dflash.coax` or `psionic-dflash2.*` (owned by **Lane R3-L3**).
  - **Sole Wave R3 owner of local Apple M5 Max Metal** (`:19421–19430` ONLY, killed on exit) · Scratch dir: `/tmp/oa-r3-lane1`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1241 -R OpenAgentsInc/psionic`, `psionic/lib/{exec-vm,exec-vm-core,exec-vm-sched,trace-machine}.coax`, `psionic/lib/mesh/bep52-row-audit.coax` (`pa_verify_exec_span_digest` from `e709db5c`), and `psionic/platform/{qwen4-serve.c,psionic-http-serve.h}` first.

### Step 1: `#authority` `exec-call-decode-policy.coax` (`0` Surviving Mutants)
1. Write `#test` + `#forall` checks first and implement `#authority` `exec-call-decode-policy.coax`:
   - Streaming tag scanner state machine (`NORMAL -> IN_THINK -> IN_EXEC_CALL -> AWAIT_VM -> INJECT_RESULT`) handling arbitrary UTF-8/BPE token boundaries cleanly without false triggers when `enable_exec_vm == false`.
   - Enforce per-call fuel/memory/output byte bounds, max calls per turn (`<= 8`), deterministic trap formatting (`<exec_result status="trap:out_of_fuel">`), Ch 234 `(start_tok, end_tok, loss_mask=0, span_sha256)` recording, and bit-exact `pa_verify_exec_span_digest` agreement.
2. Run `./coax/bin/coax test psionic/lib/exec-call-decode-policy.coax` and `./coax/bin/coax mutate psionic/lib/exec-call-decode-policy.coax --root-only` to **`0` surviving mutants**, and register in `psionic/check.sh`.

### Step 2: `psionic-exec-call.{h,c}` + Non-Blocking Per-Slot Integration in `qwen4-serve.c`
1. Implement `psionic-exec-call.{h,c}` (`-std=c11` & C++-clean `extern "C"`) and wire `exec_vm: true` / `--enable-exec-vm` into `qwen4-serve.c` (note: keep `qwen4-cuda-build.sh` unbroken without editing `qwen4-cuda-build.sh`—either via weak-symbol fallback or self-contained header/translation unit):
   - When slot `s` closes `</exec_call>`, mark slot `s` `SLOT_EXEC_WAIT` (`0` tokens sampled for slot `s` while sibling active slots continue decoding unimpeded!), execute `exec-vm-v1` on a bounded worker pool, enqueue tokenized `<exec_result>...</exec_result>` onto slot `s`'s KV/GDN state, resume decoding, and emit `exec_spans[]` in final SSE/JSON receipts.

### Step 3: Local Metal & CPU Parity Verification (`19421–19430`), Push & Post Part-1 Receipt on `psionic#1241`
1. Verify `exec_call_decode_test.c` (`x86_64`/`ARM64` deterministic `span_sha256` + `pa_verify_exec_span_digest` tamper rejection) + live multi-slot HTTP SSE `<exec_call>` turns on local Metal (`:19421`, proving infinite-loop `<exec_call>` traps in `< 5 ms` with `< 2 ms` sibling slot ITL jitter, then kill `:19421`).
2. Rebase `/Users/christopherdavid/work/psionic-r3-lane1-execvm` onto `origin/main`, verify both `./psionic/platform/qwen4-build.sh` and syntax/compile checks pass, push `HEAD:main`, post full Part-1 receipts on `OpenAgentsInc/psionic#1241` **(keep `#1241` OPEN with a clear note that `R2-L1` wires `psionic-exec-call.h` into `qwen4-tpu-serve.cc` once Cloud TPU `35ba13b3` finishes!)**, and remove the worktree + `/tmp/oa-r3-lane1`.
