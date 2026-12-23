# Psionic Code Mobile — Direct/Blind-Tunnel Pairing & Optional Cloud Sync Specification

- **Status:** Recommended Architecture Specification (`2026-12-22`)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `a3f63aeae3`, `apps/psionic-code` `v0.6.0`, `apps/psionic-mobile` `v0.6.0`, `@openagentsinc/agent` (`PsionicApi` + `SessionHost` + `PsionicClient`), `vendor/coax` `v0.54.2` (`6cd98be39c`)
- **Reference Grounding:**
  - **OpenCode & OpenTunnel Study (`8786d578-090e-49d2-9b7c88e83fc2`):** Static source & wire-protocol audits of `anomalyco/opencode` (`v2.6.7`, `ef55acc9a`), `anomalyco/opentunnel` (`v0.7.0` / `dev` `2a550bf1`), and `anomalyco/opencode-mobile` (`34e14353b`).
  - **Historical & External Bridge Audit:** [computer-to-mobile-and-chat-sync-audit.md](computer-to-mobile-and-chat-sync-audit.md) (14 historical OpenAgents computer↔mobile bridges + 60+ external teardowns including `t3code`, `Happy`/`Happier`, `Pine`, `Conductor`, `Codex`, `Claude Code`, `Hydra`/`acpx`, `Orca`, and `Paseo`).
  - **Mobile App Substrate Spec:** [psionic-code-mobile-spec.md](psionic-code-mobile-spec.md) (`@openagentsinc/ui` in `WKWebView`/Android `WebView`, `PMU1` signed OTA, `#authority` Coax `libpsionic_mobile_core.{a,so}`).

---

## 1. Executive Verdict: One App, Pluggable `ConnectionSource`, Ship Zero-Server-Chat First

`Psionic Code Mobile` (`apps/psionic-mobile`) must connect to **one or more computers** (CLI/TUI daemons, `OpenAgents.app` Desktop, headless Linux workstations/Pylons) and display **both native Psionic Code sessions and external local coding harnesses** (`Claude Code`, `Codex`, `Cursor`, `Gemini CLI`, `Antigravity`, `OpenCode`)—without forcing users into a cloud account or routing private source code and chat transcripts through OpenAgents' databases. At the same time, users who *later* want a **"one login, everything synced across sleeping laptops + Cloud Sandboxes"** workflow should get it inside the **exact same mobile app** without switching apps or rewriting the UI.

We achieve both goals cleanly by modeling **connection & sync backends as composable `ConnectionSource` providers** behind a single Effect v4 `MobileWorkspacePort` service, shipped in two clean phases:

1. **Phase 1 (Ship First — Default, Zero Account, Zero Chats on OpenAgents Servers): `Mode 1 — Direct & Blind-Tunnel Paired Hosts` (`source.kind = "paired_host"`):**
   - Directly emulates and hardens **OpenCode V2 (`opencode serve --service` + `ServerLink` + `opentunnel` + `opencode-notify-relay`)** on top of our existing `@openagentsinc/agent` `PsionicApi`, `SessionHost`, and `PsionicClient` stack.
   - Each computer runs `PsionicDaemonServer` (`127.0.0.1:49375` POSIX / `127.0.0.1:28895` Windows, mandatory `0600` `service.json` auth) as the **single source of truth** for its own Psionic Code sessions *and* its indexed local multi-harness catalog (`~/.claude`, `~/.codex`, `~/.cursor`, `~/.gemini`, Antigravity, OpenCode).
   - You pair 1..N computers via QR or link (`psi pair` for LAN/Tailscale/BYO HTTPS, or `psi pair --remote` for a **Blind TLS SNI Tunnel** where the computer generates and retains its own `0600` private key locally and terminates TLS 1.3 in-process).
   - On every connect or Wi-Fi↔5G transition, the phone **races all candidate URLs concurrently** (`[LAN/mDNS, Tailscale, Blind TLS Tunnel, Custom HTTPS]`), speaks typed HTTP + sequenced SSE directly to the winning endpoint, and receives background wakes via a **stateless zero-DB, zero-KV, zero-log sealed-capability E2EE push Worker (`psionic-notify-relay`)**.
   - **Hard Privacy Guarantee:** In Mode 1, **zero** prompts, assistant messages, tool calls, file diffs, repo names, session titles, user accounts, or raw APNs/FCM tokens are ever stored on—or readable in plaintext by—OpenAgents' servers.
2. **Phase 2 (Additive Opt-In Later — One Login, Offline Cache & Cloud Sandboxes): `Mode 2 — OpenAgents Cloud Account Sync` (`source.kind = "cloud_account"`):**
   - Inside the *same* `Psionic Code Mobile` app, a user can optionally tap **`Log in`** (`WorkOS` / Passkey `PRF`).
   - Logging in registers a `CloudAccountSource` alongside any existing Mode-1 `paired_host` computers, unlocking:
     1. **Cloud Sandboxes (`oa-sandbox:trixie-coax`):** Launch full coding sessions from your phone when every computer is turned off, with 100% of Gemini/Inkling inference routed through `https://openagents.com/api/v1`.
     2. **Per-Computer Opt-In Cloud Mirror (`psi cloud sync enable`):** Selected computers mirror normalized `ATIF-v2.0` session summaries and turn events to OpenAgents Cloud (`Confect`, optionally wrapped in Passkey-PRF / `OA3E v3` `ciphertextEnvelope` E2EE) so threads remain readable when a laptop closes its lid and can be 1-tap forked into a Cloud Sandbox (`Continue in Cloud` via `workspace-handoff-v1`).
   - **Coexistence Rule:** Mode 1 and Mode 2 coexist per-host in the same inbox. A user can keep a sensitive work MacBook strictly in **Mode 1 (`Local / Blind Tunnel Only`)** while syncing a personal desktop and Cloud Sandboxes through **Mode 2 (`Cloud Synced`)**—and if a computer has *both* enabled, live peer-to-peer `ServerLink` automatically takes precedence whenever the computer is awake, deduplicated by `(hostId, sessionId)`.

### Mode Comparison at a Glance

