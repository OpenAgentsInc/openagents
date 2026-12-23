# OpenAgents Mobile OTA Updates — Full History & Forensic `PMU1` Audit (`2025-10` → `2026-12-23`)

- **Parent Index:** [docs/mobile/README.md](README.md)
- **Companion Specs & Audits:** [psionic-code-mobile-spec.md](psionic-code-mobile-spec.md) · [coax-native-audit.md](coax-native-audit.md) · [effect-native-audit.md](effect-native-audit.md) · [historical-apps-and-live-posture.md](historical-apps-and-live-posture.md)
- **Baseline Inspected:** `OpenAgentsInc/openagents` `origin/main` @ **`12cdc075f3`** (`2026-12-23`, iOS TestFlight `0.6.0 (9)`, Android `0.6.0` `versionCode 3`), `#15041` (`b4bc4e8aa6`), and full pre-Nuke / post-Nuke git history (`2025-10-21` → `2026-12-23`).

---

## 1. Executive Verdict

### Can we push an OTA update to TestFlight build `0.6.0 (9)` today?

**NO.**

Even though **`#15041` (`b4bc4e8aa6`) shipped ~6,370 LOC of real, non-placeholder, well-tested OTA machinery** (including a real Ed25519 pinned release key that matches `~/work/.secrets/openagents-release-signing.env`, a mutant-killed `#authority` Coax C11 verifier, a 1,155-LOC heap-scratch C11 RFC 8878 `zstd` decompressor, native `OtaSupervisor.{swift,kt}`, and working Simulator/API-35 E2E tests), **TestFlight build 9 is completely unreachable by OTA** due to **5 concrete blockers**:

| # | Blocker | Severity | Exact Code / Infra Evidence |
| :-: | :--- | :--- | :--- |
| **1** | **No default production `feedUrl` is compiled into iOS Release or Android Release builds.** | **P0 — Hard Block (Requires Build 10)** | `OtaSupervisor.swift:252-259` and `MainActivity.kt:94-98` only read `PSIONIC_OTA_FEED_URL` under `#if DEBUG \|\| targetEnvironment(simulator)` / `BuildConfig.DEBUG`. In Release builds, `state.feedUrl` starts `nil`/`null`, so `MobileWebViewController.swift:44-49` (`guard let ota, ota.statusSnapshot().feedUrl != nil else { return }`) and `MainActivity.kt:131-137` silently no-op on every launch. |
| **2** | **Zero WebUI wiring for `ota.*` RPCs in `apps/psionic-mobile/src/App.ts`.** | **P0 — Hard Block (Requires Build 10)** | `App.ts:1450` calls `boot.markInteractive`, but makes **0 calls** to `ota.getStatus`, `ota.checkAndStage`, or `ota.applyStaged`. There is no Settings update row, no manual feed URL setter, no "Update ready — Reload" pill, and no foreground resume check. Because neither native code nor JS supplies a `feedUrl`, build 9 can never fetch a manifest. |
| **3** | **No live PMU1 OTA feed server or CDN path exists.** | **P0 — Infra Missing** | `https://updates.openagents.com` resolves to `ghs.googlehosted.com` (`192.178.220.121`) and fails TLS handshake (`SSL_ERROR_SYSCALL`). No Cloud Run `oa-updates` service, Cloudflare Worker/R2 route, or GCS prefix is provisioned for PMU1. *(However, `https://releases.openagents.com/` → Cloud CDN `oa-cli-releases-backend` → `gs://openagentsgemini-cli-releases/` IS live and returning HTTP 200 today and can be reused immediately.)* |
| **4** | **`publish-ota.mjs` cannot publish to GCS, R2, or any live OpenAgents host.** | **P0 — Tooling Gap** | `publish-ota.mjs:129-168` assumes an unbuilt HTTP server accepting `HEAD`/`PUT` with `Authorization: Bearer $OA_OTA_PUBLISH_TOKEN` at `<targetUrl>/cas/<sha256>.zst` and `<targetUrl>/latest.pmu1.json`. It has no `gcloud storage cp` / GCS / R2 S3 upload backend, and `apps/psionic-mobile/package.json` defines no `ota:bundle` / `ota:publish` scripts. |
| **5** | **Flat manifest URL breaks multi-runtime compatibility + up-to-date polls record false errors.** | **P1 — Design/Bug** | Both `OtaSupervisor.{swift,kt}` (`<feedUrl>/latest.pmu1.json`) and `publish-ota.mjs` omit `/<channel>/<runtimeFingerprint>/` from the feed URL (violating `psionic-code-mobile-spec.md` §5.2). Any `.coax` or bridge change overwrites the single `latest.pmu1.json` and strands older binaries. Additionally, when `manifest.generation <= activeGen \|\| <= embeddedGen` (normal up-to-date poll), `OtaSupervisor.{swift,kt}:435-479` falls through to Coax rejection and writes a bogus `lastError` on every boot. |

**Bottom line:** You are **~2–3 hours of wiring away** from a genuine, self-hosted `expo-updates` equivalent — **100% of the hard cryptographic, compression, boot-slot, and 2-strike rollback engineering is already built and verified** — but you **must ship TestFlight Build 10** (and Android `versionCode 4`) with a baked-in `releases.openagents.com` feed URL + minimal WebUI hooks before any future JS/CSS change can land over the air.

---

## 2. Chronological History of All Past OpenAgents Mobile OTA Versions (`2025-10` → `2026-12`)

OpenAgents has built **four distinct generations** of mobile OTA updates across 14 months (separated by one no-OTA interregnum), moving progressively from managed Expo cloud → self-hosted Expo protocol → compiled Coax bytecode envelopes → content-addressed `zstd` WebUI bundles.

### 2.1 Master Chronology Table

