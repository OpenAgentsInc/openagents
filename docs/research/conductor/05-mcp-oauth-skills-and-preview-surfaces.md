# 05 — Centralized MCP, Built-In Control Tools, Artifacts & Preview Browser

Conductor `0.103.0` shipped centralized local MCP management with OAuth sign-in and per-repository toggles, alongside an expansive built-in `conductor` MCP control plane, out-of-process `artifact://` iframes, and a CDP-backed guest `<webview>` browser agent.

---

## 1. Centralized Local MCP Management & OAuth (`0.103.0`)

In `0.103.0`, users add MCP servers once under **Settings → MCP** (either custom `stdio`/`http`/`sse` endpoints or one-click entries from Conductor's recommended catalog) and share them across **every** harness (`claude`, `codex`, `cursor`, `muse`, `opencode`, `antigravity`).

```mermaid
flowchart LR
    DB[("SQLite\nmcp_servers +\nmcp_server_repository_exclusions")]
    MGR["ManagedMcpServers (Tcr)\nOAuth Token Refresh + Bundle Revision"]
    HOST["SessionMcpHost (LL)\nLoopback HTTP MCP Proxy"]
    DEDUP["Collision Filter (m9e)\nSkips names already in harness config"]
    AGENTS["Claude (--mcp-config)\nCodex / Cursor / Muse\nOpenCode & Antigravity (ACP httpMcp)"]

    DB --> MGR
    MGR --> HOST
    HOST --> DEDUP
    DEDUP --> AGENTS
```

### Key Architectural Details
1. **Per-Repository Opt-Out Table (`mcp_server_repository_exclusions`):**
   MCP servers added in *Settings → MCP* default to enabled across local repositories, with per-repo off switches stored as exclusion rows `(mcp_server_id, repository_id)`. Each workspace bundle carries a monotonic `workspaceSettingsRevision` (`line 363748`) so running sessions detect config changes cleanly.
2. **Loopback HTTP MCP Multiplexing (`SessionMcpHost`):**
   `SidecarV2.startSessionMcpHost()` (`lines 363726–363735`) runs a local HTTP MCP gateway that fronts both Conductor's own control tools and proxied/OAuth-authenticated MCP servers (`kill_switch_mcp_proxy_enabled`). For ACP harnesses (`opencode` and `antigravity` with `httpMcp: true`), `DAt` (`lines 88497–88507`) forwards each enabled server as `{ type: "http", name, url, headers }`.
3. **OAuth Sign-In & Cloud Account-Mismatch Fix (`0.103.0`):**
   Conductor manages OAuth 2.0 + PKCE token acquisition and refresh (`setManagedMcpCredentials` / `requestCredentials`). In `0.103.0`, cloud-org MCP OAuth callbacks bind the initiating `organizationId` and `userId` (`ScopedToken` in `conductor-native-server`) rather than relying on whichever Conductor web account happens to be active in the system browser—fixing *"connecting an MCP server in a cloud organization failing when your browser was signed in to a different Conductor account"*.
4. **Harness-Native Duplicate Guard (`m9e`, `lines 88536–88542`):**
   Before injecting managed MCP servers into a session, `managedServersForSession` calls `adapter.listMcpServers(context)` (for example, reading `agy`'s or `claude`'s user-configured MCP list) and drops any managed server whose name collides with one already configured natively in the harness:
   > `Skipping managed MCP server "<name>" for session <id>: <harness>'s own config defines a server with this name`

---

## 2. Complete Catalog of Conductor's Built-In `conductor` MCP Tools (`QIe`)

Every agent session receives Conductor's first-party `conductor` MCP server (`mcp__conductor__<ToolName>`, `lines 86386–86743`), giving any coding agent programmatic control over workspaces, cross-harness sessions, PRs, diffs, terminals, and HTML artifacts:

| Category | Tool Names (`mcp__conductor__*`) | Behavior & Guardrails |
| --- | --- | --- |
| **Identity & Discovery** | `WhoAmI`, `ListModels`, `ListRepositories`, `AddRepository`, `CloneRepository`, `CreateProject`, `AddRepositoriesToProject` | Returns session/workspace/repo `appUrl` deep links; `ListModels` lazily queries ACP models (`opencode`, `antigravity`) only when `filter.agents` includes `"acp"`. Repo/project creation prompts user confirmation first. |
| **Workspace Orchestration** | `ListWorkspaces`, `GetWorkspaces`, `CreateWorkspace`, `ArchiveWorkspaces`, `RenameWorkspaces`, `SetWorkspaceStatus`, `MoveWorkspacesToSection`, `ListSections`, `GetSections`, `CreateSection`, `RenameSections`, `DeleteSections` | `CreateWorkspace` provisions a fresh git worktree + branch, runs the repo setup script, and seeds `firstSession.message`. `Pinned` section is user-owned (`forbidden` for agent mutation); `ArchiveWorkspaces` refuses `conflict` if a user-started chat is running. |
| **Cross-Harness Session Control** | `ListSessions`, `GetSessions`, `WaitForSessions`, `ListSessionMessages`, `CreateSession`, `SendSessionMessage`, `CancelSessions`, `ArchiveSessions`, `RenameSessions` | Allows e.g. a Claude session to spawn a Codex or Cursor review session (`CreateSession`), steer or queue a message (`SendSessionMessage` `mode: "steer" \| "queue"`), wait up to `50s` (`WaitForSessions` `until: "anySettled"`), and read incremental replies (`afterIndex`). |
| **Diffs, Code Review & PRs** | `GetWorkspaceDiff`, `GetDiffComments`, `DiffComment`, `SetTargetBranch`, `LinkPullRequest`, `UnlinkPullRequests`, `ListWorkspacePullRequests` | `GetDiffComments` merges `user-local`, `agent-local`, and `remote` (GitHub) inline comments; `DiffComment` posts file+line review annotations directly into Conductor's Checks/Changes UI before a PR even exists. |
| **Terminal & Attention** | `GetTerminalOutput`, `NotifyUser`, `GetRepositorySettings`, `UpdateRepositorySettings` | Reads live/stopped output from `terminal`, `run_script` (Actions), or `spotlight`; `NotifyUser` triggers a desktop/mobile notification only when user action is required. |
| **Artifacts & Templates** | `ListWorkspaceArtifacts`, `CopyArtifacts`, `ListArtifactTemplates`, `GetArtifactTemplates`, `CreateArtifactTemplate`, `UpdateArtifactTemplates`, `DeleteArtifactTemplates`, `PublishArtifact` | Publishes `.context/artifacts/<dir>/index.html` (`<= 8 MB`) + `data.json` + `theme.css`/`tokens.css` (`<= 256 KB`) as versioned interactive chat artifacts. |
| **Cloud Admin & Mac Bridge** | `RunLocalCommand`, `ListComputers`, `GetComputerConfiguration`, `CreateComputerConfiguration`, `GetComputerBuildStatus`, `UpdateRepositorySetupScript` | `RunLocalCommand` routes one-shot commands from a Cloud Workspace to the user's paired Mac (with approval), spilling outputs `> 32,000` chars (`g6n`) to `.context/conductor/run-local-command-output-<id>.txt` after `lstat` symlink-escape verification (`y6n`). |

---

## 3. Skills Discovery & Bundled `conductor-skill`

- **Multi-Directory Skill Search (`lines 41082–41099`):** Conductor scans both repository-relative and home-directory (`~`) skill roots across **`.agents/skills`**, **`.claude/skills`**, and **`.opencode/skills`** so skills authored once work across Claude, Codex, OpenCode, and Antigravity.
- **Bundled `Resources/conductor-skill/`:** Injects workspace environment conventions into agents, including deterministic 10-port workspace allocation (`$CONDUCTOR_PORT` through `$CONDUCTOR_PORT + 9`), `$CONDUCTOR_ROOT_PATH`, `$CONDUCTOR_WORKSPACE_NAME`, and `$CONDUCTOR_IS_LOCAL`.

---

## 4. Two-Step Out-of-Process `artifact://` Sandboxing (`artifactFrames.ts`)

Chromium assigns a subframe's OS renderer process only **after** a navigation commits. To guarantee untrusted agent-generated HTML/JS inside `PublishArtifact` can **never** share an OS process with Conductor's main React UI, `src/main/artifacts/artifactFrames.ts` implements a clever two-step commit gate:

1. The host iframe navigates to `artifact://<id>/<version>`, which returns an empty zero-privilege stub document.
2. Once committed into its own isolated opaque-origin renderer process, the stub navigates itself to `artifact://<id>/<version>/page`.
3. `isArtifactRequestAllowed` (`lines 55–81`) serves the artifact HTML **only** if `resourceType === "subFrame"`, `frame.parent.origin === appOrigin`, and **`frame.processId !== appPage(frame).processId`**.
4. `guardArtifactFrames` (`lines 83–98`) blocks every subsequent `will-frame-navigate` initiated by or inside an artifact frame.

---

## 5. Preview `<webview>` Pool, CDP `browserAgent` & React Source Inspector

`src/main/preview/` (`19` TypeScript files) embeds a live local web-app preview surface (`PreviewWebviewPool` with LRU eviction in `previewPoolPolicy.ts` and navigation guards in `webviewGuard.ts`) equipped with two agent-facing capabilities:

1. **CDP Accessibility-Tree Browser Agent (`preview/agent/browserAgent.ts` & `axOutline.ts`):**
   - Attaches `webContents.debugger` (`guestDebugger.ts`) to run `Accessibility.getFullAXTree`, compacting nodes into a `<= 20 KB` semantic outline with stable `ref_1..ref_N` handles mapped to `backendNodeId` (automatically cleared on `did-navigate`).
   - Supports `snapshotPage` (AX outline + `8,000`-char visible text + optional viewport or `<= 8,000px` full-page PNG screenshot), click/type/keyPress (`keyPress.ts`), `<select>`/contenteditable manipulation, JS `Runtime.evaluate`, console/network activity drain (`guestActivity.ts`), and polling `waitFor`.
2. **Visual Element Annotation -> Exact React Source File (`preview/annotation/reactSourceLocation.ts` & `copyWithStyles.ts`):**
   - Users can click any rendered DOM element in the Preview pane to annotate it for an agent: Conductor walks React Fiber `_debugSource` / `_debugOwner` frames (`pageReactContext.ts`) and resolves bundled positions through source maps (`scriptSourceMaps.ts`) + computed CSS styles (`copyWithStyles.ts`), handing the agent the exact `.tsx` file, line number, component stack, and bounding-box screenshot.
