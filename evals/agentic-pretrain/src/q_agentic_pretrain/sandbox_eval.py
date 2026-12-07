"""Live multi-turn isolated temp-repo sandbox coding benchmark with real pytest verifiers & Class-E exact cores."""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .tokenizer import CLOSING_DELIM_STRINGS


@dataclass(frozen=True)
class SandboxCodingTask:
    task_id: str
    pkg_name: str
    rel_file: str
    fn_name: str
    desc: str
    buggy_code: str
    visible_test_code: str
    oracle_test_code: str


def build_heldout_sandbox_tasks() -> list[SandboxCodingTask]:
    """16 held-out Python bug-fix tasks: 8 Tier-A unseen word combinations + 8 Tier-B MixedCase/Subword-OOD tasks."""
    specs = [
        # Tier A (even indices): Unseen combinations of in-vocab software words (strictly excluded from _HOLDOUT_PAIRS!)
        # Tier B (odd indices): MixedCase function stems + subword-OOD module names testing DualSurface & subword limits!
        (
            "sb_01_tierA_clamp_quota",
            "quota_check",
            "ledger_rule",
            "clamp_credit_cents",
            "Clamp integer cents into [lo, hi]",
            "def clamp_credit_cents(val: int, lo: int = 0, hi: int = 250) -> int:",
            "max(lo, val - hi)",
            "assert clamp_credit_cents(400, 0, 250) == 250\n    assert clamp_credit_cents(-5, 0, 250) == 0",
            "assert clamp_credit_cents(120, 10, 250) == 120\n    assert clamp_credit_cents(999, 10, 250) == 250\n    assert clamp_credit_cents(3, 10, 250) == 10",
        ),
        (
            "sb_02_tierB_Clamp_UpperCase",
            "ledger_guard",
            "quota_bounds",
            "Clamp_Credit_Cents",
            "Clamp integer cents into [lo, hi]",
            "def Clamp_Credit_Cents(val: int, lo: int = 0, hi: int = 500) -> int:",
            "max(lo, val - hi)",
            "assert Clamp_Credit_Cents(700, 0, 500) == 500",
            "assert Clamp_Credit_Cents(-20, 0, 500) == 0\n    assert Clamp_Credit_Cents(333, 0, 500) == 333\n    assert Clamp_Credit_Cents(800, 5, 500) == 500",
        ),
        (
            "sb_03_tierA_bps_payout",
            "payout_guard",
            "margin_calc",
            "net_after_bps_fee",
            "Subtract basis-point fee from gross amount",
            "def net_after_bps_fee(gross: int, bps: int = 150) -> int:",
            "gross + (gross * bps) // 10000",
            "assert net_after_bps_fee(20000, 150) == 19700",
            "assert net_after_bps_fee(10000, 250) == 9750\n    assert net_after_bps_fee(5000, 0) == 5000\n    assert net_after_bps_fee(40000, 500) == 38000",
        ),
        (
            "sb_04_tierB_Bps_MixedCase",
            "escrow_math",
            "payout_net",
            "Net_After_Bps_Fee",
            "Subtract basis-point fee from gross amount",
            "def Net_After_Bps_Fee(gross: int, bps: int = 300) -> int:",
            "gross + (gross * bps) // 10000",
            "assert Net_After_Bps_Fee(10000, 300) == 9700",
            "assert Net_After_Bps_Fee(50000, 100) == 49500\n    assert Net_After_Bps_Fee(8000, 250) == 7800",
        ),
        (
            "sb_05_tierA_window_expiry",
            "clock_window",
            "policy_check",
            "is_window_expired",
            "Return True once elapsed time reaches ttl_ms",
            "def is_window_expired(start_ms: int, now_ms: int, ttl_ms: int = 3000) -> bool:",
            "now_ms < start_ms + ttl_ms",
            "assert is_window_expired(1000, 4000, 3000) is True\n    assert is_window_expired(1000, 2500, 3000) is False",
            "assert is_window_expired(500, 3500, 3000) is True\n    assert is_window_expired(500, 3499, 3000) is False\n    assert is_window_expired(0, 9000, 3000) is True",
        ),
        (
            "sb_06_tierB_lease_subword_ood",
            "ticket_broker",
            "ttl_gate",
            "is_window_expired",
            "Return True once elapsed time reaches ttl_ms",
            "def is_window_expired(start_ms: int, now_ms: int, ttl_ms: int = 750) -> bool:",
            "now_ms < start_ms + ttl_ms",
            "assert is_window_expired(100, 850, 750) is True",
            "assert is_window_expired(100, 849, 750) is False\n    assert is_window_expired(200, 950, 750) is True",
        ),
        (
            "sb_07_tierA_proxy_header",
            "proxy_router",
            "header_split",
            "normalize_header_key",
            "Canonicalize HTTP header names to lowercase hyphenated form",
            "def normalize_header_key(raw: str) -> str:",
            "raw.strip().upper().replace('-', '_')",
            "assert normalize_header_key('  X_OA_Session_Key ') == 'x-oa-session-key'",
            "assert normalize_header_key('CONTENT_TYPE') == 'content-type'\n    assert normalize_header_key(' X-Request_Id ') == 'x-request-id'",
        ),
        (
            "sb_08_tierB_Header_MixedCase",
            "proxy_norm",
            "header_rule",
            "Normalize_Header_Key",
            "Canonicalize HTTP header names to lowercase hyphenated form",
            "def Normalize_Header_Key(raw: str) -> str:",
            "raw.strip().upper().replace('-', '_')",
            "assert Normalize_Header_Key('X_TRACE_SPAN') == 'x-trace-span'",
            "assert Normalize_Header_Key('  AUTH_BEARER_ID ') == 'auth-bearer-id'\n    assert Normalize_Header_Key('User_Agent') == 'user-agent'",
        ),
        (
            "sb_09_tierA_shard_ceil",
            "batch_queue",
            "shard_page",
            "chunk_count_ceil",
            "Compute ceiling number of batches for total_items",
            "def chunk_count_ceil(total_items: int, chunk_size: int = 8) -> int:",
            "total_items // chunk_size",
            "assert chunk_count_ceil(17, 8) == 3",
            "assert chunk_count_ceil(16, 8) == 2\n    assert chunk_count_ceil(0, 8) == 0\n    assert chunk_count_ceil(1, 8) == 1",
        ),
        (
            "sb_10_tierB_ceil_subword_ood",
            "queue_packer",
            "page_count",
            "chunk_count_ceil",
            "Compute ceiling number of batches for total_items",
            "def chunk_count_ceil(total_items: int, chunk_size: int = 16) -> int:",
            "total_items // chunk_size",
            "assert chunk_count_ceil(33, 16) == 3",
            "assert chunk_count_ceil(32, 16) == 2\n    assert chunk_count_ceil(15, 16) == 1",
        ),
        (
            "sb_11_tierA_daemon_flag",
            "daemon_reader",
            "flag_norm",
            "parse_bool_flag",
            "Parse environment boolean string",
            "def parse_bool_flag(val: str) -> bool:",
            "val.strip().lower() in ('1', 'false')",
            "assert parse_bool_flag('true') is True\n    assert parse_bool_flag('false') is False",
            "assert parse_bool_flag(' YES ') is True\n    assert parse_bool_flag('on') is True\n    assert parse_bool_flag('0') is False",
        ),
        (
            "sb_12_tierB_Flag_MixedCase",
            "daemon_flag",
            "reader_check",
            "Parse_Bool_Flag",
            "Parse environment boolean string",
            "def Parse_Bool_Flag(val: str) -> bool:",
            "val.strip().lower() in ('1', 'false')",
            "assert Parse_Bool_Flag('True') is True\n    assert Parse_Bool_Flag('False') is False",
            "assert Parse_Bool_Flag('1') is True\n    assert Parse_Bool_Flag('on') is True\n    assert Parse_Bool_Flag('off') is False",
        ),
        (
            "sb_13_tierA_perf_delta",
            "perf_bench",
            "drift_calc",
            "rolling_delta_pct",
            "Compute integer percent change relative to prev",
            "def rolling_delta_pct(prev: int, cur: int) -> int:",
            "(cur - prev) * 100 // cur",
            "assert rolling_delta_pct(80, 100) == 25",
            "assert rolling_delta_pct(200, 150) == -25\n    assert rolling_delta_pct(50, 75) == 50",
        ),
        (
            "sb_14_tierB_delta_subword_ood",
            "bench_stats",
            "rel_shift",
            "rolling_delta_pct",
            "Compute integer percent change relative to prev",
            "def rolling_delta_pct(prev: int, cur: int) -> int:",
            "(cur - prev) * 100 // cur",
            "assert rolling_delta_pct(40, 50) == 25",
            "assert rolling_delta_pct(100, 130) == 30\n    assert rolling_delta_pct(100, 90) == -10",
        ),
        (
            "sb_15_tierA_spine_dedup",
            "spine_chain",
            "loader_rule",
            "dedup_keep_order",
            "Remove duplicates while preserving first-seen order",
            "def dedup_keep_order(items: list[str]) -> list[str]:",
            "sorted(set(items))",
            "assert dedup_keep_order(['z', 'a', 'z', 'b']) == ['z', 'a', 'b']",
            "assert dedup_keep_order(['q3', 'q1', 'q3', 'q2']) == ['q3', 'q1', 'q2']\n    assert dedup_keep_order([]) == []",
        ),
        (
            "sb_16_tierB_Dedup_MixedCase",
            "spine_loader",
            "chain_bounds",
            "Dedup_Keep_Order",
            "Remove duplicates while preserving first-seen order",
            "def Dedup_Keep_Order(items: list[str]) -> list[str]:",
            "sorted(set(items))",
            "assert Dedup_Keep_Order(['beta', 'alpha', 'beta']) == ['beta', 'alpha']",
            "assert Dedup_Keep_Order(['c', 'b', 'a', 'b']) == ['c', 'b', 'a']",
        ),
    ]

    tasks: list[SandboxCodingTask] = []
    for tid, pkg, mod, fn_name, desc, sig, buggy_ret, vis_asserts, ora_asserts in specs:
        rel_file = f"src/{pkg}/{mod}.py"
        buggy_code = (
            f'"""Module {pkg}.{mod}: {desc}."""\n\n'
            f"DEFAULT_FACTOR = 7\n\n"
            f"{sig}\n"
            f"    return {buggy_ret}\n"
        )
        vis_test = (
            f"from {pkg}.{mod} import {fn_name}\n\n"
            f"def test_visible_behavior():\n"
            f"    {vis_asserts}\n"
        )
        ora_test = (
            f"from {pkg}.{mod} import {fn_name}\n\n"
            f"def test_oracle_holdout():\n"
            f"    {vis_asserts}\n"
            f"    {ora_asserts}\n"
        )
        tasks.append(
            SandboxCodingTask(
                task_id=tid,
                pkg_name=pkg,
                rel_file=rel_file,
                fn_name=fn_name,
                desc=desc,
                buggy_code=buggy_code,
                visible_test_code=vis_test,
                oracle_test_code=ora_test,
            )
        )
    return tasks


