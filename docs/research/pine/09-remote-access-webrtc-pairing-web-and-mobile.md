# 09 — Remote Access, P2P WebRTC-over-SSH, Cloudflare Durable Object Signaling, Web & Mobile

Arguably Pine's most impressive engineering achievement (documented across `docs/adr/0001`–`0007`, `desktop/electron/access/`, `web/`, and `mobile/`) is **zero-trust, zero-config remote access from any phone or browser**—while obeying two uncompromising invariants:

1. **The daemon stays strictly on `127.0.0.1` (no LAN port, no cloud tunnel carrying plaintext).**
2. **The React UI page (`desktop/src/`) never holds the bearer token or any private key (`Rule 10`).**

---

## 1. "One Page, Three Hosts" & The Four Token Holders

The exact same React UI bundle (`desktop/src/`) compiles for Electron, Browser (`web/`), and Capacitor Mobile (`mobile/`), talking exclusively through the typed `Bridge` interface:

| Client Host | Trusted Token & Key Holder | Page Isolation Boundary | Media Delivery | Local Capabilities (`local`) |
| --- | --- | --- | --- | --- |
| **Pine Desktop (Electron)** | `desktop/electron/main.ts` (`safeStorage` for `access.bin`) | `contextIsolation: true`, `preload.ts` (`55` RPCs) | `pine-media://window-<id>` custom scheme | `true` (local daemon, PTY, voice, `WebContentsView` browser, access host) |
| **Dev Preview (`dev:preview`)** | `desktop/scripts/preview.ts` (loopback HTTP proxy) | `src/preview-bridge.ts` (`/__pine/`, excluded from builds by test) | `/__pine/` proxy | `true` (dev-only throwaway/home daemon) |
| **Web Client (`web/`)** | Top-level document (`web/src/host.ts` + non-extractable WebCrypto Ed25519 in IndexedDB) | **`<iframe sandbox="allow-scripts">` (opaque origin, NO `allow-same-origin`!)** + checked `web/src/protocol.ts` (`18` methods) | Fetched over SSH `direct-tcpip` → bytes sent over `postMessage` | `false` |
| **Pine Remote (iOS & Android)** | Native plugins: `PinePlugin.swift` (`mobile/ios-core/` + iOS Keychain) & `PinePlugin.kt` (`mobile/core/` + Android Keystore) | Hardened `WKWebView` / Android `WebView` (`allowNavigation: []`, camera/mic/file access denied) | iOS: `pine-media://daemon` (`MediaScheme.swift` w/ Range); Android: `https://localhost/_pine_media` | `false` |

### Why the Web Client's Opaque-Origin Iframe Works (`docs/adr/0003-web-client.md`, `web/src/protocol.ts`)
Because agent answers can repeat hostile web pages, storing a daemon bearer token or SSH key in the same origin as the chat UI risks XSS exfiltration. Pine therefore splits `web/` into two origins:
- **Top document (`web/src/bridge-main.ts`, `host.ts`):** Generates a **non-extractable WebCrypto Ed25519 keypair** stored in IndexedDB, runs SSH (`@microsoft/dev-tunnels-ssh`), manages WebRTC `RTCPeerConnection` (`web/src/peer.ts`), and holds the daemon token.
- **Sandboxed UI iframe (`web/page/index.html`):** Loaded with `sandbox="allow-scripts"` alone (opaque origin `null`—cannot read IndexedDB, cookies, or `localStorage`, so UI preferences are persisted through the bridge). The top document validates `event.source === iframe.contentWindow`, enforces `Object.hasOwn(METHODS, name)` (blocking `constructor`/`toString`), validates `daemonPath()` (rejecting spaces, control chars, and `#` that could smuggle HTTP/1.1 headers across `web/src/tunnel.ts`), and enforces `FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/`.

---

## 2. P2P Transport: Restricted SSH Inside a WebRTC DataChannel

