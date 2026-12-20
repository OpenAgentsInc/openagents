# Episode Video Production Runbook (Darklit v2 · Psionic Typeface · Sovereign Agents)

End-to-end engineering runbook for producing OpenAgents episode videos like **Episode 307** (Psionic Code launch + tour) and **Episode 310** (Bitcoin/Lightning/Spark wallet build, Storybook UI showcase, live agent-driven `psionic-code` TUI, and live mainnet Sovereign Agents consultation fronted by Sarah).

Every command, layout measurement, voice setting, and QA gate below was battle-tested on Apple Silicon macOS and eliminates the specific failure modes hit during Episodes 307 and 310 (broken DOM terminal scrollbars, clipped Storybook stories, TTS brand mispronunciations, ASR caption drift, single-threaded Chromium bottlenecks, and loudness jumps at Part 1 → Part 2 seams).

---

## 0. Non-Negotiable Rules & Output Layout

- **Fonts — Psionic Typeface ONLY:** Use `Psionic Sans` for UI chrome/headlines/captions and `Psionic Mono` for code, terminals, event IDs, and badges (`docs/design/psionic-typeface/fonts/{PsionicSans-Variable.woff2,PsionicMono-Variable.woff2}`). Always verify `document.fonts.check(...)` before capturing frame `0`.
- **Darklit v2 palette (`docs/design/DESIGN-BIBLE.md`):**
  - Pure `#000000` canvas ground (`#0A0A0F` / `rgba(10,10,15,0.90)` cards, `#2A2A32` 1.5 px stage bezel).
  - Primary ink `#F5F5F7`, secondary `#A1A1A6`, muted `#78787E`.
  - Semantic accents: `#4ADE80` (live/verified/Alice), `#93C5FD` (Bob/commands/rail values), `#F59E0B` (Carol/red-team/warnings).
  - Ring/circle bullets (`○` / `●`) only — zero `■` bullets, zero ALL-CAPS chrome labels.
- **Standard end card (`4.0 s`):** Pure `#000000` background, top badge `○ Psionic Code · Free & local` (minimum pill width `376 px` so `"local"` never pinches), headline **`Learn more at openagents.com`** (never `"Download at openagents.com"` — npm is the install channel), and terminal pill **`$ npx psionic-code@latest`**.
- **Real evidence & accurate rail terminology:** Never fabricate Nostr event IDs, balances, or terminal output. Always describe payments and balances as **Bitcoin sats** with **Spark as the Layer-2 rail** (e.g., *"Bitcoin sats over Spark"*, *"Bitcoin · Spark L2"*) — never *"Spark satoshis"*. Route 100% of Google/Gemini inference through `https://openagents.com/api/v1` (never direct Google API keys).
- **File boundaries:** Keep raw Loom downloads, transcripts, `.cast` files, and rendered MP4 drafts under `~/Desktop/<episode>/` (and intermediate scratch scripts/chunks in your agent scratch directory). **Never commit raw video, audio, or secret files to Git.**

### Master Canvas Geometry (`1920×1080 @ 30 fps`)

| Region | Rect (`x, y, w × h`, radius) | Purpose |
| --- | --- | --- |
| Top Stage Rail | `y = 36` | Beat number (`○ 01`), beat title (`Psionic Sans`), technical metadata (`Psionic Mono`), episode tag right-aligned |
| Primary Product Stage | `53, 66, 1286 × 870`, `r = 18` | Native `1286×870 @ 30 fps` Storybook or WebGL TUI footage; 80% black scrim overlays (`rgba(0,0,0,0.84)`) when presenting bullets, quotes, or ledgers |
| Speaker Card | `1380, 156, 490 × 618`, `r = 18` | Founder video crop, Sarah studio portrait / talking-head clip (`live narration` pill + reactive EQ bars), or live Sovereign Agent 2-of-3 FROST orbital card |
| Caption Strip | `y = 1004` (centered under stage) | Word-synced active/upcoming captions in `Psionic Sans` |

---

## 1. Prerequisites & Credentials