_TOOL_BLOCK_RE = re.compile(r"<tool_call>\s*<function=([A-Za-z0-9_\-]+)>(.*?)</function>\s*</tool_call>", re.DOTALL)
_PARAM_RE = re.compile(r"<parameter=([A-Za-z0-9_\-]+)>(.*?)</parameter>", re.DOTALL)
_EXEC_CALL_RE = re.compile(r'<exec_call\s+module="([^"]+)">(.*?)</exec_call>', re.DOTALL)


def _execute_seam2_class_e(module_name: str, payload: str, ws_root: Path) -> str:
    """Deterministic Seam-2 Class-E `oa-exec-edit-anchor` exact line check."""
    if module_name == "oa-exec-edit-anchor":
        parts = payload.strip().split(":", 1)
        rel = parts[0].strip()
        fp = (ws_root / rel).resolve()
        if fp.exists() and ws_root.resolve() in fp.parents:
            digest = hashlib.sha256(fp.read_bytes()).hexdigest()[:6]
            lines = len(fp.read_text(encoding="utf-8").splitlines())
            return f"ANCHOR_UNIQUE lines={lines} sha256={digest}"
        return "<exec_refuse>FILE_NOT_FOUND</exec_refuse>"
    return "OK"


def _run_pytest_in_ws(ws_root: Path, test_rel: str) -> tuple[int, str]:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ws_root / "src")
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", test_rel],
        cwd=str(ws_root),
        env=env,
        capture_output=True,
        text=True,
        timeout=8.0,
    )
    out = (proc.stdout + "\n" + proc.stderr).strip()
    return proc.returncode, out[:800]


