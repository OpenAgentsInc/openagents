# 02 — Native Server, Detached `sidecar-v2` Survival & Git Engine

This chapter dissects Tier 2 (`conductor-native-server`) and Tier 3 (`conductor-runtime sidecar`), explaining how Conductor `0.103.0` keeps local agents running across app updates/restarts, runs macOS 26 on-device dictation, snapshots git worktrees without touching `HEAD`, and updates GitHub pull request statuses within ~30 seconds.

---

## 1. `conductor-native-server` Bootstrap & Loopback Control Plane

`src/main/nativeServer.ts` spawns `Contents/Resources/conductor-native-server` on demand and secures loopback communication with an ephemeral per-launch 256-bit random token:

1. **Stdin Bootstrap Handshake (Zero Secret CLI Args):**
   Electron generates `crypto.randomBytes(32).toString("base64url")`, spawns `conductor-native-server` with `CONDUCTOR_DESKTOP_PID=<pid>`, and immediately writes a single JSON line to `stdin` before closing the pipe (`nativeServer.ts:365-370`) so the bearer token never appears in `ps aux`:
   ```json
   {"protocol":"native-server-bootstrap-v1","bearerToken":"<32-byte-base64url>"}
   ```
2. **Database Migration Gate & Readiness Signal:**
   - If SQLx migrations need to run, `conductor-native-server` prints `MIGRATING_DATABASE` on `stdout`, causing Electron main to clear the startup kill timer and display a migration splash state (`onDatabaseMigrationStarted`).
   - Once bound to `127.0.0.1:<ephemeralPort>`, it prints `NATIVE_SERVER_PORT=<port>`.
3. **Loopback Endpoints:**
   - `GET /v1/health` — liveness probe.
   - `WS /v1/events` (`Authorization: Bearer <token>`, `maxPayload: 0`) — bidirectional multiplexed RPC (`{ type: "invoke", id, cmd, args }`) + push events (`native-event`) + streaming channel payloads.
   - `POST /v1/invoke` — one-shot HTTP command fallback.
   - `POST /v1/local-process-cpu-profiles` — captures native/process-tree CPU samples for the Resource Usage & Performance Tracing panels.
   - `POST /v1/shutdown` — accepts `{ "scope": "quit" | "restart" }` (`nativeServer.ts:220-231`).

---

## 2. How Local Agents Survive App Restarts & Updates (`sidecar-v2`)

A headline improvement in Conductor `0.103.0` is:
> *"Updating or restarting Conductor no longer stops agents working in local workspaces. Quitting and restarting Conductor is faster."*

Inspecting `nativeServer.ts`, `quit.ts`, and `SidecarV2` (`conductor-runtime.utf8.js:363500-364023`) reveals the exact state machine:

```mermaid
stateDiagram-v2
    [*] --> Attached: App boots -> spawns/attaches detachedRunner
    Attached --> DetachedUndriven: App restarts/updates (POST /v1/shutdown {scope:"restart"})
    DetachedUndriven --> Attached: Same runtime version reconnects via runner.sock + frontend.sock
    DetachedUndriven --> SupersededDraining: Updated Conductor boots newer conductor-runtime
    DetachedUndriven --> CleanExit: Undriven idle >= 10m ($lo = 600,000 ms) with 0 sessions
    SupersededDraining --> OutboxHandover: In-flight turns finish -> isSupersededAndDrained()
    OutboxHandover --> CleanExit: New runner calls mergeAdoptedOutboxes() + replayKeptSessionEvents()
    Attached --> CleanExit: Explicit user Quit where full teardown is requested / SIGTERM
```

### Five Cooperating Mechanisms

1. **`QuitScope` Separation (`"quit"` vs `"restart"` in `src/main/quit.ts` & `nativeServer.ts`):**
   - App relaunches and auto-updates call `nativeServer.stop({ scope: "restart" })`.
   - `conductor-native-server` closes its own SQLite/WebSocket handles in milliseconds (*"Quitting and restarting Conductor is faster"*) while **leaving the detached `conductor-runtime sidecar` process alive** (`this.detachedRunner !== undefined`, suppressing the `process.ppid !== initialPpid` orphan-exit watchdog at line `363558`).
2. **Dual Unix Domain Sockets (`runner.sock` & `frontend.sock`):**
   - `SidecarV2` binds both a control-plane runner socket (`runner.sock`) and a direct NDJSON RPC tunnel (`frontend.sock` / `conductor-sidecar-v2-<pid>.sock`) plus a loopback HTTP server (`fin({ bearerToken })`).
   - On relaunch with an unchanged `conductor-runtime` binary, Conductor reconnects directly to the live `detachedRunner`, reading `getSessionLiveStates()` (including `acceptedMessageIds` and `pendingRequestIds` for in-flight tool approvals!) with zero interruption.
3. **Graceful Superseding Across Version Upgrades (`supersededAt` + `stopFrontendServices()`):**
   - When an app update changes `conductor-runtime` (`"The bundled runtime changed since Conductor started"`), the new app launches a new `sidecar-v2` and marks the old runner `supersededAt`.
   - The old runner immediately runs `stopFrontendServices()` (`lines 363659-363677`), closing its frontend socket and checkout watchers, **while keeping its live agent subprocesses (`claude`, `codex`, `cursor`, `muse`, `agy acp`) running** until every active query and turn settles (`isSupersededAndDrained()`, polled every `2,000 ms`).
