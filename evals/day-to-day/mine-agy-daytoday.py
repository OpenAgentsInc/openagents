#!/usr/bin/env python3
"""Secret-scrubbed, Ch. 247-clean Antigravity Day-to-Day Chat Dataset Miner (`evals/day-to-day/mine-agy-daytoday.py`).

Scans local Antigravity conversation transcripts under `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`
(strictly scoped to the Antigravity brain directory — never broad home scans), scrubs all credentials/tokens/secrets,
enforces the Ch. 247 blind firewall (zero `tb41_confirm`/`tb41_vault` reads), and emits chat-ID-stratified splits for:
  1. `agy_route_4way_{train,val,this_chat}.jsonl`  — 4-way S1/Neon/Carbon/Epic routing cartridge (`oa.zealot.route-agy.v1`)
  2. `agy_think_handoff_{train,val,this_chat}.jsonl` — Dragoon-Think first-action & S1->S2 handoff planning
  3. `agy_chat_audit_summary.json`                 — Empirical workflow distribution & model breakdown

NEVER commits raw transcripts or secrets into git; write `--out-dir` to scratch or upload directly to private GCS.
"""
from __future__ import annotations

import argparse
import json
import random
import re
import time
from collections import Counter
from pathlib import Path

SECRET_PATTERNS = [
    re.compile(r"\bfw_[A-Za-z0-9]{16,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}\b"),
    re.compile(r"\boa_(?:live|test)_[A-Za-z0-9]{16,}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}\b"),
    re.compile(r"\bhf_[A-Za-z0-9]{16,}\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bnsec1[a-z0-9]{20,}\b"),
    re.compile(r"Bearer\s+[A-Za-z0-9._\-]{20,}"),
    re.compile(r"-----BEGIN [A-Z ]+ PRIVATE KEY-----.*?-----END [A-Z ]+ PRIVATE KEY-----", re.S),
]
CH247_BANNED = ("tb41_confirm", "tb41_vault", "confirm-15", "vault-15")


def scrub(txt: str) -> str:
    for rx in SECRET_PATTERNS:
        txt = rx.sub("[REDACTED_SECRET]", txt)
    return txt


def is_clean(txt: str) -> bool:
    tl = txt.lower()
    return not any(b in tl for b in CH247_BANNED)


def extract_text(content: object) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(x.get("text", "") for x in content if isinstance(x, dict) and x.get("text"))
    return ""