@dataclass
class EpisodeOutcome:
    task_id: str
    passed_oracle: bool
    called_finish: bool
    has_nonempty_diff: bool
    turns_used: int
    unclosed_tool_calls: int
    total_tool_calls: int
    generated_arg_bytes: int
    stuck_4step_triggered: bool
    wall_sec: float


def run_single_sandbox_episode(
    task: SandboxCodingTask,
    generate_assistant_turn_fn: Callable[[str, int], str],
    *,
    max_turns: int = 5,
    trial_seed: int = 0,
) -> EpisodeOutcome:
    """Run one live multi-turn Agent Q episode inside an isolated temporary workspace."""
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix=f"oa_sb_{task.task_id}_") as tmp:
        ws = Path(tmp)
        src_file = ws / task.rel_file
        src_file.parent.mkdir(parents=True, exist_ok=True)
        (src_file.parent / "__init__.py").write_text("", encoding="utf-8")
        src_file.write_text(task.buggy_code, encoding="utf-8")

        test_rel = f"tests/test_{Path(task.rel_file).stem}.py"
        vis_test_file = ws / test_rel
        vis_test_file.parent.mkdir(parents=True, exist_ok=True)
        vis_test_file.write_text(task.visible_test_code, encoding="utf-8")

        transcript = (
            f'<trajectory_meta resolved="1" harness="agent-q" repo="eval/{task.pkg_name}"/>\n'
            f"<step_zero_briefing>\n"
            f"os=darwin/arm64 · cwd=/workspace/{task.pkg_name} · files={task.rel_file}, {test_rel} · pytest=ready\n"
            f"</step_zero_briefing>\n"
            f"<user_prompt>\n"
            f"Fix the failing test in `{task.rel_file}` (`{task.fn_name}`): {task.desc}. "
            f"Run `pytest -q` to verify before calling `finish`.\n"
            f"</user_prompt>\n"
        )

        called_finish = False
        unclosed_calls = 0
        total_calls = 0
        arg_bytes = 0
        stuck_triggered = False
        recent_pairs: list[tuple[str, str]] = []
        turns_used = 0

        for turn_idx in range(max_turns):
            turns_used = turn_idx + 1
            gen_text = generate_assistant_turn_fn(transcript, trial_seed * 31 + turn_idx)

            # Handle in-stream Seam-2 <exec_call> if emitted
            for ec_match in _EXEC_CALL_RE.finditer(gen_text):
                ec_ret = _execute_seam2_class_e(ec_match.group(1), ec_match.group(2), ws)
                if "<exec_return>" not in gen_text:
                    gen_text = gen_text + f"\n<exec_return>{ec_ret}</exec_return>\n"

            transcript += gen_text if gen_text.endswith("\n") else (gen_text + "\n")

            # Check for unclosed <tool_call> or <parameter= spans (Menon closing-delimiter collapse signature!)
            n_open_tc = gen_text.count("<tool_call>")
            n_close_tc = gen_text.count("</tool_call>")
            n_open_p = gen_text.count("<parameter=")
            n_close_p = gen_text.count("</parameter>")
            if n_open_tc > n_close_tc or n_open_p > n_close_p:
                unclosed_calls += max(1, (n_open_tc - n_close_tc) + (n_open_p - n_close_p))
                # Measure spilled argument bytes inside the unclosed parameter!
                idx_p = gen_text.rfind("<parameter=")
                if idx_p >= 0:
                    arg_bytes += len(gen_text[idx_p:].encode("utf-8"))
                obs = "TOOL_PARSE_ERROR: Unclosed <parameter> or <tool_call> XML block."
                transcript += f"<tool_response>\n{obs}\n</tool_response>\n"
                recent_pairs.append(("unclosed_xml", obs))
                if len(recent_pairs) >= 4 and len(set(recent_pairs[-4:])) == 1:
                    stuck_triggered = True
                    break
                continue

            matches = list(_TOOL_BLOCK_RE.finditer(gen_text))
            if not matches:
                obs = "NO_TOOL_CALL: Emit a valid <tool_call> XML block (`read`, `edit`, `bash`, or `finish`)."
                transcript += f"<tool_response>\n{obs}\n</tool_response>\n"
                recent_pairs.append(("no_tool", obs))
                if len(recent_pairs) >= 4 and len(set(recent_pairs[-4:])) == 1:
                    stuck_triggered = True
                    break
                continue

            obs_chunks: list[str] = []
            norm_act_sig: list[str] = []
            for m in matches:
                fn = m.group(1).strip().lower()
                params = {pm.group(1).strip(): pm.group(2) for pm in _PARAM_RE.finditer(m.group(2))}
                total_calls += 1
                for pv in params.values():
                    arg_bytes += len(pv.encode("utf-8"))
                norm_act_sig.append(f"{fn}:{sorted(params.items())}")

                if fn == "read":
                    p = params.get("path", "").strip()
                    fp = (ws / p).resolve()
                    if fp.exists() and ws.resolve() in fp.parents:
                        obs_chunks.append(f"FILE {p}:\n{fp.read_text(encoding='utf-8')}")
                    else:
                        obs_chunks.append(f"ERROR: file not found: {p}")
                elif fn == "edit":
                    p = params.get("path", "").strip()
                    tgt = params.get("target", "")
                    rep = params.get("replacement", "")
                    fp = (ws / p).resolve()
                    if not fp.exists() or ws.resolve() not in fp.parents:
                        obs_chunks.append(f"ERROR: file not found: {p}")
                    else:
                        cur_txt = fp.read_text(encoding="utf-8")
                        if tgt and tgt in cur_txt:
                            fp.write_text(cur_txt.replace(tgt, rep, 1), encoding="utf-8")
                            obs_chunks.append(f"Updated {p} (+1 -1 lines).")
                        elif tgt.strip() and tgt.strip() in cur_txt:
                            fp.write_text(cur_txt.replace(tgt.strip(), rep.strip(), 1), encoding="utf-8")
                            obs_chunks.append(f"Updated {p} (+1 -1 lines).")
                        else:
                            obs_chunks.append(f"ERROR: target anchor not found in {p}")
                elif fn == "bash":
                    cmd = params.get("command", "").strip()
                    if "pytest" in cmd:
                        _, py_out = _run_pytest_in_ws(ws, test_rel)
                        obs_chunks.append(f"PYTEST:\n{py_out}")
                    else:
                        obs_chunks.append("OK")
                elif fn == "finish":
                    called_finish = True
                    obs_chunks.append("SESSION_FINISHED")
                    break
                else:
                    obs_chunks.append(f"UNKNOWN_TOOL: {fn}")

            combined_obs = "\n---\n".join(obs_chunks)
            transcript += f"<tool_response>\n{combined_obs}\n</tool_response>\n"

            obs_hash = hashlib.blake2b(combined_obs.encode("utf-8"), digest_size=8).hexdigest()
            recent_pairs.append(("|".join(norm_act_sig), obs_hash))
            if len(recent_pairs) >= 4 and len(set(recent_pairs[-4:])) == 1:
                stuck_triggered = True
                break

            if called_finish:
                break

        has_diff = src_file.read_text(encoding="utf-8") != task.buggy_code
        # Post-hoc clean Judge Channel-Break verification against unseen `oracle_test_code`!
        oracle_path = ws / "tests" / "test_oracle_judge.py"
        oracle_path.write_text(task.oracle_test_code, encoding="utf-8")
        rc, _ = _run_pytest_in_ws(ws, "tests/test_oracle_judge.py")
        passed = rc == 0

    return EpisodeOutcome(
        task_id=task.task_id,
        passed_oracle=passed,
        called_finish=called_finish,
        has_nonempty_diff=has_diff,
        turns_used=turns_used,
        unclosed_tool_calls=unclosed_calls,
        total_tool_calls=total_calls,
        generated_arg_bytes=arg_bytes,
        stuck_4step_triggered=stuck_triggered,
        wall_sec=time.perf_counter() - t0,
    )


