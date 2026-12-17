"""Multi-harness SWE trace ingestion, Ch 247 + SWE-bench decontamination, and 9-role byte-span annotation."""

from __future__ import annotations

import hashlib
import json
import random
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq
from huggingface_hub import hf_hub_download

# 9-Role Token/Byte Loss Classes (AGENTIC_PRETRAINING_SPEC.md §4.3)
ROLE_C1_UNSEEN_ARG = 1      # 1.35 — Unseen <parameter> value bytes
ROLE_C2_COPIED_ARG = 2      # 1.00 — In-session copied <parameter> value bytes
ROLE_C3_EXEC_CALL = 3       # 1.35 — Seam-2 <exec_call> payload bytes
ROLE_C4_CLOSING_DELIM = 4   # 1.00 — Closing </parameter>, </function>, </tool_call>, </exec_call>
ROLE_C5_OPEN_TAG = 5        # 0.25 — Opening XML tags & function/param headers
ROLE_C6_THINK = 6           # 0.20 — <think>...</think> reasoning spans
ROLE_C7_PROSE = 7           # 0.15 — Assistant summary prose
ROLE_C8_CONTEXT = 8         # 0.05 — Meta, Step-0 briefing, user prompt
ROLE_C9_STDOUT = 9          # 0.02 — Raw <tool_response> / <exec_return> terminal output

DEFAULT_ROLE_WEIGHTS: dict[int, float] = {
    ROLE_C1_UNSEEN_ARG: 1.35,
    ROLE_C2_COPIED_ARG: 1.00,
    ROLE_C3_EXEC_CALL: 1.35,
    ROLE_C4_CLOSING_DELIM: 1.00,
    ROLE_C5_OPEN_TAG: 0.25,
    ROLE_C6_THINK: 0.20,
    ROLE_C7_PROSE: 0.15,
    ROLE_C8_CONTEXT: 0.05,
    ROLE_C9_STDOUT: 0.02,
}

# 12 SWE-bench Verified target repositories (strictly blocked per Spec §3.2 Filter B)
SWEBENCH_VERIFIED_REPOS: frozenset[str] = frozenset(
    {
        "astropy/astropy",
        "django/django",
        "matplotlib/matplotlib",
        "mwaskom/seaborn",
        "pallets/flask",
        "psf/requests",
        "pydata/xarray",
        "pylint-dev/pylint",
        "pytest-dev/pytest",
        "scikit-learn/scikit-learn",
        "sphinx-doc/sphinx",
        "sympy/sympy",
    }
)

# Smallest public shards spanning all 5 harnesses in nvidia/Open-SWE-Traces
OPEN_SWE_SHARDS: tuple[tuple[str, str], ...] = (
    ("claudecode", "data/claudecode/qwen38_27b/scale-swe/train-00006-of-00007.parquet"),
    ("openhands", "data/openhands/qwen38_27b/scale-swe/train-00005-of-00006.parquet"),
    ("openhands", "data/openhands/qwen38_flash_next/scale-swe/thinking-low/train-00006-of-00007.parquet"),
    ("sweagent", "data/sweagent/qwen38_flash_next/scale-swe/thinking-low/train-00006-of-00007.parquet"),
    ("minisweagent", "data/minisweagent/qwen38_flash_next/swe-rebench-v2/thinking-low/train-00008-of-00009.parquet"),
    ("opencode", "data/opencode/qwen38_flash_next/swe-rebench-v2/thinking-medium/train-00007-of-00008.parquet"),
)

_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9_\-]{20,}"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
)