| Gen | Window | Target Mobile App(s) | Protocol & Delivery Architecture | Hosting & Signing | Proven Live on Phone? | Key Commits / Issues | Why Superseded or Retired |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Gen 1** | `2025-10-21` – `2025-11-05` *(15 days)* | Project Tricoder (`expo/`, Expo RN) | Managed **Expo EAS Update (`expo-updates`)**; `runtimeVersion: { policy: "appVersion" }`; channels `v0.2.0` / `v0.2.1` / `production`; full-screen *"Updating…"* overlay + route restore | Expo Cloud (`u.expo.dev`), EAS-managed | **Yes** (Ep. 192: phone-requested Codex UI edit delivered back to same iPhone via EAS OTA) | `d5f7af50ba`, `2cd65a127d`, `09353e83ae`, `25f3b69a0b`, `5f734044cc`, `e51be0e65a`, `e390b86d8b`, `2bddba7ca2`, `6858569f0f`, `2c93d4b396`, `dc43dde438`, retired `0ee76be67a` | Deleted Expo/RN entirely in `0ee76be67a` (`2025-11-05`) during pivot to Swift-only v0.3 (`ios/`) and Tauri v2 iOS. Also had manual `runtimeVersion` juggling when backporting to TestFlight `0.2.0`. |
| **Gen 2** | `2026-06-13` – `2026-08-05` *(53 days)* | `AutopilotRemoteControl` → `clients/khala-mobile` → `apps/openagents-mobile` (Effect Native Life 1 & Plain RN Life 2) | **Self-hosted `apps/oa-updates`** implementing the **Expo Updates Protocol** (`/<owner>/manifest`, `multipart/mixed` manifest/directive, `/assets/<hash>`, `expo export` reader, Pylon ship-mode classifier via Expo fingerprint) | Own Cloud Run (`oa-updates` @ `updates.openagents.com`), **RSA-SHA256** (`rsa-v1_5-sha256` `expo-signature` SFV header, `oa-updates-codesign-key` secret); assets baked into container image (`--source` rebuild) | **Yes** (TestFlight builds `104`, `127`: Sarah voice, live tool activity, device-link, and owner-recovery OTA receipts in July 2026) | `#4920` (`018085c7e7`, `07389e8611`), `CND-OTA-1..4` (`f3ff57385f`, `6191834273`, `858523ce57`, `c205bd6f6e`, `b1d00c8fb2`, `d538b1cb49`, `b9400a4404`, `fc1dcdaaaa`, `3ae455ee47`), `10743c5447`, `1517ff3642`, retired `#9325` (`afa0ccadeb`) | Retired on `2026-08-05` (`afa0ccadeb`, `#9325`, `-2,889` LOC across 49 files) after Effect Native removal (`017ae3dedb`) and owner decision to eliminate mobile OTA complexity while having zero external mobile users (*"clean all that shit up now"*). Also required full Cloud Run `--source` Docker rebuilds to publish each Expo export. |
| **Gen 3** | `2026-11-13` – `2026-11-15` *(3 days)* | Coax Native iOS (`apps/openagents-ios`, TestFlight builds `1068`–`1085`–`1301`) | **`CNU1` Signed Executable OTA** (`coax/native-updates.md`, `coax.native.package.v1`): `4B "CNU1"` + manifest + `64B` Ed25519 sig over `"Coax Native Package v1\0" \|\| manifest`; 4 identities (`runtimeFingerprint`, monotonic `generation`); **Phase 2A** (`1068–1069`): Coax `.wasm` in `WKWebView`; **Phase 2B** (`1070–1301`): `wasm2js` in Apple `JavaScriptCore` (`JSContext`) driving native UIKit controls; 30s active-foreground soak | Own Cloud Run (`oa-updates` @ `updates.openagents.com`, `/runtimes/<fp>/latest.cnu`), **Ed25519** verified before JSON parse | **Yes** (Live same-binary OTAs proven on TestFlight `1068` gen 1, `1069` OTA 3/4/5, `1070`, `1072` Markdown, `1079`, `1085` gen 2/3 & Usage OTA; fresh-device dedupe verified) | `d9af9af3c8`, `1396aa2b7b`, `1afa7a713c`, `85110425ec`, `e0eed24ed0`, `117bfc679f`, `dcc242e896`, `9bf683055b`, `a6da853fe8`, `c9f4f54f39`, `3605e60a07`, `791a675963`, `94abb1f338`, `760388cfe5`, `5c7f8aa84d`, `63e5787ea4`, `a26c3dfd13`, `fe276ac1c6`, retired `#13645` (`269227265a`, `eeebc5dd17`) | Deleted overnight on `2026-11-15` in `#13645` (`269227265a`, collapsing iOS from `99,036` → `1,788` LOC) when Coax Native pivoted to **JavaScript-free ahead-of-time C11 + pure Metal GPU UI** (`build 1391`), eliminating `JSContext`, `WKWebView`, and `NativeUpdates.swift` so layout/widget work wasn't duplicated across UIKit and GPU. |
| *(None)* | `2026-11-28` – `2026-12-17` *(19 days)* | Hybrid `@effect/ui` `apps/ios` (`1439`–`1466`) & `apps/android` (`v1.0.0-rc1`–`rc15`) | **No mobile OTA.** Served static `apps/web/dist/mobile/` (`~2.7 MB`) over `openagents://app/` and `WebViewAssetLoader`. Only `WebUpdateWatcher.ts` existed for the browser SPA. | None (every UI tweak required a full TestFlight or APK build) | N/A | `0fc2377f4b` (`#14168`), `219b6ace39`, extracted `fb89358cb6` (`#14815`) | Extracted to `OpenAgentsInc/mobile-archive` on `2026-12-17` during Psionic Code refocus. |
| **Gen 4** *(Current)* | `2026-12-23` – present | Psionic Code Mobile (`apps/psionic-mobile`, iOS `0.6.0 (9)`, Android `0.6.0 (3)`) | **`PMU1` Content-Addressed Zstd OTA** (`oa.psionic.mobile.pmu1.v1`): JSON manifest + canonical UTF-8 payload signed by **Ed25519**, `<sha256>.zst` CAS delta blobs (RFC 8878 native C11 `pmc_zstd.c`), `#authority` Coax `ota-policy.coax` admission, 30s `boot.markInteractive` watchdog + 2-strike quarantine, idle live-reload gate | **Unprovisioned** (pinned Ed25519 key IS real & matches `~/work/.secrets/openagents-release-signing.env`; NO default feed URL, NO live CDN endpoint, NO WebUI wiring) | **No** (Simulator XCTest + Android API-35 instrumented test pass against loopback `MockWebServer`; **0 live TestFlight OTAs possible on build 9**) | `#15041` (`b4bc4e8aa6`), spec `e2f4f7e46f` | **Active codebase — blocked on missing default `feedUrl`, WebUI wiring, and GCS/CDN publisher.** |

