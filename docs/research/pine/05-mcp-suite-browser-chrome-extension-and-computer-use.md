# 05 — Bundled MCP Suite, Browser Proxy, Chrome Extension & Cross-Platform Computer Use

Pine ships **six first-party MCP / helper programs** under `mcp/` (`6,685` LOC total) plus a **Chrome/Brave/Edge Manifest V3 extension** under `extension/` (`622` LOC). Unlike ad-hoc third-party MCP servers, every bundled server shares Pine's SSRF guards (`src/net.ts`), provenance taint rules (all external web/browser/screen outputs taint the session), and minimal self-compiled native helpers.

---

## 1. Complete Inventory of Bundled `mcp/` Programs

| File | LOC | Role | Key Security & Engineering Mechanisms |
| --- | --: | --- | --- |
| **`mcp/lib.ts`** | — | Shared lightweight MCP stdio JSON-RPC server harness | Zero-bloat `serve()` + `options()` + line framing (`onLines`) |
| **`mcp/web.ts`** | `206` | Bundled `web` MCP server (standalone `DECLARED_SERVERS`) | Search via **Brave**, **Keenable**, or **DuckDuckGo HTML** + page fetch (`htmlToText`, `2 MiB` / `20 s` caps); fixed vendor API origins (`redirect: "error"` so API keys never leak across redirects); `publicOnlyAgent` SSRF guard; wraps all output in `<<<OUTSIDE_CONTENT ... OUTSIDE_CONTENT>>>` with delimiter escaping |
| **`mcp/browser.ts`** | `1,091` | Guarded Playwright MCP wrapper (`@playwright/mcp` child) | Forward proxy (`startGuardProxy`) with DNS-rebinding `vet()`; `NO_WAY_AROUND` proxy-bypass killer flags; `ALWAYS_BLOCKED` tool filter; per-conversation `localFile` allowlist; `startViewDoor` screenshot/input bridge; `browser_show`/`hide`; `browser_to_chrome`/`to_pine` handoff |
| **`mcp/chrome.ts`** | `436` | Native Messaging host for owner's real Chrome/Brave/Edge | Bridges `extension/` over Chrome Native Messaging (`PIECE = 600,000 B` chunking under 1 MB limit) to loopback CDP WebSocket (`ws://127.0.0.1:<port>/<64-hex-token>`, refusing `Origin` headers); confines agent strictly to per-conversation `pine · <name>` tab group |
| **`mcp/render.ts`** | `227` | One-shot headless Chromium helper for `http` source (`render: true`) | Not an MCP server; reads 1 JSON job on stdin, mounts `startGuardProxy` + `NO_WAY_AROUND` + **`NO_PEERS`** script deleting `RTCPeerConnection`/`RTCDataChannel`/`WebTransport` from `window`, extracts CSS selector/attribute text (`MAX_TEXT = 200,000`) |
| **`mcp/commands.ts`** | `160` | Typed fixed-command MCP generator | Exposes declarative argv-only shell commands as typed MCP tools (zero shell interpolation); **rejects values starting with `"-"`** (preventing option injection) and NUL bytes; kills entire POSIX process group (`-pid`) or Windows tree (`taskkill /T /F`) on timeout or session close |
| **`mcp/computer.ts`** + `computer.{swift,cs}` + `computer-linux.py` | `952` + `989` + `1,259` + `1,282` | Cross-platform desktop GUI automation (`12` tools) | Unified accessibility-outline (`[ref=e12]`) + Retina-scaled vision click protocol across macOS, Windows, and Linux X11; self-compiled native helpers; `PINE_APP` self-click refusal; foreground `"moved"` guard |

---

## 2. Guarded Browser Architecture (`mcp/browser.ts`)

`mcp/browser.ts` wraps Microsoft's `@playwright/mcp` as a child process rather than exposing raw Playwright to models:

