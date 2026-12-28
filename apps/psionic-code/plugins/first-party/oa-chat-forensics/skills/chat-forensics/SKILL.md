---
name: chat-forensics
description: Transcript loop, stagnation, and RE auditor for Antigravity and Psionic Code JSONL/ATIF-E traces (/forensics, /handoff, /re-audit) routed through Zeratul verbatim read-only S2 pass-through.
---

# Transcript, Loop & RE Forensics (`forensics_scan_transcript`, `forensics_diff_doc_vs_code`)

Use `psionic/oa-chat-forensics` for Tracks A, C, and E (chat replays, cross-session handoffs, external repo RE, and doc-vs-code audits):

1. **Transcript & Loop Scanner (`forensics_scan_transcript`)**: Parses `~/.openagents/psionic-code/sessions/*.jsonl`, `atif-e/*.jsonl`, and `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (or inline JSONL events) to compute exact round latency, heredoc bash ratio, normalized Jaccard duplicate-probe similarity score, post-edit read-only streak, and published-GA System-2 USD spend inside a `< 6K` S1 packet.
2. **Doc-vs-Code Audit (`forensics_diff_doc_vs_code`)**: Compares claimed file paths, symbols, and invariants from a spec or handoff document against observed repository evidence, returning exact missing/drifted items for direct verbatim read-only S2 pass-through.
3. **Slash Commands**: `/forensics <session-or-chat-id>`, `/handoff`, `/re-audit <path>`.
