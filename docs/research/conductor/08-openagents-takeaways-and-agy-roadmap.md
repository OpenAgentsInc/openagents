# 08 — Takeaways for OpenAgents & Antigravity Integration Roadmap

This chapter synthesizes how Conductor `0.103.0` compares to OpenAgents (`apps/desktop/`, `apps/web/`, `apps/ios/`, `packages/@openagentsinc/*`) and separates:
1. **Must-adopt Antigravity (`agy`) integration details** folded directly into [`docs/apps/2026-12-03-antigravity-integration-spec.md`](../../apps/2026-12-03-antigravity-integration-spec.md),
2. **High-leverage secondary platform capabilities** worth adopting in OpenAgents Desktop/Web/iOS, and
3. **Areas where OpenAgents' existing architecture is already stronger** and should be preserved.

---

## 1. Architectural Comparison: Conductor `0.103.0` vs. OpenAgents

| Dimension | Conductor `0.103.0` (Meta) | OpenAgents (`origin/main`) | Verdict & Action |
| --- | --- | --- | --- |
| **Desktop Process Topology** | 3-tier: Electron `45.3.1` + Rust/Swift `conductor-native-server` (`30.6 MB`) + detached Bun `conductor-runtime` (`166 MB`) | Electron + `@openagentsinc/agent` (`@opencode/sdk/effect`) + Coax `openagents-host` / daemon + shared `@effect/ui` | **Adopt detached sidecar `QuitScope` ("restart" vs "quit") + event outbox** so Electron updates never interrupt active local turns. |
| **ACP Client Stack** | Imperative TS wrapper in `conductor-runtime` (`protocolVersion: 1`, manual JSON-RPC framing) | Pure Effect v4 `@openagentsinc/effect-acp` supporting **ACP v1 & v2**, typed streams, and `SandboxDriverHandle` | **Keep `@openagentsinc/effect-acp`**, and port Conductor's 8 battle-tested `agy` quirks (`httpMcp: true`, `usage --json`, soft-stop regex, `antigravity` tarball binary name, `chmod -R a-w`, output cleaner). |
| **Antigravity Modes** | Primary session runner (`AcpAgentRunner`) only; `CreateSession` MCP tool cannot yet spawn ACP sub-sessions (`line 86386`) | **Dual-Plane:** Both **Plane A** (`external_agents.delegate_antigravity` Tier-2 subagent + `/agy` worktree delegate) **and Plane B** (Primary local/cloud session runtime) | **OpenAgents is strictly more capable**—coordinator agents can run `delegate_claude` and `delegate_antigravity` side-by-side in isolated worktrees! |
| **Cloud Sandbox Secret Hygiene** | Injects `GEMINI_API_KEY` into sandbox env (`harnessUserConfigIsDisposable: true`); proxies Codex ChatGPT tokens via Roundhouse | **`LoopbackProviderProxy`** (`oa_lbp_*` ephemeral RAM token; real `GEMINI_API_KEY` never enters child `process.env`) | **Keep `LoopbackProviderProxy`**, and adopt Conductor's lazy `-32000` `authenticate("gemini-api-key")` handshake. |
| **Quota & Rate-Limit UX** | Sanctioned `agy usage --json` (`5h` & `weekly` buckets, 5m TTL) + `⚠️ Individual quota reached` `end_turn` regex + `auto_resume_after_usage_limit` timer | Tracks ACP `usage_update` context window, but `classifyProviderUsageLimit` skips `ending === "end_turn"` and lacks `agy usage --json` | **Adopt immediately in our AGY spec** (zero ban risk, solves silent `agy` soft-quota stops, enables auto-resume at `resetsAt`). |
| **Local MCP & Host Control Tools** | Centralized `mcp_servers` + OAuth PKCE + per-repo exclusions + collision filter + 40+ `mcp__conductor__*` workspace/diff/PR/artifact tools | `ideMcpStatus`/`ideMcpToggle` + `RuntimesControlPlane` MCP tools | **Adopt per-repo MCP exclusions, harness collision filtering (`listMcpServers`), and `GetDiffComments` / `DiffComment` / `RunLocalCommand` tools.** |
| **Artifact Sandboxing** | Two-step `artifact://<id>/<version>` -> `/page` checking `frame.processId !== appPage.processId` | Sandboxed iframe / generative UI | **Adopt the `frame.processId` out-of-process assertion** for untrusted local HTML artifacts. |
| **Local Models & Search** | Cloud/CLI harnesses only; ASCII substring scan in `ListSessions` (`line 86386`) | **Psionic** native Metal/CUDA local ML + **ATIF SQLite FTS5** cross-harness conversation search | **OpenAgents leads** on local inference and sub-millisecond full-text transcript search. |

---

## 2. Summary of Updates Applied to OpenAgents' Antigravity Spec

All nine concrete Antigravity mechanisms uncovered in Conductor `0.103.0` have been incorporated directly into [`docs/apps/2026-12-03-antigravity-integration-spec.md`](../../apps/2026-12-03-antigravity-integration-spec.md):

