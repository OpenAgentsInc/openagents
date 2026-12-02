# 03 — Security Model: Provenance, Taint Tracking, 16 Invariants & OS Sandboxing

Pine treats **prompt injection as a first-class systems security problem** rather than a prompt-engineering problem. Its core premise is stated bluntly in `README.md` and `src/actions.ts`: **"No model judges a tool call."** Every authorization decision flows from deterministic provenance (`owner` vs. `untrusted`), conversation taint state, a fixed 8-class action taxonomy, and OS-enforced process/filesystem/socket confinement.

---

## 1. The 16 Formal Security Invariants (`AGENTS.md:278-1049`)

Pine documents 16 explicit architectural invariants enforced by dedicated tests (`test/security.test.ts`, `test/actions.test.ts`, `test/access.test.ts`, `test/open-link.test.ts`, `test/skills.test.ts`, `test/agent-routes.test.ts`):

| # | Invariant (`AGENTS.md`) | Core Enforcement Mechanism |
| --: | --- | --- |
| **1** | **Nothing an agent writes is executed or trusted by the daemon.** | `projectTrusted: false`; `~/.pine` & Pine code closed in OS sandbox (and by `checkPath`/`pineOwn` in open modes); config edits go solely through validated setup tools; `eraseAgent`/`renameAgent` single source of truth |
| **2** | **Mode decides sandbox; OS enforces file access, never just path checks.** | Single `Level` enum; shell + all 6 file tools run behind `sandboxArgv()` (`sandbox-exec`/`bwrap`); helpers use `helperArgv()`; `sandbox-bin/open` link broker (`POST /open/<word>`, no `Origin`) |
| **3** | **Trust comes from entry point, never content.** | `trust: "owner"` only from paired Telegram, bearer Control API, schedules, or explicit opt-in; children inherit weaker trust; `/goal` & `/swarm` are owner-API-only with fixed continuation frames |
| **4** | **Untrusted runs get capabilities by registration.** | Runs started from outside (`<key>~u`) are clamped to `safe` mode and stripped of account-wide capabilities (`computer`, open shell) |
| **5** | **Every tool call passes `tool_call` in `coreExtension()` and has a class.** | Single 8-step gate + 8-class `classify()`; `clean` vs. `tainted` approval memory |
| **6** | **Secrets stay in `.env`.** | Interpolated into daemon config only; stripped from child `shellEnv()` (allow-list in sandbox; `SECRET_NAME` denylist when open); `Redactor` + `Bus.scrub()` |
| **7** | **A sending source decides destinations.** | Telegram sends only to paired owner chat; MQTT/Slack/Zulip only to configured channels/topics |
| **8** | **Web access never reaches the local network.** | Connect-time DNS check (`publicOnlyAgent`, IPv6-complete `isPrivateAddress`), browser forward proxy + `NO_WAY_AROUND` flags, opt-in per-conversation `localFile` |
| **9** | **Terminal UI shows where every link goes.** | Markdown rendered with OSC-8 hyperlinks off so spoofed anchor text cannot hide URLs |
| **10** | **Every UI is only a client; the page never holds the daemon token.** | Daemon binds loopback only; token lives exclusively in Electron `main.ts`, `preview.ts`, mobile native `PinePlugin.{kt,swift}`, or web top-level `host.ts` (never the sandboxed iframe) |
| **11** | **Only the owner opens a conversation folder; viewing it runs nothing.** | No agent tool sets a conversation's folder; workspace git/diff calls run inside `helperArgv` with hooks/filters/merge-drivers neutralized |
| **12** | **Background processes are tracked by the daemon, not self-reported.** | Tracked via POSIX process groups (`-pgid`) / Windows parent chains (`src/programs.ts`) |
| **13** | **App control acts only in the owner-approved named app.** | `computerSession()` gated to `auto`/`bypass` owner chats; per-app confirmation; `PINE_APP` self-click refusal; foreground `"moved"` checks |
| **14** | **Boards cannot launder taint or strand claims.** | Every `board_items` row stores `trust` + `tainted`; reading taints the reader; claims auto-release when the holding run ends |
| **15** | **Cross-agent file transfer happens only via daemon-copied handovers.** | `Roots.others` closes all sibling workspaces; `delegate(files)` & `give_files` copy via `src/handover.ts` inside the receiver's sandbox |
| **16** | **Moving a conversation between agents is owner-only (copy + remove).** | Prevents cross-agent privilege or taint transfer without explicit owner action |

---

## 2. Modes, Sandbox Variants & The 8-Step Policy Gate