| Property | **Mode 1A: Direct LAN / Tailscale / BYO URL** (`psi pair`) | **Mode 1B: Direct + Blind TLS SNI Tunnel** (`psi pair --remote`) | **Mode 2A: Cloud E2EE Mirror** *(Phase 2 Opt-In)* | **Mode 2B: Cloud Sandboxes & Native Cloud** *(Phase 2 Opt-In)* |
| :--- | :--- | :--- | :--- | :--- |
| **OpenAgents Account Required?** | **No** (`0` login) | **No** (or anonymous/device lease) | **Yes** (`Log in` once) | **Yes** (`Log in` once) |
| **Plaintext Chats on OpenAgents Servers?** | **Never (`0` packets hit OA)** | **Never** (blind TLS SNI passthrough; TLS terminates on your computer) | **Never** (`OA3E v3` / Passkey-PRF `ciphertextEnvelope` at rest) | Server-executed sandbox (`ATIF-v2.0` + `/api/v1`) |
| **Works Over Cellular Away From Home?** | Yes (with Tailscale / WireGuard / Cloudflare / ngrok URL) | **Yes, zero-config** (auto-races LAN → Tailscale → Blind Tunnel) | **Yes** | **Yes** |
| **Works When Paired Laptop Is Asleep?** | Shows `Offline` (`8s` switch guard) | Shows `Offline` (`8s` switch guard) | **Yes — Read cached history + 1-tap `Continue in Cloud`** | **Yes — Runs 24/7 in Cloud Sandbox** |
| **Syncs Local Multi-Harness Chats?** (`Claude`, `Codex`, `Cursor`, `Gemini`, `AGY`, `OpenCode`) | **Yes** (indexed & tailed directly by local `SessionHost`) | **Yes** (indexed & tailed directly by local `SessionHost`) | **Yes** (selected workspaces mirrored outbound) | Hydrated via `workspace-handoff-v1` |
| **Push Notifications (`Needs input` / `Ready`)?** | Yes via zero-DB `psionic-notify-relay` (`OA3E` E2EE) | Yes via zero-DB `psionic-notify-relay` (`OA3E` E2EE) | Yes (`OA3E` E2EE push) | Yes (`/api/v1` push) |
| **Ship Target** | **Phase 1 (`Wave D1–D2`)** | **Phase 1 (`Wave D3–D4`)** | **Phase 2 (`Wave D5`)** | **Phase 2 (`Wave D5`)** |

---

## 2. Unified Multi-Mode Topology & Effect v4 Client Abstraction

### 2.1 End-to-End Architecture Diagram

```mermaid
flowchart TB
  subgraph Mobile["Psionic Code Mobile (apps/psionic-mobile)"]
    UI["Darklit v2 UI (@openagentsinc/ui: Triage Inbox, Transcript, Diffs, Approvals, Voice)"]
    REG["MobileWorkspaceRegistry + UnifiedSessionPort (Effect v4 ServiceMap, Dedupe by hostId + sessionId)"]
    LINK["ServerLink Pool (3.5s Parallel URL Racer, Outbox Queue, EventBatcher, ConnectionDoctor)"]
    CLOUD_CLI["CloudSyncClient (Phase 2 Opt-In: Confect Live Query + /api/v1 Sandbox Client)"]
    COAX_M["libpsionic_mobile_core.{a,so} (#authority Coax C11: OA3E v3, Push Open, Ticket/Bidi Guards)"]
    NSE["iOS NotificationExtension / Android MessagingService (Under 4 MB RAM E2EE Push Decrypt)"]

    UI --> REG
    REG --> LINK
    REG --> CLOUD_CLI
    LINK --> COAX_M
    NSE --> COAX_M
  end

  subgraph Edge["Zero-Chat-Storage Edge Services (Phase 1)"]
    TUN_EDGE["PsionicTunnel Blind TLS SNI Relay (Peeks ClientHello SNI Only, 0 Private Keys, 0 Plaintext)"]
    PUSH_EDGE["psionic-notify-relay Worker (0 DB, 0 KV, 0 Logs, AES-256-GCM Sealed APNs/FCM Capability URL)"]
  end

  subgraph HostA["Paired Computer 1..N (psi service / OpenAgents.app Desktop)"]
    TLS_TERM["Local Tunnel Client (0600 ECDSA P-256 Key + In-Process node:tls TLSSocket -> 127.0.0.1:49375)"]
    DAEMON["PsionicDaemonServer + SessionHost (Mandatory 0600 Auth + 400d Stateless HMAC Tokens)"]
    ENG["Native PsionicEngine Sessions (Sequenced after=seq SSE + SingleWinnerApprovalBroker)"]
    EXT["ExternalHarnessCatalog (Claude Code, Codex, Cursor, Gemini CLI, Antigravity, OpenCode)"]

    TLS_TERM --> DAEMON
    DAEMON --> ENG
    DAEMON --> EXT
  end

  subgraph CloudP2["OpenAgents Cloud (Phase 2 Opt-In: One Login)"]
    OA_API["https://openagents.com/api/v1 + Confect Sync (Optional OA3E Ciphertext Mirror)"]
    SANDBOX["Cloud Sandboxes (oa-sandbox:trixie-coax + workspace-handoff-v1)"]
    OA_API --> SANDBOX
  end

  LINK -->|"1. Direct LAN mDNS or Tailscale HTTPS (3ms Home Fast-Path)"| DAEMON
  LINK -->|"2. End-to-End TLS 1.3 ({16-hex}.{id}.tunnel)"| TUN_EDGE
  TUN_EDGE -->|"Raw TLS Records Over WSS [u32 connId][up to 32KiB]"| TLS_TERM
  DAEMON -->|"OA3E E2EE Ciphertext POST /v2/notify/{sealed}"| PUSH_EDGE
  PUSH_EDGE -->|"APNs mutable-content / FCM High-Priority Data"| NSE
  CLOUD_CLI -.->|"Phase 2 Opt-In HTTPS / WSS"| OA_API
  DAEMON -.->|"Phase 2 Opt-In Outbound E2EE Mirror"| OA_API
```

### 2.2 Why One UI Works Across All Modes (`MobileWorkspacePort`)

Every screen in `apps/psionic-mobile/src/` consumes a single Effect v4 `Context.Service` (`MobileWorkspacePort`) backed by `SubscriptionRef` projections. Neither `TriageInbox`, `SessionTranscript`, `DiffView`, `ApprovalDrawer`, nor `Composer` branches on whether a session lives on a LAN Mac Mini, a blind-tunneled Linux workstation over 5G, or a Phase-2 Cloud Sandbox:

```ts
// packages/shared/src/mobile-sync.ts (wire-registered in protocols/proto/mobile/)
export type HarnessKind =
  | "psionic-code"
  | "openagents-desktop"
  | "claude-code"
  | "codex"
  | "cursor"
  | "gemini-cli"
  | "antigravity"
  | "opencode"

export type SessionControlMode =
  | "native_live"      // Full read/write/approve/abort/diff on PsionicEngine or Cloud Sandbox
  | "observed_active"  // External TTY holds lock; live read-only tail + "Take over / Fork" CTA
  | "resumable_acp"    // External harness idle; mobile prompt resumes via ACP / app-server / --resume
  | "cached_offline"   // Phase 2 only: host asleep; history readable from Cloud + "Continue in Cloud" CTA

export type ConnectionSource =
  | {
      readonly kind: "paired_host"            // Phase 1: Zero chats through OpenAgents servers
      readonly hostId: string                 // Stable srv_<id> from PsionicDaemonServer
      readonly displayName: string            // Bidi-sanitized computer label ("Chris's MacBook Pro")
      readonly platform: "darwin" | "linux" | "win32"
      readonly candidateUrls: ReadonlyArray<{
        readonly kind: "lan" | "tailscale" | "blind_tunnel" | "custom"
        readonly url: string                  // Immutable configured order on disk
      }>
      readonly sessionTokenKeychainRef: string // Secure Enclave / StrongBox ref to 400d HMAC token
      readonly hostIdentityPubKeySpki?: string // Pinned X25519+ML-KEM-768 SPKI from pairing QR
      readonly activeUrl?: string              // Winning URL from last 3.5s ServerLink race (RAM only)
      readonly reachability: "connected" | "reconnecting" | "offline" | "auth_expired"
    }
  | {
      readonly kind: "cloud_account"          // Phase 2: Opt-in One-Login Cloud Sync & Sandboxes
      readonly accountId: string
      readonly email: string
      readonly apiBaseUrl: "https://openagents.com/api/v1"
      readonly e2eeVaultUnlocked: boolean
      readonly reachability: "connected" | "reconnecting" | "offline"
    }

export interface UnifiedSessionSummary {
  readonly compositeId: `${string}:${string}` // `${hostIdOrCloud}:${sessionId}`
  readonly sourceKind: "paired_host" | "cloud_mirror" | "cloud_sandbox"
  readonly hostId: string                     // e.g. "srv_8f3a2c..." or "cloud"
  readonly hostName: string                   // "Mac Studio" | "Cloud Sandbox"
  readonly harness: HarnessKind
  readonly controlMode: SessionControlMode
  readonly sessionId: string
  readonly title: string
  readonly cwd: string
  readonly gitBranch?: string
  readonly model: string
  readonly triageBucket: "needs_input" | "working" | "ready_for_review" | "idle"
  readonly updatedAt: string
  readonly latestSeq: number
  readonly diffStats?: { readonly additions: number; readonly deletions: number; readonly files: number }
  readonly pendingApprovals: ReadonlyArray<ApprovalRequestSnapshot>
}
```

**Multi-Host Aggregation Rules (`MobileWorkspaceRegistry`):**
- **Unified All-Computers Triage Inbox + 1-Tap Host Filter:** By default, `TriageInbox` merges `UnifiedSessionSummary` items across **all** paired Mode-1 computers (and Mode-2 Cloud if signed in), sorted within each triage bucket (`Needs input`, `Working`, `Ready for review`) by `updatedAt` descending, with a compact host/harness `InlinePair` (`Mac Studio · Psionic`, `Linux Box · Codex`). A top filter pill lets the user scope to `All hosts` or a specific paired computer.
- **8-Second Switch-Timeout Guard (`OPC-20`):** When a user explicitly filters to or opens a session on a sleeping Mode-1 computer, `ServerLink` races all `candidateUrls` with a visible `Connecting to <hostName>…` pill and an `8,000 ms` timeout; if unreachable, it surfaces a clean `Offline` state (with 2-stage `ConnectionDoctor` diagnostics) without stranding navigation or blocking healthy computers.

---

## 3. Phase 1 Host Architecture: Upgrading `PsionicDaemonServer` & `SessionHost`

OpenAgents already built the core OpenCode-inspired `PsionicApi` (`packages/agent/src/protocol/api.ts`), `SessionHost` (`packages/agent/src/server/sessionHost.ts`), `EventFeed` (`Queue.dropping(4096)`), `ServerProcess` (`0600` `service.json` under `EffectFlock`), and `PsionicClient` (`packages/agent/src/client/psionicClient.ts`) in `#14808` and `#14967`. Phase 1 extends that exact foundation with four surgical capabilities so **any computer** (`psi` CLI or `OpenAgents.app` Desktop) acts as an always-ready, zero-cloud mobile host.

### 3.1 Always-On Background Service & Non-Colliding OS Ports (`OPC-13`, `OPC-23`)

1. **Managed User Daemon (`psi service`):**
   - `psi service install` registers a user-level background daemon (`~/Library/LaunchAgents/com.openagents.psionic-code.plist` on macOS, `~/.config/systemd/user/psionic-code.service` on Linux, Startup/Task on Windows) running `psi --serve --service`.
   - Both the `psi` TUI and `OpenAgents.app` (`apps/desktop`, via `discoverUnifiedDaemon` in `packages/agent/src/server/unifiedDaemonDiscovery.ts`) attach to this single shared `SessionHost` rather than spawning isolated per-window islands—so every chat started in the terminal or Desktop is immediately visible to paired phones.
2. **Deterministic, Non-Colliding Default Service Ports:**
   - On POSIX (`darwin`, `linux`), `--service` binds `127.0.0.1:49375` (`0xC0DF`) by default—intentionally `+1` from OpenCode's `49374` (`0xC0DE`) so developers running both `opencode` and `psionic-code` side-by-side never suffer port collisions.
   - On Windows (`win32`), `--service` shifts via `0x7000 | (port & 0xfff)` to **`127.0.0.1:28895` (`0x70DF`)**, avoiding Hyper-V, WinNAT, and WSL mirrored-networking dynamic port reservations (`44620–65535`, `OPC-23`).
   - When LAN/Tailscale direct reachability is enabled (`psi pair`), the daemon additionally binds a TLS listener (or Tailscale `tailscale cert` / local device CA / authenticated `OA3E` HTTP wrapper) on interface addresses selected by the user, while keeping `service.json` strictly pointed at `http://127.0.0.1:49375`.

### 3.2 Mandatory Loopback Auth, Stateless 400-Day HMAC Tokens & `OT-20` Hardening

**Iron Security Invariant (`OPC-16` + `OT-20`):** Because a blind TLS tunnel client terminates TLS locally on the user's computer and forwards decrypted HTTP streams to `127.0.0.1:49375` with **attacker-controlled `Host` headers** and **zero `X-Forwarded-*` headers**, **`127.0.0.1` is NEVER treated as an unauthenticated trust boundary.**

