# Mobile Compressed Repo Pack (`OARP1`), CoW Workspace & Single-Request GitHub Sync Specification

- **Date:** `2026-12-26`
- **Status:** Canonical Architecture & Implementation Specification (`Waves R1–R4`)
- **Baseline:** `OpenAgentsInc/openagents` `origin/main` (`3fdd8653d0`, `apps/psionic-mobile` `0.7.0` build `32`: Pure-GPU Metal Zeratul + S1 Zealot-96M + S1.5 Dragoon-300M + S2 Qwen3-1.7B Metal / Cloud PQ4A)
- **Companion Specs:**
  - [Zeratul Standalone on iOS (`Waves Z1–Z6`)](./2026-12-26-zeratul-standalone-ios-spec.md)
  - [Coalesce Unified Framework Spec (`EdgeDecoderHost`, `PMW1`, `#15081`)](./coalesce-spec.md)

---

## 1. Problem Statement & Gap Audit (Build `32` Baseline)

In `apps/psionic-mobile` `0.7.0` build `32`, Standalone iOS Zeratul already boots straight into a 120 Hz zero-WebKit Pure-GPU Metal UI with a real 3-tier agent stack (`S1 Zealot-96M` + `S1.5 Dragoon-300M` + `S2 Qwen3-1.7B Metal` / Cloud `openagents/pq4a`) and a local tool loop (`ZeratulLocalDaemonHost` + `ZeratulMobileToolRuntime`).

However, auditing `ZeratulMobileToolRuntime.swift` exposes **six critical gaps** preventing meaningful codebase interaction on mobile:

1. **Toy Starter Workspace:** `seedStarterWorkspaceIfEmpty()` seeds only two ~10-line markdown files (`README.md`, `notes.md`). Users cannot ask questions about real `OpenAgentsInc/openagents` code out of the box.
2. **No Compressed Repository Representation:** Unpacking 2,000+ loose files into `Documents/Workspaces/` wastes flash I/O, triggers iCloud backup bloat, and scales poorly on mobile.
3. **Hard Traversal & Search Ceilings:** `executeGlob` stops after `60` matches, `executeGrep` stops scanning after `120` files alphabetically (missing >90% of a real monorepo), and `workspaceFileNames()` only reads top-level entries—starving S1 Zealot's file selector.
4. **No Architecture Map, Symbol Index, or Recent Commit Context:** Small on-device models (`1.7B`) and fast cloud models waste turns blindly running `list_dir` and `grep` without a pre-indexed symbol outline or recent commit history (`repo_log`).
5. **No Copy-on-Write Diff / Reset / Patch Semantics:** `write`/`edit` mutate files directly in place with a naive line-index zip diff (no unified context hunks, no whole-workspace `git diff`, no instant reset back to clean base HEAD).
6. **No Low-Request GitHub Repo Loader:** Fetching a GitHub repo via the GitHub Contents REST API requires $O(N)$ HTTP requests (`2,000+` calls, immediately hitting GitHub's `60 req/hr` unauthenticated rate limit).

---

## 2. Architecture: `OARP1` + Wanix-Style CoW Overlay + 1-Request GitHub Sync

### 2.1 Why `OARP1` (OpenAgents Repo Pack v1) Maximizes Compression & Minimizes Jetsam RAM

Measured empirically on `OpenAgentsInc/openagents` (`3fdd8653d0`):

| Subset | Files | Raw UTF-8 | Single-Frame `zstd -19` | Compression Ratio |
| :--- | ---: | ---: | ---: | :---: |
| All tracked text (`<= 512 KiB`) | `5,960` | `99.62 MiB` | `16.63 MiB` | `6.0×` |
| All source + docs (no tests) | `4,882` | `79.73 MiB` | `13.73 MiB` | `5.8×` |
| **Core OpenAgents Demo Pack** (`apps/psionic-*`, `packages/{agent,shared,coalesce,ui}`, `runtime/local`, `protocols`, `docs/{mobile,psionic}`, root guides) | **`~2,100`** | **`~37.4 MiB`** | **`~6.1 MiB`** | **`6.1×`** |

Key design principles:
1. **Extension-Grouped Cross-File Zstd Window:** Files are sorted by `(extension, path)` before concatenation into one payload buffer, allowing Zstandard's sliding window to exploit shared imports, headers, Effect/Swift/Coax idioms across hundreds of files simultaneously.
2. **Zero New Native Dependencies:** Decompressed natively on iOS using our already-shipped, stack-bounded C11 RFC 8878 single-frame Zstd decompressor (`apps/psionic-mobile/native-zstd/pmc_zstd.c`, verified with XXH64 checksum).
3. **`~0 MiB` Dirty Jetsam Overhead via Clean `mmap`:** The decompressed `OARP1` file is cached under `Caches/PsionicRepoPacks/<sha>.oarp1` (`NSURLIsExcludedFromBackupKey = true`) and accessed via read-only `Data(contentsOf:options:.mappedIfSafe)` (`mmap(PROT_READ)`). Clean file-backed pages are evictable by XNU without counting against dirty Jetsam headroom alongside `Zealot-96M`, `Dragoon-300M`, and `Qwen3-1.7B`.
4. **App Store `§2.5.2` & Purity Gate Compliant:** Ships zero `.wasm`, `.dylib`, or `.so` binaries in the IPA (`release.sh` purity check passes untouched) and preserves `0` `WKWebView`s in steady-state `PureGpuZeratulViewController`.

### 2.2 `OARP1` Binary Wire Format (Post-Zstd Decompression)

```text
Offset  Size   Field
------  -----  -----------------------------------------------------------
0       8      Magic: "OARP1\0\0\0"
8       4      headerLen (uint32 little-endian, byte length of UTF-8 JSON header)
12      H      JSON header (UTF-8):
                 {
                   "v": 1,
                   "repo": "OpenAgentsInc/openagents",
                   "branch": "main",
                   "commitSha": "<40-hex>",
                   "shortSha": "<10-hex>",
                   "commitDate": "2026-12-26T...",
                   "recentCommits": [
                     { "sha": "3fdd8653d0", "date": "2026-12-26", "author": "...", "subject": "...", "files": ["..."] }
                   ],
                   "files": [
                     { "p": "path/to/file", "o": <byteOffsetInPayload>, "n": <byteLen>, "l": <lineCount>, "s": ["Sym1", ...] }
                   ]
                 }
12+H    P      Concatenated raw UTF-8 file bytes (zero-copy sliceable via [12+H+o ..< 12+H+o+n])
```

- **Pre-Extracted Symbol Outline (`s[]`):** At pack build time (and during on-device GitHub tarball ingest), a lightweight regex extractor captures up to `16` top-level symbol declarations per file (`export function/class/interface/type/const`, Swift `class/struct/enum/protocol/actor/func`, Coax `fn/struct/type`, C functions, Markdown `#`/`##` headings) so `repo_map` answers architectural queries in `< 1 ms` without opening individual files.
- **Recent Commit Window (`recentCommits[]`):** Captures the **60 most recent commits** (short SHA, ISO date, author, subject, and up to `8` touched paths per commit) in `~12 KiB` raw — eliminating multi-hundred-MB git history while answering *"what changed recently?"* accurately.

### 2.3 Wanix-Inspired Copy-on-Write Overlay Workspace (`RepoPackWorkspace`)

Directly adapting `tractordev/wanix`'s `fs/cowfs` architecture:

```text
Reads:   [CoW Overlay on Disk] -> [Whiteout Tombstones] -> [mmap'd OARP1 Base Pack]
Writes:  Write strictly to Documents/Workspaces/<repoKey>/overlay/<relPath>
Deletes: Remove overlay file (if any) + record path in whiteouts.json (if in Base Pack)
Reset:   Delete overlay/ + whiteouts.json (< 1 ms clean reset to Base HEAD)
Diff:    Compute exact unified diff (with @@ hunk headers & context) across all
         overlay-modified, overlay-added, and whiteout-deleted paths vs. Base Pack
```

- **Strict Path Confinement:** Rejects empty paths, NUL bytes, leading `/` escapes, and `..` segments before touching either the Base Pack map or the CoW Overlay directory.
- **Symlink-Safe Overlay:** Resolves standardized URLs strictly beneath `overlayRoot`.

### 2.4 Minimal-HTTP GitHub Repo Sync (`github_sync`)

To let mobile agents interact with **any** GitHub repository while minimizing HTTP requests:

| Operation | HTTP Requests | Mechanism |
| :--- | :---: | :--- |
| **Boot with Bundled OpenAgents Demo** | **`0`** | Mounts bundled `openagents-demo.oarp1.zst` (`~6 MiB`) directly from `Bundle.main` via `pmc_zstd_decompress` + `mmap`. |
| **Cold Load Any GitHub Repo** (`owner/repo[@ref]`) | **`1`** *(+1 optional commits)* | Single `GET https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>` -> in-process RFC 1952 gunzip (`Compression` `COMPRESSION_ZLIB`) + pure-Swift `ustar`/PAX tar parser -> filters source/docs (`<= 512 KiB`), extracts symbols, compiles local `OARP1` pack in `Caches/PsionicRepoPacks/`, mounts immediately! Optional 2nd `GET /repos/<owner>/<repo>/commits?sha=<ref>&per_page=30` populates `repo_log`. |
| **Incremental Delta Refresh** (`baseSha...ref`) | **`1`** | Single `GET https://api.github.com/repos/<owner>/<repo>/compare/<baseSha>...<ref>` returns new commits + changed file list. For `<= 20` changed files, fetches raw updated files (or applies patch / marks deletions) into a refreshed `OARP1` pack; for `> 20` changed files, falls back to the 1-request `codeload` tarball. |

All GitHub requests support an optional user-supplied `GITHUB_TOKEN` (from Keychain) for private repos and higher rate limits (`5,000 req/hr`), while working completely anonymously for public repos (`OpenAgentsInc/openagents`, etc.).

---

## 3. Upgraded On-Device Agent Tool Surface (`ZeratulMobileToolRuntime`)

| Tool | Role | Improvement Over Build `32` |
| :--- | :--- | :--- |
| **`repo_map`** *(new)* | High-level repo manifest, directory tree summary, and symbol outline (filterable by `path` prefix or `query`) | Lets 1.7B–35B agents orient in `< 1 ms` in 1 tool call |
| **`repo_log`** *(new)* | Recent commit history (`limit`, optional `path` filter) from `OARP1` `recentCommits[]` | Answers *"what changed recently?"* with `0` HTTP calls |
| **`repo_diff`** *(new)* | Full `git diff`-compatible unified patch across all CoW overlay edits/adds/deletes | Real patch export & review across multi-file edits |
| **`repo_reset`** *(new)* | Resets one file or entire CoW overlay back to clean Base Pack HEAD | Instant clean sandbox reset for demos & retries |
| **`github_sync`** *(new)* | Loads or refreshes any GitHub repo (`owner/repo`, `ref`) in `1` tarball HTTP request (or `1` compare delta request) | Full traversal & editing of arbitrary GitHub repos on mobile |
| **`list_dir`** *(upgraded)* | Merges `OARP1` Base + CoW Overlay + whiteouts | Navigates full nested directory tree (`apps/`, `packages/`, `docs/`, etc.) |
| **`read`** *(upgraded)* | Zero-copy `mmap` read from Base or Overlay with 1-based line ranges | Instant `< 0.1 ms` reads of any of 2,000+ OpenAgents files |
| **`glob`** *(upgraded)* | Searches ALL 2,000+ files (removes `60`-file cap), fuzzy-ranked | Never misses deep files in `apps/` or `packages/` |
| **`grep`** *(upgraded)* | Full-repo scan across ALL 2,000+ files (removes `120`-file cap), regex + substring, path-filterable | Real monorepo search in `< 40 ms` directly over `mmap` |
| **`write` / `edit` / `delete`** *(upgraded)* | Writes into CoW Overlay; returns proper unified diff hunks (`@@ -a,b +c,d @@`) | Renders clean inline Metal Diff cards; never corrupts Base Pack |
| **`js_eval`** *(upgraded)* | Sandboxed `JavaScriptCore` with read-only **`repo` Code-Mode API** (`repo.info()`, `repo.list()`, `repo.glob()`, `repo.read()`, `repo.grep()`, `repo.commits()`, `repo.diff()`) | Multi-file programmatic analysis in 1 turn (App Store `§2.5.2` legal) |

---

## 4. Bundled Demo Content & Immediate First-Boot UX

1. **Automated Build-Time Packaging (`apps/psionic-mobile/scripts/build-mobile-repo-pack.mjs`):**
   - Invoked automatically by `apps/psionic-mobile/ios/release.sh` (Step `[2.2/6]`) to snapshot the current `OpenAgentsInc/openagents` `HEAD` into `apps/psionic-mobile/ios/Generated/DemoRepo/openagents-demo.oarp1.zst`.
   - Deterministic, verified with `pmc_zstd` compatibility (`zstd -19 --checksum`), and bundled as an iOS resource in `project.yml`.
2. **Immediate First-Boot Experience (`PureGpuZeratulViewController`):**
   - On launch, `ZeratulMobileToolRuntime` mounts `openagents-demo.oarp1.zst` automatically with `0` network calls.
   - Empty state displays the live repo badge (`OpenAgentsInc/openagents · <N> files · <shortSha>`) plus **3 tappable 1-tap demo chips** (`>= 44 pt` height, Darklit v2 styling):
     1. **`Recent commits`** — summarizes the latest commits in OpenAgents
     2. **`Inspect mobile`** — maps `apps/psionic-mobile` architecture & tools
     3. **`Edit & diff`** — inspects & edits a real file with a live Metal diff card
   - Both **Cloud PQ4A** and **On-Device 3-Tier Zeratul (S1 96M + S1.5 300M + S2 1.7B Metal)** receive the active repo manifest + top-level tree in their system prompt, and S1 Zealot `select` ranks real repo file paths instead of just `["README.md", "notes.md"]`.

---

## 5. Rollout Waves & Verification Criteria

- **Wave R1 (Pack Format & Builder):** `build-mobile-repo-pack.mjs` generates `openagents-demo.oarp1.zst` (`< 8 MiB` compressed, `>= 1,500` real OpenAgents files + `60` recent commits + symbol outlines).
- **Wave R2 (Native iOS `RepoPackWorkspace` & `ZeratulMobileToolRuntime`):** `pmc_zstd_decompress` + clean `mmap` + CoW overlay + whiteouts + unified diff + `repo_map`/`repo_log`/`repo_diff`/`repo_reset`/`github_sync` (pure-Swift gunzip + tar + compare delta) + `js_eval` Code-Mode `repo` bridge.
- **Wave R3 (Zeratul Daemon + Pure-GPU Empty-State Demo Chips):** Wire into `ZeratulLocalDaemonHost` (S1/S1.5/S2 + Cloud PQ4A + shortcuts + suggestions) and `PureGpuZeratulRenderPass` / `PureGpuZeratulInteractionSupport` 1-tap demo chips.
- **Wave R4 (Tests, Release Purity & TestFlight Build `33`):** `RepoPackWorkspaceTests.swift` green, `ZeratulPureGpuTests` `0`-WKWebView invariant preserved, `release.sh` archive + purity checks green, uploaded to TestFlight (`0.7.0` build `33`).