### Five Agent Modes × Four Sandbox Variants (`src/security.ts:154-168`, `src/config.ts`)
| Mode (`Level`) | Sandbox Variant (Clean → Tainted) | Reach | Prompts Owner For |
| --- | --- | --- | --- |
| **`auto`** *(main default)* | `open` → `open-restricted` | Whole owner account (no OS sandbox; `~/.pine` & Pine code guarded by `checkPath`/`pineOwn`) | `critical` actions always; `send` / `subscribe` once tainted |
| **`safe`** *(other agents default)* | `normal` → `restricted` | Agent workspace + sandbox home + granted paths (OS sandbox enforced) | Out-of-sandbox paths/network (`seek`/`Denials`), `own` files once tainted, `critical`, and `send`/`subscribe` once tainted |
| **`manual`** | `normal` → `restricted` | Same as `safe` | **Every** mutating or outbound action (`local`, `reach`, `own`, `send`, `critical`) |
| **`bypass`** | `open` → paused to `auto`/`safe` unless `bypassWhenTainted` | Whole owner account | Never while clean; **auto-paused on taint** (`effectiveLevel()`) |
| **`plan`** *(overlay)* | Inherits underlying mode's read scope | Read-only | Never — anything `classify()` does not mark `look` is refused with `PLAN_REFUSAL` |

### Exact 8-Step Evaluation Order in `coreExtension()` (`docs/dev/security.md:7-34`)
1. **`bash` pre-checks:** `bashDeny`, `find /` refusal in sandbox, timeout cap (`bashTimeoutSec`), `backgroundRefused` when headless, no shell in `safe` mode on sandbox-less hosts, and `pineOwn()` command inspection in open modes (blocking `~/.pine`, Pine code, `pine`/`pine.js` binaries, and the control port).
2. **`plan` mode gate:** Refuses any non-`look` call with `PLAN_REFUSAL`.
3. **`ownAsks` (tainted self-modification guard):** In `safe`/`manual` after taint, modifying `MEMORY.md`, `AGENTS.md`, `SOUL.md`, `TOOLS.md`, shared prompt files, or workspace skill folders asks the owner once per conversation (`askOnce`), tracked persistently in `kv` (`keep:`).
4. **File tool `checkPath()` + interactive `seek`:** Resolves paths via `fs.realpathSync.native()` (`realish()`, defeating both symlink races and macOS APFS case-folding / Windows 8.3 short-name spoofing). Out-of-root grantable paths prompt the owner (`outsidePath` / `grantPath`).
5. **Sandboxed shell path pre-check:** `reaches()` (`src/access.ts`) detects external paths named in the shell command and asks before running; `~` referencing owner home is refused explicitly.
6. **Local browser & app targets:** Prompts once per `host:port` (`localTarget`) or desktop app name (`appTarget`) per conversation.
7. **`classify()` + mode decision matrix (`src/actions.ts:165-211`):**
   - `look`: never asks (includes `LOOK_TOOLS`, router families, read-only MCP/app tools, and strict `readOnlyCommand()` shell commands banning redirects, `$()`, backticks, `git diff --output`, `find -exec/-delete`, `sort -o`, `env cmd`).
   - `tell`: `send` through an owner-only source (e.g. paired Telegram) — allowed even when tainted so monitoring agents can alert their owner!
   - `critical`: always asks (unless `"always"` granted for that `critical:<note>`): `curl|sh`, `rm -rf /|~|$HOME`, `git push --force`, `git reset --hard`/`clean -f`, `sudo`, `chmod/chown -R /|~`, `launchctl`/`systemctl enable`/`crontab`, or touching `PROTECTED_HOME` (`.zshrc`, `.ssh`, `.gnupg`, `.aws`, `.kube`, `.gitconfig`, `LaunchAgents`, PowerShell profiles) / `PROTECTED_ANYWHERE` (`.git/hooks`, `.git/config`, `.husky`).
   - `send` & `subscribe`: always asks once conversation is tainted (including `delegate`, because delegated answers can carry files back!).
   - **Sub-agent rule:** Leaf sub-agents (`profile.leaf`) cannot prompt the owner and fail with `SUBAGENT_CANNOT_ASK`.
   - **Clean vs. Tainted `"Always"` Memory (`AgentManager.allowed`):** Every remembered `"Always"` grant is tagged `clean` or `tainted`. The moment a conversation reads untrusted content, **all `clean` grants immediately stop counting**.
8. **Post-call taint marking (`isTaintSource`):** Calls returning external content (web, browser, computer, untrusted sources, tainted boards, tainted conversation reads) permanently mark the session tainted and switch the OS sandbox to `restricted`.

---

## 3. OS Sandboxing Deep Dive: macOS Seatbelt vs. Linux `bubblewrap` + BPF Seccomp

