# DEPLOY

Canonical deployment and release instructions for OpenAgents products and infrastructure. Follow [AGENTS.md](AGENTS.md) for worktree isolation, commit trailers, and end-to-end verification rules before shipping any release.

---

## 1. Psionic Code CLI (`apps/psionic-code`) — Zero-Downtime npm Releases

Psionic Code ships to npm as **7 linked packages** built from a single version in `apps/psionic-code/package.json`:
- **5 platform optionalDependencies:** `@openagentsinc/psionic-code-{darwin-arm64,darwin-x64,linux-x64,linux-arm64,win32-x64}` (compiled Bun CLI binary + `@opentui/core` FFI library + lightweight Psionic/swarm sidecars + Apple Metal `.metal` shaders on `darwin-arm64`). Precompiled CUDA `*.ptxb` kernel blobs (~331 MiB combined) are intentionally **excluded** from base platform npm packages (`#14990`) so Cloud-only/headless `npx` installs stay lean (~227 MB unpacked on `linux-x64`, down from ~545 MB) and are lazy-fetched with SHA-256 verification from the pinned `OpenAgentsInc/psionic` GitHub Release (`PSIONIC_SIDECAR_RELEASE`) into `~/.openagents/bin/` on `setup`, `models install <pack>`, or first local CUDA sidecar boot.
- **Scoped meta-package:** `@openagentsinc/psionic-code` (pins exact version in `optionalDependencies`)
- **Unscoped alias wrapper:** `psionic-code` (pins exact version in `dependencies`; powers `npx psionic-code` and `npm i -g psionic-code`)

### Dist-Tag Rules & Prerelease Safety
`apps/psionic-code/scripts/publish-npm.ts` enforces strict SemVer dist-tag routing:
- **Stable versions** (e.g. `0.2.0`) default to dist-tag `latest` (`npx psionic-code`).
- **Prerelease versions** automatically infer their dist-tag from the prerelease identifier:
  - `0.2.0-rc.1`, `0.2.0-rc.2` → **`rc`** (`npx psionic-code@rc`)
  - `0.2.0-beta.1` → **`beta`** (`npx psionic-code@beta`)
  - `0.2.0-alpha.1` → **`alpha`** (`npx psionic-code@alpha`)
  - `0.2.0-canary.1` → **`canary`** (`npx psionic-code@canary`)
  - Numeric/other prerelease (e.g. `0.2.0-0`) → **`next`** (`npx psionic-code@next`)
- **Footgun guard:** Publishing a prerelease version to `--tag latest` is **refused** by default (exit 1) unless `--allow-prerelease-latest` is explicitly passed.
- Prefer dot-separated prerelease numbers (`0.2.0-rc.1`, `0.2.0-rc.2`, …, `0.2.0-rc.10`) so SemVer sorts cleanly.

### Zero-Downtime 5-Phase Rollout (Why We Never Publish Directly to `latest` / `rc`)
`npm publish --tag <live-tag>` flips the live dist-tag **immediately**, while npm's async security scanner leaves large binary tarballs returning HTTP `404` for 2–10+ minutes. Publishing directly to `latest` or `rc` breaks `npx` for every user during that window.

`apps/psionic-code/scripts/publish-npm.ts` eliminates that window with a 5-phase **staging → verify → atomic promote** pipeline:
1. **Stage all 5 platform packages under `--tag staging`:** `latest` and `rc` remain 100% untouched on the previous working release while npm scans all 5 platform tarballs in parallel.
2. **Gate on tarball + install packument convergence:** Every platform target must return **both** `HEAD <tarballUrl>` = HTTP `200` **and** `GET https://registry.npmjs.org/<pkg>` (`Accept: application/vnd.npm.install-v1+json`, `Cache-Control: no-cache`) containing `versions[version]`.
3. **Stage meta-packages sequentially under `--tag staging`:** Publish `@openagentsinc/psionic-code` → wait for HTTP `200` tarball + install packument → publish `psionic-code` → wait for HTTP `200` tarball + install packument.
4. **Pre-promotion cold-cache live smoke check:** Runs `npx --yes psionic-code@<version> --version` in an isolated temporary `npm_config_cache` (up to 5 attempts across CDN edges, skippable only via `--skip-smoke`). If this fails, the script **aborts before touching `latest` / `rc`** so users stay safely on the previous release.
5. **Atomic bottom-up promotion + cleanup:** Runs `npm dist-tag add <pkg>@<version> <target-tag>` bottom-up (5 platform packages → `@openagentsinc/psionic-code` → `psionic-code` **LAST**), then removes the temporary `staging` tag (`npm dist-tag rm <pkg> staging`).

### Release Procedure (RC or Stable)
Run inside an isolated git worktree off `origin/main` (never edit `/Users/christopherdavid/work/openagents`):