Verify tools and non-committed local credentials before starting:

- **Tools:** `ffmpeg` (with `h264_videotoolbox`), `ffprobe`, `node` (v24+, for built-in global `WebSocket`), `yt-dlp` (Loom downloads), `asciinema` (or Node PTY capture), Google Chrome (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`).
- **GCP Speech & TTS auth:** Always set `CLOUDSDK_CONFIG=~/work/.secrets/gcloud-sa-config` when calling `gcloud auth print-access-token` or `gcloud config get-value project`. Bare `gcloud` without `CLOUDSDK_CONFIG` fails or hits the wrong project.
- **OpenAgents API & Sovereign Trio state:**
  - OpenAgents Cloud token: `~/.openagents/psionic-code/auth.json`
  - Mainnet Sovereign Trio recovery state: `~/.openagents/sovereign-mainnet/trio-recovery.json`
  - Local Psionic Code self-custodial wallet: `npx psionic-code@rc wallet balance` (macOS Keychain-backed BIP-39 / Spark mainnet).
- **Never print, log, or commit** any secret file contents.

---

## 2. Phase 1 — Founder Loom Ingest, Transcription & Part 1 Cut

1. **Download HD Loom into `~/Desktop/<ep>/`:**
   ```sh
   mkdir -p ~/Desktop/<ep>
   yt-dlp -f "bestvideo+bestaudio/best" --merge-output-format mp4 \
     -o "~/Desktop/<ep>/%(title)s.mp4" "<LOOM_URL>"
   ```
2. **Transcribe with word-level timestamps (`chirp_3`):**
   - Extract 16 kHz mono WAV (`ffmpeg -nostdin -y -i raw.mp4 -ac 1 -ar 16000 -c:a pcm_s16le audio16k.wav`) and chunk into ≤50 s slices for `https://us-speech.googleapis.com/v2/projects/$PROJECT/locations/us/recognizers/_:recognize` (`model: "chirp_3"`, `enableWordTimeOffsets: true`, `enableAutomaticPunctuation: true`).
   - Save `<ep>-transcript.json` (exact word timestamps) and `<ep>-transcript.md` (human-readable timestamped transcript).
3. **Cut dead air & add `30×` time-lapse segments:**
   - Trim opening dead air before the first spoken word and trailing silence after the chosen handoff line (e.g. *"So, let's skip ahead."*).
   - For long autonomous build waits, slice out the waiting span, accelerate via `setpts=PTS/30`, and composite a looping Psionic-font pill (`○ ▶▶ 30× | Time-lapse`) in the corner.
   - **Performance tip:** Use `-hwaccel videotoolbox` and `-c copy` lossless slicing for untouched spans, and `-c:v h264_videotoolbox -b:v 10M` only for re-encoded/overlaid segments so Part 1 cuts finish in seconds rather than minutes.
   - Normalize Part 1 audio to **`-16.0 LUFS / -1.5 dBTP`, stereo 48 kHz AAC** (`loudnorm=I=-16:TP=-1.5:LRA=11`) so the transition into Part 2 has zero volume jump.

---

## 3. Phase 2 — Live Sovereign Agent Consultation (Mainnet NIP-SOV + Spark)

Whenever an episode introduces or consults **Alice, Bob, and Carol** (or other Sovereign Agents), run a real paid mainnet tick and publish/verify every receipt:

1. **Check & top up agent balances (zero-fee Spark):**
   ```sh
   npx psionic-code@rc wallet balance
   # Pass --yes in non-interactive runs to confirm the 0-sat Spark quote:
   npx psionic-code@rc wallet send <AGENT_SPARK_ADDRESS> 100 --yes
   ```
2. **Run a live paid consultation tick in an ephemeral worktree:**
   - Use the canonical Sovereign Trio runner (`packages/agent/src/sovereign/index.ts`, currently anchored at commit `78de94f355` until merged to `main`) in a temporary worktree with automatic cleanup:
     ```sh
     git worktree add ../oa-sov-consult 78de94f355
     trap 'git worktree remove --force ../oa-sov-consult' EXIT
     ```
   - Prompt each agent to speak concisely (2–3 sentences, natural spoken cadence) for the episode, paying `100 sats/tick` per agent to the live NIP-90 Compute DVM (`google/gemini-4-carbon` via `https://openagents.com/api/v1`).
3. **Save & audit `trio-consultation.json`:**
   - Capture each agent's verbatim `text`, FROST-signed `kind:1` `noteEventId`, `npub`, Taproot treasury address (`bc1p...`), Spark payment ID, and post-tick balance.
   - Verify exact satoshi conservation across all wallets + DVM (`0` sats lost to fees) before scripting the closing ledger.

---

## 4. Phase 3 — Capture Native Product Footage (`1286×870 @ 30 fps`)

All stage footage is captured natively at **`1286×870 @ 30 fps`** so it drops straight into the rounded stage window (`53, 66, 1286×870`) with zero scaling blur.

### 4A. Live Storybook UI Components (`https://storybook.openagents.com`)

- Wallet kit sources live in `packages/ui/src/wallet/*.stories.ts` (e.g., `WalletBalanceCard`, `WalletReceivePanel`, `WalletSendApprovalCard`, `WalletHistoryList`, `WalletSpendPolicyCard`, `WalletWorkspacePanel`).
- Load each story directly via its iframe URL in headless Chromium (`--headless=new --window-size=1286,870 --force-device-scale-factor=1`):
  ```text
  https://storybook.openagents.com/iframe.html?id=<storyId>&viewMode=story
  ```
- **Critical centering fix:** Full-width Storybook stories clip on the left when zoomed. Before capturing frames, inject CSS/style on `#storybook-root`:
  ```js
  document.documentElement.style.background = "#000000";
  document.body.style.background = "#000000";
  document.body.style.display = "flex";
  document.body.style.alignItems = "center";
  document.body.style.justifyContent = "center";
  document.body.style.minHeight = "100vh";
  const root = document.getElementById("storybook-root");
  root.style.width = "fit-content";
  root.style.maxWidth = "720px";
  ```
- Inspect one QA PNG per story before assembling `storybook-wallet.mp4`.

### 4B. Live Psionic Code TUI (`npx psionic-code@rc` / `@latest`)

Capture two complementary clips:

1. **Interactive modal tour (`tui-wallet-modal.cast` → `tui-wallet-modal.mp4`):** Launch real `npx psionic-code@rc` in a PTY, verify the live `₿ <N> sats` footer rail pill, type `/wallet`, and `Tab` cleanly through all 5 tabs (`Overview`, `Receive`, `Send / Withdraw`, `History`, `Agent Policy`).
2. **Agent-driven live workflow (`tui-sov-nips.cast` → `tui-sov-nips.mp4`):** Drive real `npx psionic-code@rc` with a prompt that executes native wallet tools (`wallet_balance`, `wallet_history`) AND queries `wss://relay.openagents.com` via a small Node script (use **Node 24's built-in global `WebSocket`** + inline bech32 `npub` decoder so scratch scripts have zero `npm install` dependency on `ws`), streaming a live markdown summary of `kind:38000`, `kind:38004`, `kind:1`, and NIP-90 anchors inside the TUI.

**Critical terminal renderer rule (fixes broken dashed scrollbars):**
- Render `.cast` playback inside headless Chromium using **`xterm.js` + `@xterm/addon-webgl`** with `customGlyphs: true`, pure `#000000` background, and `Psionic Mono` loaded from `docs/design/psionic-typeface/fonts/PsionicMono-Variable.woff2`.
- **Never use the default DOM xterm renderer** — it renders box-drawing vertical scrollbar glyphs as broken dashed artifacts.
- Inspect QA stills of both modal and streaming states before compositing.

---

## 5. Phase 4 — Sarah Spokesperson & Multi-Voice Narration

### Canonical Sarah Face (Never Generate an Unrelated Face)

Sarah already has an established public identity (`4e8ff27cb4^:docs/sarah/sarah-direction.json`, archived master still at `~/.openagents/sarah-mvp/2026-11-23-real/Sarah.png`, `1456×816`). **Every Sarah visual — static Darklit B&W portrait or lip-synced video — MUST derive from that canonical `Sarah.png`.**

To produce the Darklit high-contrast monochrome portrait crop (`980×1236`, `2×` retina for the `490×618` speaker card):

```sh
ffmpeg -nostdin -y -loglevel error \
  -i ~/.openagents/sarah-mvp/2026-11-23-real/Sarah.png \
  -vf "crop=647:816:404:0,scale=980:1236:flags=lanczos,format=gray,eq=contrast=1.18:brightness=-0.04:gamma=0.95,vignette=PI/4.5,format=rgb24" \
  sarah-canonical-bw.png
```

### Canonical Voice Cast (`gemini-2.5-pro-tts`)

| Speaker | Persona / Source | Gemini TTS Voice | Pacing (`atempo`) | Visual Slot |
| --- | --- | --- | --- | --- |
| **Sarah** | `SARAH_CANONICAL_SOUL` (`packages/voice/src/sarahSoul.ts`) + `sarah-direction.json` | `Sulafat` (`speakingRate: 0.98`) | `1.00` | Canonical `Sarah.png` Darklit B&W crop (`490×618`) or Pruna lip-sync |
| **Alice** | Protocol Architect · NIP-SOV | `Aoede` | `1.15` (brisk) | 2-of-3 FROST orbital card (`#4ADE80`) |
| **Bob** | Cryptography Builder · NIP-SOV | `Charon` | `1.15` (brisk) | 2-of-3 FROST orbital card (`#93C5FD`) |
| **Carol** | Red-Team Auditor · NIP-SOV | `Kore` | `1.15` (brisk) | 2-of-3 FROST orbital card (`#F59E0B`) |

### Canonical Sarah `Sulafat` Acting Prompt (`4e8ff27cb4^:docs/sarah/sarah-direction.json`)

Always pass the exact canonical `voice_anchor` + `voice_prompt` + `speakingRate: 0.98` to `gemini-2.5-pro-tts` `Sulafat` (generic prompts shift `Sulafat`'s timbre older/drier than canonical Sarah):

> `A woman's voice, distinctly feminine and never masculine. Speak as a sharp, poised, warmly confident woman in her late twenties addressing a close collaborator directly on camera. Grounded, level opening with zero exaggerated upward lilt or cheesy presenter voice. Natural conversational cadence, genuine warmth and spark, crisp consonants, brisk clean pacing with natural breaths; never robotic, never flat.`

Also remember to always include **mobile (`apps/ios/`)** when listing OpenAgents surfaces (**web, desktop, mobile, and terminal**).

### Phonetic TTS Table (Mandatory for `gemini-2.5-pro-tts`)

Do **not** rely on raw spelling for protocol terms — `gemini-2.5-pro-tts` will otherwise say *"know-str"* / *"nostril"* for `Nostr`, spell out *"F-R-O-S-T-R"*, or spell out *"S-A-T-s"*. Substitute these phonetics in **`input.text` only** (never in on-screen cards or captions), and normalize back in `part2-narration.json`:

| Canonical Term | TTS `input.text` | Explicit `input.prompt` Rule | Caption Output |
| --- | --- | --- | --- |
| `Nostr` | `Nahster` | `Pronounce 'Nahster' as 'NAH-ster' (rhymes with 'foster', NEVER 'know-ster' and NEVER 'nostril')` | `Nostr` |
| `FROSTR` | `Frahster` | `Pronounce 'Frahster' as one word 'FRAH-ster' (rhymes with 'foster', NEVER spell out letters)` | `FROSTR` |
| `sats` | `satts` | `Pronounce 'satts' as one syllable rhyming with 'cats' (NEVER spell out S-A-T-s)` | `sats` |
| `Psionic` | `Psionic` | `Pronounce 'Psionic' as 'sigh-on-ic'` | `Psionic` |
| `NIP-SOV` | `NIP-SOV` | `Pronounce 'NIP-SOV' as 'nip sov'` | `NIP-SOV` |

### Synthesis, Alignment & Mandatory Audio/Caption QA

1. **Synthesize per-beat WAVs (`48 kHz LINEAR16`)** via `https://texttospeech.googleapis.com/v1/text:synthesize` (`modelName: "gemini-2.5-pro-tts"`) using the phonetic table above and brisk conversational prompts for Alice, Bob, and Carol.
2. **Trim, tempo-tighten (trio = `atempo=1.15`), & normalize every clip to `-16.0 LUFS`:**
   ```sh
   ffmpeg -nostdin -y -loglevel error -i raw.wav \
     -af "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,atempo=<1.0_or_1.15>,loudnorm=I=-16:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo" \
     -c:a pcm_s16le norm.wav
   ```
3. **Align word timestamps** per segment with `chirp_3`, stitch with `0.25 s` opening breath and `0.40–0.55 s` inter-beat pauses into `part2-voice-master.wav`, and write `part2-narration.json`.
4. **Mandatory pre-render audio & caption check (never skip):**
   - **Listen to every clip** (`read_file` on short MP3 encodes) before rendering video. Verify `"NAH-ster"`, `"FRAH-ster"`, `"sats"`, `"sigh-on-ic"`, and `"nip sov"`. Re-synth only any individual clip that glitches.
   - **Normalize `chirp_3` ASR brand spellings** across `part2-narration.json` before rendering frames:
     - `Open Agents` → `OpenAgents`, `slash wallet` → `/wallet`
     - `Ionic code` / `Sionic code` / `Cybarian code` / `Psionic code` → `Psionic Code`
     - `anti-gravity` → `Antigravity`
     - `Nahster` / `Noster` / `Naster` / `Nostril` → `Nostr`
     - `Frahster` / `Froster` / `Foster` → `FROSTR`
     - `NIPSov` / `NIP sov` / `Nips Sov` / `Nips off` / `NIP-04` → `NIP-SOV`
     - `NIP 90` → `NIP-90`, `BIP 39` → `BIP-39`, `main net` → `mainnet`, `frost` → `FROST`, `SATs` → `sats`, `log number one` → `Log #001`

### Optional: Talking-Head Video Generation Prompt for Sarah

To upgrade Sarah's speaker slot from the static Darklit B&W portrait + reactive EQ bars to a lip-synced video, always start from the canonical `Sarah.png` (or `sarah-canonical-bw.png` for Darklit monochrome) + her normalized `48 kHz` WAV segments. Per `4e8ff27cb4^:docs/sarah/sarah-direction.json`, **Pruna (`p-video-avatar`)** is the owner-validated lip-sync engine (**avoid Kling**, which distorted Sarah's mouth in A/B playback tests). For general video-gen tools, use:

> Static medium close-up portrait shot of the woman from the reference image speaking calmly and directly into the lens against a pure matte `#000000` black studio backdrop. Soft directional key light from the upper left, monochrome high-contrast 35mm documentary look matching the reference frame exactly. Subtle, natural head micro-movements, steady eye contact, restrained composed facial expressions of a senior systems engineer explaining technical architecture — no exaggerated hand gestures, no camera movement, no background objects or color shift, vertical `496×618` framing (portrait aspect ~`4:5`).

---

## 6. Phase 5 — 4-Worker Parallel Compositing & Full Episode Stitch

Single-threaded Chromium `Page.captureScreenshot` runs at ~10 fps (~9.5 min for a 3-minute Part 2). Always shard across **4 parallel headless Chromium workers** (~2.5–3 min total):

1. **Derive every beat boundary dynamically from `part2-narration.json` (`SEG_BY_ID`):** Never hardcode beat timestamps in the renderer — compute `B.s2..B.sN` directly from each segment's aligned `start` timestamp so any clip re-synth or `1.15×` tempo pass keeps stage footage, top rails, chime hits, speaker cards, and quote/ledger overlays locked to the exact millisecond.
2. **Zero-flicker `#000000` transition veils across stage cuts:** Never fade an 80% scrim back to `0` *before* the stage reel cuts (doing so briefly flashes the outgoing stage footage full-bright right before the cut). Instead, fade overlay text out cleanly while ramping the scrim smoothly from `0.80` → `1.00` `#000000` into `B.s2`, dissolve `#000000` → `0.00` over `0.26 s` after `B.s2`, and apply a `±0.18 s` `#000000` dip across every subsequent stage cut (`B.s3`, `B.s4`).
2. **Build `part2-stage-reel.mp4` (`1286×870 @ 30 fps`):** Concat/loop Storybook, `/wallet` modal, and live NIP-SOV TUI clips to match the dynamic `B.s2..B.sN` beat windows.
3. **Generate an ambient bed (`part2-bed.wav`):** Subtle low-level Darklit harmonic drone (`~-36 dB`) matching `part2-voice-master.wav` duration.
4. **Render 4 parallel chunks (`part2-chunk-{0..3}.mp4`):**
   - Split `[0..TOTAL_FRAMES)` into 4 contiguous ranges `[startF, endF)`.
   - Each worker launches its own isolated Chromium `--user-data-dir`, seeks `window.__SEEK__(f / 30)` to render the transparent `1920×1080` RGBA overlay (`Emulation.setDefaultBackgroundColorOverride` alpha `0`), and pipes PNG frames directly into `ffmpeg` (`alphamerge` rounded stage mask + `overlay=53:66` + `overlay=0:0`, `-c:v h264_videotoolbox -b:v 12M -allow_sw 1 -pix_fmt yuv420p`).
   - Always pass **`-nostdin`** to every `ffmpeg` process so loops/subprocesses never hang on stdin.
5. **Concat chunks, mix audio, append end card → `~/Desktop/<ep>/<ep>-part2-draft.mp4`:**
   ```sh
   # Lossless video concat + voice/bed mix
   ffmpeg -nostdin -y -loglevel error \
     -f concat -safe 0 -i chunks.txt -i part2-voice-master.wav -i part2-bed.wav \
     -filter_complex "[1:a][2:a]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]" \
     -map 0:v -map "[aout]" -c:v copy -c:a aac -ar 48000 -ac 2 -b:a 192k part2-body.mp4

   # Append 4.0s standard end card with +faststart
   ffmpeg -nostdin -y -loglevel error \
     -i part2-body.mp4 -i segD-endcard.mp4 \
     -filter_complex "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[vout][aout]" \
     -map "[vout]" -map "[aout]" \
     -c:v h264_videotoolbox -b:v 10M -allow_sw 1 -pix_fmt yuv420p \
     -c:a aac -ar 48000 -ac 2 -b:a 192k -movflags +faststart \
     ~/Desktop/<ep>/<ep>-part2-draft.mp4
   ```
6. **Stitch Part 1 + Part 2 → `~/Desktop/<ep>/<ep>-full-draft.mp4`:**
   - Pillar-box Part 1 cleanly onto `1920×1080` `#000000` with a `0.4 s` fade out at `PART1_DURATION - 0.5`, and fade Part 2 in over `0.3 s`:
   ```sh
   ffmpeg -nostdin -y -loglevel error \
     -hwaccel videotoolbox -i ~/Desktop/<ep>/<ep>-draft.mp4 \
     -i ~/Desktop/<ep>/<ep>-part2-draft.mp4 \
     -filter_complex \
       "[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,fps=30,setsar=1,fade=t=out:st=<P1_FADE_ST>:d=0.4[v0];\
        [1:v]fps=30,setsar=1,fade=t=in:st=0:d=0.3[v1];\
        [v0][0:a][v1][1:a]concat=n=2:v=1:a=1[vout][aout]" \
     -map "[vout]" -map "[aout]" \
     -c:v h264_videotoolbox -b:v 10M -allow_sw 1 -pix_fmt yuv420p \
     -c:a aac -ar 48000 -ac 2 -b:a 192k -movflags +faststart \
     ~/Desktop/<ep>/<ep>-full-draft.mp4
   ```

---

## 7. Phase 6 — Mandatory Pre-Delivery QA Gate

Never deliver a draft without passing all 4 checks:

1. **Stream probe (`ffprobe`):** Verify both `<ep>-part2-draft.mp4` and `<ep>-full-draft.mp4` report `h264`, `1920×1080`, `30/1`, `aac`, `48000 Hz`, `2` channels, and exact expected durations.
2. **Visual still inspection across EVERY beat:** Extract PNG frames from every beat (handoff scrim, Storybook story, `/wallet` modal, streaming TUI table, each Sovereign Agent quote + orbital card, closing conservation ledger, and end card) and inspect each PNG directly:
   - Zero text clipping or border collisions (keep long GitHub log URLs at `≤ 15 px` `Psionic Mono`).
   - Clean quote wrapping with breathing room inside every card.
   - Solid right-hand WebGL terminal scrollbars (zero dashed DOM artifacts).
   - Canonical `Sarah.png` face verified in the Darklit B&W speaker card (never an unrelated synthetic face).
   - Accurate brand/protocol spelling and rail framing (`Bitcoin sats over Spark`, `Bitcoin · Spark L2`, never `Spark satoshis`) across cards, top rails, and captions.
   - Clean end card badge padding and `"Learn more at openagents.com"` copy.
3. **Audio pronunciation & seam check directly on `<ep>-full-draft.mp4`:** Extract a 10-second MP3 across the Part 1 → Part 2 splice (`-ss <P1_DUR - 4> -t 10`) **plus** short MP3 spot-checks around every `Nostr` (`"NAH-ster"`), `FROSTR` (`"FRAH-ster"`), and `sats` line in the final muxed file; listen to them directly to confirm volume parity, zero clicks, natural handoff pacing, and zero pronunciation regressions.
4. **Hygiene:** Remove any temporary git worktrees (`git worktree remove --force ...`) and verify `git status` is clean with zero media or secret files committed.

---

## 8. Quick Troubleshooting Reference

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| Dashed / broken vertical scrollbar in TUI footage | Default DOM renderer in xterm.js | Use `@xterm/addon-webgl` with `customGlyphs: true` |
| Storybook story clips on left when zoomed | `#storybook-root` defaults to `width: 100%` | Set `root.style.width = "fit-content"; root.style.maxWidth = "720px"` and flexbox-center on `#000000` |
| `gcloud auth print-access-token` fails | Missing service account config dir | Prefix with `CLOUDSDK_CONFIG=~/work/.secrets/gcloud-sa-config` |
| `psionic-code@rc wallet send` exits code `2` | Interactive fee-quote confirmation guard | Pass `--yes` after reviewing the 0-sat Spark quote |
| `gemini-2.5-pro-tts` says *"know-str"*, *"nostril"*, *"F-R-O-S-T-R"*, or *"S-A-T-s"* | Raw protocol spelling without phonetic hints | Use `Nahster` / `Frahster` in `input.text`, include the phonetic table rules in `input.prompt`, and listen to every clip before rendering |
| Captions display `"Noster"`, `"anti-gravity"`, `"NIP-04"` | Raw `chirp_3` ASR output | Run the brand-term normalization pass over `part2-narration.json` before rendering |
| `ffmpeg` hangs inside a shell `for` loop | Reading loop stdin | Always pass `-nostdin` to `ffmpeg` |
| Brief full-bright flash of outgoing stage right before a cut | 80% scrim faded out before `B.s2` stage switch | Ramp scrim `0.80 → 1.00` `#000000` into the cut, fade text only, dissolve out over `0.26 s` after cut, and add `±0.18 s` `#000000` dips at `B.s3`/`B.s4` |
| Full stitch times out under single `timeout 720` | Single-threaded Chromium capture ate ~10 min | Shard rendering across 4 parallel Chromium workers (~3 min) and run stitch with `-hwaccel videotoolbox` |