### 3.1 Sandboxed File Tools (`src/sandbox-fs.ts`) — Zero TOCTOU Races
Pi's built-in file tools execute directly inside the daemon process. Checking a path in Node and calling `fs.readFile` milliseconds later is vulnerable to a concurrent shell command swapping a file for a symlink. Pine replaces all six file tools (`read`, `write`, `edit`, `ls`, `find`, `grep`) with `sandboxedFileTools()` (`src/sandbox-fs.ts:88-207`):
- Every read runs `bin("cat")` (`MAX_READ = 50 MiB`), image sniffing runs `bin("head") -c 16`, writes run `bin("sh") -c 'cat > "$1"'`, `mkdir -p`, `ls -1Ap`, `find`, and `grep` **behind `fs.prefix()` (`sandboxArgv`)** using hard-coded system binary paths (`/bin`, `/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin` — never the agent's `PATH`).
- When `isOpen(variant)` is true (`auto`/`bypass`), `fs.prefix()` is empty so the exact same tool wrappers run natively.

### 3.2 macOS Seatbelt Profile (`sandboxProfile()`, `src/security.ts:393-473`)
Generated per command from `(deny default)` with last-match-wins rules:
- **Closed by default:** User's `$HOME`, `~/.pine` (except agent's `ownedRead`/`ownedWrite` and read-only `Roots.sources`), `secrets` (`.env`, `auth.json`, `models.json`, `pine.json`, `data/`), sibling agent workspaces (`others`), foreign processes (`(target same-sandbox)`), Keychain, clipboard, AppleScript, and network.
- **Explicit Apple Silicon ML/Vision allowance (`lines 431-432`):** Opens `IOSurfaceRootUserClient`, `IOSurfaceAcceleratorClient`, `AGXDeviceUserClient`, `H1xANELoadBalancerDirectPathClient`, and Mach service `com.apple.appleneuralengine` so sandboxed local OCR/Vision tools work without leaking files or network.
- **Worktree & taint immutability (`frozen()`):** In `restricted` mode, denies `file-write*` on `AGENTS.md`/`AGENTS.override.md`/`CLAUDE.md`/`SYSTEM.md`, `.pi`/`.agents`/`.git/hooks`, `.git(/modules/.+)?/(hooks|config)`, workspace prompt files, skill folders, and parent directories above skill folders (`pinned(roots)` — preventing directory-rename swap attacks!). Also sets `CFFIXED_USER_HOME` and `CLANG_MODULE_CACHE_PATH` to `sandboxHome`.
- **Network mode (`lines 455-471`):** Allows IP sockets + `mDNSResponder` + trustd/networkd, plus Unix sockets **only** inside non-`/tmp` agent write roots (keeping tmux/ssh-agent/editor sockets in `/tmp` closed!).
- **After-the-fact denial discovery (`Denials`, `src/access.ts`):** Every deny rule carries `(with message "<unique-tag>")`. While commands run, Pine streams `log stream` for that tag (emitting a sentinel mark denial after command exit to distinguish *"nothing denied"* from *"log not flushed yet"*), allowing Pine to prompt the owner with the exact path a sandboxed build tool needed!

### 3.3 Linux `bubblewrap` + Raw BPF Seccomp + `Guard` (`src/sandbox-linux.ts`)
Translates the identical `Roots` structure into `bwrap` mounts and kernel namespaces:
- **Mount topology (`bwrapArgs()`, lines 160–228):** `--ro-bind / /`, fresh `--dev /dev` and `--proc /proc`, `--tmpfs` over `$HOME` and `~/.pine` (sealed `--remount-ro` after re-binding `read`/`write`/`ownedRead`/`ownedWrite`), `/dev/null` bind-mounts covering `closed` files and all sockets found up to depth 3 inside `/run` and `/var/run` (`sockets()`), `--tmpfs` over `SESSIONS` (`/run/user`, `/tmp/.X11-unix`, `/tmp/.ICE-unix`), plus `--cap-drop ALL --unshare-pid --unshare-ipc --die-with-parent --new-session` and `--unshare-net` when offline.
- **Hand-assembled 10-instruction classic BPF seccomp filter (`noLocalSockets()`, `src/sandbox-linux.ts:86-131`):**
  Because read-only mounts do not block `connect()` to an abstract or reachable Unix domain socket (D-Bus, Docker daemon, keyring, tmux), Pine compiles a raw 80-byte BPF program for `x64` (`AUDIT_ARCH_X86_64 = 0xc000003e`, syscall `41`) and `arm64` (`AUDIT_ARCH_AARCH64 = 0xc00000b7`, syscall `198`):
  1. Loads arch (`offset 4`); rejects non-matching arch with `ENOSYS` (`38`).
  2. Loads syscall nr (`offset 0`); rejects 32-bit/x32 compat syscalls (`>= 0x40000000`) with `ENOSYS` (`38`).
  3. If syscall is `socket`, loads `arg0` (`offset 16`); if `AF_UNIX` (`1`), returns `EPERM` (`1`). Allows `socketpair()` (separate syscall) so parent/child pipes still work!
  4. **Zero temp files on disk (`jailed()`, line 130):** Injects the raw octal bytes via bash process substitution:
     ```sh
     bash -c 'exec 9< <(printf "$0") && exec "$@"' "<octal-bpf>" bwrap --seccomp 9 ...
     ```