@dataclass
class AnnotatedTrace:
    trace_id: str
    source: str
    harness: str
    repo: str
    resolved: int
    text: str
    masked_text: str
    # Compact run-length encoded byte spans: list of [start_byte, end_byte, role_id]
    spans: list[tuple[int, int, int]]
    # Matching spans inside `masked_text` where prior tool outputs are `[output hidden]`
    masked_spans: list[tuple[int, int, int]]

    def to_json(self) -> str:
        return json.dumps(
            {
                "trace_id": self.trace_id,
                "source": self.source,
                "harness": self.harness,
                "repo": self.repo,
                "resolved": self.resolved,
                "text": self.text,
                "masked_text": self.masked_text,
                "spans": self.spans,
                "masked_spans": self.masked_spans,
            },
            ensure_ascii=False,
        )

    @classmethod
    def from_json(cls, line: str) -> "AnnotatedTrace":
        d = json.loads(line)
        return cls(
            trace_id=d["trace_id"],
            source=d["source"],
            harness=d["harness"],
            repo=d["repo"],
            resolved=int(d["resolved"]),
            text=d["text"],
            masked_text=d["masked_text"],
            spans=[(int(a), int(b), int(c)) for a, b, c in d["spans"]],
            masked_spans=[(int(a), int(b), int(c)) for a, b, c in d["masked_spans"]],
        )


def load_protected_tb_slugs(repo_root: Path) -> frozenset[str]:
    splits_path = repo_root / "evals" / "terminal-bench" / "splits" / "tb41-splits.json"
    if not splits_path.exists():
        return frozenset()
    data = json.loads(splits_path.read_text(encoding="utf-8"))
    slugs = set(data.get("tasks", {}).keys())
    for group in data.get("splits", {}).values():
        if isinstance(group, list):
            slugs.update(str(x) for x in group)
    return frozenset(slugs)


def canonicalize_repo(raw_repo: str) -> str:
    r = (raw_repo or "").strip().lower()
    if "__" in r and "/" not in r:
        parts = r.split("__", 1)
        r = f"{parts[0]}/{parts[1]}"
    return r


def redact_secrets(text: str) -> str:
    out = text
    for pat in _SECRET_PATTERNS:
        out = pat.sub("[REDACTED_SECRET]", out)
    return out


def check_decontamination(
    repo: str,
    instance_id: str,
    head_text: str,
    protected_tb_slugs: frozenset[str],
) -> tuple[bool, str]:
    """Return (admitted, rejection_reason) under Ch 247 + SWE-bench Verified + DSML rules."""
    canon_repo = canonicalize_repo(repo)
    if canon_repo in SWEBENCH_VERIFIED_REPOS:
        return False, "swebench_verified_repo"
    low_head = f"{instance_id}\n{canon_repo}\n{head_text[:8000]}".lower()
    for swe_repo in SWEBENCH_VERIFIED_REPOS:
        if swe_repo in low_head or swe_repo.replace("/", "__") in low_head:
            return False, "swebench_verified_prompt_leak"
    for slug in protected_tb_slugs:
        if slug.lower() in low_head:
            return False, f"tb41_slug_blocked:{slug}"
    if "<｜dsml｜" in low_head or "<|dsml|" in low_head:
        return False, "dsml_markup_leak"
    return True, "ok"