```sh
# 1. Fresh worktree off origin/main
git fetch origin main
git worktree add ../oa-psionic-release origin/main
cd ../oa-psionic-release
pnpm install --prefer-offline

# 2. Set version in apps/psionic-code/package.json (e.g. "0.2.0-rc.3" or "0.2.0")
#    Verify typecheck & tests:
pnpm --dir apps/psionic-code check
pnpm --dir apps/psionic-code test:local

# 3. Build all 5 targets, run the bundle verification gate, emit release manifest + compressed binaries for releases.openagents.com, and pack tarballs
#    (Writes dist/npm/cloud-receipt.json + dist/npm/checksums.json + dist/npm/releases/*.gz — publish-npm.ts refuses to publish without a passing receipt matching package.json version.)
cd apps/psionic-code
bun scripts/build-npm.ts --all-targets --pack --emit-checksums --compress gzip

# 4. Dry-run verify staging + promotion + release manifest plan (auto-infers 'rc' for 0.6.0-rc.*, 'latest' for 0.6.0)
bun scripts/publish-npm.ts --dry-run

# 5. Live zero-downtime publish + releases.openagents.com/psionic-code/latest.json upload (requires `npm whoami` == openagentsinc; allow ~15–20m for npm async scanning)
bun scripts/publish-npm.ts
# Optional explicit tag override: bun scripts/publish-npm.ts --tag rc

# 6. Verify live install on target tag, confirm untouched channels, and verify update --check
npm view psionic-code dist-tags --json
curl -fsS https://releases.openagents.com/psionic-code/latest.json | head -n 20
npx --prefer-online --yes psionic-code@rc --version   # or `psionic-code` for latest
npx --yes psionic-code@rc update --check

# 7. Commit version bump & any release fixes, rebase onto origin/main, push, and clean up worktree
```

Users upgrading immediately after a new RC can bypass local `~/.npm/_cacache` TTL with:
```sh
npx --prefer-online psionic-code@rc
```

---

## 2. OpenAgents Web & Unified 100% Vercel Backend (`apps/web` + `~/work/openagents.com`)

**100% Vercel Unified Backend (Option A — Cloud Run `OpenAgentsWebBackend` retired):** `apps/web` deploys as the single unified Vercel web & API backend using **Vercel Fluid Compute** (`maxDuration: 300` for HTTP/SSE & Cloud Agent control-plane routes), **pooled PostgreSQL 17** (`khala-sync-pg` behind a serverless pooler in production/staging, `node:sqlite` in local/self-hosted dev), **`@vercel/blob`** (encrypted auth vault & Cloud Agent state/events), and **`@vercel/sandbox`** (persistent async Cloud Agent sandboxes under `/api/cloud-agents/*` via `apps/web/api/cloud-agent.ts` and `apps/web/vercel.json`).

**Boutique Effect `4.2.0` Core:** All endpoints (including `apps/web/src/server/cloudAgentVercel/` and `apps/web` APIs) run directly on standard Effect `4.2.0` (`effect/http` `HttpRouter`/`HttpServer`, `effect/Schema`, and `@openagentsinc/server-core` SQL/storage/telemetry/realtime primitives). `@openagentsinc/effuse`, `@openagentsinc/effuse-cli`, and `apps/effuse-site` are fully retired and deleted.

**Migrate-before-deploy lockstep (ZERO schema drift):** Whenever a change touches `apps/web/src/server/db/` or `apps/web/database/` and is bumped into `~/work/openagents.com`, run forward-only PostgreSQL migrations against staging/production before promoting the Vercel deployment:

```sh
# Inside a worktree of ~/work/openagents.com AFTER bumping vendor/openagents:
pnpm install --prefer-offline
CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config" pnpm db:migrate:staging -- --json
CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config" pnpm db:migrate:production -- --json
```

Only push `openagents.com` to `origin/main` (triggering the unified Vercel edge + Fluid Compute Functions deploy) **after** production PostgreSQL 17 migrations succeed, then verify `https://openagents.com` and `GET https://openagents.com/api/cloud-agents/health` end-to-end.

*(Required Vercel project env vars for Cloud Agent Fluid Compute Functions: `BLOB_READ_WRITE_TOKEN`, `CLOUD_AGENT_API_TOKEN`, `CLOUD_AGENT_VAULT_KEY`, `CLOUD_AGENT_OWNER_EMAIL`, `OPENAGENTS_AUTH_ORIGIN`, and `DATABASE_URL`.)*

---

## 3. Production Confidential GPU TEE Fleet (`#14680`)