1. **Two Distinct Credential Tiers Derived From One `0600` Secret (`0` Auth DB Tables):**
   - `~/.openagents/psionic-code/service.json` (`0600`) stores a 256-bit random `token` (master host secret).
   - **Tier A — Local Owner (`callerKind = "local_owner"`):** Local `psi` CLI and `apps/desktop` read `service.json` directly from disk and send `Authorization: Bearer <master-secret>`. Only `local_owner` callers may invoke `POST /api/pair`, `POST /api/shutdown`, or mutate daemon tunnel/revocation settings.
   - **Tier B — Paired Remote Device (`callerKind = "paired_remote"`):** Redeeming a pairing code issues a **stateless 400-day HMAC-SHA256 session token** (`OPC-18`):

     $$
     \mathrm{macKey} = \mathrm{HMAC\text{-}SHA256}(\mathrm{masterSecret},\ \text{"psionic-session-v1"})
     $$

     $$
     \mathrm{token} = \text{"pss1."} \mathbin{\Vert} \mathrm{expiresUnixSec} \mathbin{\Vert} \text{"."} \mathbin{\Vert} \mathrm{deviceId} \mathbin{\Vert} \text{"."} \mathbin{\Vert} \mathrm{base64url}\bigl(\mathrm{HMAC\text{-}SHA256}(\mathrm{macKey},\ \mathrm{expiresUnixSec} \mathbin{\Vert} \text{":"} \mathbin{\Vert} \mathrm{deviceId})\bigr)
     $$
     - **Zero-DB Instant Revocation:** Rotating `masterSecret` (`psi pair --revoke-all`) invalidates every paired mobile token and file ticket immediately; revoking one phone (`psi pair --revoke <deviceId>`) appends `deviceId` to `~/.openagents/psionic-code/revoked-devices.json` (`0600`).
     - **`pairedRequest` Policy Gate (`OPC-16`):** `ServerAuthMiddleware` (`packages/agent/src/server/fetch.ts`) attaches `RequestPrincipal { callerKind, deviceId }` to the Effect context so workspace/server policies (e.g. `server.pair = "deny"` or read-only guest mode) enforce cleanly even when the TCP peer is `127.0.0.1`.
   - **Tier C — 1-Hour Exact-Path Media Tickets (`"psionic-file-v1"`, `OPC-18`):** For inline screenshots, PDFs, and `<video>` `Range` streaming inside `WKWebView` / Android `WebView` (where `<img>` tags cannot attach `Authorization` headers), `GET /api/session/:id/file-ticket?path=...` issues a 1-hour HMAC ticket scoped strictly to `${expiresUnixSec}\n${sessionId}\n${canonicalRealPath}` so the 400-day bearer token never appears in query strings.
2. **`loopbackWebServe.ts` Blind-Tunnel Hardening (`OT-20`):**
   - Refuse `webServe.enabled = true` whenever `expectedToken` is empty.
   - Require the `Origin` header **unconditionally** on `POST /auth/session` (closing the non-browser `Host: localhost` + omitted-`Origin` bypass).
   - Auto-enable `; Secure` (and `__Host-psionic_loopback_session`) whenever the validated `Origin` starts with `https://` **or** `Host` matches a non-loopback `--allow-host` / `PsionicTunnel` hostname—never relying on `X-Forwarded-Proto: https` (which blind TLS tunnels do not inject).

### 3.3 Preview-Safe Pairing Links, Bidi Sanitization & Desktop Sleep Guards (`OPC-17`, `OPC-19`)

1. **Minting (`POST /api/pair`, `local_owner` only):**
   - Generates a **5-minute, single-use, 128-bit pairing code** (`code`, base64url) + human 6-char verification code, collecting all live host endpoints (`lanUrls`, `tailscaleUrls`, `blindTunnelUrl` when `--remote` is active, and any user `--url`).
   - Renders a terminal/Desktop QR encoding `openagents://pair?u=<url1>&u=<url2>&c=<code>&hk=<x25519MlKemSpki>&n=<sanitizedHostName>` **plus** a copyable HTTPS pairing URL (`https://<reachable-host>/auth/connect/<code>`) for pasting into iMessage, Slack, or mobile Safari.
2. **Link-Preview Bot Armor (`GET /auth/connect/:code`, `OPC-17`):**
   - Messaging apps (iMessage, Slack, WhatsApp, Discord, Telegram) aggressively fetch shared HTTPS URLs with `Accept: text/html,application/xhtml+xml,*/*` to build link previews. If `GET /auth/connect/:code` redeemed the single-use code on `GET`, preview bots would **burn every shared pairing link before the user tapped it**.
   - Instead:
     - Any `GET /auth/connect/:code` without `X-Psionic-Redeem: 1` (or with `Accept` preferring `text/html`) returns `302 Found` → `/#pair=:code` with `Cache-Control: no-store` **without consuming `:code`**. The landing HTML shows an **`Open in Psionic Code Mobile`** deep-link button (`openagents://pair?...`) alongside a browser fallback.
     - Native `Psionic Code Mobile` redeems strictly via `POST /api/pair/redeem` (`Accept: application/json`, `redirect: "manual"`, sending `{ code, deviceName, pushNotifyUrl?, pushPublicKey? }`), which atomically consumes `:code` once and returns `{ serverId, hostName, token, expiresAt, candidateUrls }`.
3. **Anti-Spoofing & Desktop Restart Guards (`OPC-17`, `OPC-19`):**
   - `pmc_sanitize_host_label` in `#authority` `psionic-mobile-core.coax` strips Unicode Bidi overrides (`U+202A..202E`, `U+2066..2069`) and control chars from `hostName`, while the mobile confirmation sheet **always headlines the verified network authority** (`Pair with 100.84.12.9:49375?`) above the user-supplied machine nickname.
   - In `OpenAgents.app` (`apps/desktop`) `Settings › Pairing`, code generation brackets `POST /api/pair` with `pidBefore === pidAfter && tunnelRouteBefore === tunnelRouteAfter` (auto-refreshing the QR if the background daemon or tunnel restarted mid-flight) and provides a **`Keep computer awake while paired`** toggle (`powerSaveBlocker.start("prevent-app-suspension")`).

### 3.4 Multi-Harness Computer Sync Without Any Cloud Server (`ExternalHarnessCatalog`)

Because `PsionicDaemonServer` runs directly on the paired computer, **Mode 1 syncs both Psionic Code and every third-party coding harness installed on that machine** with zero cloud involvement:

| Local Harness on Paired Computer | Local Storage Watched (`Read-Only` Indexing) | Read Sync on Mobile | Interactive Mobile Steering / Takeover (`Single-Execution-Owner`) |
| :--- | :--- | :--- | :--- |
| **`Psionic Code`** (`psi` TUI / daemon) & **`OpenAgents Desktop`** | Native `SessionHost` + `~/.openagents/psionic-code/sessions/` | **Live Tier-2 `after=<seq>` SSE** (`native_live`) | **Direct native:** prompt, abort, `/rewind`, model/effort switch, `SingleWinnerApprovalBroker` (`409` race-safe), inline git diff. |
| **`Claude Code`** | `~/.claude/projects/**/*.jsonl` | Incremental byte-offset JSONL tail → `ATIF-v2.0` turns | If external TTY active: `observed_active` (live read-only). When idle or `Take over`: spawns `claude --resume <id> --output-format stream-json --input-format stream-json` (or `@openagentsinc/effect-acp` adapter) inside `SessionHost`, **or** `Fork into Psionic Code` in same `cwd`. |
| **`Codex`** (CLI & Desktop) | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` + `~/.codex/state_5.sqlite` | Incremental JSONL/SQLite WAL tail → `ATIF-v2.0` turns | Resumes cleanly via `codex app-server` stdio JSON-RPC (`thread/resume` + `turn/start` + structured approval callbacks) managed by `SessionHost`, or forks into `PsionicEngine`. |
| **`OpenCode`** (`anomalyco/opencode`) | `~/.local/share/opencode/opencode.db` (SQLite WAL) or local `:49374` `service.json` | SQLite WAL read-only query or local loopback proxy | Proxies prompts/approvals to local `opencode` `service.json` if running, or imports transcript into `PsionicEngine`. |
| **`Antigravity`**, **`Cursor`**, **`Gemini CLI`** | `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`, `~/.cursor/chats/**`, `~/.gemini/tmp/**` | Incremental transcript normalization → `ATIF-v2.0` | Live read-only observation on mobile + **1-tap `Continue in Psionic Code`** (hydrates a fresh `PsionicEngine` session in the exact local `cwd` with a bounded `<conversation_handoff>` summary + recent verbatim turns). |

All external transcripts are indexed locally in `~/.openagents/psionic-code/harness-catalog.sqlite` (`0600`, SQLite WAL + FTS5) with `pmc_scrub_secrets` redaction applied before exposure over `/api/catalog/session*` and `EventFeed` (`catalog.session.updated`). **Zero bytes of these external harness transcripts ever leave the user's computer→phone tunnel in Mode 1.**

---

## 4. Phase 1 Connectivity: Blind TLS SNI Tunnel (`PsionicTunnel`) & `ServerLink` Racing

### 4.1 Blind TLS SNI Relay Mechanics (`psi pair --remote`, Emulating & Hardening `OpenTunnel`)

When a user does not have Tailscale installed on both devices (or wants instant QR pairing over 5G), `psi pair --remote` activates **`PsionicTunnel`**—an OpenTunnel-modeled **blind TLS passthrough relay** (`*.tunnel.openagents.com` or self-hosted `psionic-tunnel-server`) where the relay edge **never holds private keys and never sees HTTP plaintext**:

```mermaid
sequenceDiagram
  autonumber
  participant Host as Computer (PsionicDaemonServer)
  participant Edge as PsionicTunnel Edge (Blind SNI Relay)
  participant Phone as Psionic Code Mobile (ServerLink)

  Note over Host: Generates 0600 ECDSA P-256 private-key.pem locally (NEVER leaves disk)
  Host->>Edge: POST /api/tunnel (WebCrypto PKCS-10 CSR for {id} and *.{id}.tunnel.openagents.com)
  Edge-->>Host: ZeroSSL/ACME DNS-01 Signed Wildcard Cert Chain (CSR reused on 30d renewal)
  Note over Host: Mints 64-bit random 16-hex {route} (hidden from CT logs, rotated on disable)
  Host->>Edge: WSS /api/tunnel/{id}/connect (Claims {route}.{id}.tunnel.openagents.com)

  Note over Phone,Host: User scans QR (LAN + Tailscale + https://{route}.{id}.tunnel.openagents.com)
  par Concurrent 3.5s ServerLink Address Race
    Phone->>Host: GET https://{lan-or-tailnet}:49375/api/health (Wins in ~3ms at home)
  and Cellular / Remote Path
    Phone->>Edge: TLS 1.3 ClientHello (SNI = {route}.{id}.tunnel.openagents.com)
    Note over Edge: O(N) non-consuming peek of SNI ONLY, forwards raw encrypted TLS frames
    Edge->>Host: WSS Binary [u32_be connId][up to 32 KiB raw TLS ClientHello + records]
    Note over Host: Terminates TLS 1.3 in-process (node:tls TLSSocket) + verifies inner SNI == Open.sni
    Host->>Host: Forwards decrypted HTTP/SSE to 127.0.0.1:49375 (Bearer pss1.{exp}.{id}.{hmac})
    Host-->>Phone: End-to-End Encrypted 200 OK / Sequenced SSE Stream
  end
```

**Five Mandatory Engineering & Security Upgrades Over Upstream `opentunnel` (`OT-01`..`OT-20`):**
1. **CT-Private 64-Bit Subdomain Routes (`OPC-15`, `OT-02`):** While `<id>.tunnel.openagents.com` appears in public Certificate Transparency logs when ACME issues `*.<id>.tunnel.openagents.com`, the active 16-hex route label (`https://9f4b21c80e77a3d1.<id>.tunnel.openagents.com`) **never appears in CT logs**. Running `psi pair --disable-remote` wipes `route` so re-enabling always rotates the public URL.
2. **Post-Handshake Inner SNI Verification (`OT-14` Vulnerability Fix):** Upstream `@opentunnel/client` and `crates/opentunnel` select the local port from the relay's unauthenticated JSON `Open.sni` frame *before* the TLS handshake and never check `tlsSocket.servername` afterward. Our tunnel client **asserts case-insensitive `tlsSocket.servername === openFrame.sni === activeRouteHostname` immediately after `"secure"` and before dialing `127.0.0.1:49375`**, preventing a compromised relay from steering traffic across wildcard routes.
3. **Pinned Host Identity Key Inside Native Mobile (`Defense Against Coerced DNS-01 Re-Issuance`):** Because any ACME DNS-01 relay controls the DNS zone (and could theoretically request a *second* valid wildcard cert if compromised), `Psionic Code Mobile` records `hostIdentityPubKeySpki` (`X25519 + ML-KEM-768` from `apps/psionic-code/src/remote/pairing.ts`) during QR pairing and verifies a signed host attestation header (`X-Psionic-Host-Proof` over the TLS exporter / nonce) inside `libpsionic_mobile_core`—giving native mobile **post-quantum MITM immunity even against a compromised CA or DNS zone**, while still letting stock mobile Safari/Chrome connect over standard WebPKI HTTPS!
4. **Strict Profile Validation, Atomic `0600` Credential Writes & Biased Control Queue (`OT-15`, `OT-18` Fixes):** Enforce `^[a-z0-9][a-z0-9_-]{0,62}$` profile names, write `private-key.pem`/`certificate.pem`/`token` via `<file>.tmp.<pid>.<rand>` → `fchmod(0600)` → `fdatasync` → `rename` with `tunnel.json` strictly last, and prioritize WebSocket `pong`/`ping`/`reset` control frames ahead of `1 MiB` outbound data backpressure so large diff payloads never drop tunnel keepalives.
5. **100% `--local` CLI Bundle Purity (`verify-local-bundle.ts`) & BYO Tunnel Support:** Tunnel client code lives strictly behind `#capabilities/cloud` (loaded lazily only when the user passes `psi pair --remote`), keeping `0` external domain literals inside local-only `psionic-code` builds. Users who prefer self-hosted tunnels can run `psi pair --url https://my-box.tailnet.ts.net` (or Cloudflare Tunnel / ngrok / standalone `opentunnel`) with zero OpenAgents edge involvement.

### 4.2 Mobile `ServerLink` Multi-Address Racing & Cellular Resilience (`OPC-20` + `PsionicClient`)

`Psionic Code Mobile` combines OpenCode Mobile's battle-tested iOS/Android radio resilience (`OPC-20`) with `PsionicClient`'s monotonic `seq` delta replay (`packages/agent/src/client/psionicClient.ts`):

1. **"Race, Don't Rank" (`ServerLink.race`):**
   - Stored `candidateUrls` (`[LAN, Tailscale, Blind Tunnel, Custom]`) remain immutable on disk; the winning `activeUrl` lives strictly in RAM.
   - On app launch, foreground resume, `NWPathMonitor` / `ConnectivityManager` change, or transport failure, `ServerLink` fires concurrent `GET /api/health` (`3,500 ms` timeout, `redirect: "manual"`, `Authorization: Bearer <pss1-token>`) across **every** candidate URL at once.
   - **Café-Wi-Fi Anti-Spoofing:** A candidate only wins if it returns `200 OK` for an **authenticated** request matching the pinned `serverId` (and `X-Psionic-Host-Proof`), ensuring a random `192.168.1.42` host on hotel Wi-Fi can never hijack a paired computer. At home, LAN wins in `~3 ms`; walking out the door onto 5G seamlessly flips `activeUrl` to Tailscale or `PsionicTunnel` in `< 200 ms`.
2. **Hybrid State Sync ("REST Is Authoritative + Sequenced SSE Fast-Path"):**
   - OpenCode's `/api/event` has no `seq` cursor, forcing full REST transcript reloads on every elevator/subway blip (`OPC-20`). Psionic Code does strictly better by combining both tiers already built into `@openagentsinc/agent`:
     - **Tier 1 Host `EventFeed` (`GET /api/event`):** Encode-once JSON frames (`Queue.dropping(4096)`) drive global inbox invalidations, external harness catalog updates, and approval badges across all sessions on that computer.
     - **Tier 2 Sequenced Session Stream (`GET /api/session/:id/log?after=<seq>&follow=true`):** Active open chats use `PsionicClient.followSessionLog` (`afterSeq = highestSeenSeq`), catching up exact missed streaming tokens/tool calls from the host's `4,096`-entry ring buffer with **zero gaps and zero full-transcript re-downloads**, falling back to an authoritative REST `GET /api/session/:id` snapshot *only* on `SubscriberOverflowError` (`oldestBufferedSeq > highestSeenSeq + 1`).
3. **Socket Pool Rotation, Active-Only Outbox, `EventBatcher` & `ConnectionDoctor`:**
   - **VPN & Radio Pool Swap:** Native Swift (`NWPathMonitor` + `getifaddrs` `utun*` scan) and Kotlin (`NetworkCallback` + `TRANSPORT_VPN`) detect Wi-Fi↔cellular and Tailscale split-tunnel transitions and rotate native `URLSession` / `OkHttp` pools via `finishTasksAndInvalidate()` (never `invalidateAndCancel()`), killing zombie TCP flows immediately.
   - **Idempotent 5-Minute Active-Only Outbox:** Outbound prompts and approval settlements mint client-generated time-sortable IDs (`msg_<tsHex><rand>`, `apr:<sessionId>:<approvalId>`) and retry with Equal-Jitter (`500 ms` base, `8 s` cap) across a **5-minute active-time budget** (pausing elapsed failure accounting while iOS/Android suspends the process, and waking immediately when `ServerLink` observes `ServerContact`).
   - **Focus-Aware `EventBatcher`:** Coalesces SSE bursts on a `16 ms` frame budget and sheds intermediate off-screen `textDelta` / `reasoningDelta` / `toolInputDelta` events when a background session's buffer exceeds `50%` of capacity—cutting WebView DOM batch work by `54–68%` while preserving exact cumulative text and tool settlements.
   - **Watchdog & Two-Stage `ConnectionDoctor`:** Enforces `4.5 s` first-byte / `45 s` heartbeat stream deadlines (`DEFAULT_IDLE_TIMEOUT_MS = 45_000`) and ships a 2-stage diagnostic sheet: **Stage 1 (0 packets)** flags iOS `.localNetworkDenied`, Tailscale tunnel down, or loopback-only QR mistakes; **Stage 2 (live probes)** pinpoints DNS vs. TCP vs. TLS vs. `401` revoked token failures per candidate URL.

---

## 5. Phase 1 Zero-Storage, Mutual-Blindness E2EE Push Relay (`psionic-notify-relay`)

When `Psionic Code Mobile` is backgrounded or suspended by iOS/Android, persistent SSE connections pause within seconds. To deliver instant **`Needs input` (tool approval)**, **`Ready for review`**, and **silent `clear`** notifications in Mode 1 **without OpenAgents storing a user/device database or seeing chat contents**, we adopt and unify OpenCode's stateless sealed-capability push relay (`OPC-21`, `OPC-22`):

1. **Sealed-Capability Routing (`0` DB, `0` KV, `0` Durable Objects, `0` Payload Logs):**
   - On launch (and every 14 days), the mobile app sends `{ platform: "apns" | "fcm", deviceToken, apnsEnv }` to `POST https://notify.openagents.com/v2/seal`.
   - The stateless Worker encrypts `{ v: 2, p: platform, t: deviceToken, e: apnsEnv, r: random128BitRef, x: now + 30d }` under `SEAL_KEY` (`AES-256-GCM`, `AAD = "psionic-notify-route-v2"`, supporting zero-downtime `SEAL_KEY_PREVIOUS` rotation) and returns an opaque capability URL: `https://notify.openagents.com/v2/notify/<0x02 || IV || ciphertext || tag>`.
   - **Mutual Blindness:** During pairing (or token refresh), the phone gives each paired computer **only** `{ deviceId, notifyUrl, pushPublicKey }` (`X25519 + ML-KEM-768` / P-256). The user's computer **never sees the raw APNs/FCM hardware token**, and `notify.openagents.com` **never stores a device table or computer→phone graph**.
2. **End-to-End Encrypted Payload + 7-Step `2,600 B` Truncation (`truncated: true` Approval Guard):**
   - When a paired computer hits a pending tool approval, finishes a long background turn, or hits an error—and `shouldSuppressRemoteNotification` confirms the user has not typed on that computer within the last `30 s`—`PsionicDaemonServer` encrypts a compact V2 push envelope to `pushPublicKey`, runs a deterministic **7-step `2,600 B` truncator** so the ciphertext always fits inside APNs/FCM `4 KiB` limits, and `POST`s `{ box: "<base64url-ciphertext>" }` (any plaintext fields on `/v2/notify/*` are rejected with `400`).
   - APNs delivers `{ aps: { alert: { title: "Psionic Code", body: "New activity" }, "mutable-content": 1 } }` (or FCM high-priority data message). Inside our iOS `NotificationExtension` (`< 4 MB` RAM) and Android `MessagingService`, **`libpsionic_mobile_core.{a,so}`** (`pmc_decrypt_push_v2`) decrypts the envelope in `< 1 ms` and rewrites the rich notification (`"<hostName> · <repo>: Approve Bash?"`).
   - **Safety Gate:** If the `2,600 B` truncator clipped the command arguments or diff (`truncated: true`), the notification **suppresses blind 1-tap `Approve`** and offers **`Open to Review`** + **`Deny`**, preventing blind approval of a truncated command (`OPC-22`).
3. **Unified Single-Contract iOS + Android Schema & Silent `clear` Tombstones (`viewedAfter = 5,000 ms`):**
   - Unlike OpenCode's split legacy iOS vs. V2 Android push endpoints (`OPC-22`), `Psionic Code` ships **one unified V2 push contract** (`/api/push/device/:deviceId`) across both iOS and Android from day one.
   - Whenever an approval is settled in the desktop TUI (`SingleWinnerApprovalBroker`), or a completed turn is viewed on any surface for `>= 5,000 ms` (`viewedAfter = 5_000`), the host sends an E2EE `{ kind: "clear", sessionId, approvalId? }` silent background push (`content-available: 1`, no alert) that removes stale lock-screen banners from all other paired phones automatically.

---

## 6. Phase 2 Evolution: Additive "One-Login Cloud Sync" (`Mode 2`) in the Same App

Because Phase 1 builds the entire mobile UI on `MobileWorkspacePort` (`ConnectionSource` union) and `ATIF-v2.0` / `PsionicApi` session shapes, adding **Mode 2 (`One-Login OpenAgents Cloud Sync`)** later requires **zero changes to `TriageInbox`, `SessionTranscript`, `DiffView`, or `Mode 1` direct pairing**:

1. **Opt-In Single Sign-On (`CloudAccountSource`):**
   - Tapping **`Settings › Cloud Sync › Log in`** runs WorkOS OAuth PKCE (`ASWebAuthenticationSession` / `CustomTabsIntent`) + optional Passkey `PRF` vault unlock, registering a `cloud_account` source alongside all existing `paired_host` computers. Users who never tap `Log in` never send a single request to `openagents.com`.
2. **Cloud Sandboxes (`oa-sandbox:trixie-coax` via `https://openagents.com/api/v1`):**
   - Signed-in users gain **`Cloud Sandbox`** in the New Session target picker—spinning up remote repo containers with 100% of `google/gemini-4-{neon,carbon,hydrogen}` and Inkling inference routed strictly through `https://openagents.com/api/v1` and USD-only (`$X.XX`) credit display.
3. **Per-Computer Opt-In Outbound Cloud Mirror (`psi cloud sync enable [--e2ee]`):**
   - A user who wants **"one login and all my computers' chats synced to my phone even when my laptop is asleep"** runs `psi cloud sync enable` (or toggles **`Sync sessions to OpenAgents Cloud`** per computer in Desktop `Settings`).
   - That computer's `PsionicDaemonServer` streams outbound `ATIF-v2.0` session summaries, turn events, and uncommitted git diff snapshots to OpenAgents Cloud (`Confect` `conversations` + `turnEvents`), with **Passkey-PRF / `OA3E v3` E2EE (`ciphertextEnvelope`) enabled by default** so OpenAgents Cloud stores only authenticated ciphertext blobs while still indexing opaque sequence cursors.
4. **Seamless Live-to-Cloud Handoff & `(hostId, sessionId)` Deduplication:**
   - When `MacBook Pro` is **both** directly paired (`Mode 1` `ServerLink`) and Cloud-synced (`Mode 2`):
     - `MobileWorkspaceRegistry` merges both feeds under `compositeId = "srv_macbook:ses_123"`.
     - **Host Awake (`ServerLink.reachability === "connected"`):** Reads, streaming deltas, diffs, and tool approvals route **directly peer-to-peer** over `ServerLink` (`LAN` → `Tailscale` → `PsionicTunnel`) at local-network latency (`~3 ms`).
     - **Host Asleep (`ServerLink.reachability === "offline"`):** The session seamlessly shifts to `controlMode = "cached_offline"`, rendering the full up-to-the-lid-close transcript and diffs from the decrypted Mode-2 Cloud cache and surfacing a 1-tap **`Continue in Cloud`** action (`workspace-handoff-v1`) that hydrates a Cloud Sandbox from the latest synced repo ref + working-tree patch (and offers a clean git patch pull when `MacBook Pro` wakes back up).

---

## 7. `#authority` Coax Additions, Verification Gates & Phased Roadmap (`Waves D1–D5`)

### 7.1 Shared `#authority` Coax Extensions (`runtime/local/mobile/psionic-mobile-core.coax`)

To keep security-critical parsing and crypto identical across iOS (`Swift 6`), iOS `NotificationExtension`, and Android (`Kotlin 2` NDK JNI) with **`0` surviving mutants** and `< 256 KiB` C stack frames:

| Procedure (`#export_c`) | Responsibility |
| :--- | :--- |
| **`pmc_sanitize_host_label`** | Strips Unicode Bidi overrides (`U+202A..202E`, `U+2066..2069`) and C0/C1 control characters from untrusted pairing host labels (`OPC-17`). |
| **`pmc_parse_pair_uri_v2`** | Zero-alloc parser & validator for `openagents://pair` multi-URL candidate lists, 128-bit single-use codes, and `X25519+ML-KEM-768` host identity SPKIs. |
| **`pmc_verify_host_proof`** | Verifies signed host identity proof (`X25519 + ML-KEM-768` / Ed25519) during `ServerLink.race` to defeat café-LAN spoofing and coerced DNS-01 tunnel MITMs. |
| **`pmc_decrypt_push_v2`** | Zero-malloc `OA3E` / ECDH push envelope opener + `truncated` flag extractor for `< 4 MB` RAM iOS `NotificationExtension` and Android `MessagingService`. |
| **`pmc_select_race_winner`** | Deterministic pure arbiter selecting the highest-trust/lowest-RTT verified `ServerLink` probe result while rejecting unauthenticated LAN candidates. |

### 7.2 Phased Implementation Roadmap & Acceptance Gates

| Wave | Scope & Deliverables | Required E2E & Formal Verification Gates |
| :--- | :--- | :--- |
| **`Wave D1`** *(Phase 1 Core)* | **Hardened `PsionicDaemonServer` Pairing & Stateless Auth:** Default `:49375` POSIX / `:28895` Win32 `--service` mode, `psi service` installer, `POST /api/pair` + preview-safe `GET /auth/connect/:code` + `POST /api/pair/redeem`, stateless 400d `pss1` HMAC tokens + 1h `psionic-file-v1` media tickets, `pairedRequest` middleware, Desktop `pid`/`tunnel` pairing guards + `KeepAwake`, and `OT-20` `loopbackWebServe.ts` `Secure`-cookie/Origin fixes. | Tear stateful model (`pairingRedeem.tear.ts` proving Slack/iMessage `Accept: text/html` previews never burn codes, concurrent redemptions settle 1 winner, and password rotation revokes all tokens/tickets); `pnpm --dir apps/psionic-code check && pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code verify:purity`. |
| **`Wave D2`** *(Phase 1 Mobile Direct)* | **Mobile `ServerLink` Racer, Outbox, `EventBatcher` & Direct LAN/Tailscale/URL Sync:** Ship `MobileWorkspaceRegistry` (`paired_host`), QR/link pairing in `apps/psionic-mobile`, `3.5 s` parallel `ServerLink.race`, `NWPathMonitor`/`utun*` pool rotation (`finishTasksAndInvalidate`), 5m active-only Equal-Jitter `.send` outbox, `after=<seq>` + REST hybrid sync, `8 s` multi-host switch guard, and 2-stage `ConnectionDoctor`. | `@anomaly/tear` DST suite (`serverLink.dst.test.ts` simulating Wi-Fi→5G drops, café-LAN spoofing, `utun` flaps, `SubscriberOverflowError` fallback, and asleep-host switch rollback with `failOnLeakedTimers: true`); live booted iOS Simulator E2E paired to `psi --serve` streaming a turn and settling a competing TUI/mobile approval. |
| **`Wave D3`** *(Phase 1 Multi-Harness)* | **Local Computer Multi-Harness Catalog & Takeover (`ExternalHarnessCatalog`):** Incremental SQLite FTS5 indexer (`~/.openagents/psionic-code/harness-catalog.sqlite`) + `pmc_scrub_secrets` + live tailing & single-execution-owner resume/fork adapters for `Claude Code`, `Codex`, `Cursor`, `Gemini CLI`, `Antigravity`, and `OpenCode` over `PsionicApi`. | Live E2E test observing an active local `Claude Code` & `Codex` JSONL session on `Psionic Code Mobile` in real time, then resuming/forking into `SessionHost` from the phone with zero cloud calls (`0` outbound packets to `openagents.com`). |
| **`Wave D4`** *(Phase 1 Tunnel & Push)* | **Blind TLS SNI Tunnel (`psi pair --remote`) & Zero-DB Push (`psionic-notify-relay`):** Deploy blind TLS SNI relay + `#capabilities/cloud` tunnel client (with `OT-14` inner-SNI verification, `OT-15` atomic `0600` storage, `OT-18` biased control channel, 16-hex CT-private routes, and native `X25519+ML-KEM-768` host proof) + zero-DB sealed-URL `/v2/notify/<sealed>` Worker, `2,600 B` `truncated: true` guard, `viewedAfter = 5s` silent `clear`, and `libpsionic_mobile_core` iOS `NSE` / Android push decryption. | `coax mutate runtime/local/mobile/psionic-mobile-core.coax --changed origin/main` (**`0` surviving mutants**); `verify-local-bundle.ts` (`0` tunnel/notify URLs in `--local` builds); adversarial test proving cross-route `Open.sni` tampering is rejected pre-connect; live E2E cellular/tunnel pairing + background APNs `NSE` decryption (`< 4 MB` RSS) + silent `clear` dismissal. |
| **`Wave D5`** *(Phase 2 Opt-In Cloud)* | **Additive One-Login OpenAgents Cloud Sync & Sandboxes (`CloudAccountSource`):** Add optional `WorkOS` / Passkey `PRF` login in `apps/psionic-mobile`, `Cloud Sandbox` session launcher (`/api/v1`), per-computer opt-in `psi cloud sync enable` (`OA3E v3` `ciphertextEnvelope` Confect mirror), `(hostId, sessionId)` live-vs-cloud deduplication, and 1-tap `Continue in Cloud` (`workspace-handoff-v1`) when paired laptops sleep. | Convex-before-Vercel lockstep verification + Tear multi-source deduplication model (`hybridWorkspaceSync.tear.ts`) + live E2E proving a phone holds 1 Mode-1 local-only computer (`0` cloud chat rows) alongside 1 Mode-2 Cloud-mirrored computer and seamlessly flips from direct `ServerLink` to cached Cloud read + `Continue in Cloud` when the Mode-2 daemon stops. |
