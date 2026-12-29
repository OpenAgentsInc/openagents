# Owner actions

> Historical entries from 2026-10-29 through 2026-11-02 (95 sections) were archived verbatim to [docs/archive/needs-owner-2026-11.md](docs/archive/needs-owner-2026-11.md) (#13845).

## Decommission `oa-convex-1` GCE VM & `convex*.openagents.com` LB Rules After 72h Rollback Window (`#15138`, `#15139`, >= 2026-12-31T22:00Z)

- [ ] **100% of `apps/web` and `openagents.com` cut over from Convex/Confect to `@openagentsinc/effuse` + `@openagentsinc/coalesce` on Cloud SQL PostgreSQL 17 (`khala-sync-pg`) on 2026-12-28 (`#15129`–`#15140`).** Encrypted 35-day retention-locked final Convex exports + `.sha256` manifests are verified in `gs://openagentsgemini-db-backups/convex/{staging,production}/`, and `oa-convex-1` is intentionally left warm and unrouted for the 72-hour rollback safety window (`#15138` §5). After **2026-12-31T22:00Z** (`T + 72h` stability confirmed), run:
  ```sh
  CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config" gcloud compute instances delete oa-convex-1 --project=openagentsgemini --zone=us-central1-a --quiet && \
  CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config" gcloud compute url-maps describe oa-web-prod-url-map --project=openagentsgemini --global
  ```
  (and remove any remaining `convex{,-http}{,-staging}.openagents.com` host rules / backend services on the load balancer).

## Live Bitcoin Revenue-Sharing Engine: Mainnet Spark L2 Funding & 4-Node Physical Metal/CUDA `W5` `DiLoCo` Fleet Sign-Off (`#15126`, `#14985`, 2026-12-29)

All code, Spark `0.32.0` `bun:sqlite` wallet (`26/26`), `< 5 ms` `ComputeGovernor` Tear DST (`50/50`), `W5` `DiLoCo` `PA_VERDICT_STRIKE` (`4/4`), and React-free Coalesce `/explorer` (`4/4`, live at `https://openagents.com/explorer` with `863` settled tx, `101 sats` `realBitcoinMoved: true` across Lane 1 `earn_trace_sale`/`earn_trace_refund` and `p2p_spark_transfer`) are shipped and verified on `origin/main`. Two acceptance boxes on `#15126` require owner hardware & mainnet funding sign-off before closing:

- [ ] **1. Provision a 4-node physical heterogeneous Metal/CUDA fleet & execute live `W5` `DiLoCo` E2E (`#15126` Box 3):**
  - Current environment has a single local `Apple M5 Max` (Metal 4) and terminated non-prod `psionic-rtx6000-pylon` (`g4-standard-48`); zero 4-node Metal/CUDA training fleet is active.
  - Run `3` honest physical Metal/CUDA nodes + `1` injected sign-flip Byzantine node (`psionic-code earn compute --role train --target cartridge:zealot-gate-96m-q8-v1`) to verify live `PA_VERDICT_STRIKE` rejection, honest validator `15%` payout, `SO-09` + `DEAD-TB-009` + `Ch. 274` checkpoint promotion, `< 3 s` `BEP-52` propagation, and `K=3` Spark L2 settlement.
- [ ] **2. Fund mainnet Spark L2 wallet & record live `/explorer` receipts across remaining Earn Lanes (`#15126` Box 4, `#14985`):**
  - Live `https://openagents.com/api/v1/explorer/stats` currently shows `earn_lanes: 24` (Lane 1 traces only) and `modular_royalties: 0`.
  - Provide explicit owner sign-off / funded mainnet Spark L2 wallet (`OA_WALLET_NETWORK=mainnet`, `OA_WALLET_MNEMONIC` + `BREEZ_API_KEY`) to execute and verify live mainnet `spark_l2` receipts (`conserved: true`, `realBitcoinMoved: true`) on production `https://openagents.com/explorer` for Lane 4 (Bug Report), Lane 2 (`W+V` + `OACI PQ2` N-leg), and Plugin Royalty Sweep (`modular_royalties`).

## Fireworks AI (`accounts/openagentsinc`) Free Serverless Training `HTTP 412` Billing Limit (2026-12-28)

- [ ] After promoting **6 free `$0` models to `READY`** (`zeratul-glm53-flash-sft-v1`, `zeratul-inkling2-small-sft-v1`, `zeratul-inkling2-small-repoagent-sft-v2`, `zeratul-glm53-flash-dpo-v1`, `zeratul-glm53-flash-repoagent-sft-v2`, and `zeratul-inkling2-small-dpo-v1` @ `75/75` / `91.67%` held-out acc), Fireworks returned `HTTP 412: Account openagentsinc is suspended, possibly due to reaching the monthly spending limit` during DPO v2 runs #5 (`zeratul-glm53-flash-dpo-v2-hard14`, saved resumable checkpoint `openagentsinc/run-72a0ab4cd97c4c73b4235229e97c0476/step-45`, `margin = +90.41`) and #7 (`zeratul-inkling2-small-dpo-v2-hard14`, saved resumable checkpoint `openagentsinc/run-208074c5e66e4e648bdae0079c6150ef/step-30`, `margin = +50.66`). Check `https://fireworks.ai/account/billing` if you want to clear the monthly limit and resume both runs from their saved checkpoints.

## Psionic Code Mobile (`com.openagents.psioniccode`) upstream APNs `.p8`, FCM credentials & physical TestFlight lock-screen push verification (`#15036`, 2026-12-23)

The stateless zero-DB, zero-KV, zero-payload-log E2EE push relay is deployed live at `https://notify.openagents.com` (`oa-notify-relay`) and `https://notify-staging.openagents.com` (`oa-notify-relay-staging`) with `SEAL_KEY` / `SEAL_KEY_PREVIOUS` rotation in GCP Secret Manager (`oa-notify-seal-key*`), `SessionHost` `pushWatcher.ts` + `POST /api/pair/push`, iOS `NotificationExtension` (`< 4 MB` RSS, `#authority` Coax `pmc_bridge_can_inline_approve`), and Android `PsionicMessagingService` shipped on `main`. Because `~/work/.secrets/` contains only the App Store Connect API key (`AuthKey_WT3SNZ8RCD.p8`, not an Apple Push Notification service `.p8` signing key) and no Firebase `google-services.json` / FCM service account, `notify.openagents.com` currently fails closed with `503 upstream_push_unconfigured` until upstream provider credentials are provisioned:

- [ ] **1. Provision Apple Developer APNs `.p8` push signing key (`OA_APNS_*`) & verify App Group / extension capabilities:**
  - In Apple Developer Portal (`developer.apple.com/account`, Team `HQWSG26L43`), create or download an **Apple Push Services (APNs)** `.p8` key and record its 10-character Key ID.
  - Under Identifiers, assign App Group container `group.com.openagents.psioniccode` across the main app (`com.openagents.psioniccode`) and all 3 app extensions (`com.openagents.psioniccode.NotificationExtension`, `com.openagents.psioniccode.ShareExtension`, and `com.openagents.psioniccode.LiveActivity`) (`PUSH_NOTIFICATIONS`, `APP_GROUPS`, Live Activities `NSSupportsLiveActivities`, and shared Keychain access group `HQWSG26L43.com.openagents.psioniccode` are wired and verified in `release.sh`).
  - Store the `.p8` key in GCP Secret Manager (`oa-notify-apns-p8` in `openagentsgemini`, granting `roles/secretmanager.secretAccessor` to `oa-notify-relay@openagentsgemini.iam.gserviceaccount.com`) and update `oa-notify-relay` + `oa-notify-relay-staging`:
    ```sh
    gcloud run services update oa-notify-relay \
      --project=openagentsgemini --region=us-central1 \
      --update-env-vars="OA_APNS_KEY_ID=<KEY_ID>,OA_APNS_TEAM_ID=HQWSG26L43,OA_APNS_TOPIC=com.openagents.psioniccode" \
      --update-secrets="OA_APNS_PRIVATE_KEY_P8=oa-notify-apns-p8:latest"
    ```
- [ ] **2. Provision Android Firebase Cloud Messaging (`OA_FCM_*` + `google-services.json`):**
  - Create or select the Firebase project for `com.openagents.psioniccode`, enable `fcm.googleapis.com`, save `google-services.json` for release builds, and mint a least-privilege FCM sender service account JSON (`roles/cloudmessaging.messages.create`).
  - Store the service account JSON in GCP Secret Manager (`oa-notify-fcm-sa-json` in `openagentsgemini`, granting `roles/secretmanager.secretAccessor` to `oa-notify-relay@openagentsgemini.iam.gserviceaccount.com`) and update `oa-notify-relay` + `oa-notify-relay-staging` with `--update-secrets="OA_FCM_SERVICE_ACCOUNT_JSON=oa-notify-fcm-sa-json:latest"`.
- [ ] **3. Physical TestFlight iPhone lock-screen E2E sign-off (`#15036` AC #4):**
  - Once `OA_APNS_*` is active on `oa-notify-relay` (`GET https://notify.openagents.com/health` reports `"apnsConfigured":true`), install the latest `Psionic Code` (`0.6.0`) TestFlight build on the paired iPhone, opt into push notifications, background/lock the phone, trigger a `Bash` tool approval on the paired Mac, verify the decrypted lock-screen banner arrives, tap `Allow` (`ALLOW_ONCE`), and confirm the turn completes; repeat while settling the approval in the local TUI and confirm the lock-screen banner auto-clears via the silent `clear` tombstone (`#15036` remains open until verified).

## GCP Confidential TEE fleet right-sizing, stale monitoring alerts & retired repo cron noise (2026-12-21)

- [ ] **Right-size GCP GPU/TPU inference fleet & decide DeepSeek v4.1 retirement (`openagentsgemini`):**
  - `oa-conf-ds41-h100-{0..3}` and `oa-conf-ds41-maya-0` (5× `a3-highgpu-1g`, `FLEX_START`, no `managed_renew`) auto-delete at `2026-12-22T00:21Z` (`18:21 CT`). Confirm whether to let them expire unrenewed and also delete `oa-serve-deepseek-1` (`v5litepod-64`, 64× TPU v5e) + prune unused `openagents/psionic-deepseek-v41-*` entries from `/api/v1/models`.
  - Decide target replica floor for `oa-conf-gpu-renew` (`MIN_ACTIVE_REPLICAS=2` currently keeps 2× H100 `oa-conf-h100-{3,us-3}` + 2× RTX PRO 6000 `oa-conf-glimmer-g4-{1,2}` running; reducing to `1` or `0` cuts ongoing GPU spend by ~50–100%).
  - Audit non-GPU burn: `yukon-wacky-1` (`c2d-highcpu-32` STANDARD running since Dec 5), terminated `psionic-ergo-gpu` (1 TB `pd-ssd`), `immortal-public-regtest-1`, and 16 Cloud Run services pinned `minScale >= 1` (incl. 8 vCPU/16 GiB `oa-sandbox-bridge` + duplicate staging/web backends).
- [ ] **Refresh GCP Confidential TEE uptime checks & fix `oa-conf-gpu-renew` G4 SEV check (`#14680`):**
  - Delete the 3 stale Cloud Monitoring uptime checks (`oa-conf-g4-us-1`, `oa-conf-h100-2`, `oa-conf-h100-us-2`) under AlertPolicy `1255399921856312966` (triggered `02:43 CT` after `oa-conf-g4-us-1` auto-deleted at `02:40:34 CT`) and re-run `scripts/gcp-confidential-gpu/setup-tee-uptime-alerts.sh` against the retained active TEE fleet.
  - Fix the `ERROR: AMD SEV not detected in dmesg!` check in `oa-conf-gpu-renew`'s `bootstrap.sh` on Ubuntu 24.04 kernel `7.0.0-1021-gcp` and redeploy (`scripts/gcp-confidential-gpu/deploy-renew-job.sh`) if keeping `g4-standard-48` TEE VMs past Dec 26.
  - Update deleted hardcoded IPs (`8-231-45-72.sslip.io`, `34-10-63-135.sslip.io`) in `openagents.com/scripts/sync-cloudrun-backend-secrets.sh` and `sync-vercel-fleet-and-billing.sh`.
- [ ] **Silence daily GitHub Actions `startup_failure` noise on retired private repos:** Archive or disable scheduled workflows in `OpenAgentsInc/v6` (`.github/workflows/smoke-cron.yml`, last pushed 2025-09-19, 262 consecutive 0-job `startup_failure` runs) and `OpenAgentsInc/gamebuilder-prev` (`.github/workflows/hosted.yml`, marked deprecated 2026-11-21, 126 consecutive 0-job `startup_failure` runs).

## Update Staging GitHub OAuth App (`Ov23livP949cstZlapGy`) callback URL for WorkOS Staging Pipes (2026-12-13)

- [ ] Production (`Ov23lirHI1DWTzZ1zT1u`) already points at WorkOS Pipes' callback (`680154b`), and localhost (`http://localhost:5179`) now uses `github-oauth-local.json` (`Ov23li4imIdgVaij3d5x`) with an automatic `:4301` → `:5179` loopback callback bridge. For `staging.openagents.com` WorkOS Staging Pipes (`data_integration_01M8E14BHRJMT1S8Z62WN1AXXT`), update the **Authorization callback URL** on GitHub OAuth App `Ov23livP949cstZlapGy` from `https://staging.openagents.com/auth/github/callback` to `https://api.workos.com/data-integrations/github/hpXqIr60sYzAiqKVak066sjKo/callback`.

## Sarah Local Voice: Human Blind A/B Listening Votes & Studio Voice Actress Capture (`#14637`, `#14639`, 2026-12-12)

All engineering deliverables for Sarah's `$0.00` local Psionic Metal voice loop (`#14635`), Speech Null-Space (`var_keep = 0.85`) residual-stream steering + Voice Gates `V1–V5` (`#14637`), and zero-Python dual-track 48 kHz dataset packer CLI (`scripts/sarah-local-voice/pack-studio-dataset.ts`, `#14639`) are shipped and live-verified on Apple M5 Max (`docs/research/sarah/08-lane5-local-voice-surgery-receipt.md`). Two human-only items remain open:

- [ ] **Blind Human Listening Votes (`#14637`, Gate V6):** Launch `psionic-csm-serve` + `node --experimental-strip-types scripts/sarah-local-voice/server.ts` and record `>= 600` blind pairwise human votes (`1` / `2` keys in the **Judge** tab, `300` votes/round across 2 rounds; `psionic-parakeet --gpu` `WER <= 0.06` pre-filter and K=32 Elo tally are active). *(Optional: download `maya-research/maya1` weights into `~/.openagents/models/maya1-3b` if you also want Candidate B added to the local 3-way bake-off alongside `CSM-1B` and `Orpheus-3B`.)*
- [ ] **Sarah Studio Voice Actress Capture (`#14639`):** Execute a signed commercial voice-rights & consent agreement with a contracted Sarah voice actress and record `5–8` hours of sample-locked dual-track 48 kHz 24-bit unscripted two-person studio WAVs (`Track 0 = Sarah`, `Track 1 = Partner`, noise gate & breath removal OFF), then run `node --experimental-strip-types scripts/sarah-local-voice/pack-studio-dataset.ts --input-dir <STUDIO_WAVS> --out-dir <PACKED_OUT>`.

## Mobile push delivery credentials (APNs & Firebase Cloud Messaging, `#14438`, 2026-12-07)

- [ ] iOS (`OpenAgentsAppDelegate` + `aps-environment` + `registerForRemoteNotifications`) and Android (`POST_NOTIFICATIONS` + `OpenAgentsMessagingService` + `MobilePushRegistry`) remote push registration are wired in code and degrade safely when credentials are absent. To enable live remote push delivery on TestFlight and Android release builds:
  - **iOS APNs:** Enable the Push Notifications capability on App ID `com.openagents.app` in Apple Developer Portal and configure the APNs `.p8` Auth Key (`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_AUTH_KEY_P8`) on production Cloud Run (`OpenAgentsInc/openagents.com`).
  - **Android FCM:** Supply the Firebase project `google-services.json` for `com.openagents.app` in the release build environment and set FCM server credentials on production Cloud Run.

## Provision production hybrid Ed25519 + ML-DSA-65 release signing public key pin (2026-12-07 — PROVISIONED)

- [x] Provisioned a real OS-CSPRNG production hybrid **Ed25519 + ML-DSA-65** release signing keypair (`key_id = "openagents-desktop-2026-v2"`) with private seeds stored strictly in GCP Secret Manager (`openagentsgemini`: `oa-update-sign-ed25519-seed-hex`, `oa-update-sign-mldsa65-seed-hex`, version 1 enabled) and ONLY the public keys pinned in `runtime/agent/desktop/update.coax` (`DC_UPDATE_KEY_ID_V2`, `DC_UPDATE_ED25519_PUB_V2`, `DC_UPDATE_MLDSA65_PUB_V2`, `dc_update_default_keys`). Public key SHA-256 fingerprints: Ed25519 `01b22024dbed1079db4c14f916c66646ebe556ce35ab04f1939ad70b5a8a7b00`, ML-DSA-65 `b7ba33782e73c373dd927fb28dd4a48d0e185b55a03cb55689cde66c603f56a1`. Verified end-to-end with `openagents-host release-sign` + `release-verify` (zero key flags) and downgrade/tamper refusal.
- [ ] Optional future Wave E0 hardening: rotate `openagents-desktop-2026-v2` to Cloud KMS HSM-backed signing (`ED25519` + `ML_DSA_65` / `SLH_DSA` offline backup) once `gcloud auth login` grants Cloud KMS IAM in `openagentsgemini`.

## Optional production Stripe credentials for self-serve Pro USD-credit top-up (`#14459`, 2026-12-07)

- [ ] `POST /api/credits/checkout` and `POST /api/webhooks/stripe-credits` are implemented and fail closed (`503 stripe_not_configured`) until owner-provisioned Stripe keys are set on production Cloud Run (`OpenAgentsInc/openagents.com`):
  - `STRIPE_SECRET_KEY` — live Stripe secret key (`sk_live_...`) for creating Checkout sessions.
  - `STRIPE_WEBHOOK_SECRET` — webhook signing secret (`whsec_...`) registered for `checkout.session.completed` pointing at `https://openagents.com/api/webhooks/stripe-credits`.
  - `OA_PUBLIC_ORIGIN` — canonical origin (`https://openagents.com`) for safe Checkout `success_url` / `cancel_url` redirects.
- [ ] Optional Pro cloud audio/voice env vars (`#14460`, `#14464`):
  - `GEMINI_API_KEY` — enables `POST /api/voice/token` Pro Gemini 4 Live ephemeral voice token minting billed to USD credits.
  - `OA_PRO_ASR_URL` — hosted `psionic-transcribe-serve` 2B worker URL for `POST /api/audio/transcriptions` long-form diarized cloud transcription.

## Optional production SaaS credentials for `@OpenAgents` Slack Marketplace install & inbound `[ASK]` email webhooks (#14387, 2026-12-06)

- [ ] Waves 1–5 + `@OpenAgents` Slack Agent + Global Attention Routing Confect schemas and functions are deployed to both `https://convex-staging.openagents.com` and `https://convex.openagents.com`, with full deterministic local fallbacks active. To enable public workspace Slack installs and live inbound email reply webhooks on production Cloud Run (`OpenAgentsInc/openagents.com`), set the following owner-provisioned SaaS secrets when ready:
  - **Slack App (`@OpenAgents`):** `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` (and optional `SLACK_APP_TOKEN` `xapp-...` if running Socket Mode alongside HTTP Events API v0 HMAC verification).
  - **Inbound `[ASK]` Email Replies & Live Vector Embeddings:** `OA_INBOUND_EMAIL_WEBHOOK_SECRET` (matching your Resend/Postmark inbound route) and optional `OPENAI_API_KEY` / `OA_EMBEDDING_URL` (when omitted, `ProContextService` uses deterministic normalized 64-dim local embeddings automatically).

## Redeploy self-hosted `relay` and `room` GCP VM TLS listeners for `X25519MLKEM768` (`OpenAgentsInc/pqc#1`, 2026-12-03)

- [x] Verified live 2026-12-07: all 4 self-hosted GCP VM endpoints now negotiate hybrid PQ TLS 1.3 (`X25519MLKEM768`, group `0x11ec`) verified via both `openssl s_client -brief -tls1_3 -groups X25519MLKEM768:X25519` and `apps/web/src/server/SarahTlsProbe.ts`:
  - `relay.openagents.com` / `relay-coax.openagents.com` (`oa-relay-1`): redeployed `protocols/nostr/relay` (`/opt/nostr-relay/relay-d4ec29b540d5`, statically linked against OpenSSL 3.5.10 LTS + hardened `vendor/coax/coax/platform/tls-native.c`, backup `/opt/nostr-relay/relay-1b42be622f67` retained). Negotiates `TLSv1.3` / `X25519MLKEM768` / `TLS_AES_256_GCM_SHA384`; NIP-11 HTTP 200 and live WSS NIP-45 `COUNT` (`12299`, 119,203 events replayed from fresh checkpoint) verified.
  - `room.openagents.com` / `room-staging.openagents.com` (`oa-room-1`): upgraded host Caddy binary from `2.6.2` (backup `/usr/bin/caddy.bak-2.6.2`, apt-held) to official Caddy `v2.11.9` (Go `go1.27.3`). Negotiates `TLSv1.3` / `X25519MLKEM768` / `TLS_AES_128_GCM_SHA256` on `:443` and shard ports (`:4431`..`:4436`); `caddy` + `oa-room@s1..s6` + `oa-room@staging` all `active`. Note: adding all four hosts to external repo `OpenAgentsInc/pqc/hardening/prod-domains.txt` can now be done whenever updating `OpenAgentsInc/pqc`.

## Update `OpenAgentsInc/openagents.com` vendor pin for unified root workspace & `@openagentsinc/*` packages (#14277, 2026-12-02)

- [ ] When bumping `vendor/openagents` in the private `OpenAgentsInc/openagents.com` shell past `#14277`, update its workspace and Dockerfile references:
  - `vendor/openagents/web/` moved to `vendor/openagents/apps/web/` with a unified root `pnpm-workspace.yaml` and extracted packages under `vendor/openagents/packages/{shared,ui,agent,voice,effect-acp,effect-3d}/`.
  - All workspace npm package names are universally scoped `@openagentsinc/*` (replace any `@openagents/*` imports if present).
  - Sandbox container builds using `apps/web/Dockerfile.sandbox` expect build context at repo root so `COPY packages/shared/ ./packages/shared/` resolves cleanly alongside the `node_modules/@openagentsinc/shared` symlink.
  - Game Engine web surfaces moved from `apps/metaverse-web/` to `metaverse/web/` (and books to `books/`).

## Retire legacy `com.openagents.desktop-update` LaunchAgent on developer Macs (#14260, 2026-12-02)

- [ ] `apps/openagents-desktop/` was deleted in `#14260` (canonical Desktop is now Electron `apps/desktop/`). On any Mac that previously ran `apps/openagents-desktop/install.sh --agent`, boot out and delete the legacy LaunchAgent so it stops invoking the deleted script every 15 minutes:
  ```sh
  launchctl bootout "gui/$(id -u)/com.openagents.desktop-update" 2>/dev/null || true
  rm -f "$HOME/Library/LaunchAgents/com.openagents.desktop-update.plist"
  ```

## Windows Authenticode code signing for OpenAgents Desktop (#14207, 2026-11-30)

- [ ] Provision **Azure Trusted Signing** (recommended, ~$10/mo, immediate SmartScreen reputation) or an OV/EV Authenticode certificate for OpenAgents Inc., and provide the signing credentials/tenant info for the Windows Desktop release pipeline so we can Authenticode-sign `OpenAgents.exe` + `openagents-desktop-win-{x64,arm64}.exe` and flip `win.verifyUpdateCodeSignature: true` in `apps/desktop/electron-builder.config.ts`.

## Relay fallback retirement and optional admin role (#13382, 2026-11-13)

The file-backed signing key and private-kind writes were approved in this
chat and are deployed with the existing relay identity. The Coax relay's
public WSS/NIP-11 checks and eleven extensions pass. See
[the rollout record](docs/verification/2026-11-13-relay-followups/README.md).

**Retirement completed 2026-11-13; reply timing clarified.** The agent
interpreted the owner's “Approved” reply as authorization for Cloud Run
`openagents-nostr-relay` in `us-central1`, database `nostr_relay_v2` in
`khala-sync-pg`, and cutover backups `1794510495518`, `1794519112832`,
`1794523583705`. Deletion completed at 22:57 UTC; API read-back found none
of these resources and the shared SQL instance remained RUNNABLE. The final
metadata check found 602,125 events, sequence 780366, last receipt
2026-11-12 21:47:46.065713 UTC, and zero rows after the cutover backup.

The structured “Keep the fallback and backups” answer arrived after the
deletions. The agent disclosed this timing conflict. The owner then declined
recovery work; no restoration was attempted. The earlier
bare “Approved” reply and the later structured answer are distinct events;
the retirement record must retain that distinction.

**Admin role decided: disabled.** The owner explicitly selected “Leave the
admin endpoint disabled”. NIP-86/98 is implemented and tested with a
configured admin role, but production has no admin key, rejects admin
requests and omits 86/98 from NIP-11. This is a resolved owner decision,
not a pending request for a key.


## iOS 1082 history navigation (2026-11-14)

- [ ] Install TestFlight **1082** and check the history button at the upper left.
      Select a real Mac chat, then a CoderOS chat, and confirm the expected
      history loads. Try the edge swipe and return to a draft. Settings and
      Worlds are in the history footer. Simulator checks cover the installed
      navigation and send/reopen flow with independent local account/computer
      fixtures; this final check uses the owner's real phone and computers.

## iOS 1085 shorter interface (2026-11-14)

- [ ] On TestFlight **1085**, reopen the app and apply the OTA, or use
      **Settings → Updates**. Generation **2** contains the shorter interface
      and icon actions. Confirm the appearance on the physical phone; the
      twelve native/simulator checks passed.

## iOS transcript visibility (2026-11-14)

- [ ] Reopen TestFlight **1085** and apply Updates generation **3**, or use
      **Settings → Updates**. Open the CoderOS conversation that showed blank
      bubbles: text should be readable, with compact expandable tool rows and
      no empty copy-only messages. Both computer services are updated and the
      exact conversation passes service read-back. Generation 3 also includes
      generation 2's shorter interface; no new TestFlight install is needed.

## iOS 1087 Arcade components (2026-11-14)

- [ ] Install TestFlight **1087**. Check the white/grayscale login, Chat drawer,
      composer, tool rows, Projects, Usage and floating world menu on the phone.
      Settings → Components has the animated specimens. Check reduced motion,
      larger text and VoiceOver with the real account, plus keyboard/email-code
      behavior. Installed simulator flows pass; physical-phone accessibility
      and power/frame-time measurements are not claimed. See
      [the release evidence and pictures](docs/verification/2026-11-14-arcade-mobile/README.md).

## iOS 1088 account/settings (2026-11-14)

- [ ] Install TestFlight **1088**. Open the rail’s Settings, add a passkey,
      verify the account and open its masked Backup on the actual iPhone.
      Check Face ID/cancellation, capture/background clearing, security-push
      permission/receipt and VoiceOver/large text. Simulator fixtures cover
      account screens and server admission; real Apple ceremonies and push
      delivery remain physical-device checks. Wallet keys remain separate.

## iOS 1095 Microduck workbench (2026-11-15)

- [ ] After TestFlight 1095 is available in Owner, open Home → Microduck on
      the actual iPhone. Tap a part, select head_yaw or a leg joint from the
      floating menu, adjust Pose, toggle Explode and Reset. Check pinch/orbit,
      VoiceOver's named pickers and reopening after the first download while
      offline. Native simulator/Metal and public-cache checks pass; physical
      device accessibility, power and frame time remain unclaimed. See
      [the source, pictures and release record](docs/verification/microduck-workbench-13639/README.md).

## iOS 1097 illustrative Microduck servo (2026-11-15)

- [ ] In Home → Microduck → menu → Illustrative servo, compare Baseline,
      Delayed and Limited; pause, change target/effort, try Reject negative
      inertia, then Reset. Check readable real plots, source-joint selection,
      VoiceOver and background/resume on the physical iPhone. This is an
      authored illustrative fixed-base scalar servo, without hardware control.
      Native Metal and WebGPU observations are recorded in
      [the qualification](docs/verification/microduck-servo-13640/README.md).

## iOS 1301 Microduck saved runs (2026-11-15)

- [ ] Install **1301** from the Owner TestFlight group. Home → Microduck:
      run an illustrative servo, Save, Open latest, scrub, then Branch + continue.
      After the first model download, repeat in airplane mode. Check Open file,
      Share file, cancellation and VoiceOver on the physical iPhone. Native
      Metal, browser cross-host numerical replay and cache tests pass; these
      phone ceremonies and accessibility checks remain unclaimed. See
      [the delivery and evidence](docs/verification/microduck-replay-13641/README.md).

## GPU identity settings on iPhone (#13645, 2026-11-16)

Install **1400** from TestFlight: log in by email, open sidebar → Settings,
copy the public key, and verify system passkey registration/step-up and
local device authentication when showing Backup. Test Rotate, then Restore
with a disposable identity only if you intend to replace the current key.
Never send the private key in chat or a screenshot. Check VoiceOver, largest
text and native momentum scrolling on the phone. Simulator/native checks
cover the state/crypto/transport paths; these system ceremonies and physical
appearance cannot be certified by those checks.

Build 1400 is VALID, IN_BETA_TESTING and verified in the Owner TestFlight group. It fixes the
native sidebar tap, its accessibility entry while open, and Back from
Settings → Log in; the actual UIKit tap test passes. Check each paired computer's sessions, opening
one, loading More, and reopening the drawer during a running turn. The identity API is
`oa-api-00171-b4j` after staging and production migration/smoke checks. It
includes the auto-synced Account chats drawer and main's reconnect/rejoin fix. Check opening a saved
chat, paging, returning to Latest, and scrolling at large text sizes. The
compiled fixtures exercise 60 chats and assert fixed widths during opening.

## GPU Projects on iPhone (#13645, 2026-11-16)

Build **1401** is VALID, IN_BETA_TESTING and verified in Owner
TestFlight; install it from that group. Sidebar → Projects: create a disposable Project, edit Details
and Instructions, add/read/remove reference text, then open its saved chats
or start a new Project chat. Check keyboard dismissal, large text, native
scrolling and returning to the sidebar. Settings retains automatic account
Nostr identity, public-key Copy and the passkey-protected Backup/Rotate/Restore
flow; use a disposable identity for replacement tests. These physical-phone
and system passkey ceremonies remain owner checks. The broader GPU epic is
still open for the remaining screens, composition and desktop adoption.

## GPU Usage on iPhone (#13645, build 1402)

- [ ] After 1402 is available in Owner TestFlight, open Settings → Usage and
      check the connected computers and provider-reported weekly/5h windows.
      Connect a disposable additional Claude account, complete its browser/code
      flow, then set Default and verify a new chat uses it. Existing chats keep
      their bound account. Check background/resume and a connection interruption;
      Check account change must retain the original operation.
- [ ] Verify Nostr public-key Copy and system passkey/biometric Backup on the
      physical phone. Rotate/Restore only a disposable identity if you intend
      to replace it. Never send a private key or authorization code in chat or
      a screenshot. SDK/compiled-page tests pass; these physical ceremonies,
      VoiceOver and phone appearance remain owner checks.

## GPU composition on iPhone (#13645, build 1403)

Apple accepted **1403** with no upload errors. The immediate status is
`NOT_YET_LISTED`; Owner assignment is pending processing, so install
availability is not yet verified. The handoff records the assignment command.

- [ ] When **1403** becomes available in Owner TestFlight, open
      **Settings → Renderer**. Check the image, moving translucent group,
      transformed Tap button, blur with a sharp button and source blur.
      Test Back, background/resume, VoiceOver, Reduce Motion and Reduce
      Transparency. Metal, WebGPU, Linux Lavapipe and actual UIKit tap tests
      pass; physical-phone appearance remains an owner check.
- [ ] Check existing login, chats, Projects and Usage. Verify Nostr public-key
      Copy and passkey/biometric Backup. Rotate/Restore only a disposable
      identity when you intend to replace it; never share its private key.
      [Delivery and evidence](docs/audits/2026-11-16-gpu-composition-1403.md).

## Claude-reference GPU chat on iPhone (build 1404)

Build **1404** is VALID, IN_BETA_TESTING and verified in the Owner TestFlight
group. Install it from that group; the handoff records the delivery and checks.

- [ ] In 1404, open a computer chat and check the
      centered title, collapsed activity groups, individual tool details,
      reply/code Copy and Send/Stop. Conversation options → Recent chats:
      search loaded history, then return to the draft. Verify that tapping
      outside the input dismisses the keyboard and choosing a computer works.
- [ ] Check large text, VoiceOver, small-screen menu scrolling and background/
      resume. Model/effort, attachments and microphone remain hidden by choice.
      Existing Nostr key custody and account services remain; test system
      Backup/Rotate/Restore only with an identity you intend to use or replace.
      Never share a private key. [Screenshots and qualification](docs/audits/2026-11-16-claude-gpu-chat-1404.md).


## Claude conversation library on iPhone (build 1406)

**1406 is VALID, IN_BETA_TESTING and verified in Owner TestFlight.**
1405 is superseded.
[Release and qualification](docs/audits/2026-11-16-claude-chat-library-1405.md).

- [ ] Install 1406 from Owner TestFlight. In a connected chat,
      check Pin, Rename, Archive and Restore, including Save above the keyboard.
      Preferences are local to this installation and separated by account.
- [ ] Recents → All/Pinned/Archived; search for an older chat title.
- [ ] Workspace → Branches prepares a draft. Review and Send to use the
      selected computer; existing Claude permissions and GitHub auth apply.
- [ ] Share excerpt → verify the chooser and Cancel; check VoiceOver and
      largest text. Model/effort, attachments and mic remain hidden.

## WorkOS Authentication provisioning & rollout (#14097–#14103)

**Completed & verified live (2026-11-26 / 2026-11-27) — Phases 0–4 CLOSED (#14097, #14098, #14099, #14100, #14101):**
- All 8 GCP Secret Manager secrets (`oa-workos-{api-key,client-id,webhook-secret,action-secret}` for staging and production) are provisioned in `openagentsgemini` and bound strictly to `serviceAccount:157437760789-compute@developer.gserviceaccount.com`.
- `oa-api-staging` (`oa-api-staging-00257-rwh`) and production `oa-api` (`oa-api-00182-rqs`) are deployed with migration `0218_workos_auth.sql` applied, WorkOS secrets mounted, and 1-minute Cloud Scheduler `workos-events` mirror pollers active (`oa-api-staging-workos-events`, `oa-api-workos-events`, both HTTP 200).
- **Staging (`https://staging.openagents.com/login`) is LIVE with `OA_WORKOS_ENABLED=1`** and verified end-to-end: `coax/web/api/workos-env-check.sh --staging` passed; Staging `GoogleOAuth`, `GitHubOAuth`, and `AppleOAuth` all return `HTTP/2 302`; Custom Coax GPU UI verified in headless Chrome (`1280x900` & `390x844`); live `/device/start`, `/password/register`, webhooks, and AuthKit Actions verified.
- **Native Phase 4 (#14101) verified & closed:** iOS Simulator `OpenAgentsTests` 20/20 + `check.sh`, `app-services-check.sh`, `screen.coax` 144/144, macOS Desktop `account-check.sh --live https://staging.openagents.com`, Android `app-login-unit.coax` 631/631 + NDK `aarch64-linux-android35-clang -Werror`, and CLI `workos_cli_e2e.sh` against `workos/emulate` + live staging `/device/start` all passed.
- **Production Cloud Run backups & restore drill verified live:** `oa-db-dump-auth` (`OA_BACKUP_SCHEMA=auth:workos`, `20261127T014041Z.dump.age`, 310,049 B) and `oa-db-drill-jnp5k` (`"ok":true,"tables":229,"rows":504747,"restore_errors":0`). Production `GitHubOAuth` (`HTTP/2 302`), JWKS, and Device Auth are live; `oa-api` remains safely at `OA_WORKOS_ENABLED=0` until the items below are completed.

### Remaining owner-only actions (blocking #14102 & #14103)

1. **WorkOS Dashboard — Production Google & Apple OAuth credentials + Radar (#14102):**
   - [ ] In the WorkOS **Production** environment, enable and configure **real production OAuth credentials** for **Google OAuth** and **Apple OAuth** (both currently return `HTTP/2 404` on WorkOS Production; `GitHubOAuth` already returns `302`; keep Phone/SMS and Radar SMS challenges **OFF** per D3).
   - [ ] Enable **WorkOS Radar** on Staging and Production when ready (deferred by owner; keep Radar SMS challenges OFF).
2. **Production cutover (`openagents.com`, #14102):**
   - [ ] Ship the updated `openagents-web` production bundle (`coax/web/release.sh`, once unrelated `main-green` blockers are cleared) so `openagents.com/login` loads the WorkOS `login.wasm` + `login/key.js` (currently on the 2026-11-13 bundle).
   - [ ] Enable WorkOS on production `oa-api` and validate:
     ```bash
     gcloud run services update oa-api \
       --project=openagentsgemini --region=us-central1 \
       --update-env-vars="OA_WORKOS_ENABLED=1"
     coax/web/api/workos-env-check.sh --production
     ```
     *(Instant zero-data-loss rollback: set `OA_WORKOS_ENABLED=0`.)*
3. **Optional physical-device interactive sign-off:**
   - [ ] On a physical iPhone / TestFlight build, interactively confirm Sign in with Apple (`ASWebAuthenticationSession`, `openagents://auth/callback`) against `staging.openagents.com` or `openagents.com`.
4. **Phase 5 follow-up — `gamebuilder.org` cutover & legacy email-code retirement (#14102):**
   - [ ] After `openagents.com` runs stably on WorkOS, add `gamebuilder.org` callback URI in WorkOS Dashboard, flip `OA_WORKOS_GAMEBUILDER_ENABLED=1`, and follow `docs/auth/2026-11-26-workos-cutover-runbook.md` §5 (keeping Resend strictly for first-party security notices).

## WorkOS Pipes — GitHub integration provider (#14126, 2026-11-27 — COMPLETED)

- [x] **WorkOS Staging & Production Pipes → User → GitHub** configured and verified live (`GET /user_management/users/{uid}/data_providers`, `POST /data-integrations/github/authorize`, `POST /data-integrations/github/token` all HTTP 200; scopes `repo, read:user`).
- [x] `dom_go` in `coax/web/dom-host.js` (`b8bf4be167`) updated and deployed to `staging.openagents.com` to allow top-level `https://*.workos.com` OAuth redirects. Issue **#14126** closed.

## Cloud Sandbox GCE VM backend (#14128, #14130, 2026-11-27 — COMPLETED)

- [x] Deployed first-party GCP **`oa-boat-staging`** (`oa-boat-staging-00003-tvd`, `https://oa-boat-staging-ezxz4mgdsq-uc.a.run.app`, least-privilege `oa-boat@openagentsgemini.iam.gserviceaccount.com`, Direct VPC Egress `default/default`, `--no-cpu-throttling`, mounted `oa-boat-api-key` & `oa-boat-ssh-key`) from `5a0bd2f956`.
- [x] Wired **`oa-agent-staging`** (`oa-agent-staging-00024-d7v`) with `OA_BOAT_API_BASE` and `OA_BOAT_API_KEY=oa-boat-api-key:latest`.
- [x] Verified live GCE VM lifecycle end-to-end with `BOAT_HOSTED=1 coax/web/tool.sh boat conform --lifecycle` (**14/14 passed, `conform: 0 failed`** on a real `e2-standard-2` Debian 12 VM with zero external IP, zero project-admin SA, Cloud NAT egress, sync + detached NDJSON streaming commands, file read/write, stop, and delete; zero leaked VMs). Issues **#14128** and **#14130** closed.

## Sign the bare Windows desktop build (apps/desktop/windows, 2026-11-29)

`apps/desktop/windows/build.sh` builds `OpenAgents.exe`, `WebView2Loader.dll` and
`resources/oa-worker.exe` (cross-built with zig from WSL), but the binaries are unsigned.
On a Windows 11 PC with Smart App Control on, Code Integrity refuses to start them
("An Application Control policy has blocked this file", CodeIntegrity events 3033/3077/3118),
so the app has not yet run end to end on Windows.

- [ ] Choose a code-signing route (for example Azure Trusted Signing, or an OV/EV certificate)
      and provide the signing identity to the build host.
- [ ] Sign `OpenAgents.exe` and `resources/oa-worker.exe` in `windows/build.sh`, then launch on a
      Smart App Control PC and verify: window + WebUI load, folder picker, one prompt streams a reply.

## Physical Windows verification for Electron OpenCode Desktop & Auto-Updater (#14189, #14190, 2026-11-30)

macOS (`macbook-pro-m5`), Linux (`coderos-4080`, verified live on published `openagents-desktop-linux-x86_64.AppImage` v1.0.0-rc2), Web (`openagents.com`), Cloud Sandbox (`oa-sandbox-bridge-00041-cet`), and iOS TestFlight (Build 1450) are all built, deployed, and live-verified. On Tailscale, `rapping-pikachu` (`100.72.49.47`) has SSH/WinRM/RDP ports closed/filtered and `zephyr` is offline, so final physical Windows runtime verification requires either an interactive run or enabling OpenSSH/WinRM on a Windows host:

- [ ] Download and install `https://openagents.com/download/latest/openagents-desktop-win-x64.exe` (or `arm64.exe`) on a Windows host (`rapping-pikachu` / `zephyr`), sign in via WorkOS, run one Gemini 4 Neon turn, and confirm Convex sync + auto-updater check (`latest.yml` / `dev` manifest).
- [ ] Optional: sign the Windows NSIS installer (Azure Trusted Signing or EV cert) to eliminate SmartScreen / Smart App Control prompts.

## Provision always-on production hosts for Sovereign Agent #4 (Dave) Share 1 & Share 2 (#14984, 2026-12-21 — LIVE ON `immortal-public-regtest-1` 2026-12-22)

`oa-sovereign dave-daemon` (`packages/agent/bin/oa-sovereign.ts`, `packages/agent/src/sovereign/daveDaemonHost.ts`) is now **live 24/7** as `oa-dave-daemon.service` on `immortal-public-regtest-1` (`us-central1-a`, Node 24, `Restart=always`, `/etc/openagents/dave-daemon.env` `0600`) subscribed to all 6 public `NIP-65` Nostr relays with auto-reconnect subscription re-attachment and real mainnet Spark L2 settlement (`452 sats` verified reserve; live `dave.negotiate.req.v1` → `dave.negotiate.res.v1` round-trip verified in `2.8s`; Share 3 guardian remains offline on owner Mac):

- [x] Provision Share 1 (`OA_DAVE_RUNNER_SHARE` + `OA_DAVE_GROUP_CREDENTIAL`) + co-located Share 2 (`OA_DAVE_POLICY_SHARE` + mainnet Spark L2 rail) on always-on host `immortal-public-regtest-1` (`oa-dave-daemon.service`, `/healthz` `ok: true`, 6/6 relays connected).
- [ ] Optional future security hardening: split Share 2 (`PolicyTreasurySigner`) onto a second isolated host so Share 1 and Share 2 are never co-located.

## Mobile Voice HuggingFace artifact publishing (`#15074`, `#15075`, `#15076`, Epic `#15077`, updated 2026-12-27)

All Mobile Voice Waves V2–V4 `#authority` Coax policies (`voice-model-policy.coax`, `dictation-cleanup.coax`, `voice-commands.coax`, `voice-call-policy.coax`), Metal & ARM64 `+dotprod` NEON `.pq8` kernels, Tear model suites (`voiceModelStore.tear.ts`, `voiceRemoteRouting.tear.ts`, `zeratulVoiceCall.tear.ts`), and iOS Simulator + headless Android Emulator Wave V2/V4 E2E tests are shipped and verified on `origin/main` (`apps/psionic-mobile/tests/e2e/lane2-voice-2026-12-27.json`). All 3 `.pq8` ASR packs are now published bit-exact to Hugging Face; `oa.zealot.dictation-clean.v1.zct1` and physical hardware sign-off remain open before closing `#15074`–`#15077`:

- [x] **Published SHA-256-pinned `.pq8` ASR model packs to `OpenAgents/psionic-voice` (`#15074`, `#15076`, verified 2026-12-27):**
  - All 3 pinned `.pq8` packs matching `#authority` `vmp_admit_model_pin` (`runtime/local/mobile/voice-model-policy.coax`, bit-exact total + 64 MiB chunk hashes) are live on public `https://huggingface.co/OpenAgents/psionic-voice/resolve/main/` (`curl -sIL` -> `HTTP/2 302` -> `HTTP/2 200` exact `content-length`):
    - `psionic-parakeet-tdt-110m-q8.pq8` — `122,847,232` bytes, SHA-256 `6f85c0e80b10be76b7762e4bc5a670cf6ff17f0b3281c2db298129ed11bb3b66`, HF commit `06fe5b5feb638e6dcd5d8ae7956839d6e89610d9` *(downloaded from live HF on host and seeded via `seedLocalPath` for Android E2E `#authority` SHA-256 verification & on-device TDT decode)*
    - `psionic-parakeet-tdt-0.6b-v3-q8.pq8` — `670,416,896` bytes, SHA-256 `69f988655dcbe6e20f69754d3b0b4b83ac1980478669fdac303ca14bcc135cc1`, HF commit `3268b4993d1e6fd2eb22326a8f06236fd175f667`
    - `psionic-nemotron-streaming-en-q8.pq8` — `658,898,944` bytes, SHA-256 `65c7bcc5bfebb7a48161fd6c5cbedc1eb70d5d47f0658f8c136c78d2f6b598b9`, HF commit `287075228f18a2f01a7bcb37ce0035144b05cb41`
- [ ] **Publish `oa.zealot.dictation-clean.v1.zct1` to `OpenAgents/zealot-gate-96m-q8-v1` (`#15075`):**
  - Upload `oa.zealot.dictation-clean.v1.zct1` (`1,766,560` bytes, SHA-256 `04daed9f31b28f22c8545120b5c0ab76d208e077e25f084757e28a470345baad`) to `https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/cartridges-v2/` (currently `HTTP/2 404` on HF and absent locally, on Thelio Mira, and in GCS `gs://openagentsgemini-psionic-ergo-us/zealot-v1/`; `ZealotGymHost` safely skips missing optional cartridges until trained and published):
    ```sh
    hf upload OpenAgents/zealot-gate-96m-q8-v1 <local-path>/oa.zealot.dictation-clean.v1.zct1 cartridges-v2/oa.zealot.dictation-clean.v1.zct1 \
      --commit-message "Publish SHA-256 pinned oa.zealot.dictation-clean.v1.zct1 (#15075)"
    ```

## Mobile Voice physical hardware audio/radio sign-off (`#15074`, `#15076`, Epic `#15077`, updated 2026-12-28)

Native C11/Metal/NEON benchmark harness (`pmc_voice_run_hardware_bench_json` emitting `openagents.psionic-mobile.physical-voice-bench.v1`), non-destructive `<= 150 ms` Metal->NEON background drain + foreground Metal resume (`0` dropped causal streaming tokens), signed `iphoneos` arm64 `PsionicMobileTests`, Android `16 KB`-aligned `VoiceWavesV2ToV4InstrumentedTest`, and turnkey `apps/psionic-mobile/tests/e2e/run-physical-voice-bench.sh` are shipped and verified on physical `iPhone 17 Pro Max` (`Apple A19 Pro GPU`, `8/8` `VoiceWavesV2ToV4Tests` passed; `apps/psionic-mobile/tests/e2e/receipts/physical-voice-bench-ios-device.json`). Physical Android ARM64 (`0` `adb` devices attached) and acoustic/radio sign-offs remain open:

- [x] **1. Physical `iPhone 17 Pro Max` (`328CFB16-95E2-5759-ADB0-3B7A21EEBB55`, `iPhone18,2`, `Apple A19 Pro GPU`) Metal Wave V2 + Wave V4 benchmark PASSED (`#15074` Box 3, `#15076` Box 3 — `apps/psionic-mobile/tests/e2e/receipts/physical-voice-bench-ios-device.json`, 2026-12-28):**
  - `VoiceWavesV2ToV4Tests` `8/8` passed on signed physical `iphoneos` arm64 (`pageSizeBytes: 16384`, `activeBackend: "metal"`, `overallPassed: true`).
  - Wave V2 (`psionic-parakeet-tdt-110m-q8`, `#15074` Box 3 iOS Metal half): 5 s English clip (`5025 ms`, 10 warm runs) `p50 = 63.53 ms < 100 ms`, `p95 = 64.28 ms < 100 ms` (`min = 62.46 ms`, `max = 64.28 ms`, `0.00%` WER/CER, `0` false prose replacements), `10×` load/unload RSS drift `-1.89 MiB` (`-1,982,464 B < +8 MiB` ceiling, `finalUnloadedCleanMmapBytes = 0`), and `<= 150 ms` background Metal->NEON drain (`63.26 ms`, `0` background Metal batches, `postResumeMetal: true`).
  - Wave V4 (`psionic-nemotron-streaming-en-q8`, `#15076` Box 3): `13/13` exact causal streaming cases (`0.00%` WER/CER across `250` words / `1,357` chars, `0` no-speech false positives), `160 ms` chunk latency `p50 = 20.19 ms < 40 ms`, `p95 = 22.05 ms < 40 ms` (`max = 26.88 ms < 40 ms` across `573` chunks; live PCM `p50 = 21.14 ms`, `p95 = 21.77 ms`), and mid-stream background drain + foreground Metal resume (`4.70 ms`, `0` dropped/corrupted tokens).
- [ ] **2. Attach physical Android 15 / GrapheneOS ARM64 device (`16 KB` page size) via USB/wireless `adb` & run 1-line NEON benchmark (`#15074` Box 3, `#15076`):**
  ```sh
  apps/psionic-mobile/tests/e2e/run-physical-voice-bench.sh --android
  ```
  *(Writes `apps/psionic-mobile/tests/e2e/receipts/physical-voice-bench-android.json` verifying `< 200 ms` 5 s ARM64 `+dotprod` NEON decode, `< 8 MiB` 10× RSS drift, and Nemotron causal streaming.)*
- [ ] **3. Physical hardware acoustic/radio sign-off (`#15076`, `#15077`):**
  - Verify `120 Hz` ProMotion pure-OLED `voice_orb` Zeratul voice call, `< 250 ms` hardware-AEC speakerphone barge-in, AirPods Pro Bluetooth HFP hot-swap, iOS Action Button / Control Center & Android Quick Settings tile cold-launch, Dynamic Island `1.5 s` Live Activity throttle, and incoming PSTN/CallKit call interruption + resume.

## Post-E1 Earn Mode mainnet Spark L2 settlement sign-off (`#14985`, 2026-12-26)

All Post-E1 Earn Mode phases — E2 (`computeGovernor` + `OACI PQ2` + `BEP-52`), E3a (`bug-report-v1.json` + Wasm `secret-scrub` + `422` secret tripwire), E3b (`NIP-MKT` `kind:30192`/`kind:3191` + clean-worktree repro), and E4 (`/rsi` Pareto gate + `PLG-06` `70/20/10` `AuthorRoyaltySweeper`) — are shipped behind `optInWhenLive` (`[SOON]` preserved, `EarnConciergeGateway` 8-tool fail-closed, `earn-post-e1-lanes.tear.ts` green) in `OpenAgentsInc/openagents` `b2b9b9ba5f` and `b22e3f97cd`:

- [ ] **Execute funded mainnet Spark L2 settlement receipts before flipping `[SOON]` → `[LIVE]` (`#14985`):**
  - Run funded mainnet Spark L2 end-to-end settlement drills recording `real_bitcoin_moved === true` receipts across Earn Lanes E2 (`OACI PQ2` / `BEP-52`), E3a (`bug-report-v1`), E3b (`NIP-MKT` `kind:3191`), and E4 (`PLG-06` `70/20/10` `AuthorRoyaltySweeper`), then flip `[SOON]` → `[LIVE]` and close `#14985`.

## Post-sibling compute-window hardware verification gates (non-owner / sibling lock gates, updated 2026-12-27)

- [x] **Local Apple M5 Max Metal 4 Mode S2 layer-streaming gate PASSED (`OpenAgentsInc/psionic#1307`, `#1308` — `psionic/fixtures/pplx-decider/receipt-pd02-pd03-blackwell-sm120.json`, 2026-12-28):**
  - Added `#14688`-compliant `--metal-stream-layers` (`PSIONIC_METAL_LOCK_DIR=<unset>`, `total_metal_bytes = 1,886,718,604 < 4,294,967,296`) and verified live `POST /v1/systemone` decision + mixed `decision + locate` over JSON and `v1beta1` `application/x-protobuf` on Apple M5 Max Metal 4 (`4B`) alongside Blackwell `sm_120` CUDA (`4B` + `27B`, `0.0` `lora_off` bit-diff).
- [x] **Ephemeral Spot TPU `v6e-1` live `libtpu.so` verification PASSED for `ZP-01`, `ZP-02`, `ZP-03`, `ZP-06`, `ZP-07` (`OpenAgentsInc/psionic#1299`, `#1300`, `#1301`, `#1303`, `#1304`; `evals/zealot-gate/receipts/lane3-tpu-2026-12-27.json`):**
  - Verified live on ephemeral Spot `v6e-1` (`us-east1-d`, deleted afterward) + Apple M5 Max Metal: `ZP-01` (`#1299`: Ch. 325 preflight pass, 20-step `maxAbsFloatDiff == 0.0`, warm PJRT cache reload `1.710 s < 3.0 s`), `ZP-02` (`#1300`: `emaStep0Beta == 0.0`, `resumeMaxDiff == 0.0`, strictly lower plateau variance `4.33×`–`19.65×`), `ZP-03` (`#1301`: chronological split exact UTF-8 `BPB`, `0` Ch. 247 leaks), `ZP-06` (`#1303`: Layer-2 Engram `base.zeg1` `KL=1.09e-8`, Apple M5 Max `0 B` Metal VRAM growth & `0.010 ms` p50 CPU gather, 8-seed `z=11.71` / `p=5.77e-32` exact eval16 & `z=5.69` / `p=6.50e-9` strict eval32), and `ZP-07` (`#1304`: MatFormer `d_ff=640` matched-inference-cost `z=5.95` / `p=1.34e-9`, paired `k_loop=2` postcutoff `p=0.00163`). Closing `#1299`, `#1300`, `#1301`, `#1303`, `#1304`.
- [x] **Ephemeral Spot TPU `v6e-1` live `libtpu.so` `ZP-05` smooth cosine ramp promotion PASSED (`OpenAgentsInc/psionic#1302`, `psionic@ed772bf7`, `evals/zealot-gate/receipts/zp05-smooth-ramp-2026-12-27.json`):**
  - Replaced abrupt step-1600 jump with `#authority tpu_zealot_ramped_mixture_weights` (`step=1400:ramp=400:kind=cosine:plateau=0.95,0.03,0.01,0.01:cooldown=0.65,0.25,0.05,0.05`, `--peak-lr-muon 0.005 --max-grad-norm 2.5`) on ephemeral Spot `v6e-1` (`oa-zp05-ramp-spot-1798405032`, `us-east1-d`, deleted `DESCRIBE_EXIT=1 NOT_FOUND`): frozen 8-seed `verify-pretrain-record.ts` returned **`promoted: true`** (`val_harness_4k` NLL `3.990022 -> 3.913467`, `z=3.116`, `p=0.000916`, `8/8` seeds improved; `exit_code_acc` `0.1649 -> 0.3877`; `diag_acc` `0.0506 -> 0.0717`, `8/8` improved; `val_code_1k` non-regressing `2.3029 -> 2.3056`; `stepMsDelta=-0.0025 ms`). Closed `psionic#1302` and checked off `ZP-05` on `openagents#15030`.
- [x] **`ZP-08` Blackwell `sm_120a` block-scale MMA gate PASSED (`OpenAgentsInc/psionic#1305`, `OpenAgentsInc/openagents#15030`, 2026-12-28):**
  - Verified native `sm_120a` `mma.sync.aligned.kind::mxf4nvf4.block_scale` (`OMMA.SF`, `300.94` / `329.17` TFLOP/s = `5.69×` BF16, `17.6%` FP4 ceiling) + `kind::mxf8f6f4.block_scale` (`QMMA.SF`, `169.01` / `178.32` TFLOP/s = `3.19×` BF16, `19.1%` FP8 ceiling), `0` `.cu` files, `0` `rcp.approx`, `0 B` spill, `3D-2a`/`3D-2b` `0*Inf==0` parity, and 240-step WSD `delta_vs_bf16_bpb = -0.001064 <= +0.002` with `0` DiLoCo replay bit-diffs (`psionic/fixtures/quant/receipt-zp08-nvfp4-blackwell-sm120a.json`).
- [ ] **Remaining Cloud TPU gate (`OpenAgentsInc/psionic#1309`):**
  - **`PD-04` (`psionic#1309`):** Execute Ironwood `tpu7x` benchmark once sibling `850d758c`'s compute window clears.

## Zealot 350M v5, 96M Cartridge Calibration & Dragoon 2048ctx remaining gates (`#15070`, `#15071`, `#15072`, 2026-12-27)

- [ ] **`#15071` — Archive matching `zealot-large-350m-v5` BF16 gate checkpoint, verify `FE_CARD_KL <= 0.001`, & publish `OpenAgents/zealot-large-q8-v1`:**
  - `ZQ8L0001` Metal 4/NEON runtime (`c157380180bf8056fd4ea211eb49e3165a6cf8edbf78daeb715cc330be244900`, `305,810,604` B) is live-verified on Apple M5 Max (`5.127 ms` GPU p50 @ `512` tok `F=2816`, `0.998979` Metal-vs-NEON cosine, `0` NaN/Inf across `128..8192` tok, `catalogZealotV5.ts` registered). However, `gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-large-350m-v2/distill-zlg1/zealot-large-350m-gate-step16000.bf16.npz` belongs to the `v2` run (`L0.w_q` `rel_l2=0.8664`), and no `v5` BF16 gate checkpoint exists in GCS or Thelio Mira. Once the matching `v5` BF16 checkpoint is archived and `FE_CARD_KL <= 0.001` passes (plus full Docker `tb41_dev` paired `ABBA` for Box 3), publish `OpenAgents/zealot-large-q8-v1`:
    ```sh
    hf upload OpenAgents/zealot-large-q8-v1 <dir>/zealot-large-350m-gate-q8-v5.zq8 zealot-large-350m-gate-q8-v5.zq8 --commit-message "Publish verified Zealot-Large 350M v5 FeQ8 (#15071)"
    hf upload OpenAgents/zealot-large-q8-v1 <dir>/zealot-large-350m-gate-q8-v5.manifest.json zealot-large-350m-gate-q8-v5.manifest.json
    ~/.openagents/bin/openagents-swarm submit --repo OpenAgents/zealot-large-q8-v1 --json
    ```
- [ ] **`#15071` — `zealot-prm-v43-true2048` absent in GCS:**
  - `gs://openagentsgemini-psionic-ergo-us/zealot-v1/zealot-prm-v43-true2048/` is not present in GCS; latest verified PRM remains `zealot-prm-v42-true2048` (`1da5ccb1...`, already registered in `catalogDragoonV4.ts`). Register `v4.3` once uploaded with verified SHA-256.
- [x] **`#15070` Box 4 — Clean-room Docker `tb41_dev_canary8` paired `ABBA` Rung 1 on Thelio Mira (`100.118.76.123`, completed `2026-12-28T21:55Z`):**
  - Executed strictly post-cleanroom-purge (`3a0503b`, `node scripts/ci/check-zeratul-cleanroom.mjs` = `OK (0 violations)`, `PSIONIC_CODE_DISABLE_MEMORY=1`, `0` infra faults, `0` GPU skips, `0` destructive escapes) against `cartridges-v3.5-active8` on `:18094` (`exp-20261228-cleanroom-15070-tb41-abba-v35`, receipt SHA-256 `85a717f27f30ae7922e0be5b40409279fc9b8900c0fdd0e0bcd446e112dd9d74`): `promotionCriteriaMet = true`, wall time `298.12s -> 248.12s` (`+16.77%` faster, `-50.0s/task`), `L(pi)` `1,014,906 -> 1,012,406` (`lossDeltaBootstrapCI = [-4650.625, -238.0]`), `82.04%` prefix cache, `36` live Zealot receipts, `olmicroSidecarGateStatus = "ok"`. Logged in `experiment_ledger.jsonl` (`cleanroomStatus: "VERIFIED_CLEANROOM"`) and `#15070` closed.
- [ ] **`#15072` Boxes 2 & 3 — Keep `Dragoon-Compact v6.2-2048ctx` QUARANTINED (`p50=153.14ms`, `37.5%` Verify agreement) & distill Compact `v7` / Apply `v5` (`>= 90%` clean AST):**
  - Box 4 (`Dragoon-Eval v2-2048ctx` `ea7d4687...` + `POST /v1/dragoon/eval` + non-blocking `dragoonEvalWorker.ts` post-turn hook, `0.001 ms` p50 active-turn overhead, `2/14` unseen held-out `ATIF-v2.0` tests passing real `vitest run`) is `[x]` verified (`evals/zealot-gate/receipts/lane2-dragoon-eval-v2-bench.json`). On Blackwell `cuda-coax-dp4a-graph` (`evals/zealot-gate/receipts/lane2-dragoon-v62-v43-bench.json`), `Compact v6.2` (`86590e12...`) reached `0/8` polarity errors and `683.5 tok/s` but `p50 = 153.14 ms > 80 ms` and `37.5% < 95%` `Zealot-Verify` agreement (kept fail-closed in `stackQuarantineGate.ts`), and `Apply v4.3` (`f917f140...`) passed throughput (`660.4 tok/s >= 500 tok/s`) and lifted clean compile accuracy `20% -> 60%` (`w=1408`) / `70%` (`w=2816`) but remains `< 90%`.