### 2.2 Detailed Historical Lessons Worth Preserving

1. **Gen 1 (`expo/`, `2025-10`) — Fast UX, fragile version targeting:**
   - Worked cleanly out of the box via `eas update`, including a full-screen *"Updating…"* overlay (`6858569f0f`), post-reload route persistence (`2c93d4b396`), and clearing stuck pairing overlays on WS teardown after OTA reload (`dc43dde438`).
   - Showed the classic Expo friction: backporting to an older TestFlight runtime (`0.2.0` vs `0.2.1`) required temporarily editing `app.json`'s `runtimeVersion` (`e51be0e65a`, `e390b86d8b`, `2bddba7ca2`) and maintaining an iOS-only policy (`25f3b69a0b`).
2. **Gen 2 (`apps/oa-updates`, `2026-06` – `2026-08`) — Proof that owned OTA works on TestFlight, but container-baked publishing is too heavy:**
   - Built in a single-day blitz (`2026-06-13`, `CND-OTA-1..4`) so the autonomous AFK loop could ship mobile updates without Expo cloud (`d6a733ded0`), including an Expo fingerprint classifier (`889fdc48d0`, `#4943`) deciding `ota` vs `rebuild`.
   - Delivered real production OTAs to TestFlight builds `104` and `127` (`10743c5447`, `1517ff3642`) with RSA-SHA256 `expo-signature` verification (`apps/oa-updates/src/code-signing.ts`).
   - **Key operational flaw to avoid repeating:** Publishing an OTA required baking the Expo export into a Docker image and running a full Cloud Run `--source` deploy (`deploy-cloudrun.sh`). Static object storage behind Cloud CDN (`gs://` + immutable CAS blobs + `no-cache` manifest) is vastly faster (seconds vs minutes) and zero-server.
