# How Claude Code and Claude Desktop Delete 30-Day-Old Agent Traces—and How to Stop It

> *Reverse-engineering notes from Claude Code (`v2.1.88` TypeScript snapshot through `v2.1.352` `BUNAOT01` Mach-O, `SHA-256: 366bea1a…`) and Claude Desktop (`Claude.app` `v18.57950.1`, `app.asar` `SHA-256: 99996b28…`, `ion-dist.asar` `SHA-256: 0c8034c1…`).*

If you have ever gone looking in `~/.claude/projects/` for an old coding session, subagent trace, plan, or file-rewind backup from a month ago and found it silently gone, you did not imagine it.

By default, **Claude Code (`claude`) runs an automatic background reaper that permanently deletes local transcripts, subagent traces, plans, file-history backups, logs, paste caches, and stale agent worktrees older than 30 days**. Meanwhile, **Claude Desktop (`Claude.app`)**—which shares `~/.claude/projects/` for its Code and Cowork tabs—runs a competing background lease daemon (`[TranscriptLease]`) to keep Desktop-owned transcripts alive, while still running its own **14-day and 30-day worktree reapers** and optional organization retention sweeps.

Below is the exact breakdown of **what gets deleted, when each binary triggers deletion, the traps that wipe everything at once, and how to prevent any trace loss** (by archiving and uninstalling Claude Code / Claude Desktop, or locking down local settings).

---

## 1. When and How Claude Code (`claude`) Deletes Old Traces

### The 30-Day Default (`cleanupPeriodDays = 30`)

In Claude Code's housekeeping module (`utils/cleanup.ts`), retention defaults to **30 days** (`2,592,000,000 ms`) measured by each file or directory's filesystem modification timestamp (`stats.mtime`):

```ts
const DEFAULT_CLEANUP_PERIOD_DAYS = 30

function getCutoffDate(): Date {
  const settings = getSettings_DEPRECATED() || {}
  const cleanupPeriodDays =
    settings.cleanupPeriodDays ?? DEFAULT_CLEANUP_PERIOD_DAYS
  const cleanupPeriodMs = cleanupPeriodDays * 24 * 60 * 60 * 1000
  return new Date(Date.now() - cleanupPeriodMs)
}
```

### Exact Trigger Conditions (`utils/backgroundHousekeeping.ts`)

Merely having `claude` installed on disk does nothing while idle, **but any interactive or long-running `claude` session arms the 30-day sweep automatically**:

1. At startup, `startBackgroundHousekeeping()` sets a **`10-minute` timer** (`DELAY_VERY_SLOW_OPERATIONS_THAT_HAPPEN_EVERY_SESSION = 10 * 60 * 1000`).
2. When the 10-minute timer fires, `runVerySlowOps()` checks whether the user interacted with the TUI within the last **60 seconds** (`getLastInteractionTime() > Date.now() - 60_000`). If active, it snoozes another 10 minutes; once idle for at least 60 seconds, it executes `cleanupOldMessageFilesInBackground()`.
3. In `v2.1.352`, sweeps coordinate across processes using a `~/.claude/.last-cleanup` regular-file sentinel (`sweep-due`, gated under `tengu_spicy_forging_wind`).

### Every Artifact Deleted by `cleanupOldMessageFilesInBackground()`

Once triggered, Claude Code walks `~/.claude/` (or `$CLAUDE_CONFIG_DIR`) and the active repository, deleting:

