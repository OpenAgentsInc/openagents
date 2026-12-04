# 03 — Google Antigravity (`agy` `1.5.22`) & ACP Integration Deep Dive

Conductor `0.103.0` (released December 3, 2026) introduced first-class **Google Antigravity** support in both local workspaces (Google OAuth, ADC, or API key) and cloud workspaces (`GEMINI_API_KEY`). This chapter provides a complete source-level dissection of Conductor's `AcpAgentRunner` (`S9e`) and Antigravity adapter (`conductor-runtime.utf8.js:37746–42205`, `88350–89525`, `357899–357924`, `402833–402904`).

---

## 1. End-to-End Antigravity Architecture in Conductor

```mermaid
sequenceDiagram
    participant UI as Conductor Settings / Chat UI
    participant SC as SidecarV2 (AcpAgentRunner)
    participant Installer as Managed CLI Prefix (~/.conductor/.../1.5.22)
    participant Agy as antigravity acp --process-per-session
    participant Quota as antigravity usage --json

    UI->>Installer: Install Antigravity CLI (1.5.22-5241614164164608)
    Installer->>Installer: Unpack cli_mac_arm64.tar.gz -> binary "antigravity" + chmod -R a-w
    opt Local Google Sign-In
        UI->>Agy: SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0" antigravity acp --login
        Agy-->>UI: Google OAuth URL -> paste redirect/code -> exit 0
    end
    UI->>SC: runUserMessage(sessionId, model, acpConfig, collaborationMode)
    SC->>Agy: spawn("antigravity", ["acp", "--process-per-session"]) (AGY_CLI_DISABLE_AUTO_UPDATE=true)
    SC->>Agy: initialize(protocolVersion: 1, clientCapabilities: { fs, terminal, elicitation })
    Agy-->>SC: agentCapabilities (+ Conductor capabilityOverrides: { httpMcp: true })
    SC->>Agy: session/resume -> session/load -> session/new (cwd, additionalDirectories, http mcpServers)
    opt -32000 Auth Required & GEMINI_API_KEY set
        SC->>Agy: authenticate({ methodId: "gemini-api-key" })
        SC->>Agy: Retry session/open
    end
    Agy-->>SC: sessionId + modes + configOptions + _meta.antigravity.tier
    SC->>Agy: session/set_config_option(model, thought_level) + session/set_mode(mode)
    SC->>Agy: session/prompt(text + base64 images) [promptsInFlight++]
    Agy-->>SC: session/update (thoughts, text, tool_call, diff, plan, usage_update)
    Agy-->>SC: promptResult (stopReason) [promptsInFlight--]
    SC->>Quota: Refresh quota (5m TTL): antigravity usage --json (5h & weekly buckets)
    opt Soft Quota Exhaustion Notice Detected on end_turn
        SC->>SC: Hold queue + schedule auto-resume timer at resetsAt
    end
```

---

## 2. Managed Binary Distribution, Naming Quirk & Immutable Prefix

Conductor pins Antigravity CLI **`1.5.22`** (`buildTag: "1.5.22-5241614164164608"`) in `conductor-runtime.utf8.js:37746–37835`:

| Platform Target | Archive URL under `https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.22-5241614164164608/` |
| --- | --- |
| `darwin-arm64` | `cli_mac_arm64.tar.gz` |
| `darwin-x64` | `cli_mac_amd64.tar.gz` |
| `linux-x64` | `cli_linux_amd64.tar.gz` |
| `linux-arm64` | `cli_linux_arm64.tar.gz` |

### Critical Discovery 1: `executableName: "antigravity"` vs `userPathExecutableName: "agy"`
Inside Google's release tarballs (`cli_mac_arm64.tar.gz`), the extracted Go binary is named **`antigravity`**, **not** `agy`! Only Google's shell installer script creates the `agy` alias on a user's `$PATH`. Conductor explicitly distinguishes:
- **Managed install binary:** `<managedVersionDir>/antigravity` (`executableName: "antigravity"`)
- **System `$PATH` fallback:** `antigravity_executable_path` setting or `agy` on login-shell `$PATH` (`userPathExecutableName: "agy"`)

### Critical Discovery 2: Triple Self-Update Lock (`chmod -R a-w`)
Because `agy` includes an aggressive internal background auto-updater, Conductor enforces three overlapping locks (`lines 40565, 40740, 40929–40940`):
1. Injects `AGY_CLI_DISABLE_AUTO_UPDATE: "true"` into every `antigravity` subprocess environment.
2. Marks the entire managed version directory **read-only (`chmod -R a-w "$PREFIX"`)** immediately after extraction (temporarily restoring `chmod -R u+w` only before replacing or deleting a directory).
3. Runs `<binary> --version` and verifies exact version equality (`"1.5.22"`) before trusting an existing managed directory; if the version drifted, it wipes and unpacks cleanly.