3. **Gen 3 (`CNU1` / Coax Native, `2026-11-13` – `2026-11-15`) — The exact cryptographic and safety design blueprint behind `PMU1`:**
   - Authored in `coax/native-updates.md` (`d9af9af3c8`, 570 LOC), `CNU1` proved four ideas on live TestFlight builds `1068`–`1085`:
     - **Four orthogonal identities** (native build, `runtimeFingerprint`, payload manifest hash, monotonic `generation`).
     - **App Store DPLA §3.3.1 B–C / Guideline 2.5.2 compliance** (zero JIT, zero `.wasm`/`.dylib`/`.so`/`.dex` downloads; JS/HTML/CSS executed by Apple's built-in WebKit/JavaScriptCore).
     - **Per-fingerprint feed routing** (`/runtimes/<fingerprint>/latest.cnu`), allowing build `1069` (WebKit) and build `1070` (UIKit+`JSContext`) to coexist cleanly without clobbering each other's feed.
     - **Content-digest deduplication** (`791a675963`, `94abb1f338`) so identical bundles aren't re-offered.
   - **Why `PMU1` improved on `CNU1`:** `CNU1` shipped whole monolithic `.cnu` packages; `PMU1` splits assets into content-addressed `<sha256>.zst` blobs so unchanged fonts (`PsionicSans`, `PsionicMono`, `Protomolecule` = ~364 KiB) and PNG artwork (~1.12 MiB) are never re-downloaded, cutting routine JS/CSS deltas to ~150–250 KiB compressed.

---

## 3. Forensic Audit of the Current `PMU1` OTA Stack (`#15041` @ `12cdc075f3`)

### 3.1 Component-by-Component Status Matrix

| Layer / File | LOC | Status | Exact Findings |
| :--- | ---: | :--- | :--- |
| **`runtime/local/mobile/ota-policy.coax`** (loaded by `psionic-mobile-core.coax:4`) | 287 | **SHIPPED & WIRED** | `#authority` Coax C11 compiled into `ios/Generated/psionic_mobile_core.{c,h}` and Android `pmc-jni.c`. Exports 8 C11 functions: `pmu_schema_id`, `pmu_admit_asset_path`, `pmu_admit_manifest_paths`, `pmu_verify_and_admit_manifest`, `pmu_verify_and_admit_manifest_with_key`, `pmu_select_boot_slot`, `pmu_should_quarantine_strikes`, `pmu_can_apply_live_reload`. Pins real 32-byte Ed25519 release pubkey `PMU_RELEASE_PUBKEY_32` (`3fdb2d79...c1a9`). Blocks `.wasm`, `.dylib`, `.so`, `.dex`, `.jar`, `..`, absolute paths, and missing `index.html`. |
| **`protocols/proto/mobile/pmu1-manifest-v1.json`** | 39 | **SHIPPED & WIRED** | Golden contract for `oa.psionic.mobile.pmu1.v1`, canonical prefix `pmu1-manifest-v1`, 30s watchdog, 2-strike threshold. Registered in `protocols/proto/registry.json`. |
| **`apps/psionic-mobile/native-zstd/pmc_zstd.{c,h}`** | 1,198 | **SHIPPED & WIRED** | Self-contained heap-workspace C11 RFC 8878 Zstandard single-frame decoder + XXH64 checksum verifier (`< 2 KiB` stack frames, `-Werror=frame-larger-than=262144`). Compiled into both Xcode (`project.yml:36`) and Android CMake (`CMakeLists.txt`). Verified against real Node `zlib.zstdCompressSync` frames on iOS XCTest & Android JVM JNI. |
| **Release Signing Key (`PMU_RELEASE_PUBKEY_32` ↔ `~/work/.secrets/openagents-release-signing.env`)** | — | **REAL (NOT PLACEHOLDER)** | Verified cryptographically via Node `crypto`: `OPENAGENTS_RELEASE_SIGNING_PUBLIC_JWK_X` (`P9steasTKRx6gr9QQlbah4kXm17aAh2wLHLAL-Txwak`, `kid = 2dbe811d19f67528`) **exact-matches** `PINNED_RELEASE_PUBKEY_JWK_X` (`pmu1-format.mjs:15`) and `PMU_RELEASE_PUBKEY_32` (`ota-policy.coax:12-17`), and the private `d` key in `~/work/.secrets/openagents-release-signing.env` derives that exact public key. *(Caveat: private key lives on the local Mac disk; confirm whether it is also backed up in GCP Secret Manager before shipping wide.)* |
| **`apps/psionic-mobile/scripts/finalize-bundle.mjs`** | 115 | **SHIPPED & WIRED** | Stamps `embeddedGeneration: 1`, `runtimeFingerprint` (`a7656691295618a6901aea891dffe91008317f3bc771e2bc78adf0ddf7965739` — verified identical across `dist/manifest.json`, `ios/Generated/WebUI/manifest.json`, and live `computeMobileRuntimeFingerprint(repoRoot)`), and per-file SHA-256 digests into `WebUI/manifest.json` (10 files, `2,902,396` bytes raw). |
| **`apps/psionic-mobile/scripts/{pmu1-format,bundle-ota}.mjs`** | 338 | **SHIPPED (LOCAL CLI ONLY)** | Builds Vite bundle, compresses each file with `zlib.zstdCompressSync` (level 9 + XXH64 checksum) + round-trip decompress check, writes `<outDir>/cas/<sha256>.zst`, signs canonical payload with Ed25519 from `~/work/.secrets/openagents-release-signing.env`, verifies signature round-trip, writes `manifest.pmu1.json`. Works out of the box locally; not wired into `package.json` scripts. |
| **`apps/psionic-mobile/scripts/publish-ota.mjs`** | 213 | **BUILT — NO LIVE TARGET** | Local `--target-dir` atomic copy works and is tested. Remote `--target-url` mode sends raw HTTP `HEAD`/`PUT` with `Bearer $OA_OTA_PUBLISH_TOKEN` to `<base>/cas/<sha256>.zst` and `<base>/latest.pmu1.json`, **which no OpenAgents server implements**. No GCS (`gs://`) or Cloudflare R2 support. Flat URL (no `<channel>/<runtimeFingerprint>`). |
| **iOS Native (`OtaSupervisor.swift`, `MobileWebSchemeHandler.swift`, `MobileWebViewController.swift`, `MobileBridgeHost.swift`)** | ~1,100 | **PARTIALLY WIRED (UNREACHABLE IN RELEASE)** | `OtaSupervisor` IS instantiated on launch (`MobileWebViewController.swift:29`), `selectAndArmBootSlot()` runs on cold start, `MobileWebSchemeHandler` dynamically serves `ota.activeWebRootURL()`, `boot.markInteractive` triggers `ota.markInteractive()` + background `checkAndStage()`, and all 3 `ota.*` RPCs are wired in `MobileBridgeHost.swift:332-378`. **HOWEVER:** `feedUrl` defaults to `nil` in Release builds (`#if DEBUG \|\| targetEnvironment(simulator)` gates `PSIONIC_OTA_FEED_URL`), so Release builds **never** fetch updates. |
| **Android Native (`OtaSupervisor.kt`, `MainActivity.kt`, `MobileBridgeHost.kt`, `PmcNativeBridge.kt`)** | ~1,000 | **PARTIALLY WIRED (UNREACHABLE IN RELEASE)** | Exact symmetric parity with iOS: `OtaSupervisor` instantiated in `MainActivity.onCreate`, `selectAndArmBootSlot()` runs on cold start, `WebViewAssetLoader` serves `otaSupervisor.currentSlotDirectory()` when non-null, `boot.markInteractive` triggers promotion + background `checkAndStage()`, and all 3 `ota.*` RPCs work in `MobileBridgeHost.kt:429-468`. **HOWEVER:** `initialFeedUrl` is gated behind `if (BuildConfig.DEBUG)` (`MainActivity.kt:94-98`), so Release APKs have `feedUrl == null` and never poll. |
| **WebUI (`src/App.ts`, `src/bridge.ts`, `src/entry.ts`, `src/otaSupervisorEngine.ts`)** | ~560 (OTA) | **UNWIRED IN UI** | `App.ts:1450` invokes `boot.markInteractive` on startup. `bridge.ts:1012-1072` only contains browser-fallback mock stubs for `ota.*` (when running outside native WebView, native RPCs pass through to Swift/Kotlin). **`App.ts` NEVER calls `ota.getStatus`, `ota.checkAndStage`, or `ota.applyStaged`.** `otaSupervisorEngine.ts` (477 LOC) is only imported by unit/Tear tests, not by the app runtime (which uses native `OtaSupervisor.{swift,kt}`). |
| **Tests (`pmu1OtaPipeline.test.ts`, `otaSupervisor.tear.ts`, `PsionicMobileCoreTests.swift`, `PsionicMobileUITests.swift`, `PsionicMobileAndroidTest.kt`, `PsionicMobileInstrumentedTest.kt`)** | ~1,050 | **COMPREHENSIVE (LOOPBACK ONLY)** | Strong coverage: Node CAS delta `< 80 KiB` + 2-strike rollback (`pmu1OtaPipeline.test.ts`), Tear `concurrency: 2` MBT with planted-bug oracle (`otaSupervisor.tear.ts`), iOS XCTest (`testPmu1CoaxAuthorityZstdAndTwoStrikeRollbackQuarantine` + 5-cold-launch Simulator UI test `testOtaPmu1StagePromoteAndTwoStrikeRollbackQuarantine`), Android JVM JNI + API 35 `MockWebServer` instrumented test. **None exercise a real remote CDN or Release build config.** |
| **Hosting / CDN / CI (`updates.openagents.com`, `.github/workflows/`, `services/`)** | 0 | **MISSING** | `services/` and `.github/workflows/` do not exist in this repo. `updates.openagents.com` returns TLS `SSL_ERROR_SYSCALL`. Meanwhile, `https://releases.openagents.com/` (`gs://openagentsgemini-cli-releases/`) IS live (`HTTP/2 200`, Google Cloud CDN) and already hosts `psionic-code/` and `desktop/`. |

### 3.2 Strict Separation: Shipped vs. Unwired vs. Spec Discrepancies & Bugs

#### A. Shipped & Wired End-to-End (Works Right Now in Debug/Test)
- `#authority` Coax Ed25519 signature verification (`PMU_RELEASE_PUBKEY_32`), `runtimeFingerprint` equality, monotonic `generation` guard, forbidden extension filter (`.wasm`, `.dylib`, `.so`, `.dex`, `.jar`), path-traversal guard, 2-strike boot-slot selector, and idle live-reload predicate (`runtime/local/mobile/ota-policy.coax`).
- Native C11 RFC 8878 `zstd` decompression + XXH64 verification (`apps/psionic-mobile/native-zstd/pmc_zstd.c`) linked into both iOS and Android binaries.
- Embedded `WebUI/manifest.json` stamping (`finalize-bundle.mjs`) and embedded-blob CAS seeding (`OtaSupervisor.{swift,kt}` reuses unchanged embedded assets like fonts & PNGs directly from the `.app` / APK `assets/WebUI/` without downloading them).
- Cold-launch slot selection (`selectAndArmBootSlot()`) with **0 ms network wait**, dynamic serving from `slots/<gen>/` via `MobileWebSchemeHandler` (iOS) and `WebViewAssetLoader` (Android), `boot.markInteractive` promotion, hard-crash strike accounting (`inFlightBootGeneration`), and 30s watchdog immediate fallback reload + permanent quarantine after 2 strikes.
- Local build & Ed25519 signing CLI (`bundle-ota.mjs`) using the real production key in `~/work/.secrets/openagents-release-signing.env`.

#### B. Built in Code but Unwired / Missing Infra
- **Default Production Feed URL:** Absent in `OtaSupervisor.swift`, `OtaSupervisor.kt`, `MainActivity.kt`, `Info.plist`, and `build.gradle.kts`.
- **WebUI OTA Controls & Lifecycle:** Zero calls to `ota.getStatus`, `ota.checkAndStage`, or `ota.applyStaged` in `App.ts`; no Settings status/check row; no *"Update ready — Reload"* banner/pill; no `visibilitychange` / foreground-resume background poll (only fires once right after `boot.markInteractive` on cold boot).
- **Live CDN / Bucket Hosting & Publisher Backend:** No GCS/R2 upload path in `publish-ota.mjs`, no Cloud CDN path provisioned for `psionic-mobile/ota/`, and no `package.json` CLI wrapper.

#### C. Subtle Bugs & Spec-vs-Code Discrepancies Found During Audit

1. **False `lastError` on every normal up-to-date poll (`OtaSupervisor.swift:435-479`, `OtaSupervisor.kt:348-427`, `otaSupervisorEngine.ts:335-343`):**
   - Look at `OtaSupervisor.swift:435-452`:
     ```swift
     if manifest.generation <= embeddedGeneration || manifest.generation <= activeGen || manifest.generation == currentStagedGen {
         if manifest.generation == currentStagedGen && manifest.generation > activeGen {
             return OtaStageOutcome(updated: false, ...)
         }
     }
     ```
   - When the app is **already up to date** (`manifest.generation == embeddedGeneration` or `manifest.generation == activeGen`), the inner `if` does NOT match! Execution falls through to `verifyWithCoaxAuthority`, which rejects `generation <= embedded_gen || generation <= active_gen`, throws `OtaSupervisorError.rejectedByAuthorityPolicy`, and writes a scary error into `state.lastError` on **every single up-to-date launch**.
   - **Fix:** Early-return `OtaStageOutcome(updated: false, ...)` (with `lastError = nil`, `lastCheckedAt = now`) whenever `manifest.generation == max(embeddedGeneration, activeGen, currentStagedGen)` *after* verifying `manifest.runtimeFingerprint == runtimeFingerprint` (or still reject genuine downgrades `< max(...)` only if desired, though returning `updated: false` for `<=` on a valid signed manifest is standard `expo-updates` behavior).
2. **Flat Feed URL Breaks Multi-Runtime Coexistence (`OtaSupervisor.swift:848-864`, `OtaSupervisor.kt:325-326`, `publish-ota.mjs:156`):**
   - `psionic-code-mobile-spec.md` §5.2 specifies `/v1/pmu/<platform>/<channel>/<runtimeFingerprint>/latest.pmu` so older installed binaries keep getting compatible OTAs after a newer binary changes `.coax` or `mobile-bridge-rpc-v1.json`.
   - Current code fetches `<feedUrl>/latest.pmu1.json` with a flat `cas/` sibling. Changing a single line of `runtime/local/mobile/*.coax` changes `runtimeFingerprint`, and publishing the new `latest.pmu1.json` immediately breaks OTA for every user still on the previous TestFlight build.
   - **Fix:** Resolve manifest at `<baseUrl>/<channel>/<runtimeFingerprint>/latest.pmu1.json` while keeping content-addressed blobs shared at `<baseUrl>/cas/<sha256>.zst` (immutable `Cache-Control: public, max-age=31536000, immutable`).
3. **JSON Parsed Before Ed25519 Verification (Spec §5.2 Drift):**
   - `psionic-code-mobile-spec.md` §5.2 claims a binary `"PMU1"` envelope where `#authority` Coax verifies the Ed25519 signature over raw UTF-8 manifest bytes *before* JSON parsing.
   - Actual `#15041` code sends plain JSON (`latest.pmu1.json`), parses it in Swift (`JSONDecoder`) / Kotlin (`JSONObject`) *first*, reconstructs a 5-column canonical string (`pmu1-manifest-v1\n...`), and passes that reconstructed string + parsed `generation` / `runtimeFingerprint` to Coax. Coax never inspects `canonical_msg` to prove `generation`/`manifest_fp` came from inside the signed bytes. While the host is trusted Swift/Kotlin code (not an attacker), parsing untrusted network JSON before signature check slightly widens the pre-auth attack surface and diverges from the spec.
4. **Immediate Promotion on `boot.markInteractive` (`OtaSupervisor.swift:294-317`, `App.ts:1450`):**
   - `App.ts:1450` fires `boot.markInteractive` at the very start of `BootMobileCommand` (even *before* `document.fonts.load(...)` and initial mount completion), and `OtaSupervisor.{swift,kt}` immediately promotes `staged_ota` → `active_ota` and cancels the 30s watchdog.
   - If a broken JS bundle fires `BootMobileCommand` and then throws an unhandled exception 100 ms later during initial render/hydration, it will already be promoted to `active_ota` and will **not** roll back!
   - **Fix:** Move `boot.markInteractive` to fire *after* root mount + first `requestAnimationFrame` + fonts check (and/or add an unhandled `window.onerror` / `unhandledrejection` guard during the first few seconds after boot).
5. **No CAS Cache Garbage Collection:**
   - `OtaSupervisor.{swift,kt}` deletes superseded `slots/<oldGen>/` directories, but **never prunes orphaned files in `cas/<sha256>`**. Over dozens of OTA generations, stale JS/CSS blobs accumulate in `Application Support/PsionicOTA/cas/` indefinitely.
6. **File-Copy Instead of Hardlink/Clonefile for Slot Materialization:**
   - `OtaSupervisor.{swift,kt}` copies every raw asset from `cas/<sha256>` into `slots/<gen>/<relPath>` (duplicating ~2.9 MB per slot instead of APFS `clonefile` / POSIX hardlink). Not a blocker at 2.9 MB, but worth noting if bundle size grows.
7. **`OtaSupervisor.swift` & `OtaSupervisor.kt` Allow Cleartext `http://` Feed URLs in Release:**
   - `OtaSupervisor.swift:852` permits `scheme == "https" || scheme == "http" || scheme == "file"` unconditionally (not gated behind `#if DEBUG`). While Ed25519 prevents tampering, enforcing `https` in Release builds prevents MITM downgrade/availability attacks and matches App Store ATS hygiene.

---

## 4. Head-to-Head Parity Matrix vs. `expo-updates` / EAS Update

| Capability | `expo-updates` + EAS Update | Current `PMU1` (`12cdc075f3`) | Gap Assessment & Effort |
| :--- | :--- | :--- | :--- |
| **Zero-rebuild JS/CSS delivery** | Yes (seconds via `eas update`) | Built locally, **unwired in Release** | **P0 (~2–3h):** Add default `releases.openagents.com` URL + WebUI + GCS publish + ship Build 10. |
| **Cryptographic code signing** | Optional RSA-SHA256 (`expo-signature`) | **Mandatory Ed25519** in `#authority` Coax C11 (`PMU_RELEASE_PUBKEY_32`, real key provisioned) | **PMU1 wins** (fail-closed by default, modern Ed25519, zero JS parser in Coax key pin). |
| **Delta / CAS asset deduplication** | Content-addressed per-asset hashes (skips unchanged assets) | **Built & tested:** `<sha256>.zst` CAS + embedded bundle seeding (unchanged fonts/PNGs never re-fetched) | **Parity (PMU1 has superior zstd compression).** |
| **Bundle compression** | gzip/brotli HTTP transfer | **RFC 8878 `zstd` level 9** + XXH64 checksum, native C11 `pmc_zstd.c` | **PMU1 wins** (smaller deltas on JS/CSS). |
| **Native runtime compatibility (`runtimeVersion` / fingerprint)** | First-class `runtimeVersion` / `@expo/fingerprint` routing per channel | `runtimeFingerprint` verified inside manifest, **but URL is flat** (`latest.pmu1.json` clobbers older runtimes) | **P0 (~30m):** Route `<base>/<channel>/<runtimeFingerprint>/latest.pmu1.json`. |
| **Channels / Branches (`prod`, `beta`, `canary`)** | First-class channels mapped to branches; instant channel switch | **Missing** (single flat feed URL) | **P0 (~30m):** Bake default channel (`prod` / `beta`) into URL path; optional Settings switcher in P1. |
| **Staged rollout % (e.g., 5% → 25% → 100%)** | Built-in `rolloutPercentage` directive & branch-to-branch rollout | **Missing** | **P1 (~2h):** Add optional `rolloutPercent` (`1..100`) to manifest + deterministic SHA-256 `(deviceInstallId, generation) % 100` gate in `ota-policy.coax`. |
| **Instant CLI publish UX** | `eas update --branch prod --message "..."` | Multi-step manual `node scripts/bundle-ota.mjs ...` + broken `--target-url` | **P0 (~1h):** One-command `pnpm --dir apps/psionic-mobile ota:publish --channel prod`. |
| **Instant rollback CLI** | `eas update:republish` / `rollBackToEmbedded` directive | **Missing** (must manually re-bundle & sign as `generation + 1`) | **P1 (~1h):** `ota:rollback --channel prod --to-gen <G>` re-signs prior manifest as `N+1` (or supports signed `rollbackToEmbedded` directive). |
| **Crash-loop protection & rollback** | Automatic fallback to embedded/prior update if native crash before JS launch | **Built & tested on Sim/API-35:** 30s `boot.markInteractive` watchdog + hard-crash `inFlightBootGeneration` strike + 2-strike permanent quarantine | **Parity** (after moving `boot.markInteractive` post-mount/first-paint). |
| **Safe-boundary live reload UX** | `Updates.reloadAsync()` (app decides when) | Native `pmu_can_apply_live_reload` gate built, **but zero UI pill / trigger in `App.ts`** | **P0 (~1h):** Wire `ota.checkAndStage` + idle reload pill + Settings card in `App.ts`. |
| **Foreground / periodic update checks** | `ON_LOAD`, `ON_ERROR_RECOVERY`, foreground resume, manual `checkForUpdateAsync()` | Only fires once after `boot.markInteractive` on cold launch | **P0 (~30m):** Also check on app foreground resume (throttled e.g. 5 min) + manual "Check for updates" tap. |
| **Telemetry & rollout observability** | EAS dashboard: adoption counts per update ID, failure/rollback visibility | **Missing** (state stays local on device in `state.json`) | **P2 (~2h):** Optional lightweight Cloud Run / GCS beacon or `/api/v1/mobile/ota-heartbeat` reporting `(appVersion, runtimeFingerprint, activeGen, quarantinedGens)`. |
| **Cost & vendor lock-in** | Expo EAS subscription / MAU limits | **$0 marginal cost** on existing Google Cloud Storage + Cloud CDN (`releases.openagents.com`) | **PMU1 wins.** |
| **App Store 2.5.2 / Play Store compliance** | Compliant (JS/assets only) | **Compliant & enforced in Coax** (hard-refuses `.wasm`, `.dylib`, `.so`, `.dex`, `.jar`; WebKit/WebView JS only) | **Parity (stricter enforcement in PMU1).** |

---

## 5. Concrete Action Plan: Fastest Path to a Working `expo-updates` Equivalent Today

### Key Infra Insight: Zero New Hosting Required

You do **not** need to revive `apps/oa-updates` on Cloud Run or debug `updates.openagents.com` TLS. OpenAgents **already operates a live, public Google Cloud CDN + GCS release bucket**:

- **Public CDN Origin (verified `HTTP/2 200` today):** `https://releases.openagents.com/`
- **Backing GCS Bucket:** `gs://openagentsgemini-cli-releases/` (`oa-cli-releases-backend`, already used by `apps/psionic-code/scripts/publish-npm.ts` and `apps/desktop/publish-gcs-release.sh`)

Using a clean namespace inside that bucket gives instant, globally cached, zero-server OTA hosting:

```text
https://releases.openagents.com/psionic-mobile/ota/
├── cas/
│   └── <sha256>.zst                                  # Cache-Control: public, max-age=31536000, immutable
└── <channel>/                                        # prod | beta | canary
    └── <runtimeFingerprint>/
        ├── latest.pmu1.json                          # Cache-Control: no-cache, max-age=0, must-revalidate
        └── manifest.<generation>.pmu1.json           # Immutable audit history for rollback
```

---

### Phase 0 — Ship Live OTA Today (~2.5 hours, Unlocks Build 10 Permanently)

#### Step 1: Wire Default Production Feed URL + Per-Fingerprint Routing + Fix Up-To-Date Bug (`iOS` & `Android`)
- **Files:**
  - `apps/psionic-mobile/ios/Sources/OtaSupervisor.swift`
  - `apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/OtaSupervisor.kt`
  - `apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MainActivity.kt`
  - `apps/psionic-mobile/src/otaSupervisorEngine.ts`
- **Changes:**
  1. Define default production base URL `https://releases.openagents.com/psionic-mobile/ota` and default channel `prod` (overridable via `Info.plist` `PSIONIC_OTA_CHANNEL` / `BuildConfig.OTA_CHANNEL` for beta/canary, and `PSIONIC_OTA_FEED_URL` in Debug).
  2. Resolve manifest URL as:
     - If `feedUrl` ends in `.json`, use verbatim (preserves existing loopback/Simulator tests).
     - Otherwise resolve `<baseUrl>/<channel>/<runtimeFingerprint>/latest.pmu1.json` and resolve CAS blobs from `<baseUrl>/cas/<sha256>.zst` (falling back to `<manifestDir>/cas/<sha256>.zst` when `feedUrl` ended in `.json`).
  3. **Fix up-to-date false error:** In `performCheckAndStage` (Swift line 435, Kotlin line 348, TS line 335), when `manifest.generation <= max(embeddedGeneration, activeGen)` (and `manifest.runtimeFingerprint == runtimeFingerprint`), return `updated: false` with `lastError = nil` instead of falling through to Coax rejection.
  4. In Release builds (`#if !DEBUG` / `!BuildConfig.DEBUG`), require `https` scheme for `feedUrl`.

#### Step 2: Wire Minimal OTA UX + Post-Mount `boot.markInteractive` in WebUI
- **Files:**
  - `apps/psionic-mobile/src/App.ts`
- **Changes:**
  1. Move `invokeMobileBridgeRpc("boot.markInteractive", ...)` to execute **after** initial root mount + fonts check + first `requestAnimationFrame` (so a bundle that crashes during initial render does not prematurely self-promote).
  2. On app startup (after boot) and on `document.visibilitychange` (`visible`, throttled to every 5 minutes), call `ota.checkAndStage()` silently; when `otaStage.updated === true` (or `ota.getStatus()` reports `stagedGeneration > Math.max(embeddedGeneration, activeGeneration)`), render a compact Arcade/Darklit **"Update ready · Reload"** pill that calls `ota.applyStaged({ voiceActive, turnActive, approvalPending, hasUnsentDraft })`.
  3. Add a compact **Updates** row in the Hosts/Settings drawer showing `Gen <serving>` + short `runtimeFingerprint` + **"Check for updates"** button (calling `ota.getStatus` / `ota.checkAndStage` / `ota.applyStaged`) so you can trigger and verify an OTA in one tap on your physical iPhone.

#### Step 3: Add GCS Upload Backend + One-Command CLI (`ota:publish`)
- **Files:**
  - `apps/psionic-mobile/scripts/publish-ota.mjs`
  - `apps/psionic-mobile/package.json`
- **Changes:**
  1. Add `--gcs-bucket <gs://openagentsgemini-cli-releases/psionic-mobile/ota>` and `--channel <prod|beta|canary>` options to `publish-ota.mjs`:
     - Auto-compute next `generation` if `--generation auto` is passed (fetch current `<channel>/<fp>/latest.pmu1.json` from GCS, increment `generation + 1`, default `2` if none exists).
     - Upload only missing `cas/<sha256>.zst` blobs via `gcloud storage cp --cache-control="public, max-age=31536000, immutable" --content-type="application/zstd"` (checking existence via `gcloud storage ls`).
     - Upload `manifest.<gen>.pmu1.json`, then atomically overwrite `<channel>/<fp>/latest.pmu1.json` with `--cache-control="no-cache, max-age=0, must-revalidate" --content-type="application/json; charset=utf-8"`.
  2. Add scripts to `apps/psionic-mobile/package.json`:
     ```json
     "ota:bundle": "node scripts/bundle-ota.mjs",
     "ota:publish": "node scripts/publish-ota.mjs --gcs-bucket gs://openagentsgemini-cli-releases/psionic-mobile/ota --channel prod"
     ```
     *(Or a unified `scripts/ota-push.mjs` that runs `bundle-ota` + `publish-ota` in one command, mirroring `eas update`.)*

#### Step 4: Ship TestFlight Build 10 & Prove Live Physical-iPhone OTA
1. Bump `CURRENT_PROJECT_VERSION` to `"10"` in `apps/psionic-mobile/ios/project.yml` (and `versionCode = 4` in `apps/psionic-mobile/android/app/build.gradle.kts`).
2. Run verification gates:
   ```sh
   ./vendor/coax/coax/bin/coax test runtime/local/mobile/psionic-mobile-core.coax --library
   pnpm --dir apps/psionic-mobile check && pnpm --dir apps/psionic-mobile test
   apps/psionic-mobile/ios/release.sh /tmp/psionic-ios-build10
   ```
3. Install **TestFlight Build 10** on physical iPhone.
4. Make a visible UI tweak in `apps/psionic-mobile/src/App.ts` (without touching `.coax` or `mobile-bridge-rpc-v1.json`) and push **Generation 2** live in `< 15 seconds`:
   ```sh
   pnpm --dir apps/psionic-mobile ota:publish --channel prod --generation 2
   ```
5. Reopen Psionic Code on the iPhone → tap **"Update ready · Reload"** (or background/relaunch) → confirm Generation 2 renders immediately with zero Xcode rebuild and zero TestFlight wait.

---

### Phase 1 — Operational `expo-updates` Parity (Next Sprint)

1. **Back up the Ed25519 signing key in GCP Secret Manager:** Store `~/work/.secrets/openagents-release-signing.env` (`kid = 2dbe811d19f67528`) in GCP Secret Manager (`openagentsgemini`) alongside the Desktop update key (`oa-update-sign-ed25519-seed-hex`) so CI or any authorized machine can publish OTAs and a laptop loss never strands installed phones.
2. **Staged rollout percentage (`rolloutPercent`):** Add optional `rolloutPercent` (`1..100`) to `pmu1-manifest-v1.json` + canonical signed payload + deterministic bucket check in `ota-policy.coax` (`sha256(installId + ":" + generation)[0..3] % 100 < rolloutPercent`).
3. **One-command rollback (`ota:rollback`):** Fetch `manifest.<targetGen>.pmu1.json` from GCS, bump `generation` to `currentGen + 1`, re-sign with Ed25519, and publish `latest.pmu1.json` (plus optional signed `rollbackToEmbedded: true` directive).
4. **CAS garbage collection:** After `markInteractive()` promotes a generation, sweep `cas/` and delete any blob whose SHA-256 is not referenced by `embedded`, `activeGeneration`, or `stagedGeneration`.
5. **Channel switcher in Settings (Dev/Internal builds):** Allow switching between `prod`, `beta`, and `canary` without a binary rebuild.

---

### Phase 2 — Hardening & Fleet Observability

1. **Sign raw manifest JSON bytes before native JSON parse:** Wrap `latest.pmu1.json` or ship a detached `latest.pmu1.sig` / `"PMU1"` binary envelope so `ota-policy.coax` verifies Ed25519 over the exact network bytes before Swift/Kotlin parses JSON (closing the spec §5.2 gap).
2. **CI auto-OTA on `main`:** When a commit touches `apps/psionic-mobile/src/` or `packages/ui/` without changing `runtimeFingerprint`, automatically publish to the `beta` channel on `releases.openagents.com` and post the delta KiB + generation receipt on the PR.
3. **Adoption & quarantine telemetry:** Add a minimal, privacy-preserving opt-in beacon reporting `(platform, appVersion, runtimeFingerprint, activeGeneration, quarantinedGenerations)` so a bad OTA triggering 2-strike rollbacks alerts the team automatically.

---

### Owner / Infra Checklist Before First Live Push

- [ ] Confirm `gcloud storage ls gs://openagentsgemini-cli-releases/` write permissions from your workstation (same credentials used by `apps/desktop/publish-gcs-release.sh` and `apps/psionic-code/scripts/publish-npm.ts`).
- [ ] Confirm `https://releases.openagents.com/psionic-mobile/ota/...` respects `Cache-Control: no-cache` on `latest.pmu1.json` through Cloud CDN (`oa-cli-releases-backend`) — if Cloud CDN has a forced minimum TTL override on that backend bucket, configure `CACHE_ALL_STATIC` / `USE_ORIGIN_HEADERS` or add a `?t=` / `Cache-Control: no-store` check during first live smoke test.
- [ ] Back up `~/work/.secrets/openagents-release-signing.env` (`OPENAGENTS_RELEASE_SIGNING_PRIVATE_JWK_D`, `kid = 2dbe811d19f67528`) into GCP Secret Manager (`openagentsgemini`) before broad TestFlight rollout.
- [ ] Ship **TestFlight Build 10** (`0.6.0 (10)`) after Phase 0 Steps 1–3 land.
