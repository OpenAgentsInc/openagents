# 06 — Cloud Workspaces, Roundhouse Sync & Paired iOS (`iPhone Duo`)

Conductor combines local macOS git worktrees with **Cloud Workspaces** (ephemeral Linux sandboxes) and **Roundhouse**, Meta/Conductor's real-time synchronization plane connecting Conductor Mac, Conductor Web (`app.conductor.build`), and the Conductor iOS app.

---

## 1. Cloud Workspaces (`sb-*.vercel.run` AL2023 Sandboxes)

Inspection of `conductor-runtime.utf8.js` and `Resources/conductor-skill/` reveals how Conductor executes agents in the cloud:

1. **Runtime Environment:**
   - Cloud workspaces run on **Amazon Linux 2023 (`AL2023`)** micro-VMs exposed via `sb-*.vercel.run` sandbox endpoints, managed through the `ComputerAdmin` API (`ListComputers`, `GetComputerConfiguration`, `CreateComputerConfiguration`, `GetComputerBuildStatus`, `UpdateRepositorySetupScript` at `lines 86659–86712`).
   - Inside a cloud sandbox, `conductor-runtime` runs with `harnessUserConfigIsDisposable: true` (`line 404756`), allowing direct materialization of harness config files without worrying about pre-existing user dotfiles.
2. **Cloud Credential Provisioning (Including Antigravity `0.103.0`):**
   - **Antigravity in Cloud Workspaces:** Because Google OAuth (`oauth-personal`) requires a local machine browser/token lifecycle and is scoped to local developer environments, Conductor's cloud workspaces authenticate `antigravity acp` via an organization- or user-supplied **`GEMINI_API_KEY`** (`authenticate({ methodId: "gemini-api-key" })`), layered alongside repo environment files (`environment_variable_files` / `auto_sync_files_in_new_cloud_workspaces`).
   - **Codex & Claude in Cloud Workspaces:** Codex uses `codexBaseUrl` + `codexChatGptProxyOrigin` (`new URL(roundhouseUrl).origin`) so ChatGPT Plus/Pro/Team tokens are proxied through Roundhouse; Claude uses org API keys, Bedrock, or Vertex credentials; GitHub CLI (`gh`) uses short-lived GitHub App installation tokens (`gh_cloud_auth_method`, `gh_cloud_token_app_client_id`, `envForContext("session:<id>")`).
3. **Reverse Cloud-to-Mac Bridge (`routedRunLocalCommand`, `lines 86624–86652`, `93138–93175`):**
   - When an agent in a Linux Cloud Workspace needs to run a macOS-only command (such as `xcodebuild`, simulator checks, or touching local hardware), calling `mcp__conductor__RunLocalCommand` emits a `routedRunLocalCommand` request pinned to `(sessionId, targetUserId, targetClientId)`.
   - Roundhouse routes the request to the user's online paired Mac, which prompts the user for approval (unless `always_allow_local_execution` is enabled), executes the command locally with a mandatory timeout (`extendedTimeoutReason` required for long runs), and streams `stdout`/`stderr`/exit code back into the cloud agent's `.context/conductor/` directory.

---

## 2. Roundhouse Synchronization Architecture

`conductor-native-server` and `sidecar-v2` maintain a persistent authenticated link to Roundhouse (`https://conductor-roundhouse.fly.dev` / `api.conductor.build`):

```mermaid
sequenceDiagram
    participant iOS as Conductor iOS (iPhone / iPhone Duo)
    participant RH as Roundhouse (conductor-roundhouse.fly.dev)
    participant NS as Mac conductor-native-server
    participant SC as Mac sidecar-v2 (RemoteControl)
    participant Agent as Local Agent (Claude / Codex / Antigravity)

    SC->>NS: Publish sessionLiveState + controlPlaneSessionEventOutbox
    NS->>RH: Multiplexed WebSocket / HTTP2 sync (chunked large payloads)
    RH-->>iOS: Live stream (messages, Plan card, AskUserQuestion, mode state)
    Note over iOS: User answers Plan / Question or toggles Plan Mode (0.103.0)
    iOS->>RH: Prompt response / updateSessionConfig(collaborationMode: "plan")
    RH->>NS:session_messages_inbox / remoteControl push
    NS->>SC: respondToSessionPrompt / updateSessionConfig
    SC->>Agent: ACP session/set_mode("plan") or elicitation/permission reply
```

### Key Reliability & Mobile Improvements in `0.103.0`

1. **Answering Plans, Answering Questions & Toggling Plan Mode from iOS:**
   - Prior to `0.103.0`, paired-Mac remote control (`remoteControl` in `SidecarV2`, `lines 363524–363536`, `363779–363782`) could send chat prompts and approve tool calls, but interactive `AskUserQuestion` cards, implementation plan approvals, and `collaborationMode` (`"plan"` vs `"default"`) switches required walking back to the Mac.
   - `0.103.0` wires `respondToSessionPrompt` (`Kkn`, `line 363603`) and `updateSessionConfig` (`Guo`, `line 363603` -> `AcpAgentRunner.reconcileSessionConfig` / Claude `setPermissionMode` / Codex mode) end-to-end through `remoteControl` and `session_messages_inbox`, enabling full plan/question/mode control from iOS across Claude, Codex, and Antigravity.
2. **Fast Paired-Mac Reconnect After Large Responses (`0.103.0` Fix):**
   - Fixed *"the iOS app taking several seconds to reconnect to a paired Mac after a large response"* by decoupling large transcript/asset synchronization (`session_assets_outbox` + indexed `afterIndex` pagination) from the lightweight control-plane heartbeat and avoiding head-of-line WebSocket blocking when an agent emits multi-megabyte tool outputs.
3. **`iPhone Duo` Dual-Pane Conductioneering (`0.103.0`):**
   - Adds foldable / dual-screen `iPhone Duo` layout support (`using_split_view` / dual-surface navigation state) so mobile users can keep workspace/PR triage or diff review open on one pane while steering live agent chats on the second pane.
4. **Sleep Prevention While Paired (`caffeinate_while_agents_running` & `remote_control_keep_awake`):**
   - `conductor-native-server` holds macOS IOKit power assertions automatically while local agents are executing turns **or** while `remote_control_keep_awake` is enabled so a paired iPhone can start and steer local Mac workspaces with the Mac display asleep.