---

## 3. Authentication Modes, Ambient Key Stripping & Lazy `-32000` Handshake

Conductor supports three authentication paths (`resolveAuthMethod`, `lines 37855–37885`, `40560–40573`):

1. **Google Account OAuth (`authMethod: "google"`, local default):**
   - Settings UI spawns `exec-zsh -c 'exec "$@"' antigravity-sign-in <binary> acp --login` with `SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0"` so `agy` prints the `https://accounts.google.com/...` URL instead of calling `open(1)` directly.
   - **Ambient Key Stripping (`Jyt`):** When `antigravity_provider !== "custom"` and no org-managed cloud key is active, Conductor **explicitly unsets `GEMINI_API_KEY`** (`unsetEnvKeys: ["GEMINI_API_KEY"]`) so a developer's shell `.zshrc` `GEMINI_API_KEY` never hijacks their Google AI Pro/Ultra subscription session or hides subscription models (like Claude Sonnet/Opus 5.5 on Antigravity).
2. **Application Default Credentials (`authMethod: "adc"`):**
   - Activated when `AGY_ADC_AUTH` is truthy (`1` / `true`) for GCP Vertex AI / Enterprise environments.
3. **Gemini API Key (`authMethod: "api-key"`, local custom provider & Cloud Workspaces):**
   - **Lazy `-32000` Handshake (`openSession`, `lines 41618–41645`):** Rather than mutating `~/.gemini/antigravity-cli/settings.json` on disk, Conductor attempts `session/resume` -> `session/load` -> `session/new` first. **Only** if `agy acp` rejects with JSON-RPC error `-32000` (`Authentication required`) and `automaticAuthMethod({ env })` returns `"gemini-api-key"`, Conductor calls:
     ```json
     { "method": "authenticate", "params": { "methodId": "gemini-api-key" } }
     ```
     and immediately retries opening the session.

---

## 4. Sanctioned Subscription Quota Probing (`agy usage --json`) & Soft-Stop Auto-Resume

### 4.1 Zero-Ban-Risk Quota Polling (`lines 40574–40669`, `88874–88888`)
Instead of scraping `~/.gemini` OAuth tokens to hit `cloudcode-pa.googleapis.com` (which triggers Google account bans), Conductor invokes Antigravity's official CLI subcommand **`<binary> usage --json`** (`30s` timeout, cached for **5 minutes** `$ec = 300_000 ms`, enabled strictly when `authMethod === "google"`):

- **Expected JSON Schema (`agy usage --json`):**
  ```json
  {
    "status": "SUCCESS",
    "command": {
      "name": "usage",
      "data": {
        "groups": [
          {
            "name": "gemini",
            "buckets": [
              {
                "name": "5h",
                "window": "5h",
                "remaining_fraction": 0.72,
                "reset_time": "2026-12-04T02:00:00Z",
                "disabled": false
              },
              {
                "name": "weekly",
                "window": "weekly",
                "remaining_fraction": 0.89,
                "reset_time": "2026-12-09T00:00:00Z",
                "disabled": false
              }
            ]
          }
        ]
      }
    }
  }
  ```
- **Model-Family Bucket Matching:** Conductor matches `groups[].name` (`"gemini"` vs `"claude"`) to the active session model prefix, converts `1 - remaining_fraction` into `usedPercent` (`0..100`), maps `"5h"` -> `windowDurationMins: 300` and `"weekly"` -> `windowDurationMins: 10080`, and parses `reset_time` into `resetsAtSeconds`.
- **Plan Tier Badge Validation (`Mza`, `lines 40580–40595`):** Extracts `_meta.antigravity.tier` (`{ id, name, upgradeUri }`) from ACP session responses, accepting `upgradeUri` **only** if its parsed URL uses `https:` on `*.google.com` or `*.google`.

### 4.2 Soft Quota-Exhaustion Detection on `end_turn` & Auto-Resume (`lines 40714–40738`, `357899–357924`)
A subtle `agy acp` quirk is that when a user hits a per-model or 5-hour quota wall, `agy` **does not fail the JSON-RPC request**—it emits a single-line warning message and resolves `session/prompt` with `stopReason: "end_turn"`!

