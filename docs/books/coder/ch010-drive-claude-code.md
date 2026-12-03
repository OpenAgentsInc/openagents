# 10. Drive Claude Code

> **Status: implemented.** Coder runs tasks through the installed
> `claude` CLI (checked with Claude Code 2.1.316) on the person's own
> login: `coder run "TASK" --engine claude` and the terminal UI's first
> agent. The reply streams, each tool call and its result show as rows,
> edits show as diffs, and every event lands in the session log. With
> `--allow`, `--ceiling` or `--root`, chapter 5's policy answers permission
> requests, and `--coder-tools` gives Claude Code Coder's own verbs as an
> in-process MCP server.

Many people already pay for Claude Code. Coder can run a task through it
instead of through its own loop, and keep the same log, approvals and
replies.

## The client

[vendor/coax/coax/lib/claude/](../../../vendor/coax/coax/lib/claude/) speaks the `claude`
CLI's stream-json protocol, not the npm package: one JSON object a line
each way, typed stream messages, and the control protocol in both
directions (initialize, permission requests, interrupts). The query is a
state machine over lines that the caller feeds, with no callbacks
([query.coax](../../../vendor/coax/coax/lib/claude/query.coax)). The child process
runs through `vendor/coax/coax/platform/process-native.c`.
[PARITY.md](../../../vendor/coax/coax/lib/claude/PARITY.md) lists each feature of
the official SDK and where it is, or isn't, in Coax.

## In Coder

`coder.coax` starts the CLI on the first
message and sends later messages to the same session, so the conversation
carries over. It asks for partial messages, so `content_block_delta` text
streams into the reply as it arrives. It removes `ANTHROPIC_API_KEY` from
the child's environment, so the run uses the person's Claude Code login.
Started as `ANTHROPIC_API_KEY=… coder`, the key stays in the child's
environment and authenticates the session; the Claude Code login is not
used, and the opening line says Claude API. A subagent's own traffic
(a message with a `parent_tool_use_id`) stays out of the transcript.

Tools run without asking, as with `claude --dangerously-skip-permissions`.
With `--ask`, each permission request goes to the composer's y/a/n prompt
instead; in `coder run`, which has no person to ask, a request is refused.

```sh
coder/tui/coder.sh run 'Run `ls coder/tui | wc -l` and reply with only the number.' --engine claude --json
```

```json
{"kind":"session","id":"20261102-070358-208","version":"0.1.0","engine":"claude","cwd":"/private/tmp/claude-501/cxt/mc1","started_us":1793603038208611}
{"kind":"user","text":"Run `ls coder/tui | wc -l` and reply with only the number."}
{"kind":"tool","label":"Bash(ls coder/tui | wc -l)"}
{"kind":"result","text":"      10","error":false}
{"kind":"reply","text":"10"}
{"kind":"end","ending":"finished","ms":5436,"steps":1}
```

## Coder's tools in Claude Code

`--coder-tools` adds an in-process MCP server named `coder` to the Claude
Code session. It has the eight tools `coder mcp` serves
([chapter 16](PLAN.md#iii-many-tasks)): `coder_run`, `coder_ls`,
`coder_status`, `coder_log`, `coder_send`, `coder_stop`, `coder_fork` and
`coder_replay`. Claude Code sees them as `mcp__coder__coder_run` and so on,
so one session can start, follow and steer others. Each call arrives as an
`mcp_message` control request; Coder runs the verb and returns its text.
The server also has four `terminal_*` tools for a terminal the agent
drives ([chapter 37](ch037-a-terminal-inside-the-agent.md#a-terminal-the-agent-drives)).

```text
$ coder run "Call the mcp__coder__coder_ls tool once and tell me how many sessions it lists." --engine claude --coder-tools
  ⏺ mcp__coder__coder_ls
    └ 20261102-081929-924  claude     running   2s ago   Call the mcp__coder__coder_ls tool  … +45 lines
● 46
```

## Approvals by policy

Pass `--allow`, `--ceiling` or `--root` to answer permission requests by
policy instead of skipping them. The policy has chapter 5's shape:

- `--ceiling EFFECT`: the strongest effect the session may ever use.
  Default `run`.
- `--allow EFFECT`: the effect that runs without asking. Default `read`.
- `--root DIR,DIR`: folders a tool may touch without asking, as well as the
  working directory. Each one, and the working directory, also counts in its
  resolved form: Claude Code reports `/private/var/...` for a folder given as
  `/var/...`, and that path is inside the grant too.

Effects, weakest first, are `read`, `network`, `write` and `run`. Each
request gets one verdict, written as an `approval` line in the session log:

| Verdict | When |
| --- | --- |
| refuse | The effect is above the ceiling. No one is asked. |
| run | The effect is at or below `--allow`, and every path is inside a root. |
| ask | Anything else. The terminal UI asks you; a job with no one to ask refuses. |

The effect comes from the tool's exact name: `Read`, `Glob` and `Grep` read,
`WebFetch` and `WebSearch` use the network, `Edit` and `Write` write, and
`Bash` and any tool Coder doesn't know run. Paths come from the input's
`file_path`, `path`, `notebook_path` and `cwd` fields. A path with a `..`
part counts as outside. A command's room is its working directory, so the
ceiling is what bounds a command.

```text
$ coder run "…" --engine claude --allow write --ceiling write
  ⏺ Write(hi.txt)
  Allowed Write(hi.txt) · policy: write inside the roots
```

```json
{"kind":"approval","tool":"Bash(touch b.txt)","effect":"run","inside":true,"verdict":"refuse","why":"run is above the ceiling, write"}
```

Claude Code still runs read-only commands such as `ls` without asking; it
sends Coder only the requests its own rules don't settle.

## Checks

```sh
coax test vendor/coax/coax/lib/claude/tests.coax --library         # 63 checks: frames, messages, the control protocol
coax test vendor/coax/coax/lib/claude/query_tests.coax --library   # 40 checks: the query state machine
vendor/coax/coax/lib/claude/smoke.sh                     # one live query
python3 coder/tui/smoke.py --live                  # two turns in the terminal UI; the second needs the first
```

The live checks set `BROWSER=/usr/bin/true`, so a missing login fails
instead of opening a sign-in page.

## Dependencies

- [Chapter 2](PLAN.md#i-the-loop): Claude Code's events land in Coder's log.
- [Chapter 5](PLAN.md#i-the-loop): the approval policy.
- [Chapter 16](PLAN.md#iii-many-tasks): MCP.

## Done means

- [x] The client's protocol and control checks pass in Coax.
- [x] `coder run --engine claude "TASK"` runs a task through the installed
  CLI, and its events appear in `coder log`.
- [x] The live smoke runs against a named Claude Code version (2.1.316) and
  never opens a browser sign-in.
- [x] Coder's tools reach Claude Code as an in-process MCP server:
  `--coder-tools`, checked live (46 sessions listed, 2026-11-02) and
  offline against a stand-in Claude Code.
- [x] Permission requests are answered by chapter 5's policy: `--allow`,
  `--ceiling` and `--root`, checked live (a Write allowed, `touch` refused
  above a `write` ceiling) and offline against a stand-in Claude Code.

## Sources

- `vendor/coax/coax/lib/claude/` and its [PARITY.md](../../../vendor/coax/coax/lib/claude/PARITY.md).
- `coder/tui/coder.coax` (the claude engine) and `coder/tui/session.coax`.