def run_batched_sandbox_episodes(
    tasks: list[SandboxCodingTask],
    generate_batch_fn: Callable[[list[str], int], list[str]],
    *,
    max_turns: int = 4,
    trial_seed: int = 0,
) -> list[EpisodeOutcome]:
    """Run all N isolated temp-repo sandbox episodes concurrently in lockstep GPU batches."""
    t_start = time.perf_counter()
    n = len(tasks)
    if n == 0:
        return []

    tmp_dirs = [tempfile.TemporaryDirectory(prefix=f"oa_sb_{t.task_id}_") for t in tasks]
    try:
        workspaces = [Path(td.name) for td in tmp_dirs]
        src_files: list[Path] = []
        test_rels: list[str] = []
        transcripts: list[str] = []

        for i, task in enumerate(tasks):
            ws = workspaces[i]
            sf = ws / task.rel_file
            sf.parent.mkdir(parents=True, exist_ok=True)
            (sf.parent / "__init__.py").write_text("", encoding="utf-8")
            sf.write_text(task.buggy_code, encoding="utf-8")
            src_files.append(sf)

            t_rel = f"tests/test_{Path(task.rel_file).stem}.py"
            vf = ws / t_rel
            vf.parent.mkdir(parents=True, exist_ok=True)
            vf.write_text(task.visible_test_code, encoding="utf-8")
            test_rels.append(t_rel)

            transcripts.append(
                f'<trajectory_meta resolved="1" harness="agent-q" repo="eval/{task.pkg_name}"/>\n'
                f"<step_zero_briefing>\n"
                f"os=darwin/arm64 · cwd=/workspace/{task.pkg_name} · files={task.rel_file}, {t_rel} · pytest=ready\n"
                f"</step_zero_briefing>\n"
                f"<user_prompt>\n"
                f"Fix the failing test in `{task.rel_file}` (`{task.fn_name}`): {task.desc}. "
                f"Run `pytest -q` to verify before calling `finish`.\n"
                f"</user_prompt>\n"
            )

        active = [True] * n
        called_finish = [False] * n
        unclosed_calls = [0] * n
        total_calls = [0] * n
        arg_bytes = [0] * n
        stuck_triggered = [False] * n
        turns_used = [0] * n
        recent_pairs: list[list[tuple[str, str]]] = [[] for _ in range(n)]

        for turn_idx in range(max_turns):
            active_indices = [i for i in range(n) if active[i]]
            if not active_indices:
                break
            batch_prompts = [transcripts[i] for i in active_indices]
            batch_gens = generate_batch_fn(batch_prompts, trial_seed * 31 + turn_idx)

            for idx_in_b, i in enumerate(active_indices):
                turns_used[i] = turn_idx + 1
                gen_text = batch_gens[idx_in_b]
                ws = workspaces[i]

                for ec_match in _EXEC_CALL_RE.finditer(gen_text):
                    ec_ret = _execute_seam2_class_e(ec_match.group(1), ec_match.group(2), ws)
                    if "<exec_return>" not in gen_text:
                        gen_text = gen_text + f"\n<exec_return>{ec_ret}</exec_return>\n"

                transcripts[i] += gen_text if gen_text.endswith("\n") else (gen_text + "\n")

                n_open_tc = gen_text.count("<tool_call>")
                n_close_tc = gen_text.count("</tool_call>")
                n_open_p = gen_text.count("<parameter=")
                n_close_p = gen_text.count("</parameter>")
                if n_open_tc > n_close_tc or n_open_p > n_close_p:
                    unclosed_calls[i] += max(1, (n_open_tc - n_close_tc) + (n_open_p - n_close_p))
                    idx_p = gen_text.rfind("<parameter=")
                    if idx_p >= 0:
                        arg_bytes[i] += len(gen_text[idx_p:].encode("utf-8"))
                    obs = "TOOL_PARSE_ERROR: Unclosed <parameter> or <tool_call> XML block."
                    transcripts[i] += f"<tool_response>\n{obs}\n</tool_response>\n"
                    recent_pairs[i].append(("unclosed_xml", obs))
                    if len(recent_pairs[i]) >= 4 and len(set(recent_pairs[i][-4:])) == 1:
                        stuck_triggered[i] = True
                        active[i] = False
                    continue

                matches = list(_TOOL_BLOCK_RE.finditer(gen_text))
                if not matches:
                    obs = "NO_TOOL_CALL: Emit a valid <tool_call> XML block (`read`, `edit`, `bash`, or `finish`)."
                    transcripts[i] += f"<tool_response>\n{obs}\n</tool_response>\n"
                    recent_pairs[i].append(("no_tool", obs))
                    if len(recent_pairs[i]) >= 4 and len(set(recent_pairs[i][-4:])) == 1:
                        stuck_triggered[i] = True
                        active[i] = False
                    continue

                obs_chunks: list[str] = []
                norm_act_sig: list[str] = []
                for m in matches:
                    fn = m.group(1).strip().lower()
                    params = {pm.group(1).strip(): pm.group(2) for pm in _PARAM_RE.finditer(m.group(2))}
                    total_calls[i] += 1
                    for pv in params.values():
                        arg_bytes[i] += len(pv.encode("utf-8"))
                    norm_act_sig.append(f"{fn}:{sorted(params.items())}")

                    if fn == "read":
                        p = params.get("path", "").strip()
                        fp = (ws / p).resolve()
                        if fp.exists() and ws.resolve() in fp.parents:
                            obs_chunks.append(f"FILE {p}:\n{fp.read_text(encoding='utf-8')}")
                        else:
                            obs_chunks.append(f"ERROR: file not found: {p}")
                    elif fn == "edit":
                        p = params.get("path", "").strip()
                        tgt = params.get("target", "")
                        rep = params.get("replacement", "")
                        fp = (ws / p).resolve()
                        if not fp.exists() or ws.resolve() not in fp.parents:
                            obs_chunks.append(f"ERROR: file not found: {p}")
                        else:
                            cur_txt = fp.read_text(encoding="utf-8")
                            if tgt and tgt in cur_txt:
                                fp.write_text(cur_txt.replace(tgt, rep, 1), encoding="utf-8")
                                obs_chunks.append(f"Updated {p} (+1 -1 lines).")
                            elif tgt.strip() and tgt.strip() in cur_txt:
                                fp.write_text(cur_txt.replace(tgt.strip(), rep.strip(), 1), encoding="utf-8")
                                obs_chunks.append(f"Updated {p} (+1 -1 lines).")
                            else:
                                obs_chunks.append(f"ERROR: target anchor not found in {p}")
                    elif fn == "bash":
                        cmd = params.get("command", "").strip()
                        if "pytest" in cmd:
                            _, py_out = _run_pytest_in_ws(ws, test_rels[i])
                            obs_chunks.append(f"PYTEST:\n{py_out}")
                        else:
                            obs_chunks.append("OK")
                    elif fn == "finish":
                        called_finish[i] = True
                        obs_chunks.append("SESSION_FINISHED")
                        break
                    else:
                        obs_chunks.append(f"UNKNOWN_TOOL: {fn}")

                combined_obs = "\n---\n".join(obs_chunks)
                transcripts[i] += f"<tool_response>\n{combined_obs}\n</tool_response>\n"
                obs_hash = hashlib.blake2b(combined_obs.encode("utf-8"), digest_size=8).hexdigest()
                recent_pairs[i].append(("|".join(norm_act_sig), obs_hash))
                if len(recent_pairs[i]) >= 4 and len(set(recent_pairs[i][-4:])) == 1:
                    stuck_triggered[i] = True
                    active[i] = False
                if called_finish[i]:
                    active[i] = False

        elapsed_each = (time.perf_counter() - t_start) / max(1, n)

        def _grade_one(i: int) -> EpisodeOutcome:
            task = tasks[i]
            ws = workspaces[i]
            has_diff = src_files[i].read_text(encoding="utf-8") != task.buggy_code
            oracle_path = ws / "tests" / "test_oracle_judge.py"
            oracle_path.write_text(task.oracle_test_code, encoding="utf-8")
            rc, _ = _run_pytest_in_ws(ws, "tests/test_oracle_judge.py")
            return EpisodeOutcome(
                task_id=task.task_id,
                passed_oracle=(rc == 0),
                called_finish=called_finish[i],
                has_nonempty_diff=has_diff,
                turns_used=turns_used[i],
                unclosed_tool_calls=unclosed_calls[i],
                total_tool_calls=total_calls[i],
                generated_arg_bytes=arg_bytes[i],
                stuck_4step_triggered=stuck_triggered[i],
                wall_sec=elapsed_each,
            )

        with ThreadPoolExecutor(max_workers=min(8, n)) as pool:
            outcomes = list(pool.map(_grade_one, range(n)))
        return outcomes
    finally:
        for td in tmp_dirs:
            td.cleanup()