def label_turn(prompt: str, steps: int, out_tok: int, used_carbon: bool, has_subagent: bool) -> tuple[int, str]:
    pl = prompt.lower()
    if (
        "/teamwork" in pl
        or "epic #" in pl
        or "all remaining open issues" in pl
        or "all open issues" in pl
        or (has_subagent and steps >= 15)
    ):
        return 3, "S2_MULTI_WORKTREE_EPIC"
    if steps >= 18 or out_tok >= 22000 or "/goal" in pl or (used_carbon and steps >= 12 and out_tok >= 12000):
        return 2, "S2_CARBON_DEEP"
    if (
        steps >= 4
        or out_tok >= 3500
        or "delegation" in pl
        or "review " in pl
        or "explain" in pl
        or "github.com/" in pl
        or "spec" in pl
    ):
        return 1, "S1_SURVEY_THEN_S2_NEON"
    return 0, "S1_LOCAL_FAST"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--brain-dir", default=str(Path.home() / ".gemini/antigravity/brain"))
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--days", type=int, default=21)
    ap.add_argument("--holdout-chat", default="850d758c")
    ap.add_argument("--seed", type=int, default=2026122801)
    args = ap.parse_args()

    root = Path(args.brain_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cutoff = time.time() - args.days * 86400
    logs = sorted(root.glob("*/.system_generated/logs/transcript.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)

    route_rows, think_rows = [], []
    label_counts: Counter[str] = Counter()
    chats_analyzed = 0

    for p in logs:
        if p.stat().st_mtime < cutoff:
            break
        cid = p.parts[-4]
        turns = []
        cur = None
        with p.open("r", errors="ignore") as f:
            for ln in f:
                try:
                    o = json.loads(ln)
                except Exception:
                    continue
                tp = o.get("type")
                if tp == "USER_INPUT":
                    if cur is not None:
                        turns.append(cur)
                    raw = extract_text(o.get("content"))
                    m = re.search(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", raw, re.S)
                    body = (m.group(1) if m else raw).strip()
                    cur = {
                        "cid": cid,
                        "prompt": body,
                        "models": [],
                        "steps": 0,
                        "out_tok": 0,
                        "first_thinking": "",
                        "first_response": "",
                        "tool_steps": 0,
                        "has_subagent": False,
                        "has_worktree": False,
                    }
                elif tp == "PLANNER_RESPONSE" and cur is not None:
                    cur["steps"] += 1
                    mdl = str(o.get("model") or "")
                    if mdl:
                        cur["models"].append(mdl)
                    cur["out_tok"] += int(o.get("output_tokens") or 0)
                    if not cur["first_thinking"] and o.get("thinking"):
                        cur["first_thinking"] = str(o["thinking"])[:1200]
                    if not cur["first_response"] and o.get("content"):
                        cur["first_response"] = extract_text(o["content"])[:900]
                elif tp == "GENERIC" and cur is not None:
                    cur["tool_steps"] += 1
                    c_txt = extract_text(o.get("content"))[:400]
                    if "invoke_subagent" in c_txt or "Subagent" in c_txt:
                        cur["has_subagent"] = True
                    if "git worktree" in c_txt:
                        cur["has_worktree"] = True
        if cur is not None:
            turns.append(cur)
        if not turns:
            continue
        chats_analyzed += 1

        for t_idx, t in enumerate(turns):
            pr = scrub(t["prompt"]).strip()
            if len(pr) < 8 or not is_clean(pr):
                continue
            used_carbon = any("carbon" in m for m in t["models"])
            lbl, lbl_name = label_turn(pr, t["steps"], t["out_tok"], used_carbon, t["has_subagent"])
            label_counts[lbl_name] += 1
            route_rows.append({
                "cid": cid[:8],
                "turn_idx": t_idx,
                "prompt": pr[:1400],
                "label": lbl,
                "label_name": lbl_name,
                "actual_steps": t["steps"],
                "actual_out_tok": t["out_tok"],
                "actual_tool_steps": t["tool_steps"],
                "has_subagent": t["has_subagent"],
                "has_worktree": t["has_worktree"],
                "primary_model": Counter(t["models"]).most_common(1)[0][0] if t["models"] else "unknown",
            })
            th = scrub(t["first_thinking"]).strip()
            resp = scrub(t["first_response"]).strip()
            if len(th) >= 40 and is_clean(th) and is_clean(resp):
                think_rows.append({
                    "cid": cid[:8],
                    "turn_idx": t_idx,
                    "route": lbl_name,
                    "prompt": pr[:1200],
                    "thinking": th[:1100],
                    "first_response": resp[:700],
                    "steps": t["steps"],
                })

    hold = args.holdout_chat[:8]
    cids = sorted(set(r["cid"] for r in route_rows if r["cid"] != hold))
    rng = random.Random(args.seed)
    rng.shuffle(cids)
    val_cids = set(cids[: max(1, int(len(cids) * 0.15))])

    def dump(name: str, items: list[dict]) -> None:
        with (out_dir / name).open("w") as fp:
            for it in items:
                fp.write(json.dumps(it) + "\n")

    r_tr = [r for r in route_rows if r["cid"] not in val_cids and r["cid"] != hold]
    r_va = [r for r in route_rows if r["cid"] in val_cids]
    r_hc = [r for r in route_rows if r["cid"] == hold]
    t_tr = [r for r in think_rows if r["cid"] not in val_cids and r["cid"] != hold]
    t_va = [r for r in think_rows if r["cid"] in val_cids]
    t_hc = [r for r in think_rows if r["cid"] == hold]

    dump("agy_route_4way_train.jsonl", r_tr)
    dump("agy_route_4way_val.jsonl", r_va)
    dump(f"agy_route_4way_this_chat_{hold}.jsonl", r_hc)
    dump("agy_think_handoff_train.jsonl", t_tr)
    dump("agy_think_handoff_val.jsonl", t_va)
    dump(f"agy_think_handoff_this_chat_{hold}.jsonl", t_hc)

    summary = {
        "chatsAnalyzed": chats_analyzed,
        "days": args.days,
        "holdoutChat": hold,
        "routeTotal": len(route_rows),
        "routeSplits": {"train": len(r_tr), "val": len(r_va), "holdoutChat": len(r_hc)},
        "thinkTotal": len(think_rows),
        "thinkSplits": {"train": len(t_tr), "val": len(t_va), "holdoutChat": len(t_hc)},
        "labelDistribution": dict(label_counts),
        "holdoutChatLabelDistribution": dict(Counter(r["label_name"] for r in r_hc)),
    }
    (out_dir / "agy_chat_audit_summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