### 2.1 Tool Filtering (`ALWAYS_BLOCKED` & `CORE_TOOLS`, lines 96–155)
- **Permanently removed (`ALWAYS_BLOCKED`):** `browser_run_code_unsafe`, `browser_file_upload`, `browser_drop`, `browser_install`, `browser_storage_state`, `browser_set_storage_state` (prevents host code execution, arbitrary local file exfiltration, and cookie theft; `browser_(cookie|localstorage|sessionstorage)_*` are also blocked unless `caps` explicitly includes `storage`).
- **Lean default toolset (`CORE_TOOLS`, `22` tools):** Covers navigation, accessibility `browser_snapshot`, `browser_find`, click/type/fill/select/press/hover, tabs, dialogs, `browser_take_screenshot`, `browser_console_messages`, plus `browser_mouse_*_xy` vision primitives for canvas/maps/games.
- **Owner-conversation-only transitions:** `browser_show`/`browser_hide` (restarts browser headed/headless while carrying logins across) and `browser_to_chrome`/`browser_to_pine` are exposed **only** when `options.window === true` (owner conversations, never untrusted event runs).

### 2.2 Proxy-Bypass Closure (`NO_WAY_AROUND`, lines 195–209) & `startGuardProxy()`
Because Chromium can leak traffic around an HTTP proxy via QUIC/UDP, WebRTC ICE, or local DNS prefetching, Pine launches every browser instance (and Electron's `BrowserHost`) with:
```ts
export const NO_WAY_AROUND = [
  "--disable-quic",
  "--webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--enforce-webrtc-ip-permission-check",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  "--dns-prefetch-disable",
  "--no-pings",
];
```
Every HTTP/CONNECT request passes through `startGuardProxy()` → `vet(host, opts, port)`, which enforces `denyHosts`/`allowHosts`, resolves DNS once, rejects any private/loopback/link-local IPv4 or IPv6 address (preventing DNS rebinding against routers, NAS boxes, or Pine's own control port), and consults the daemon-owned `localFile` (written outside agent reach after the owner approves a specific `localhost:<port>` or private IP).

### 2.3 Three Seamless Browser Modes
1. **Embedded in Pine Desktop (`hostFile` → `desktop/electron/browser-host.ts`):** Playwright connects over an authenticated loopback WebSocket to sandboxed `WebContentsView` tabs directly inside the Electron window, behind the exact same guard proxy!
2. **Headless Playwright + Viewport Streaming (`startViewDoor`):** For remote machines, web clients, mobile phones, or headless runs, Playwright drives Chromium and streams frames + validated pointer/keyboard events to `desktop/src/Browser.tsx` via `src/browser-view.ts`.
3. **Owner's Real Browser (`browser_to_chrome` → `mcp/chrome.ts` + `extension/`):** Switches seamlessly into Chrome/Brave/Edge with the owner's real logins and cookies.

---

## 3. Chrome / Brave / Edge Extension (`extension/` + `mcp/chrome.ts`)

- **Manifest V3 (`extension/manifest.json`):** `minimum_chrome_version: "125"`, pinned public `key` yielding deterministic unpacked extension ID `ahhpalopnbbkjlchjjbclmbilcgdjgai` (plus Chrome Web Store ID `pgfllnbofabjfobfgpejjlombgfpolba`), requiring only `["debugger", "tabGroups", "nativeMessaging", "storage", "alarms"]` (zero `<all_urls>` host permissions or content scripts!).
- **Strict tab-group boundary (`mcp/chrome.ts:60-65`):** Every conversation gets its own Chrome tab group named `pine · <session|agent>`. The extension attaches `chrome.debugger` **only** to tabs inside that group (opened by the agent or explicitly dragged in by the owner)—never to the owner's other tabs—and `NOT_IN_A_TAB` blocks `Browser.*` and cross-target `Target.*` CDP commands so Playwright cannot escape the tab group.
- **Native Messaging chunking (`PIECE = 600,000`):** Splits large screenshots/DOM snapshots into 600 KB chunks to stay safely below Chrome's 1 MB Native Messaging frame limit.

---

## 4. Cross-Platform Computer Use (`mcp/computer.ts` + Native Helpers)

Pine provides **12 unified GUI automation tools** usable by both text-only models (via structured accessibility trees) and vision models (via coordinate-mapped screenshots):

| Mode | Tools (`mcp/computer.ts:87-151`) | Semantics |
| --- | --- | --- |
| **Discovery & Focus** | `apps`, `app_open` | List running apps/windows; launch or bring forward |
| **Accessibility Outline (Text-only friendly)** | `app_snapshot`, `app_press`, `app_set_text`, `app_menu` | Walks OS accessibility tree, flattens meaningless `AXGroup`/`AXScrollArea` wrappers (`FLAT`), maps `AX*` roles/subroles to plain English (`"button"`, `"password field"`, `"switch"`), assigns `[ref=e12]` IDs; `app_menu` traverses `"File > Save"` |
| **Vision + Coordinate Mapping** | `app_screenshot`, `app_click`, `app_drag`, `app_scroll` | Downscales longer edge to `imageSize` (`1280` px default), translates screenshot pixels back into multi-display Retina screen points; omitted automatically when `images: false` |
| **Keyboard** | `app_type`, `app_key` | Sends text or platform-aware shortcuts (`cmd+s` on macOS, `ctrl+s` elsewhere) |

### Three Native OS Backends Sharing One JSON-Lines Protocol
| Platform | Helper Source | Compilation / Runtime | OS APIs Used | Input Targeting & Safety |
| --- | --- | --- | --- | --- |
| **macOS** | `mcp/computer.swift` (`989` LOC) | Prebuilt in `Pine.app`, or JIT-compiled on first use via `swiftc -O` into `helperDir` (hashed filename) | Accessibility (`AXUIElement`), CoreGraphics, ScreenCapture | Sends keys directly to target PID; skips slow JXA/System Events Automation grant |
| **Windows** | `mcp/computer.cs` (`1,259` LOC) | JIT-compiled via built-in `.NET 4 csc.exe` (`src/csharp.ts`, C# 5) | UI Automation (`UIAutomationClient`), `SendInput`, `PrintWindow` | Verifies named app is still foreground & under click point before every step; aborts with `"moved"` if shifted |
| **Linux (X11)** | `mcp/computer-linux.py` (`1,282` LOC) | System `python3` | AT-SPI accessibility, `xdotool`, ImageMagick `import` | Same foreground/`"moved"` verification; **honestly refuses Wayland** (`unavailable()`, lines 158–160) rather than failing silently |

### Comparison: Pine `mcp/computer.ts` vs. Claude Desktop `app-cu-helper`
| Dimension | Pine `v0.74.0` (`mcp/computer.ts`) | Claude Desktop `18.19841` (`app-cu-helper`) |
| --- | --- | --- |
| **OS Coverage** | macOS + Windows + Linux X11 | macOS (`Swift`/`Rust` SkyLight) + Windows |
| **Text-Only Accessibility Refs** | First-class (`app_snapshot` `[ref=eN]`, `app_press`, `app_set_text`, `app_menu`) | Vision-primary (pixel coordinates + AX metadata) |
| **Self-Click / Approval Hijack Protection** | Refuses to click/type in the terminal hosting Pine AND refuses `PINE_APP` by bundle ID so an agent can never approve its own permission dialog | Isolated `localExecConsent` modal + `hit_test_foreign_pid` |
| **Background Focusless Input** | macOS PID-targeted keys; Windows/X11 foreground with `"moved"` abort | macOS private SkyLight (`SLEventPostToPid` / `focusWithoutRaise`) |
| **Hard OS Refusal Rules** | Per-app confirmation (`appTarget`), `auto`/`bypass` owner-only gating (`computerSession`), self-app exclusion, `"moved"` check, automatic session taint | Explicit 5-rule kernel refusal (`secure_input_active`, `user_actively_typing`, `hit_test_foreign_pid`, `sheet_or_modal_on_target_window`, `off_space_containment_unverifiable`) + visual `sessionHalo` border |

Pine's **dual accessibility-tree + vision design** and **zero-toolchain self-compiled Swift/C# helpers** are vastly lighter and better suited for small/local models, while Claude Desktop's **5 kernel-level safety refusals** (`secure_input_active`, `user_actively_typing`, modal/Space checks) and visible `sessionHalo` border remain the gold standard for preventing human-input collision.