4. **Crash-Safe Disk Outbox & Idempotent Message Ledger:**
   - Events emitted while no control plane is attached (or while draining as a superseded runner) are persisted under `~/.conductor/sidecar-v2-control-plane-session-event-outbox`.
   - When the new runner starts (and every `2s` while active), `mergeAdoptedOutboxes()` (`lines 363640-363658`) adopts kept events from exited runners and replays them via `replayKeptSessionEvents()`. Any stale pre-crash tool approvals from a dead sidecar are safely auto-denied on recovery (`sDe`, line `363578`).
   - `~/.conductor/sidecar-v2-handled-messages` deduplicates inbound user message IDs so reconnect retries never double-submit a prompt.
5. **Idle Process & Orphan Sweeps:**
   - Warm idle agent subprocesses (`maxWarmProcesses: 2`) are disconnected after **30 minutes** of inactivity (`Jlo = 1_800_000 ms`, `sweepIdle` checking `hasBackgroundWork`).
   - A detached runner with no linked control plane, no UI sockets, and zero active sessions shuts itself down after **10 minutes** (`$lo = 600_000 ms`, `isUndrivenIdle()`).

---

## 3. macOS 26 On-Device Voice Dictation (`Speech.framework`)

Conductor `0.103.0` replaced cloud transcription with Apple's new macOS 26 on-device speech stack:
> *"Voice input now uses Apple's on-device dictation only, and requires macOS 26. On older macOS versions, the voice button and shortcut are hidden."*

- `otool -L Contents/Resources/conductor-native-server` shows **weak-linked** `/System/Library/Frameworks/Speech.framework/Versions/A/Speech` alongside `AVFAudio.framework` and Swift Concurrency (`libswift_Concurrency.dylib`).
- Weak-linking `Speech.framework` allows `conductor-native-server` to launch cleanly on macOS `13.0`–`15.x` (`LSMinimumSystemVersion: 13.0`) while dynamically checking OS availability (`macOS 26+` `SpeechAnalyzer` / `SpeechTranscriber` on-device model APIs) at runtime and hiding the composer microphone button and shortcut on earlier macOS releases.

---

## 4. Non-Disruptive Git Engine (`checkpointer.sh`, `git-busy-check.sh`, `spotlighter.sh`)

Conductor bundles three purpose-built shell/CLI utilities in `Contents/Resources/bin/`:

### 4.1 Zero-Working-Tree-Mutation Checkpoints (`checkpointer.sh`)
Unlike naive checkpointing tools that run `git stash` or mutate `.git/index` (racing with running compilers or user git commands), `checkpointer.sh` creates and restores turn snapshots using **isolated temporary git index directories** and **private ref namespaces**:

- **Save (`checkpointer.sh save <workspacePath> <checkpointId>`):**
  1. Checks `git-busy-check.sh` first: aborts with exit **`101`** if rebase/cherry-pick/merge is active, or **`102`** if unmerged index stages exist (`git ls-files --unmerged`).
  2. Allocates `.git/conductor-checkpoint-tmp/idx-<pid>-<rand>` (`GIT_INDEX_FILE`), copies the real index into it, runs `git add -A` against the temporary index, writes a tree (`git write-tree`), creates a commit object (`git commit-tree`), and stores it at **`refs/conductor-checkpoints/<checkpointId>`** without touching `HEAD`, branch refs, or `.git/index`.
- **Restore (`checkpointer.sh restore <workspacePath> <checkpointId>`):**
  1. Verifies ancestor/root safety (exit **`103`** if unrelated root history would clobber the repo).
  2. Restores tracked and untracked files cleanly from `refs/conductor-checkpoints/<checkpointId>` back into the working tree.

### 4.2 Git Busy Guard (`git-busy-check.sh`)
Inspects `.git` (handling worktree `gitdir:` indirection) for `rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, and conflicted `SQUASH_MSG` states before allowing automated rebases, branch renames, or checkpoint restores.

### 4.3 Spotlight Testing (`spotlighter.sh` + `watchexec`)
When a user enables **Spotlight testing** (`spotlight_testing`), `spotlighter.sh` wraps the bundled `watchexec` binary to mirror edits from an isolated worktree back into `$CONDUCTOR_ROOT_PATH` (the user's primary checkout—for example, keeping an Xcode or simulator build pointed at the main folder while an agent works in a worktree).

### 4.4 Multi-Repo Workspaces & ~30s GitHub PR Sync (`0.103.0`)
- **Multi-Repo Projects (`projects` + `project_repositories` + `workspace_checkouts`):** Graduated out of experimental in `0.103.0`. A single Conductor workspace can check out branches across multiple linked repositories simultaneously, passing sibling directories via `additionalDirectories` to Claude, Codex, and ACP sessions (`agy acp` / `opencode`) and exposing per-checkout PR linking (`LinkPullRequest` with `repositoryId` or `directory`).
- **~30s Local PR Status Updates & Stacked PRs:** `conductor-native-server` + `sidecar-v2` (`uzo` / `Izo` + bundled `gh`) poll linked GitHub PR states, CI check rollups (`commit_checks`), and stacked PR graphs (`stacked_prs_enabled` / `graphite_disabled`) on a ~30-second cadence combined with Roundhouse webhook hints (`pr_roundhouse_state_enabled`), keeping sidebar badges, command palette items, and colorized inline chat PR pills synchronized.