1. **Tarball Executable Name (`antigravity` vs `agy`):** `antigravityInstaller.ts` resolves `<versionDir>/antigravity` inside unpacked `cli_<os>_<arch>.tar.gz` archives and creates an `agy` symlink alongside it for uniform invocation.
2. **Read-Only Managed Prefix (`chmod -R a-w`):** Locks `~/.openagents/runtimes/antigravity/<version>/` read-only after SHA-512 verification (in addition to `AGY_CLI_DISABLE_AUTO_UPDATE=true`) and verifies `<bin> --version` matches the expected directory version on resolve.
3. **Sanctioned Quota Probing (`<bin> usage --json`):** Polls `usage --json` (30s timeout, 5-minute TTL cache) exclusively in Google OAuth mode (`oauth_personal` / `oauth_business`) to surface `5h` (`300m`) and `weekly` (`10,080m`) remaining quota fractions and reset timestamps per model family (`gemini` / `claude`), plus strict `https://*.google.com` / `*.google` validation on `_meta.antigravity.tier.upgradeUri`.
4. **Soft Quota-Stop Regex on `end_turn` + Optional Auto-Resume:** Detects `/^\u26A0\uFE0F? (?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/u` + `/\b(?:resets|retry) in\s+((?:\d+\s*[dhms]\s*)+)/i` even when `stopReason === "end_turn"`, pauses queued follow-ups, and supports `antigravityAutoResumeAfterLimit` at `resetsAt`.
5. **`capabilityOverrides: { httpMcp: true }`:** Treats `agy acp --process-per-session` as HTTP-MCP-capable even when `initialize` omits `mcpCapabilities.http: true`.
6. **Lazy `-32000` `authenticate({ methodId: "gemini-api-key" })` Handshake:** Attempts `session/{resume,load,new}` first and triggers `authenticate` on `-32000` when `GEMINI_API_KEY` is configured, while stripping ambient `GEMINI_API_KEY` in OAuth modes.
7. **Tool Output & `invoke_subagent` Normalization:** Strips `Created At: ...\nCompleted At: ...\n` and `Command exited with code 0.\n\nCommand output:\n` boilerplate from `agy` tool results, normalizes MCP tool title prefixes, and maps `invoke_subagent` (`{ Prompt, Role, TypeName }`) cleanly into subagent task cards.
8. **Byte-Level Stdout Sanitizer & Unknown-`sessionUpdate` Guard:** Drops non-JSON stdout diagnostic lines before JSON-RPC parsing and ignores unknown `session/update` discriminators for forward compatibility with Google's ~1.4-day `agy` release cycle.
9. **Multi-Prompt `promptsInFlight` Steer Counter, Dual Question Synthesis, `fs/*` Diff Snapshot Cache & 60s `configOptions` Cache:** Tracks concurrent mid-turn steering `session/prompt` calls without premature turn settlement, renders both `elicitation/create` and multi-allow/zero-reject `request_permission` payloads as interactive Question cards, synthesizes `oldText -> newText` diffs across `fs/read_text_file` + `fs/write_text_file`, and caches per-model `configOptions` for `60s`.

---

## 3. Secondary Conductor Innovations Recommended for Follow-Up OpenAgents Waves

Beyond Antigravity itself, five Conductor subsystems merit dedicated follow-up tasks in OpenAgents (`§12` of the updated Antigravity spec):

1. **Detached Worker `QuitScope` (`"restart"` vs `"quit"`) + `supersededAt` Outbox Drain:** Allow Electron updates (`apps/desktop/src/main/updater.ts` — also using `original-fs` streaming download+unpack in a `utilityProcess`) to restart the UI shell in `< 1s` while leaving active `OpenAgentsEngine` / `ClaudeDelegate` / `AntigravityDelegate` turns running in a detached host process that replays buffered events on reconnect.
2. **Zero-Index-Mutation Git Checkpointing (`refs/openagents-checkpoints/<id>`):** Snapshot working trees via temporary `GIT_INDEX_FILE` + `git write-tree` + `git commit-tree` guarded by a `git-busy-check` (`101` rebase/merge, `102` unmerged index, `103` unrelated root) so checkpoints never touch `HEAD` or race `git status`.
3. **Inline Diff Review Comments MCP Pair (`GetDiffComments` + `DiffComment`):** Let users leave line-level review comments on local workspace diffs *before* opening a PR and let any agent (`OpenAgents`, `Claude`, `Antigravity`) read and post inline review annotations.
4. **Routed `RunLocalCommand` (Cloud Sandbox -> Paired Mac):** Let cloud workspace agents request approved one-shot commands (e.g., `apps/ios/build.sh` or Metal checks) on the user's paired Mac via `DesktopHostHub`, spilling outputs `> 32 KB` to `.context/`.
5. **Two-Step `frame.processId` Out-of-Process Artifact Gate + CDP Preview `ref_N` Outline:** Verify renderer process isolation (`frame.processId !== appPage.processId`) before serving untrusted local HTML artifacts, and expose compact `<= 20 KB` CDP AX-tree snapshots + React `_debugSource` element picking for live web previews.