Instead of inventing a custom encrypted framing protocol—or asking users to enable macOS Remote Login (`sshd`), configure port forwarding, and paste keys into `~/.ssh/authorized_keys`—Pine runs **standard SSH end-to-end over a single ordered, reliable WebRTC DataChannel (`"ssh"`)**:

```mermaid
sequenceDiagram
    participant Phone as Phone / Browser Bridge\n(Ed25519 Key in Keychain / WebCrypto)
    participant Meet as Cloudflare Worker /meet/\n(Hibernating Durable Object · 0 storage)
    participant Host as Pine Desktop Access Host\n(node-datachannel + ssh2)
    participant Daemon as Pine Daemon\n(127.0.0.1 loopback)

    Host->>Meet: WS /meet/host?id=<sha256-b64url(hostPub)>
    Meet-->>Host: { t: "challenge", nonce: <32B> }
    Host->>Meet: { t: "proof", key, sig: Ed25519("pine-meet-v1\n<nonce>\n<origin>") }
    Meet-->>Host: { t: "waiting" } (WebSocket hibernates -> $0 duration)

    Note over Phone,Host: Pairing (QR fragment #pair=<id>.<code> OR mDNS nearby.<nonce>) or Reconnect
    Phone->>Meet: WS /meet/join?id=<machine-id>
    Phone<-->Meet: WebRTC SDP Offer/Answer + ICE (<=64 msgs, <=16 KiB, <=30s)
    Meet<-->Host: Relays opaque signaling frames only
    Meet--xPhone: Signaling socket closes (Worker out of data path)

    Phone<==>Host: Direct P2P WebRTC DataChannel ("ssh")
    Note over Phone,Host: SSH Key Exchange (Ed25519 host key verified == machine-id BEFORE client key sent!)
    Phone->>Host: SSH exec: remoteCommand() (exact string match, no shell)
    Host->>Daemon: Ensure daemon running -> service JSON line
    Host-->>Phone: {"base":"http://127.0.0.1:<port>","token":"..."}
    Phone->>Host: SSH direct-tcpip -> 127.0.0.1:<port> (ONLY this exact host:port)
    Host<-->Daemon: Pipe raw HTTP + SSE + media bytes
```

### 2.1 In-Process Restricted `ssh2` Access Server (`desktop/electron/access/server.ts`, `301` LOC)
Runs pure-JS `ssh2` (no native C binding; `desktop/scripts/ssh2-pure.mjs`), exposing **zero** OS attack surface:
- **Algorithms (`ALGORITHMS`, lines 20–27):** `ssh-ed25519` host/client keys only, `curve25519-sha256` / `ecdh-sha2-nistp256` (P-256 included for `@microsoft/dev-tunnels-ssh` browser compatibility), `aes256-gcm@openssh.com` / `aes128-gcm@openssh.com`, no compression.
- **Hard connection bounds:** `MAX_CONNECTIONS = 8`, `AUTH_TIMEOUT_MS = 20,000 ms`, single-guess close (`admission === false` sets `entry.shut = true` and tears down immediately).
- **Two permissions and nothing else (`lines 198-227`):**
  1. `exec`: exact string equality against `remoteCommand()` → writes daemon's loopback `pine service` JSON line (never invokes a shell!); OR during pairing, `pine-pair <base64url({"name"})>`.
  2. `tcpip` (`direct-tcpip`): connects **only** to `daemonKnown.host` + `daemonKnown.port` (previously verified loopback via `loopbackEnd()`).
  - Explicitly rejects `pty`, `shell`, `subsystem`, `sftp`, `env`, `auth-agent`, `x11`, `signal`, `window-change`, and all global `request`s.

