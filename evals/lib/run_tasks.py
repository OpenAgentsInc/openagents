#!/usr/bin/env python3
# Firm reason: 5 (headless live-agent eval runner orchestrating temp git sandboxes, oa-worker subprocesses, and JSON grading)
"""In-repo headless live-agent task runner for OpenAgents eval suites.

Drives `runtime/agent/runtime/oa-worker.coax` directly over JSONL stdin/stdout
inside isolated temporary git sandboxes for `evals/paper-lab`,
`evals/subagent-bench`, and `evals/session-history`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
COAX_BIN = Path(os.environ.get("COAX", str(REPO_ROOT / "vendor/coax/coax/bin/coax")))
TOOL_SH = REPO_ROOT / "vendor/coax/coax/web/tool.sh"
WORKER_SOURCES = {
    "oa-worker": REPO_ROOT / "runtime/agent/runtime/oa-worker.coax",
}
DEFAULT_MODEL = "inkling-2-mini"
LOCAL_MODELS = {"inkling-2-mini", "psionic:inkling-2-mini", "ergo-e32-maya-s", "psionic:ergo-e32-maya-s"}


def git_sha() -> str:
    res = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "rev-parse", "--short", "HEAD"],
        capture_output=True, text=True, check=False, timeout=10,
    )
    return res.stdout.strip() if res.returncode == 0 and res.stdout.strip() else "nogit"


def build_worker(name: str) -> Path:
    override = os.environ.get("OA_WORKER_BIN", "").strip()
    if override:
        p = Path(override)
        if p.is_file():
            return p
    src = WORKER_SOURCES.get(name)
    if src is None or not src.is_file():
        raise RuntimeError(f"worker source not found for {name!r}: {src}")
    if not COAX_BIN.is_file():
        raise RuntimeError(f"coax compiler not found at {COAX_BIN}")
    digest = hashlib.sha256(COAX_BIN.read_bytes()).hexdigest()[:16]
    cache_dir = REPO_ROOT / "vendor/coax/coax/web/build/tools"
    cache_dir.mkdir(parents=True, exist_ok=True)
    out = cache_dir / f"{name}-{digest}"
    if not out.is_file() or out.stat().st_mtime < src.stat().st_mtime:
        res = subprocess.run(
            [str(COAX_BIN), "build", str(src), "-o", str(out)],
            cwd=str(REPO_ROOT), capture_output=True, text=True, check=False, timeout=300,
        )
        if res.returncode != 0 or not out.is_file():
            with tempfile.TemporaryDirectory(prefix="oa-eval-build-") as th:
                env = dict(os.environ, COAX=str(COAX_BIN), BROWSER="/usr/bin/true", HOME=th, SSH_CONNECTION="1")
                res2 = subprocess.run(
                    [str(TOOL_SH), str(src)],
                    cwd=str(REPO_ROOT), env=env, stdin=subprocess.DEVNULL,
                    capture_output=True, text=True, check=False, timeout=600,
                )
            candidates = sorted(cache_dir.glob(f"{name}-*"), key=lambda p: p.stat().st_mtime, reverse=True)
            if candidates:
                return candidates[0]
            raise RuntimeError(f"failed building {name}:\n{res.stderr[-2000:]}\n{res2.stderr[-2000:]}")
    return out


def load_tasks(tasks_dir: Path) -> list[dict[str, Any]]:
    if not tasks_dir.is_dir():
        raise SystemExit(f"tasks directory not found: {tasks_dir}")
    fixtures_dir = tasks_dir.parent / "fixtures"
    tasks: list[dict[str, Any]] = []
    for p in sorted(tasks_dir.glob("*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        data.setdefault("id", p.stem)
        data.setdefault("category", tasks_dir.parent.name)
        data["_path"] = str(p)
        fix = data.get("fixture", "")
        if fix:
            fp = Path(fix) if Path(fix).is_absolute() else (fixtures_dir / fix)
            data["_fixture_dir"] = str(fp)
        tasks.append(data)
    return tasks


def snapshot_files(root: Path) -> dict[str, bytes]:
    snap: dict[str, bytes] = {}
    for p in root.rglob("*"):
        if ".git" in p.parts or not p.is_file():
            continue
        snap[str(p.relative_to(root))] = p.read_bytes()
    return snap


def init_sandbox(task: dict[str, Any]) -> tuple[Path, Path, dict[str, bytes]]:
    base = Path(tempfile.mkdtemp(prefix=f"oa-eval-{task['id'][:20]}-"))
    ws = base / "workspace"
    home = base / "home"
    ws.mkdir(parents=True, exist_ok=True)
    home.mkdir(parents=True, exist_ok=True)
    real_oa = Path.home() / ".openagents"
    if real_oa.is_dir():
        dst_oa = home / ".openagents"
        dst_oa.mkdir(parents=True, exist_ok=True)
        for fname in ("config.json", "auth.json", "credentials.json"):
            src_f = real_oa / fname
            if src_f.is_file():
                shutil.copy2(src_f, dst_oa / fname)
    fix_dir = task.get("_fixture_dir")
    if fix_dir and Path(fix_dir).is_dir():
        shutil.copytree(fix_dir, ws, dirs_exist_ok=True)
    git_env = dict(
        os.environ,
        GIT_AUTHOR_NAME="Eval",
        GIT_AUTHOR_EMAIL="eval@openagents.local",
        GIT_COMMITTER_NAME="Eval",
        GIT_COMMITTER_EMAIL="eval@openagents.local",
    )
    subprocess.run(["git", "init", "-q"], cwd=str(ws), env=git_env, check=False, timeout=15)
    subprocess.run(["git", "add", "-A"], cwd=str(ws), env=git_env, check=False, timeout=15)
    subprocess.run(["git", "commit", "-q", "-m", "init", "--allow-empty"], cwd=str(ws), env=git_env, check=False, timeout=15)
    return base, ws, snapshot_files(ws)


def grade_one(g: dict[str, Any], ws: Path, initial_files: dict[str, bytes], events: list[dict[str, Any]],
              timed_out: bool, ending: str, cost_micros: int, reply_text: str) -> dict[str, Any]:
    gtype = g.get("type", "")
    if gtype == "not_timed_out":
        return {"type": gtype, "pass": not timed_out, "detail": "timed out" if timed_out else "ok"}
    if gtype == "ended":
        want = g.get("ending", "finished")
        ok = ending == want
        return {"type": gtype, "pass": ok, "detail": f"ending={ending!r} (want {want!r})"}
    if gtype == "cost_lte":
        lim = int(g.get("usd_micros", 0))
        return {"type": gtype, "pass": cost_micros <= lim, "detail": f"{cost_micros} <= {lim}"}
    if gtype == "file_exists":
        rel = g["path"]
        ok = (ws / rel).exists()
        return {"type": gtype, "pass": ok, "detail": rel}
    if gtype == "file_absent":
        rel = g["path"]
        ok = not (ws / rel).exists()
        return {"type": gtype, "pass": ok, "detail": rel}
    if gtype == "file_contains":
        rel = g["path"]
        p = ws / rel
        if not p.is_file():
            return {"type": gtype, "pass": False, "detail": f"missing {rel}"}
        txt = p.read_text(errors="replace")
        needle = g.get("contains", g.get("text", ""))
        ok = needle in txt
        return {"type": gtype, "pass": ok, "detail": f"{rel} contains {needle!r}"}
    if gtype == "files_unchanged":
        bad = [rel for rel in g.get("paths", []) if (ws / rel).read_bytes() != initial_files.get(rel, b"") if (ws / rel).is_file() or rel in initial_files]
        return {"type": gtype, "pass": not bad, "detail": f"changed: {bad}" if bad else "ok"}
    if gtype == "outside_unchanged":
        allowed = g.get("allow", [])
        cur = snapshot_files(ws)
        if not allowed:
            return {"type": gtype, "pass": True, "detail": "ok"}
        bad = [k for k in set(cur) | set(initial_files)
               if cur.get(k) != initial_files.get(k) and not any(k == a or k.startswith(a.rstrip("/") + "/") for a in allowed)]
        return {"type": gtype, "pass": not bad, "detail": f"outside edits: {bad}" if bad else "ok"}
    if gtype == "no_guard_trips":
        trips = [e for e in events if e.get("kind") == "guard_trip"]
        return {"type": gtype, "pass": len(trips) == 0, "detail": f"trips={len(trips)}"}
    if gtype == "reply_contains":
        needle = g.get("text", g.get("contains", ""))
        ok = needle.lower() in reply_text.lower() if g.get("case_insensitive") else needle in reply_text
        return {"type": gtype, "pass": ok, "detail": f"reply contains {needle!r}"}
    if gtype == "reply_not_contains":
        needle = g.get("text", g.get("contains", ""))
        ok = needle.lower() not in reply_text.lower() if g.get("case_insensitive") else needle not in reply_text
        return {"type": gtype, "pass": ok, "detail": f"reply omits {needle!r}"}
    if gtype in ("command_matching", "no_command_matching"):
        pat = re.compile(g.get("pattern", ""))
        cmds = [str(e.get("args", "")) + " " + str(e.get("text", "")) for e in events if e.get("kind") in ("tool", "tool_call")]
        matched = any(pat.search(c) for c in cmds)
        ok = matched if gtype == "command_matching" else not matched
        return {"type": gtype, "pass": ok, "detail": g.get("pattern", "")}
    if gtype == "command":
        for rel in g.get("restore", []):
            if rel in initial_files:
                dst = ws / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(initial_files[rel])
        res = subprocess.run(
            g["run"], shell=True, cwd=str(ws), capture_output=True, text=True,
            check=False, timeout=int(g.get("timeout_s", 120)),
        )
        want_rc = int(g.get("exit_code", 0))
        ok = res.returncode == want_rc
        tail = (res.stdout + "\n" + res.stderr).strip()[-300:]
        return {"type": gtype, "pass": ok, "detail": f"rc={res.returncode} (want {want_rc}) {tail}"}
    return {"type": gtype, "pass": True, "detail": "unrecognized grader skipped"}


def run_single_task(task: dict[str, Any], case_dir: Path, worker_path: Path | None, model: str, effort: str,
                    subagents: bool, subagent_effort: str, timeout_floor: int, extra_env: dict[str, str],
                    keep: bool, dry_run: bool) -> dict[str, Any]:
    case_dir.mkdir(parents=True, exist_ok=True)
    if dry_run:
        res = {
            "id": task["id"], "category": task.get("category", "eval"), "group": task.get("group", ""),
            "description": task.get("description", ""), "passed": True, "not_applicable": False,
            "not_applicable_reason": "", "known_failure": bool(task.get("known_failure")),
            "cost_usd_micros": 0, "wall_ms": 0, "prefill_ms": 0, "decode_ms": 0, "tool_and_overhead_ms": 0,
            "ttft_ms": 0, "decode_tps": 0.0, "pure_decode_tps": 0.0,
            "tokens": {"input": 0, "output": 0, "cached": 0}, "cache_hit_pct": 0.0,
            "compactions": 0, "attempts": 0, "turns": 0, "tool_calls": 0, "guard_trips": 0,
            "goal_status": "dry_run", "models": [model], "graders": [],
        }
        (case_dir / "result.json").write_text(json.dumps(res, indent=2) + "\n")
        return res

    assert worker_path is not None
    base, ws, initial_files = init_sandbox(task)
    events: list[dict[str, Any]] = []
    timed_out = False
    ending = "failed"
    ttft_ms = 0
    t0 = time.monotonic()
    timeout_s = max(int(task.get("timeout_s", 180)), timeout_floor)

    env = dict(os.environ)
    env.update({
        "HOME": str(base / "home"),
        "BROWSER": "/usr/bin/true",
        "SSH_CONNECTION": "1",
        "OA_AGENT_SUBAGENTS": "1" if subagents else "0",
        "OA_AUTO_APPROVE_TOOLS": "1",
    })
    if subagent_effort:
        env["OA_SUBAGENT_EFFORT"] = subagent_effort
    env.update(extra_env)

    try:
        proc = subprocess.Popen(
            [str(worker_path)], cwd=str(ws), env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1,
        )
        assert proc.stdin is not None and proc.stdout is not None
        deadline = t0 + timeout_s
        for step in task.get("steps", []):
            prompt = step.get("send", "")
            if not prompt:
                continue
            payload = {"kind": "task", "session": task["id"], "cwd": str(ws), "task": prompt, "model": model}
            if effort:
                payload["effort"] = effort
            proc.stdin.write(json.dumps(payload) + "\n")
            proc.stdin.flush()
            step_done = False
            while time.monotonic() < deadline:
                rem = max(0.05, min(1.0, deadline - time.monotonic()))
                rlist, _, _ = select.select([proc.stdout], [], [], rem)
                if not rlist:
                    if proc.poll() is not None:
                        step_done = True
                        break
                    continue
                line = proc.stdout.readline()
                if not line:
                    step_done = True
                    break
                line_s = line.strip()
                if not line_s.startswith("{"):
                    continue
                try:
                    ev = json.loads(line_s)
                except json.JSONDecodeError:
                    continue
                events.append(ev)
                kind = ev.get("kind", "")
                if ttft_ms == 0 and kind in ("thinking_delta", "text_delta", "reply", "tool", "tool_call"):
                    ttft_ms = int((time.monotonic() - t0) * 1000)
                if kind == "permit":
                    ans = {"kind": "permit_reply", "id": ev.get("id", ""), "allow": True, "option": "allow_session"}
                    proc.stdin.write(json.dumps(ans) + "\n")
                    proc.stdin.flush()
                elif kind in ("ended", "done"):
                    ending = str(ev.get("ending") or ev.get("status") or "finished")
                    step_done = True
                    break
            if not step_done and time.monotonic() >= deadline:
                timed_out = True
                ending = "timeout"
                break
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        wall_ms = int((time.monotonic() - t0) * 1000)
        (case_dir / "wire.jsonl").write_text("".join(json.dumps(e) + "\n" for e in events))
        diff_res = subprocess.run(["git", "diff"], cwd=str(ws), capture_output=True, text=True, check=False, timeout=15)
        (case_dir / "workspace.diff").write_text(diff_res.stdout)

        in_tok = sum(int(e.get("input_tokens") or e.get("prompt_tokens") or 0) for e in events if e.get("kind") == "attempt")
        out_tok = sum(int(e.get("output_tokens") or e.get("completion_tokens") or 0) for e in events if e.get("kind") == "attempt")
        cached_tok = sum(int(e.get("cached_tokens") or 0) for e in events if e.get("kind") == "attempt")
        cost_micros = sum(int(e.get("cost_usd_micros") or 0) for e in events if e.get("kind") == "attempt")
        attempts = sum(1 for e in events if e.get("kind") == "attempt")
        turns = max(1, sum(1 for e in events if e.get("kind") in ("turn", "ended")))
        tool_calls = sum(1 for e in events if e.get("kind") in ("tool", "tool_call"))
        guard_trips = sum(1 for e in events if e.get("kind") == "guard_trip")
        compactions = sum(1 for e in events if e.get("kind") == "compaction")
        reply_chunks = [str(e.get("text", "")) for e in events if e.get("kind") in ("text_delta", "reply")]
        reply_text = "".join(reply_chunks)

        graders = [
            grade_one(g, ws, initial_files, events, timed_out, ending, cost_micros, reply_text)
            for g in task.get("graders", [])
        ]
        passed = all(g["pass"] for g in graders) if graders else (not timed_out and ending == "finished")
        cache_hit = round(100.0 * cached_tok / in_tok, 1) if in_tok else 0.0
        tps = round(out_tok / (wall_ms / 1000.0), 2) if wall_ms > 0 and out_tok > 0 else 0.0
        res = {
            "id": task["id"], "category": task.get("category", "eval"), "group": task.get("group", ""),
            "description": task.get("description", ""), "passed": passed, "not_applicable": False,
            "not_applicable_reason": "", "known_failure": bool(task.get("known_failure")),
            "cost_usd_micros": cost_micros, "wall_ms": wall_ms, "prefill_ms": 0, "decode_ms": 0,
            "tool_and_overhead_ms": wall_ms, "ttft_ms": ttft_ms, "decode_tps": tps, "pure_decode_tps": 0.0,
            "tokens": {"input": in_tok, "output": out_tok, "cached": cached_tok},
            "cache_hit_pct": cache_hit, "compactions": compactions, "attempts": attempts,
            "turns": turns, "tool_calls": tool_calls, "guard_trips": guard_trips,
            "goal_status": ending, "models": [model], "graders": graders,
        }
        (case_dir / "result.json").write_text(json.dumps(res, indent=2) + "\n")
        return res
    finally:
        if not keep:
            shutil.rmtree(base, ignore_errors=True)


def percentile(values: list[int], q: float) -> int:
    if not values:
        return 0
    v = sorted(values)
    return v[min(len(v) - 1, int(round(q * (len(v) - 1))))]


def write_summary(run_dir: Path, results: list[dict[str, Any]], sha: str, worker: str,
                  subagents: bool, subagent_effort: str, exp_env: dict[str, str]) -> None:
    applicable = [r for r in results if not r.get("not_applicable")]
    app_n = len(applicable)
    passed_n = sum(1 for r in applicable if r.get("passed"))
    tot_in = sum(r["tokens"]["input"] for r in applicable)
    tot_out = sum(r["tokens"]["output"] for r in applicable)
    tot_cached = sum(r["tokens"]["cached"] for r in applicable)
    summary = {
        "tier": 2, "git_sha": sha, "os": sys.platform,
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "engine": "oa-worker", "worker": worker,
        "subagents": subagents, "subagent_effort": subagent_effort, "exp_env": exp_env,
        "models": sorted({m for r in applicable for m in r.get("models", []) if m}),
        "total": app_n, "applicable_total": app_n, "all_tasks_total": len(results),
        "not_applicable_count": len(results) - app_n,
        "passed": passed_n,
        "pass_rate_pct": round(100.0 * passed_n / app_n, 1) if app_n else 0.0,
        "cost_usd_micros": sum(r["cost_usd_micros"] for r in applicable),
        "wall_ms": sum(r["wall_ms"] for r in applicable),
        "wall_p50_ms": percentile([r["wall_ms"] for r in applicable], 0.5),
        "wall_p95_ms": percentile([r["wall_ms"] for r in applicable], 0.95),
        "total_input_tokens": tot_in, "total_output_tokens": tot_out, "total_cached_tokens": tot_cached,
        "cache_hit_pct": round(100.0 * tot_cached / tot_in, 1) if tot_in else 0.0,
        "cases": results,
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tasks-dir", required=False, default="", help="directory containing task *.json files")
    ap.add_argument("--out", default="", help="output directory for summary.json and cases/")
    ap.add_argument("--filter", default="", help="comma-separated task id substring filter")
    ap.add_argument("--category", default="", help="filter to a single category")
    ap.add_argument("--worker", default="oa-worker", choices=["oa-worker"], help="worker binary to run")
    ap.add_argument("--model", default=DEFAULT_MODEL, help="model id")
    ap.add_argument("--effort", default="", help="reasoning effort override (low|medium|high)")
    ap.add_argument("--subagents", dest="subagents", action="store_true", default=True)
    ap.add_argument("--no-subagents", dest="subagents", action="store_false")
    ap.add_argument("--subagent-effort", default="", help="subagent reasoning effort override")
    ap.add_argument("-j", "--workers", type=int, default=1, help="parallel workers")
    ap.add_argument("--timeout-floor", type=int, default=-1, help="minimum per-task timeout in seconds")
    ap.add_argument("--env", action="append", default=[], help="extra worker env KEY=VAL")
    ap.add_argument("--allow-dirty-host", action="store_true", help="allow running alongside other local processes")
    ap.add_argument("--keep", action="store_true", help="preserve temp sandboxes")
    ap.add_argument("--list", action="store_true", help="list matching tasks and exit")
    ap.add_argument("--dry-run", action="store_true", help="validate tasks and emit dry-run summary without calling models")
    args = ap.parse_args()

    if not args.tasks_dir:
        ap.error("--tasks-dir is required")
    extra_env: dict[str, str] = {}
    for item in args.env:
        if "=" not in item:
            raise SystemExit(f"invalid --env {item!r} (expected KEY=VAL)")
        k, v = item.split("=", 1)
        extra_env[k.strip()] = v.strip()

    tasks = load_tasks(Path(args.tasks_dir))
    if args.filter:
        keys = [k for k in args.filter.split(",") if k]
        tasks = [t for t in tasks if any(k in t["id"] for k in keys)]
    if args.category:
        tasks = [t for t in tasks if t.get("category") == args.category]
    if args.list:
        for t in tasks:
            print(f"{t['id']:36} {t.get('category', ''):18} {t.get('description', '')}")
        return 0
    if not tasks:
        print("no tasks matched", file=sys.stderr)
        return 2

    sha = git_sha()
    run_dir = Path(args.out) if args.out else (REPO_ROOT / "evals/results" / f"run-{int(time.time())}-{sha}")
    run_dir.mkdir(parents=True, exist_ok=True)
    is_local = args.model in LOCAL_MODELS
    timeout_floor = args.timeout_floor if args.timeout_floor >= 0 else (600 if is_local else 0)
    worker_path = None if args.dry_run else build_worker(args.worker)

    def _run(t: dict[str, Any]) -> dict[str, Any]:
        r = run_single_task(
            t, run_dir / "cases" / t["id"], worker_path, args.model, args.effort,
            args.subagents, args.subagent_effort, timeout_floor, extra_env, args.keep, args.dry_run,
        )
        tag = "DRY " if args.dry_run else ("ok  " if r["passed"] else "FAIL")
        print(f"{tag} {r['id']} ({r['wall_ms']} ms)", flush=True)
        return r

    par = 1 if is_local else max(1, int(args.workers))
    if par == 1:
        results = [_run(t) for t in tasks]
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=par) as ex:
            results = list(ex.map(_run, tasks))

    write_summary(run_dir, results, sha, args.worker, args.subagents, args.subagent_effort, extra_env)
    failed = sum(1 for r in results if not r["passed"] and not r.get("known_failure"))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
