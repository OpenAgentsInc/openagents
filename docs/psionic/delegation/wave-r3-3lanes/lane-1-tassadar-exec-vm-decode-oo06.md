# Wave R3 · Lane 1 Delegation Brief — In-Engine Deterministic `exec-vm-v1` `<exec_call>` Decode Loop & Ch 234 Receipt Spans (`psionic#1241` / `OO-06`)

You are **Lane R3-L1** of the 3-lane **Wave R3** push. Your mission is to ship **`OO-06`** ([`OpenAgentsInc/psionic#1241`](https://github.com/OpenAgentsInc/psionic/issues/1241), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. **`#authority` `<exec_call>` Interception, Budget & Ch 234 Span Policy (`psionic/lib/exec-call-decode-policy.coax`):** Reuse existing `psionic/lib/exec-vm{,-core,-sched}.coax` (never hand-roll a second VM!) and enforce deterministic `<exec_call>...</exec_call>` decode pause, fuel/memory/step caps (`fuel_max`, `mem_pages_max`, `max_calls_per_turn <= 8`), bit-exact `<exec_result>...</exec_result>` KV injection (`loss_mask = 0` span tagging for Ch 234 training traces), and `pa_verify_exec_span_digest` cryptographic span commitments (`SHA-256(bytecode || stdin || stdout || exit_code || fuel_used)`).
2. **Zero-Stall Per-Slot `<exec_call>` Execution in `qwen4-serve.c` & `qwen4-tpu-serve.cc`:** Pause **only** the requesting batch slot on `</exec_call>`, run `exec-vm-v1` deterministically (`< 2 ms` fast path; worker thread pool for multi-ms calls so sibling decode slots suffer `0.0 ms` ITL stall!), append `<exec_result>...</exec_result>` into the slot's prefill queue, and emit signed Ch 234 `exec_spans[]` metadata in SSE/JSON completion receipts.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r3-lane1-execvm origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/{exec-vm,exec-vm-core,exec-vm-sched}.coax` and new `#authority` `psionic/lib/exec-call-decode-policy.coax`
  - `psionic/check.sh` *(sole Wave R3 writer)*
  - `psionic/platform/{qwen4-serve.c,qwen4-tpu-serve.cc,qwen4-build.sh}`, `psionic/tests/exec_call_decode_test.c`
  - Do **NOT** edit `qwen4-cuda.c` or `inkling-cuda.c` (owned by **Lane R3-L2**) or `dflash.coax` (`R3-L3`).
- **Hardware & Port Lock:**
  - **Sole Wave R3 owner of `oa-serve-us` (`v5litepod-8`)** + local Apple Silicon Metal `:19421`. Loopback ports: **`19421–19430` ONLY** · Scratch dir: `/tmp/oa-r3-lane1`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1241 -R OpenAgentsInc/psionic`, `psionic/lib/{exec-vm,exec-vm-core,exec-vm-sched,trace-machine}.coax`, `psionic/lib/mesh/pylon-audit.coax` (`pa_verify_exec_span_digest` from `R1-L1`), and `psionic/platform/{qwen4-serve.c,qwen4-tpu-serve.cc}` first.

### Step 1: `#authority` `exec-call-decode-policy.coax` (`0` Surviving Mutants)
1. Write `#test` + `#forall` checks first and implement `#authority` `exec-call-decode-policy.coax`:
   - Streaming tag scanner state machine (`NORMAL -> IN_THINK -> IN_EXEC_CALL -> AWAIT_VM -> INJECT_RESULT`) that handles arbitrary UTF-8/BPE token boundaries cleanly without false triggers inside string literals when `enable_exec_vm == false`.
   - Enforce per-call fuel/memory/output byte bounds, max calls per turn (`<= 8`), deterministic trap formatting (`<exec_result status="trap:out_of_fuel">`), Ch 234 `(start_tok, end_tok, loss_mask=0, span_sha256)` recording so environment tokens are masked during RL/SFT, and bit-exact cross-platform (`ARM64` == `x86_64` == `TPU host`) digest reproducibility.
2. Run `./coax/bin/coax test psionic/lib/exec-call-decode-policy.coax` and `./coax/bin/coax mutate psionic/lib/exec-call-decode-policy.coax --root-only` to **`0` surviving mutants**, and register in `psionic/check.sh`.

### Step 2: Non-Blocking Per-Slot Integration in `qwen4-serve.c` & `qwen4-tpu-serve.cc`
1. Wire `exec_vm_enabled` (request `exec_vm: true` or `--enable-exec-vm`) into both `qwen4-serve.c` and `qwen4-tpu-serve.cc`:
   - When slot `s` closes `</exec_call>`, mark slot `s` `SLOT_EXEC_WAIT` (`0` tokens sampled for slot `s` while other active slots continue decoding unimpeded!), execute `exec-vm-v1`, enqueue the tokenized `<exec_result>...</exec_result>` continuation onto slot `s`'s KV/GDN state (preserving exact `G1/G2` prefix integrity), and resume decoding seamlessly.
   - Include `exec_spans` (`[{call_idx, span_sha256, fuel_used, start_tok, end_tok}]`) in the final response / receipt JSON.

### Step 3: Cross-Backend Parity & Live E2E Verification (`19421–19430`), Push & Close `psionic#1241`
1. Verify `exec_call_decode_test.c` + live HTTP SSE multi-call arithmetic/hash/loop turns on local Metal (`:19421`) and `oa-serve-us` (`:8080`) proving:
   - Bit-exact `span_sha256` match between ARM64 Metal and x86_64 Cloud TPU host;
   - Infinite-loop `<exec_call>` deterministically traps on `out_of_fuel` in `< 5 ms` while a concurrent sibling SSE stream suffers `< 2 ms` ITL jitter;
   - `pa_verify_exec_span_digest` validates every emitted span and rejects 1-bit tampered `<exec_result>` payloads.
2. Rebase `/Users/christopherdavid/work/psionic-r3-lane1-execvm` onto `origin/main`, push `HEAD:main`, close `OpenAgentsInc/psionic#1241` (checking off `OO-06` in `openagents#14665`), and remove the worktree + `/tmp/oa-r3-lane1`.