- **Fail-closed post-write `Guard` (`lines 257-374`):** Because Linux bind mounts cannot forbid creating a *non-existent* `CLAUDE.md` or `.git/hooks/pre-commit`, `protectedNow()` scans `DEPTH = 6` levels deep (skipping `node_modules`, `dist`, `target`, etc.) up to `MAX_DIRS = 20,000` folders before and after writes, deletes any newly-created protected path, and **refuses the entire write (`uncertain()`)** if the directory tree exceeds `20,000` folders.
- **Surgical Ubuntu AppArmor rule (`src/sandbox-setup.ts`):** `pine init` writes `/etc/apparmor.d/bwrap` (`profile bwrap /usr/bin/bwrap flags=(unconfined) { userns, }`) instead of globally disabling `kernel.apparmor_restrict_unprivileged_userns`. Inside Docker, `containerFlags()` reports the exact minimal flags needed (`--cap-add SYS_ADMIN --cap-add NET_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined`).

### 3.4 Why Windows Uses WSL Instead of AppContainer (`docs/adr/0004-three-systems.md`)
Pine actually prototyped a C# Windows AppContainer sandbox on GitHub's Windows runner and documented its failure empirically: while `cmd`, PowerShell, and Node started, AppContainer **refused `NUL`/`/dev/null`** (breaking `git`) and **refused MSYS/Git Bash** (which requires global named-object directories). Pine therefore deleted the AppContainer code and ships `safe` mode on Windows by transparently running Pine inside **WSL** (`desktop/electron/wsl.ts`, `connectWsl()` in `src/remote.ts`), while native Windows runs `auto`/`bypass` honestly without pretending to be sandboxed.

---

## 4. Network & SSRF Hardening (`src/net.ts`)

`src/net.ts` provides shared network guards across `download`, `mcp/web.ts`, `mcp/browser.ts`, `src/sources/http.ts`, and `src/decisions.ts`:
- **Complete IPv4 + IPv6 private-range parser (`parseIPv6()` + `isPrivateAddress()`, lines 16–74):** Handles brackets, zone IDs, dotted IPv4 tails, **hex-encoded IPv4-mapped `::ffff:0:0/96`** (commit `067dc40`), deprecated IPv4-compatible/translated ranges, **6to4 (`2002::/16`)**, **NAT64 (`64:ff9b::/96`)**, **Teredo (`2001::/32`)**, ULA (`fc00::/7`), link-local (`fe80::/10`), multicast (`ff00::/8`), CGNAT (`100.64.0.0/10`), and narrow `192.0.0.0/24` + `192.0.2.0/24` (leaving public `192.0.x.x` like `iana.org` reachable).
- **DNS-rebinding defense (`publicOnlyAgent()`, lines 80–94):** Hooks `undici`'s connect-time `lookup` with `{ all: true }` and rejects if **any** returned A/AAAA record is private.
- **Safe redirects (`fetchToFile()`, lines 167–232):** Uses `redirect: "manual"` (max 6 hops), re-validates every hop against `trusted` origins and HTTPS-only rules, drops custom auth headers across untrusted redirects, streams directly into a `0o600` `wx` exclusive temp file with a hard `maxBytes` cap and SHA-256 digest.

---

## 5. Honest Limits (`docs/references/security.md`)
Pine explicitly documents what its architecture does **not** solve:
1. **`auto`/`bypass` shell commands have no OS sandbox:** `pineOwn()` is a regex/command-line net, not a kernel wall—indirection via variables or scripts can bypass it.
2. **Owner-approved tainted self-edits:** Once the owner grants `ownOpen` in a tainted chat, Pine does not inspect what the agent writes into `MEMORY.md`/`AGENTS.md`.
3. **Indirect covert exfiltration via URLs/DNS:** If an agent has `network: true` or web fetch after taint, data encoded into outbound query strings can still exfiltrate unless restricted by `allowHosts`.
4. **Linux `DEPTH = 6` scan boundary:** Protected files created deeper than 6 directories on Linux are outside `Guard`'s post-command sweep.