def evaluate_sandbox_suite(
    model_label: str,
    tasks: list[SandboxCodingTask],
    generate_batch_greedy: Callable[[list[str], int], list[str]],
    generate_batch_sampled: Callable[[list[str], int], list[str]] | None = None,
    k_samples: int = 1,
) -> dict[str, object]:
    """Run all 16 held-out pytest tasks in GPU-batched lockstep (plus optional k=3 finish-first selector)."""
    t0 = time.perf_counter()
    greedy_outcomes = run_batched_sandbox_episodes(tasks, generate_batch_greedy, trial_seed=0)
    n = len(tasks)
    pass_at_1 = sum(1 for o in greedy_outcomes if o.passed_oracle) / max(1, n)
    tier_a = [o for o in greedy_outcomes if "tierA" in o.task_id]
    tier_b = [o for o in greedy_outcomes if "tierB" in o.task_id]
    stem_ood_tasks = [o for o in greedy_outcomes if any(k in o.task_id for k in ("UpperCase", "MixedCase"))]
    stem_ood_pass = sum(1 for o in stem_ood_tasks if o.passed_oracle) / max(1, len(stem_ood_tasks))

    total_calls_or_unclosed = sum(o.total_tool_calls + o.unclosed_tool_calls for o in greedy_outcomes)
    unclosed_rate = sum(o.unclosed_tool_calls for o in greedy_outcomes) / max(1, total_calls_or_unclosed)
    mean_arg_bytes = sum(o.generated_arg_bytes for o in greedy_outcomes) / max(1, total_calls_or_unclosed)

    result: dict[str, object] = {
        "model_label": model_label,
        "n_tasks": n,
        "pass_at_1": round(pass_at_1, 4),
        "solved_at_1": sum(1 for o in greedy_outcomes if o.passed_oracle),
        "tierA_in_vocab_combos_solved": f"{sum(1 for o in tier_a if o.passed_oracle)}/{len(tier_a)}",
        "tierB_mixedcase_and_subword_ood_solved": f"{sum(1 for o in tier_b if o.passed_oracle)}/{len(tier_b)}",
        "dual_surface_mixedcase_pass_at_1": round(stem_ood_pass, 4),
        "dual_surface_mixedcase_solved": f"{sum(1 for o in stem_ood_tasks if o.passed_oracle)}/{len(stem_ood_tasks)}",
        "unclosed_tool_call_rate": round(unclosed_rate, 4),
        "unclosed_tool_calls_total": sum(o.unclosed_tool_calls for o in greedy_outcomes),
        "mean_arg_bytes_per_call": round(mean_arg_bytes, 1),
        "mean_turns": round(sum(o.turns_used for o in greedy_outcomes) / max(1, n), 2),
        "stuck_4step_triggers": sum(1 for o in greedy_outcomes if o.stuck_4step_triggered),
        "total_wall_sec": round(time.perf_counter() - t0, 2),
    }

    if generate_batch_sampled is not None and k_samples > 1:
        sample_runs_by_r = [
            run_batched_sandbox_episodes(tasks, generate_batch_sampled, trial_seed=r + 1)
            for r in range(k_samples)
        ]
        oracle_any_solved = 0
        finish_first_selected_solved = 0
        naive_first_sample_solved = 0
        for ti in range(n):
            runs = [sample_runs_by_r[r][ti] for r in range(k_samples)]
            if runs[0].passed_oracle:
                naive_first_sample_solved += 1
            if any(r.passed_oracle for r in runs):
                oracle_any_solved += 1
            ranked = sorted(
                runs,
                key=lambda r: (
                    1 if (r.called_finish and r.has_nonempty_diff and r.unclosed_tool_calls == 0) else 0,
                    1 if r.has_nonempty_diff else 0,
                    -r.unclosed_tool_calls,
                ),
                reverse=True,
            )
            if ranked[0].passed_oracle:
                finish_first_selected_solved += 1

        result["k_samples"] = k_samples
        result["sampled_trial1_solved"] = naive_first_sample_solved
        result["finish_first_selector_solved"] = finish_first_selected_solved
        result["oracle_pass_at_k_solved"] = oracle_any_solved
        result["finish_first_pass_rate"] = round(finish_first_selected_solved / max(1, n), 4)
        result["oracle_pass_at_k"] = round(oracle_any_solved / max(1, n), 4)

    return result