### 2.2 Zero-Storage Cloudflare Worker (`web/relay/`)
One `wrangler.jsonc` deploys three co-located surfaces (`observability.enabled = false`, zero logs, shared `LIMITER` at **20 connections / 60 s per client IP**):
1. **Static Web Client Assets (`site.ts`):** Serves `web/dist` with strict CSP + `/.well-known/assetlinks.json` (from public `ANDROID_CERT_SHA256` fingerprints for both GitHub release APK and Google Play App Signing keys).
2. **Meeting Service (`/meet/`, `meet.ts` + `meet-object.ts`):** One SQLite-backed Durable Object (`Meeting`) per `machine-id` (`/^[A-Za-z0-9_-]{43}$/`), storing **zero rows**—all state sits in tiny Hibernating WebSocket attachments (`Note`). Enforces `PROOF_PREFIX = "pine-meet-v1"`, `proofMs = 10s`, `sessionMs = 30s`, `maxMessages = 64`, `maxBytes = 16 KiB`. Custom close codes `4400`–`4429` cleanly signal bad format, failed proof, absent host, timeout, replaced socket, and rate limits.
3. **Public-Only SSH Relay (`/ssh`, `relay.ts` + `addresses.ts`):** WebSocket-to-TCP bridge for headless Linux/VPS daemons without Pine Desktop. Verifies both directions begin with `SSH-2.0-` / `SSH-`, resolves DNS and blocks all private/loopback/link-local/Cloudflare ranges (`RELAY_ALLOW_LOOPBACK` forbidden in prod by `loopback.test.ts`), and supports **Tailscale Funnel** (`.ts.net` on ports `443`/`8443`/`10000`) via verified TLS wrapping end-to-end SSH!
4. **Clever Asymmetric Owner-Only TURN Trick (`ADR-0004:77-83`):** The official service publishes only `stun:stun.cloudflare.com:3478` (stripping TURN credentials). If an owner runs their own TURN server for cellular CGNAT traversal, they configure it **in Pine Desktop only** (password encrypted via Electron `safeStorage`): Desktop allocates a relay candidate and sends it in ICE; mobile/web clients connect to that candidate automatically with **zero client changes or credential distribution**!

---

## 3. Pairing Protocols: QR Fragment & `_pine._tcp` mDNS Nearby (`ADR-0004` & `ADR-0005`)

### 3.1 QR Code / Link Pairing (`desktop/electron/access/pairing.ts`)
- Opens a 128-bit single-use random code valid for `PAIRING_MS = 2 min` (`WRONG_CODES = 5` closes it), encoded in the URL **fragment** (`<service>/#pair=<machine-id>.<code>`) so the code **never hits any server HTTP log**.
- Because `<machine-id>` is the SHA-256 of the computer's Ed25519 SSH host key blob, the client verifies the host key against `<machine-id>` **during SSH key exchange before ever sending its own public key**.
- Client authenticates as `pair.<code>`, executes `pine-pair <base64url({"name"})>`, receives `{ code, computer, service }` with a random **4-digit verification code**, and waits (`ANSWER_MS = 2 min`).
- On Desktop (`DevicePairing.tsx`), a Base UI toast appears **without stealing keyboard focus**, keeps `Allow` **inert for 1 second** against accidental clicks, and stores the device key in `access.bin` only upon explicit click.
- **Same-machine fast path (`pine://pair`):** Desktop registers `pine:` URL scheme; browsers on the same machine offer *"Open Pine on this computer"*. PR preview test services (`pine-pr-<N>.drcmda.workers.dev`) require an explicit opt-in toggle (`Test services`, off by default) and require **typing** the 4 digits into a stock `InputOTP` (compared via `timingSafeEqual`) instead of eyeballing them.