Conductor's `usageLimits.findStop` (`Sun`) inspects every assistant text block `<= 2048` chars (single line) against two regexes:
```js
const QUOTA_HEAD_RE = /^\u26A0\uFE0F? (?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/u;
const QUOTA_RESET_RE = /\b(?:resets|retry) in\s+((?:\d+\s*[dhms]\s*)+)/i;
```
When matched:
1. `AcpAgentRunner` converts the turn result into a structured `usageLimitStop` (`subtype: "error_during_execution"`, `error: "rate_limit"`) with computed `resetsAt`.
2. Conductor pauses the session's pending message queue (`holdsQueueForUsageLimit = true`) instead of burning queued follow-up prompts against an exhausted model.
3. If `auto_resume_after_usage_limit` is enabled, Conductor schedules a timer for `resetsAt` and automatically dispatches:
   > `"Continue from where you left off. Your previous turn stopped because the usage limit was reached; it has reset."`

---

## 5. Eight Protocol & Transcript Adaptations in `AcpAgentRunner`

1. **`capabilityOverrides: { httpMcp: true }` (`lines 41020, 41304, 88493–88506`):**
   `agy acp`'s `initialize` response omits `agentCapabilities.mcpCapabilities.http: true`, even though `agy acp --process-per-session` connects to HTTP MCP servers passed in `session/{new,load,resume}`. Without this override, `AcpAgentRunner` drops both Conductor's built-in HTTP MCP host (`mcp__conductor__*`) and user HTTP MCP servers!
2. **Byte-Level Non-JSON Stdout Filter & Unknown-`sessionUpdate` Guard (`lines 41234–41360`):**
   Before feeding `agy`'s stdout into the JSON-RPC parser, Conductor strips any line not starting with `{` (logging it as diagnostic noise) and ignores unrecognized `session/update` discriminators before Zod validation—ensuring Google's 1.4-day release cadence never crashes Conductor's parser when new update types ship.
3. **Tool Output & Tool Name Normalization (`lines 40985–41020`, `88546–88873`):**
   - Strips `agy`'s verbose execution headers from tool results:
     - `/^Created At: [^\n]*\nCompleted At: [^\n]*\n/`
     - `/^Command exited with code 0\.\n\nCommand output:\n/`
   - Strips `"run mcp_conductor_"` from tool titles (`conductorToolTitlePrefix`) so `agy` calls to Conductor's MCP server render with native tool cards.
   - Maps `invoke_subagent` -> `"Task"` and rewrites PascalCase input keys (`{ Prompt: "prompt", Role: "description", TypeName: "subagent_type" }` via `hec` at line `88872`).
4. **Multi-Prompt `promptsInFlight` Steer Counter (`lines 41593–41603`, `89402–89414`):**
   `steersWithPrompt: true` sends mid-turn user steering messages as concurrent `session/prompt` RPCs on the active `acpSessionId`. The low-level session wrapper increments `promptsInFlight` on each `session/prompt` and only emits `turn_ended` when the **last** in-flight prompt resolves, summing `usage.totalTokens` across all steered legs.
5. **Post-Turn Background Wakeups (`continuesAfterTurn: true`, `lines 88950–88963`, `89334–89375`):**
   When `agy` spawns background commands or subagents whose `tool_call` emitted `tool_use` without a final result before `end_turn`, `toolCallOwners` surfaces them in the UI as active background shell tasks (`I3n`). When `agy` later emits out-of-turn chunks (`Yec`), `startAgentTurn` synthesizes an agent-initiated turn and settles it automatically via `trackAgentTurnQuiet` (`Wec` quiet timer after final `usage` update).
6. **Dual Interactive Question Synthesis (`elicitation/create` + `session/request_permission`):**
   Converts both standard ACP `elicitation/create` JSON-Schema forms **and** permission requests that present `>= 2` allow options with `0` reject options into Conductor's interactive `AskUserQuestion` card (`showQuestion` / `answerQuestion`), formatting user selections as numbered bullet lists (`gue`, lines `88761–88776`).
7. **Client `fs/*` Snapshot Caching for Synthetic Diffs (`lines 41420–41520`):**
   Implements `fs/read_text_file` (capped at `256 KiB`, path-checked against `workspaceDir` + `additionalDirectories`) and `fs/write_text_file`, caching prior file contents in `clientReadTextResults` so `Edit`/`Write` tool cards still display exact `oldText -> newText` diffs even if an ACP agent writes via client FS without attaching a `type: "diff"` content block.
8. **60-Second Per-Model `configOptions` Discovery Cache (`CHo`, `lines 402833–402904`) & Launch Fingerprinting (`b3n`, `lines 88897, 89052–89060`):**
   Caches per-model effort/mode `configOptions` for `60s` so model picker transitions feel instantaneous, and computes a deterministic `launchFingerprint` over `[env, unsetEnvKeys, command, args]` to transparently close and `session/resume` idle ACP sessions whenever credentials or MCP settings change.