class _SpanBuilder:
    """Builds UTF-8 text alongside exact contiguous (start_byte, end_byte, role_id) spans."""

    def __init__(self) -> None:
        self.parts: list[str] = []
        self.spans: list[tuple[int, int, int]] = []
        self.byte_cursor: int = 0
        self.seen_6grams: set[bytes] = set()

    def append(self, chunk: str, role: int, index_for_copy: bool = True) -> None:
        if not chunk:
            return
        b = chunk.encode("utf-8")
        start = self.byte_cursor
        end = start + len(b)
        self.parts.append(chunk)
        if self.spans and self.spans[-1][2] == role and self.spans[-1][1] == start:
            prev_s, _, _ = self.spans[-1]
            self.spans[-1] = (prev_s, end, role)
        else:
            self.spans.append((start, end, role))
        self.byte_cursor = end
        if index_for_copy and len(b) >= 6:
            # Index 6-byte rolling windows so subsequent tool arguments can separate copied vs unseen bytes.
            step = 1 if len(b) <= 512 else 2
            for i in range(0, len(b) - 5, step):
                self.seen_6grams.add(b[i : i + 6])

    def append_arg_value(self, val: str) -> None:
        """Partition argument value into ROLE_C2_COPIED_ARG vs ROLE_C1_UNSEEN_ARG at token/word granularity."""
        if not val:
            return
        # Split into identifier/word/whitespace chunks so UTF-8 boundaries stay clean.
        tokens = re.findall(r"[A-Za-z0-9_./\-]{4,}|[^A-Za-z0-9_./\-]+|[A-Za-z0-9_./\-]{1,3}", val)
        for tok in tokens:
            tb = tok.encode("utf-8")
            copied = False
            if len(tb) >= 6:
                hits = sum(1 for i in range(len(tb) - 5) if tb[i : i + 6] in self.seen_6grams)
                copied = hits >= max(1, (len(tb) - 5) // 2)
            role = ROLE_C2_COPIED_ARG if copied else ROLE_C1_UNSEEN_ARG
            self.append(tok, role, index_for_copy=True)

    def build(self) -> tuple[str, list[tuple[int, int, int]]]:
        return "".join(self.parts), self.spans


def render_agent_q_trace(
    *,
    trace_id: str,
    source: str,
    harness: str,
    repo: str,
    resolved: int,
    step_zero: str,
    user_prompt: str,
    turns: list[dict[str, Any]],
    max_total_bytes: int = 16384,
) -> AnnotatedTrace | None:
    """Render both Full and [output hidden] Observation-Masked Agent Q XML traces with exact 9-role spans."""
    full_b = _SpanBuilder()
    mask_b = _SpanBuilder()

    header = f'<trajectory_meta resolved="{int(resolved)}" harness="{harness}" repo="{repo}"/>\n'
    for b in (full_b, mask_b):
        b.append(header, ROLE_C8_CONTEXT)
        if step_zero:
            b.append(f"<step_zero_briefing>\n{step_zero.strip()}\n</step_zero_briefing>\n", ROLE_C8_CONTEXT)
        b.append(f"<user_prompt>\n{user_prompt.strip()[:3200]}\n</user_prompt>\n", ROLE_C8_CONTEXT)

    tool_call_count = 0
    for turn in turns:
        if full_b.byte_cursor >= max_total_bytes:
            break
        role = turn.get("role", "")
        if role == "assistant":
            think = (turn.get("think") or "").strip()
            prose = (turn.get("prose") or "").strip()
            exec_calls = turn.get("exec_calls") or []
            tool_calls = turn.get("tool_calls") or []

            if think:
                for b in (full_b, mask_b):
                    b.append("<think>\n", ROLE_C5_OPEN_TAG)
                    b.append(think[:1200] + "\n", ROLE_C6_THINK)
                    b.append("</think>\n", ROLE_C5_OPEN_TAG)
            for ec in exec_calls:
                mod_name = str(ec.get("module", "oa-exec-edit-anchor"))
                payload = str(ec.get("payload", ""))
                ret_val = str(ec.get("return", "OK"))
                for b in (full_b, mask_b):
                    b.append(f'<exec_call module="{mod_name}">', ROLE_C5_OPEN_TAG)
                    b.append(payload, ROLE_C3_EXEC_CALL)
                    b.append("</exec_call>\n", ROLE_C4_CLOSING_DELIM)
                    b.append(f"<exec_return>{ret_val}</exec_return>\n", ROLE_C9_STDOUT)
            if prose and not tool_calls:
                for b in (full_b, mask_b):
                    b.append(prose[:1200] + "\n", ROLE_C7_PROSE)
            for tc in tool_calls:
                fn_name = str(tc.get("name") or "bash").strip().lower()
                params: dict[str, str] = tc.get("params") or {}
                if not params:
                    continue
                tool_call_count += 1
                for b in (full_b, mask_b):
                    b.append(f"<tool_call>\n<function={fn_name}>\n", ROLE_C5_OPEN_TAG)
                for p_key, p_val in params.items():
                    val_clean = str(p_val)[:2000]
                    for b in (full_b, mask_b):
                        b.append(f"<parameter={p_key}>", ROLE_C5_OPEN_TAG)
                    full_b.append_arg_value(val_clean)
                    mask_b.append_arg_value(val_clean)
                    for b in (full_b, mask_b):
                        b.append("</parameter>\n", ROLE_C4_CLOSING_DELIM)
                for b in (full_b, mask_b):
                    b.append("</function>\n</tool_call>\n", ROLE_C4_CLOSING_DELIM)
        elif role == "tool":
            obs = str(turn.get("content") or "").strip()[:2400]
            full_b.append(f"<tool_response>\n{obs}\n</tool_response>\n", ROLE_C9_STDOUT)
            mask_b.append("<tool_response>\n[output hidden]\n</tool_response>\n", ROLE_C9_STDOUT, index_for_copy=False)

    if tool_call_count == 0:
        return None
    full_text, full_spans = full_b.build()
    mask_text, mask_spans = mask_b.build()
    return AnnotatedTrace(
        trace_id=trace_id,
        source=source,
        harness=harness,
        repo=repo,
        resolved=resolved,
        text=redact_secrets(full_text),
        masked_text=redact_secrets(mask_text),
        spans=full_spans,
        masked_spans=mask_spans,
    )


def _parse_upstream_tool_calls(raw_tcs: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not raw_tcs:
        return out
    for tc in raw_tcs:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") or {}
        name = str(fn.get("name") or tc.get("name") or "bash")
        raw_args = fn.get("arguments")
        params: dict[str, str] = {}
        if isinstance(raw_args, str):
            try:
                parsed = json.loads(raw_args)
                if isinstance(parsed, dict):
                    params = {str(k): str(v) if not isinstance(v, (dict, list)) else json.dumps(v) for k, v in parsed.items()}
                else:
                    params = {"input": raw_args}
            except Exception:
                params = {"command": raw_args}
        elif isinstance(raw_args, dict):
            params = {str(k): str(v) for k, v in raw_args.items()}
        if params:
            out.append({"name": name, "params": params})
    return out


def stream_open_swe_traces(
    cache_dir: Path,
    protected_tb_slugs: frozenset[str],
    max_per_shard: int = 90,
) -> tuple[list[AnnotatedTrace], dict[str, int]]:
    """Download compact multi-harness shards from nvidia/Open-SWE-Traces and decontaminate."""
    stats = {
        "raw_rows_scanned": 0,
        "admitted": 0,
        "rejected_swebench": 0,
        "rejected_tb41": 0,
        "rejected_dsml": 0,
        "rejected_dedup_or_empty": 0,
        "resolved_1": 0,
        "resolved_0": 0,
    }
    seen_hashes: set[str] = set()
    traces: list[AnnotatedTrace] = []

    for harness, shard_rel in OPEN_SWE_SHARDS:
        local_parquet = Path(
            hf_hub_download(
                "nvidia/Open-SWE-Traces",
                shard_rel,
                repo_type="dataset",
                cache_dir=str(cache_dir / "hf"),
            )
        )
        tbl = pq.read_table(local_parquet)
        n = min(tbl.num_rows, max_per_shard)
        for idx in range(n):
            stats["raw_rows_scanned"] += 1
            repo = str(tbl["repo"][idx].as_py() or "")
            inst_id = str(tbl["instance_id"][idx].as_py() or f"{harness}_{idx}")
            resolved_raw = str(tbl["resolved"][idx].as_py() or "0")
            resolved = 1 if resolved_raw in ("1", "True", "true") else 0
            msgs = tbl["messages"][idx].as_py() or []
            if len(msgs) < 3:
                stats["rejected_dedup_or_empty"] += 1
                continue

            sys_txt = ""
            user_txt = ""
            turns: list[dict[str, Any]] = []
            for m in msgs:
                r = m.get("role", "")
                c = str(m.get("content") or "")
                if r == "system" and not sys_txt:
                    sys_txt = c[:600]
                elif r == "user" and not user_txt:
                    user_txt = c
                elif r == "assistant":
                    tcs = _parse_upstream_tool_calls(m.get("tool_calls"))
                    # minisweagent often embeds ```bash ... ``` inside content when tool_calls is empty
                    if not tcs and "```bash" in c:
                        m_bash = re.search(r"```bash\s*\n(.*?)```", c, flags=re.DOTALL)
                        if m_bash:
                            tcs = [{"name": "bash", "params": {"command": m_bash.group(1).strip()}}]
                    turns.append(
                        {
                            "role": "assistant",
                            "think": str(m.get("reasoning_content") or ""),
                            "prose": c if not tcs else "",
                            "tool_calls": tcs,
                        }
                    )
                elif r in ("tool", "user") and turns:
                    turns.append({"role": "tool", "content": c})

            admitted, reason = check_decontamination(
                repo, inst_id, f"{sys_txt}\n{user_txt}", protected_tb_slugs
            )
            if not admitted:
                if "swebench" in reason:
                    stats["rejected_swebench"] += 1
                elif "tb41" in reason:
                    stats["rejected_tb41"] += 1
                elif "dsml" in reason:
                    stats["rejected_dsml"] += 1
                continue

            first_asst = next((t for t in turns if t["role"] == "assistant"), None)
            dedup_key = hashlib.blake2b(
                f"{canonicalize_repo(repo)}|{user_txt[:512]}|{json.dumps(first_asst, sort_keys=True)[:512]}".encode("utf-8"),
                digest_size=16,
            ).hexdigest()
            if dedup_key in seen_hashes:
                stats["rejected_dedup_or_empty"] += 1
                continue

            tr = render_agent_q_trace(
                trace_id=f"openswe-{harness}-{idx:04d}",
                source="nvidia/Open-SWE-Traces",
                harness=harness,
                repo=canonicalize_repo(repo) or f"unknown/{harness}",
                resolved=resolved,
                step_zero=f"cwd=/testbed · repo={canonicalize_repo(repo)} · harness={harness}",
                user_prompt=user_txt,
                turns=turns[:18],
            )
            if tr is None:
                stats["rejected_dedup_or_empty"] += 1
                continue
            seen_hashes.add(dedup_key)
            traces.append(tr)
            stats["admitted"] += 1
            stats[f"resolved_{resolved}"] += 1

    return traces, stats


# ---------------------------------------------------------------------------
# Procedural Micro-Repo Agent Q XML Trajectories (Train-Only Families;
# Strictly Disjoint Identifiers/Repos/Constants From `sandbox_eval.py`!)
# ---------------------------------------------------------------------------

_TRAIN_WORDS = (
    "alpha", "bravo", "cobalt", "delta", "ember", "falcon", "granite", "harbor",
    "indigo", "jasper", "kestrel", "lumen", "matrix", "nimbus", "onyx", "prism",
    "quartz", "ripple", "sierra", "titan", "umbra", "vertex", "willow", "xenon",
    "billing", "quota", "codec", "policy", "router", "rounding", "window", "bucket",
    "loader", "rollup", "ledger", "engine", "worker", "stream", "buffer", "parser",
    "guard", "bounds", "margin", "rule", "calc", "payout", "clock", "check",
    "proxy", "header", "norm", "shard", "batch", "split", "queue", "page",
    "daemon", "flag", "reader", "perf", "drift", "bench", "spine", "chain",
)

_HOLDOUT_PAIRS = frozenset(
    {
        ("ledger_guard", "quota_bounds"),
        ("margin_gate", "cap_rule"),
        ("clearing_house", "fee_calc"),
        ("escrow_math", "payout_net"),
        ("session_lease", "clock_check"),
        ("ticket_broker", "ttl_gate"),
        ("wire_proxy", "header_norm"),
        ("http_ingress", "key_canon"),
        ("shard_planner", "batch_split"),
        ("queue_packer", "page_count"),
        ("daemon_env", "flag_reader"),
        ("boot_cfg", "env_bool"),
        ("perf_watch", "drift_pct"),
        ("bench_stats", "rel_shift"),
        ("spine_loader", "unique_list"),
        ("hook_chain", "order_set"),
        ("quota_check", "ledger_rule"),
        ("payout_guard", "margin_calc"),
        ("clock_window", "policy_check"),
        ("proxy_router", "header_split"),
        ("batch_queue", "shard_page"),
        ("daemon_reader", "flag_norm"),
        ("perf_bench", "drift_calc"),
        ("spine_chain", "loader_rule"),
    }
)

_TRAIN_FN_SPECS: tuple[tuple[str, str, str, str, str], ...] = (
    ("clamp_credit_cents", "max(lo, val - hi)", "min(hi, max(lo, val))", "AssertionError: assert -30 == 100", "Clamp integer cents into [lo, hi]"),
    ("net_after_bps_fee", "gross + (gross * bps) // 10000", "gross - (gross * bps) // 10000", "AssertionError: assert 10250 == 9750", "Subtract basis-point fee from gross amount"),
    ("is_window_expired", "now_ms < start_ms + ttl_ms", "now_ms >= start_ms + ttl_ms", "AssertionError: assert False is True", "Return True once elapsed time reaches ttl_ms"),
    ("normalize_header_key", "raw.strip().upper().replace('-', '_')", "raw.strip().lower().replace('_', '-')", "AssertionError: assert 'X_TRACE_ID' == 'x-trace-id'", "Canonicalize HTTP header names to lowercase hyphenated form"),
    ("chunk_count_ceil", "total_items // chunk_size", "(total_items + chunk_size - 1) // chunk_size", "AssertionError: assert 2 == 3", "Compute ceiling number of batches for total_items"),
    ("parse_bool_flag", "val.strip().lower() in ('1', 'false')", "val.strip().lower() in ('1', 'true', 'yes', 'on')", "AssertionError: assert False is True", "Parse environment boolean string"),
    ("rolling_delta_pct", "(cur - prev) * 100 // cur", "(cur - prev) * 100 // prev", "AssertionError: assert 20 == 25", "Compute integer percent change relative to prev"),
    ("dedup_keep_order", "sorted(set(items))", "list(dict.fromkeys(items))", "AssertionError: assert ['a', 'b', 'z'] == ['z', 'a', 'b']", "Remove duplicates while preserving first-seen order"),
)


def synthesize_agent_q_micro_traces(count: int = 960, seed: int = 1337) -> tuple[list[AnnotatedTrace], list[str]]:
    """Generate 1-tool-per-turn Agent Q XML traces over unseen combinations of software vocabulary words."""
    rng = random.Random(seed)
    traces: list[AnnotatedTrace] = []
    plain_code_docs: list[str] = []

    for i in range(count):
        while True:
            w1, w2, w3, w4 = rng.sample(_TRAIN_WORDS, 4)
            pkg = f"{w1}_{w2}"
            mod_stem = f"{w3}_{w4}"
            if (pkg, mod_stem) not in _HOLDOUT_PAIRS:
                break
        rel_file = f"src/{pkg}/{mod_stem}.py"
        test_file = f"tests/test_{mod_stem}.py"
        fn_base, buggy_expr, fixed_expr, fail_msg, desc = _TRAIN_FN_SPECS[i % len(_TRAIN_FN_SPECS)]
        # Keep training strictly snake_case so MixedCase in sandbox_eval.py genuinely tests DualSurface stem sharing!
        fn_name = fn_base
        helper_const = (i % 17) + 2

        if "lo, val" in fixed_expr:
            sig = f"def {fn_name}(val: int, lo: int = 0, hi: int = {helper_const * 10}) -> int:"
        elif "gross" in fixed_expr:
            sig = f"def {fn_name}(gross: int, bps: int = {helper_const * 25}) -> int:"
        elif "ttl_ms" in fixed_expr:
            sig = f"def {fn_name}(start_ms: int, now_ms: int, ttl_ms: int = {helper_const * 100}) -> bool:"
        elif "raw" in fixed_expr:
            sig = f"def {fn_name}(raw: str) -> str:"
        elif "chunk_size" in fixed_expr:
            sig = f"def {fn_name}(total_items: int, chunk_size: int = {helper_const}) -> int:"
        elif "prev" in fixed_expr:
            sig = f"def {fn_name}(prev: int, cur: int) -> int:"
        elif "items" in fixed_expr:
            sig = f"def {fn_name}(items: list[str]) -> list[str]:"
        else:
            sig = f"def {fn_name}(val: str) -> bool:"

        buggy_src = (
            f'"""Module {pkg}.{mod_stem}: {desc}."""\n\n'
            f"DEFAULT_FACTOR = {helper_const}\n\n"
            f"{sig}\n"
            f"    return {buggy_expr}\n"
        )
        fixed_src = (
            f'"""Module {pkg}.{mod_stem}: {desc}."""\n\n'
            f"DEFAULT_FACTOR = {helper_const}\n\n"
            f"{sig}\n"
            f"    return {fixed_expr}\n"
        )
        plain_code_docs.append(
            f"# Repository train/{pkg}\n# File: {rel_file}\n{fixed_src}\n# Specification: {desc}\n"
        )

        # ~45% resolved=0 trajectories (teach repo read, pytest triage & path copying across unique paths!)
        resolved = 0 if (i % 9 in (1, 3, 5, 7)) else 1
        step_zero = f"os=darwin/arm64 · cwd=/workspace/{pkg} · files={rel_file}, {test_file} · pytest=ready"
        user_prompt = (
            f"Fix the failing test in `{rel_file}` (`{fn_name}`): {desc}. "
            f"Run `pytest -q` to verify before calling `finish`."
        )

        # Strictly 1 <tool_call> per assistant turn; <think> expresses reasoning plan while <parameter=...> copies exact identifiers directly from <step_zero_briefing> / <user_prompt>!
        turns: list[dict[str, Any]] = [
            {
                "role": "assistant",
                "think": "Read the target source module first to inspect the buggy implementation.",
                "tool_calls": [{"name": "read", "params": {"path": rel_file}}],
            },
            {
                "role": "tool",
                "content": f"FILE {rel_file}:\n{buggy_src}",
            },
        ]

        if resolved == 1:
            turns.extend(
                [
                    {
                        "role": "assistant",
                        "think": "Replace the buggy return expression with the exact fix.",
                        "tool_calls": [
                            {
                                "name": "edit",
                                "params": {
                                    "path": rel_file,
                                    "target": f"    return {buggy_expr}",
                                    "replacement": f"    return {fixed_expr}",
                                },
                            }
                        ],
                    },
                    {"role": "tool", "content": f"Updated {rel_file} (+1 -1 lines)."},
                    {
                        "role": "assistant",
                        "think": "Run pytest to verify the patch passes all assertions.",
                        "tool_calls": [{"name": "bash", "params": {"command": "pytest -q"}}],
                    },
                    {"role": "tool", "content": "PYTEST:\n2 passed in 0.03s"},
                    {
                        "role": "assistant",
                        "think": "Verification passed; complete the session.",
                        "tool_calls": [{"name": "finish", "params": {"summary": "Verified fix with pytest"}}],
                    },
                ]
            )
        else:
            # Incomplete diagnostic exploration trajectory (teaches read + pytest diagnosis & path copying without sabotaging edits!)
            turns.extend(
                [
                    {
                        "role": "assistant",
                        "think": "Inspect the failing test output first.",
                        "tool_calls": [{"name": "bash", "params": {"command": "pytest -q"}}],
                    },
                    {"role": "tool", "content": f"PYTEST:\nF\n{test_file}:9: {fail_msg}\n1 failed in 0.04s"},
                ]
            )

        tr = render_agent_q_trace(
            trace_id=f"qmicro-{i:04d}",
            source="agent-q-procedural-train",
            harness="agent-q",
            repo=f"train/{pkg}",
            resolved=resolved,
            step_zero=step_zero,
            user_prompt=user_prompt,
            turns=turns,
        )
        if tr is not None:
            traces.append(tr)

    return traces, plain_code_docs


def build_or_load_corpus(
    data_dir: Path,
    repo_root: Path,
    force_rebuild: bool = False,
) -> dict[str, Any]:
    """Materialize train / val_openswe / val_qmicro splits and corpus statistics."""
    data_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = data_dir / "corpus_manifest.json"
    train_path = data_dir / "train.jsonl"
    val_swe_path = data_dir / "val_openswe.jsonl"
    val_q_path = data_dir / "val_qmicro.jsonl"
    plain_path = data_dir / "plain_code_docs.jsonl"

    if manifest_path.exists() and train_path.exists() and val_swe_path.exists() and not force_rebuild:
        return {
            "manifest": json.loads(manifest_path.read_text(encoding="utf-8")),
            "train": [AnnotatedTrace.from_json(l) for l in train_path.read_text(encoding="utf-8").splitlines() if l],
            "val_openswe": [AnnotatedTrace.from_json(l) for l in val_swe_path.read_text(encoding="utf-8").splitlines() if l],
            "val_qmicro": [AnnotatedTrace.from_json(l) for l in val_q_path.read_text(encoding="utf-8").splitlines() if l],
            "plain_docs": [json.loads(l)["text"] for l in plain_path.read_text(encoding="utf-8").splitlines() if l],
        }

    protected_slugs = load_protected_tb_slugs(repo_root)
    openswe_traces, swe_stats = stream_open_swe_traces(data_dir, protected_slugs, max_per_shard=90)
    qmicro_traces, plain_docs = synthesize_agent_q_micro_traces(count=960, seed=1337)

    # Group-disjoint split by repository hash so zero repo leaks between train and val_openswe!
    swe_train: list[AnnotatedTrace] = []
    swe_val: list[AnnotatedTrace] = []
    for tr in openswe_traces:
        h = int(hashlib.blake2b(tr.repo.encode("utf-8"), digest_size=4).hexdigest(), 16)
        if h % 5 == 0 and len(swe_val) < 64:
            swe_val.append(tr)
        else:
            swe_train.append(tr)

    q_train = qmicro_traces[:880]
    q_val = qmicro_traces[880:]
    train_all = swe_train + q_train
    rng = random.Random(20261207)
    rng.shuffle(train_all)

    # Measure empirical byte-role composition across real Open-SWE-Traces!
    role_bytes = {r: 0 for r in range(1, 10)}
    for tr in openswe_traces:
        for b0, b1, r in tr.spans:
            role_bytes[r] = role_bytes.get(r, 0) + (b1 - b0)
    total_swe_bytes = max(1, sum(role_bytes.values()))
    total_arg_bytes = max(1, role_bytes[ROLE_C1_UNSEEN_ARG] + role_bytes[ROLE_C2_COPIED_ARG])

    manifest = {
        "manifestType": "agentic-pretrain-corpus",
        "protected_tb_slugs_checked": len(protected_slugs),
        "swebench_verified_repos_blocked": len(SWEBENCH_VERIFIED_REPOS),
        "open_swe_ingestion": swe_stats,
        "counts": {
            "train_total": len(train_all),
            "train_openswe": len(swe_train),
            "train_qmicro": len(q_train),
            "val_openswe_repo_disjoint": len(swe_val),
            "val_qmicro": len(q_val),
            "plain_code_docs": len(plain_docs),
        },
        "total_train_utf8_bytes": sum(len(t.text.encode("utf-8")) for t in train_all),
        "openswe_byte_distribution": {
            "stdout_c9_share": round(role_bytes[ROLE_C9_STDOUT] / total_swe_bytes, 4),
            "context_c8_share": round(role_bytes[ROLE_C8_CONTEXT] / total_swe_bytes, 4),
            "think_c6_share": round(role_bytes[ROLE_C6_THINK] / total_swe_bytes, 4),
            "tool_args_c1_c2_share": round(total_arg_bytes / total_swe_bytes, 4),
            "in_context_copied_arg_byte_fraction": round(role_bytes[ROLE_C2_COPIED_ARG] / total_arg_bytes, 4),
        },
    }

    train_path.write_text("\n".join(t.to_json() for t in train_all) + "\n", encoding="utf-8")
    val_swe_path.write_text("\n".join(t.to_json() for t in swe_val) + "\n", encoding="utf-8")
    val_q_path.write_text("\n".join(t.to_json() for t in q_val) + "\n", encoding="utf-8")
    # Also include decontaminated code/files extracted from swe_train tool outputs so Arm 5 has equal byte diversity
    extra_plain = [
        json.dumps({"text": re.sub(r"<[^>]+>", "", t.text)}, ensure_ascii=False) for t in swe_train
    ] + [json.dumps({"text": d}, ensure_ascii=False) for d in plain_docs]
    plain_path.write_text("\n".join(extra_plain) + "\n", encoding="utf-8")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    return {
        "manifest": manifest,
        "train": train_all,
        "val_openswe": swe_val,
        "val_qmicro": q_val,
        "plain_docs": [json.loads(l)["text"] for l in extra_plain],
    }