**Hard Prod vs. Bench Isolation:** Never run `systemctl stop`/`restart`, ad-hoc compiles, or kernel benchmarks on live production serving VMs (`oa-conf-h100-us-2`, `oa-conf-h100-2`, `oa-conf-g4-us-1`, `oa-serve-us`; locked via `10-prod-lock.conf` `RefuseManualStop=yes`). Run CUDA benchmarks on `psionic-rtx6000-pylon` or ephemeral benchmark VMs provisioned via `scripts/gcp-confidential-gpu/provision.sh` (torn down immediately after).

Roll out TEE serving binary and kernel upgrades **exclusively** via `scripts/deploy-psionic-conf.sh`:
```sh
# Single replica upgrade (enforces sibling quorum gate, Caddy drain, atomic symlink swap,
# loopback /health + live SSE smoke test with automatic rollback, and lock restoration):
scripts/deploy-psionic-conf.sh --target oa-conf-h100-us-2 --binary ./psionic-qwen4-serve --kernels ./qwen4-kernels-cuda.ptxb

# Full N+1 rolling upgrade across the pool:
scripts/deploy-psionic-conf.sh --roll-all --version vYYYY.MM.DD
```

### 3.1 Unattended GCP / TPU & GCS Service Account Auth (`tpu-ops`)

Human Google Workspace `gcloud` OAuth sessions (`chris@openagents.com`) expire interactively every ~12–16 hours and fail non-interactive `/goal` loops (`Reauthentication failed`). Use the dedicated non-expiring service account profile **`tpu-ops`** (`oa-tpu-ops@openagentsgemini.iam.gserviceaccount.com`, key at `~/work/.secrets/oa-tpu-ops.json` with `chmod 600` — **never print or commit**) for all unattended TPU SSH and GCS artifact sync commands, keeping your personal `default` `gcloud` configuration untouched:

```sh
# Unattended TPU SSH & GCS operations (zero OAuth expiry):
CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops gcloud compute ssh <vm> --zone=us-central1-c --project=openagentsgemini --command='...'
CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops gcloud storage ls "gs://openagentsgemini-psionic-ergo-us/zealot-v1/"
```

*(Note: Cloud SQL `khala-sync-pg` & Cloud Run `OpenAgentsWebBackend` deploys in §2 continue to use `CLOUDSDK_CONFIG="$HOME/work/.secrets/gcloud-sa-config"`. On a fresh developer machine, provision `tpu-ops` with `roles/compute.instanceAdmin.v1`, `roles/compute.osAdminLogin`, `roles/iap.tunnelResourceAccessor`, `roles/iam.serviceAccountUser`, and project + bucket `roles/storage.objectAdmin` using `--condition=None`, activate `oa-tpu-ops.json` inside `gcloud config configurations create tpu-ops`, then switch back to `default`.)*

---

## 4. Voice Cluster Gateway (`oa-voice`, Cloud Run)

Bundles `apps/web/src/server/voiceGatewayMain.ts` and deploys `oa-voice` to GCP Cloud Run (`us-central1`):
```sh
scripts/deploy-voice-gateway.sh
```

---

## 5. OpenAgents Desktop (`apps/desktop/`)

- **Local verified build & security gate (main, preload, 8 Electron fuses, BrowserWindow hardening, TrustedIpc, StyleX renderer):**
  ```sh
  pnpm run desktop:check && pnpm run desktop:test && pnpm run desktop:build
  ```
- **Local macOS launch (branded ad-hoc signed `.electron-runtime/OpenAgents.app`):**
  ```sh
  pnpm run desktop:start
  ```
- **macOS arm64 DMG & ZIP packaging (`apps/desktop/electron-builder.yml` → `OpenAgentsInc/openagents` GitHub Releases):**
  ```sh
  pnpm --dir apps/desktop run build:dmg
  ```

---

## 6. OpenAgents Mobile (`apps/mobile/ios/` — TestFlight)

Archives `com.openagents.app` (`ITSAppUsesNonExemptEncryption = false`, bundled `PsionicSans`/`PsionicMono`), provisions `"OpenAgents App Store"`, exports the signed IPA, and uploads to App Store Connect / TestFlight (internal testing only):

```sh
apps/mobile/ios/release.sh /tmp/openagents-mobile-release-$(date +%s)
python3 apps/mobile/ios/tools/app_store.py status --version 1.0.0 --build 1
```

---

## 7. Related Runbooks & Policies

- [docs/deployment/release-set.md](docs/deployment/release-set.md) — coordinated API + room + page release-set policy
- [docs/deployment/service-levels.md](docs/deployment/service-levels.md) · [docs/deployment/soak.md](docs/deployment/soak.md) · [docs/deployment/crash-reports.md](docs/deployment/crash-reports.md)
- [docs/psionic/huggingface-publishing-runbook.md](docs/psionic/huggingface-publishing-runbook.md) — model weight publishing
- [NEEDS_OWNER.md](NEEDS_OWNER.md) — owner-only taps, keys, payments, and sign-offs