### 3.2 Zero-Code LAN Nearby Discovery (`desktop/electron/access/nearby.ts`, `ADR-0005`)
- Announced via pure-JS `bonjour-service` as `_pine._tcp`, instance name `Pine <first-8-chars-of-machine-id>` (never leaking hostname!), **port `9` (discard port — nothing listens on LAN!)**, with TXT `v=1`, `id=<machine-id>`, `service=<https-origin>`, and **`nonce=<16B base64url>` rotated every 5 minutes** (current + previous nonce accepted via `timingSafeEqual`).
- Mobile browses `_pine._tcp` (`NsdManager` on Android; `NWBrowser` on iOS, started only when the pairing view opens so iOS never prompts Local Network permission at app launch), then connects over the **exact same Meeting Service + WebRTC + SSH stack** as `nearby.<nonce>`—proving LAN presence without opening a second transport!
- **Anti-spam rate limits (`pairing.ts:39-48, 192-200`):** 1 codeless request at a time, `10 s` request timeout, `3 s` inter-session gap, `30 s` cooldown after any refusal/hangup/expiry, and **3 refusals within 10 minutes suspend visibility for 1 hour** (silent drops, toast with *"Turn on now"*).

---

## 4. Mirrored Mobile Native Cores & `14` Cross-Language Conformance Tables (`mobile/`)

Rather than sharing brittle JNI/FFI bindings across iOS and Android, Pine maintains **clean, idiomatically mirrored native cores**—`mobile/core/` (Kotlin, tested on JVM against Apache MINA `sshd` + real Node access host) and `mobile/ios-core/` (SwiftPM, zero UIKit/Capacitor, tested via `swift test` on Apple Silicon against OpenSSH `sshd` + real Node access host):

| Module Role | Kotlin Core (`mobile/core/.../pine/mobile/core/`) | Swift Core (`mobile/ios-core/Sources/PineCore/`) |
| --- | --- | --- |
| **SSH Engine** | Pure JVM SSH client | Apple `swift-nio-ssh` `0.15.1` + `swift-nio` `2.105.0` + `swift-crypto` `5.1.2` |
| **WebRTC DataChannel** | `WebRtc.kt` interface → **Google `libwebrtc`** (`io.github.webrtc-sdk:android-prefixed-stripped`, 16 KB memory-page aligned, `~22 MB` arm64+armv7) in app; `libdatachannel` JVM binding in tests | **`libdatachannel-xcframework` `0.24.6`** + `OpenSSL-Package` `3.6.5000`, bridged into SwiftNIO via a local socket pair (`Pipe.swift`) |
| **Key Storage** | `Keys.kt` + `Sealed.kt` (Ed25519 encrypted with Android Keystore) | `Keys.swift` + `Keychain.swift` (32-byte Ed25519 seed in `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) |
| **Core State Machine (1:1 Mirror)** | `Daemon.kt`, `Events.kt`, `Held.kt`, `Hosts.kt`, `Links.kt`, `Media.kt`, `Nearby.kt`, `Paired.kt`, `Pairing.kt`, `Peer.kt`, `Pines.kt`, `Remote.kt` | `Daemon.swift`, `Events.swift`, `Held.swift`, `Hosts.swift`, `Links.swift`, `Media.swift`, `Nearby.swift`, `Paired.swift`, `Pairing.swift`, `Peer.swift`, `PeerRemote.swift`, `Pines.swift`, `Remote.swift`, `Service.swift` |

### Anti-Drift Guarantee: `14` Shared Conformance Vector Files (`mobile/cases/`)
Every pure parsing, validation, and policy rule is specified **once** in `mobile/cases/` (`hosts.json`, `loopback.json`, `links.json`, `media-paths.json`, `media-types.json`, `fingerprints.json`, `service-lines.json`, `failures.json`, `pair-links.json`, `opened-links.json`, `machine-ids.json`, `device-names.json`, `paired-machines.json`, plus `remote-command.txt` pinned byte-for-byte to `src/remote.ts`). Both `CasesTest.kt` and `CasesTests.swift` fail if any file is omitted or diverges—supporting platform-keyed expectations (`{ "android": ..., "ios": ... }`) where WebView origins differ (`https://localhost` vs. `capacitor://localhost`).