| Target Path | Age Threshold | Exact Behavior in Shipped Code |
| :--- | :--- | :--- |
| `~/.claude/projects/<project>/*.jsonl` & `*.cast` | **`> 30 days`** (`mtime`) | `cleanupOldSessionFiles()` unlinks top-level conversation `.jsonl` transcripts, flat `agent-<id>.jsonl` subagent traces, and `.cast` recordings, then `rmdir`s empty directories. In `v2.1.352`, also sweeps `.jsonl.superseded-*`, `.jsonl.compact.tmp.*`, `mcp-tasks`, `cc-transcript-fork-seeds`, `inboxes`, and `~/.claude/{skills,plugins}/.trash`. |
| `~/.claude/projects/<project>/<sessionId>/tool-results/**` | **`> 30 days`** (`mtime`) | Unlinks spilled large tool outputs beneath `<sessionId>/tool-results/<toolDir>/*` and removes empty session directories. *(Quirk in `v2.1.88`: nested `<sessionId>/subagents/agent-*.jsonl` sidecars were not traversed before `tryRmdir(sessionDir)`, leaving orphaned nested subagent files behind after the parent `<sessionId>.jsonl` was deleted.)* |
| `~/.claude/plans/*.md` | **`> 30 days`** (`mtime`) | `cleanupOldPlanFiles()` unlinks plan markdown files older than the cutoff. |
| `~/.claude/file-history/<sessionId>/` | **`> 30 days`** (`mtime`) | `cleanupOldFileHistoryBackups()` runs `fs.rm(..., { recursive: true, force: true })` on pre-edit file rewind backups. |
| `~/.claude/session-env/<sessionId>/` | **`> 30 days`** (`mtime`) | `cleanupOldSessionEnvDirs()` recursively deletes per-session hook environment directories. |
| `~/.claude/debug/*.txt`, error logs & `mcp-logs-*` | **`> 30 days`** (`mtime` / filename ISO timestamp) | `cleanupOldDebugLogs()` and `cleanupOldMessageFiles()` delete debug logs (preserving the `latest` symlink), error logs, and MCP server logs. |
| `~/.claude/paste-cache/*.txt` | **`> 30 days`** (`mtime`) | `cleanupOldPastes()` unlinks content-addressed (`sha256[0..16].txt`) large-paste blobs. |
| **`.claude/worktrees/<slug>`** | **`> 30 days`** (`mtime`) | `cleanupStaleAgentWorktrees()` deletes ephemeral agent/workflow git worktrees (e.g. `job-<name>-<8hex>`) **only** when `git status` is clean and all commits are pushed, then runs `git worktree prune`. |
| **`~/.claude/image-cache/<sessionId>/`** | **Immediate (ignores `cleanupPeriodDays`!)** | `cleanupOldImageCaches()` (`utils/imageStore.ts:129-166`) deletes `image-cache/<dir>` for **every session except `getSessionId()`**—even if `cleanupPeriodDays` is set to `99999`! |

### The `cleanupPeriodDays: 0` Footgun (`<= v2.1.88` vs. `v2.1.352`)

Many users tried setting `"cleanupPeriodDays": 0` in `~/.claude/settings.json` assuming `0` meant *"never clean up"* (infinite retention).

- **In `v2.1.88` and earlier** (`utils/settings/types.ts:325-332`), `0` was accepted (`z.number().nonnegative().int()`) and did the **exact opposite**: it disabled transcript persistence **and** set `cutoffDate = new Date(Date.now() - 0)`, **deleting every existing transcript on the machine** as soon as housekeeping ran!
- **By `v2.1.352`**, after widespread data loss, the schema was tightened to `.int().positive()` (`minimum: 1`) with an explicit error message baked into the binary:
  > `cleanupPeriodDays must be at least 1. To keep transcripts for a long time, set a large number (e.g. 3650 for ~10 years). To disable transcript writes entirely, remove this setting and use the --no-session-persistence CLI`

### Built-In Fail-Closed Guards in `v2.1.352`

To avoid falling back to 30 days when a user's custom retention setting fails to load, `v2.1.352` skips the sweep (`Skipping retention cleanup...`) when:
1. Any settings file fails JSON parsing or schema validation while raw text still contains `"cleanupPeriodDays"` (`rawSettingsContainsKey('cleanupPeriodDays')`).
2. `--setting-sources` disables `userSettings` and no remaining enabled source defines `cleanupPeriodDays`.
3. Device MDM / `managed-settings.json` or enterprise server-managed settings failed to read in full or are still in flight.

---

## 2. What Claude Desktop (`Claude.app` `v18.57950.1`) Deletes—and What It Protects

Claude Desktop's **Code** and **Cowork** tabs spawn an embedded Claude Code engine and write `.jsonl` transcripts into the same `~/.claude/projects/` tree. That created an internal collision: running `claude` in your terminal would reap 31-day-old transcripts that were still listed in `Claude.app`'s sidebar.

Inspection of `app.asar/.vite/build/` (`index.chunk-Dj1qZKpZ.js`, `index.chunk-Dk5PDnq4.js`, `index.chunk-CNXBzyK8.js`, `index.chunk-Kpt-zPt3.js`, `index.chunk-C4f-E2VM.js`, `index.chunk-UbRwMrFd.js`, and `managedConfigSchemas.js`) shows four distinct mechanisms in `Claude.app`:

### A. `[TranscriptLease]` & `desktopSessionCleanupPeriodDays` (Default `0` = Exempt)
- Transcripts created or last written by Claude Desktop / Cowork are **exempt from `cleanupPeriodDays` by default**.
- A separate setting, **`desktopSessionCleanupPeriodDays`**, controls the hard cap on that exemption (`0`, the default, means **no cap**; any positive integer sets a ceiling of `Math.max(desktopSessionCleanupPeriodDays, cleanupPeriodDays)` days).
- While `Claude.app` is running, **`[TranscriptLease]`** (`index.chunk-Dk5PDnq4.js`) periodically walks listed local Desktop sessions (`concurrency: 20`) and renews leases on their `~/.claude/projects/` transcripts so standalone CLI runs do not delete them.
- **When `[TranscriptLease]` stops protecting you:** It steps aside (`transcript retention is left to the CLI sweep`) if:
  1. You quit, sign out of, or uninstall `Claude.app` while still running standalone `claude` CLI in terminals.
  2. `cleanupPeriodDays` is set by **enterprise managed policy** (`managed-settings.json`, MDM, or server-managed org policy) or `policyHelper` is configured.
  3. `desktopSessionCleanupPeriodDays` is set to a non-zero value.
  4. `cleanupPeriodDays < 2` (`shorter than a daily pass can hold`).
  5. Organization HIPAA compliance mode (`tengu_hipaa_history_retention_prune`) is active.
- When you manually delete a session in `Claude.app`, Desktop renames `<id>.jsonl` to `<id>.jsonl.desktop-deleted-<16hex-nonce>`, deletes it once verified inactive, and writes `<id>.desktop-released.json` (`{"v":1,"releasedAt":"...","reason":"delete"}`) so associated `~/.claude/plans/*.md` files can also be reaped.

### B. Automatic Worktree Reapers That *Do* Run by Default in `Claude.app` (`index.chunk-CNXBzyK8.js`)
Even with zero retention policies configured, `Claude.app` runs two automatic git-worktree reapers (controlled via GrowthBook config `1978029737`):
1. **`keptDirtyExpireDays = 30`** (clamped `[7, 365]`): Dirty git worktrees preserved when a Desktop Code session was archived or closed (`desktop_ccd_worktree_kept_dirty`) are **reaped after 30 days**.
2. **`unleasedUncleanReapDays = 14`** (clamped `[1, 365]`): Leftover unleased unclean worktrees are **reaped after 14 days**, discarding untracked files up to `100 MiB` (`untrackedDiscardMaxBytes = 104_857_600`) and `2,000` files (`untrackedDiscardMaxFiles = 2_000`).

### C. Organization / MDM `SessionRetentionEngine` (`index.chunk-Dj1qZKpZ.js`)
For enterprise / managed accounts, `SessionRetentionEngine` runs **`10 minutes` after app launch** (`600,000 ms`) and **every `24 hours`** (`86,400,000 ms`), deleting local sessions when an admin sets any of:
- `chatSessionRetentionDays` (local Chat sessions)
- `coworkSessionRetentionDays` (Cowork VM tasks & storage)
- `codeSessionRetentionDays` (Desktop Code sessions; plus `codeSessionRetentionIncludeSshAndWsl` for local copies of SSH/WSL sessions)
- `artifactsRetentionDays` (`default: 30` on self-hosted servers)
- `sessionRetentionHold` (legal hold; fails closed—if unreadable or unsettled, `SessionRetentionEngine` deletes nothing)

### D. Manual Storage Cleanup UI (`30 / 60 / 90` Days)
In `Claude.app` **Settings -> Storage** (`[CoworkStorage]` / `[DeviceStorage]`), users (or an approved agent cleanup tool) can trigger one-shot cleanup for **`30`-, `60`-, or `90`-day** inactive sessions (excluding starred sessions and dirty/shared worktrees unless explicitly selected).

---

## 3. How to Prevent Your Traces From Being Deleted

### Step 1: Back Up `~/.claude/` *Before* Launching or Uninstalling Anything

Do **not** open `claude` to check your settings first—if a session stays open for 10 minutes before you edit `settings.json`, the 30-day reaper will fire and delete your older traces. Snapshot the trace directories first:

```sh
mkdir -p ~/backups/claude-traces-$(date +%Y-%m-%d)
cp -R ~/.claude/projects ~/.claude/plans ~/.claude/file-history ~/.claude/paste-cache \
  ~/backups/claude-traces-$(date +%Y-%m-%d)/ 2>/dev/null || true
```

*(On macOS, if you also use Claude Desktop / Cowork, back up `~/Library/Application Support/Claude/` as well.)*

### Option A (Recommended): Uninstall Claude Code & Claude Desktop While Keeping Your Trace Files

Because trace deletion only happens when `claude` or `Claude.app` runs its background timers, **removing both executables permanently stops all local pruning while leaving your `~/.claude/projects/**/*.jsonl` traces intact on disk**.

> **Important:** Uninstalling the CLI alone is **not** enough if you still run `Claude.app`, because `Claude.app` bundles its own embedded Claude Code runtime inside `app.asar` (and `~/Library/Application Support/Claude/claude-code/`) plus its own 14d/30d worktree reapers and org `SessionRetentionEngine`. Conversely, quitting `Claude.app` while leaving `claude` CLI installed is **worse** for Desktop sessions, because `[TranscriptLease]` stops renewing leases and the next 10-minute `claude` CLI session will reap them at 30 days!

```sh
# 1. Stop any running Claude Code or Claude Desktop processes
pkill -TERM -x claude 2>/dev/null || true
osascript -e 'tell application "Claude" to quit' 2>/dev/null || true

# 2. Remove standalone Claude Code native installer binaries (macOS / Linux)
rm -f ~/.local/bin/claude
rm -rf ~/.local/share/claude

# 3. Remove Homebrew / npm global installs if present
brew uninstall --cask claude-code 2>/dev/null || brew uninstall claude 2>/dev/null || true
npm uninstall -g @anthropic-ai/claude-code 2>/dev/null || true

# 4. (Optional) Remove Claude Desktop app bundle while keeping ~/.claude traces untouched
rm -rf "/Applications/Claude.app"
rm -rf "$HOME/Library/Application Support/Claude/claude-code"
```

**Do NOT `rm -rf ~/.claude`** during uninstall—your historical `.jsonl` conversations and subagent traces live under `~/.claude/projects/`.

### Option B: If You Must Keep `claude` Installed on a Machine

1. **Set `cleanupPeriodDays` to a multi-decade integer (never `0`!)** in `~/.claude/settings.json` *before* starting `claude`:
   ```json
   {
     "cleanupPeriodDays": 36500,
     "desktopSessionCleanupPeriodDays": 0
   }
   ```
   - `36500` (~100 years) satisfies `v2.1.352`'s `.int().positive()` (`>= 1`) validator and works safely on older `v2.1.x` builds too (whereas `0` wipes all transcripts on `<= v2.1.88` and fails schema validation on `v2.1.352`).
2. **Check for enterprise / MDM overrides** that silently trump `~/.claude/settings.json`:
   - macOS: `/Library/Application Support/ClaudeCode/managed-settings.json` and `/Library/Managed Preferences/` (`cleanupPeriodDays`, `chatSessionRetentionDays`, `coworkSessionRetentionDays`, `codeSessionRetentionDays`)
   - Linux: `/etc/claude-code/managed-settings.json`
   - Windows: `C:\Program Files\ClaudeCode\managed-settings.json` and Registry `HKLM\SOFTWARE\Policies\ClaudeCode`
   If your organization sets a managed retention period, local `settings.json` **cannot** override it—the only way to retain traces past that window is syncing `~/.claude/projects/` externally (e.g., `rsync` / `restic` / ZFS snapshots) before they reach the cutoff age.
3. **Sync `image-cache` and `.claude/worktrees` separately if needed:** Neither `~/.claude/image-cache/<sessionId>/` (wiped every housekeeping pass for non-current sessions) nor `Claude.app`'s `14d`/`30d` dirty/unleased worktrees honor `cleanupPeriodDays`.

---

## 4. Contrast: Psionic Code (`apps/psionic-code`)

Psionic Code (`~/.openagents/psionic-code/sessions/*.jsonl` and exported `ATIF-v2.0` trajectories) **never runs an automatic 30-day background deletion timer** on user session transcripts or subagent traces. Local transcripts remain on disk under your control unless you explicitly launch with `--no-session-persistence` or delete/prune them yourself.
