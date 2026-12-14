# OpenAgents GCP RSI Capacity Hunter (`scripts/gcp-rsi-capacity-hunter`)

Declarative **Alchemy v2** (`alchemy@2.0.0-beta.88` + `@alchemy.run/gcp@2.0.0-beta.88` + `effect@4.2.0`) stack managing the stateless GCP Flex-Start Capacity Hunter Cloud Run Job, 15-minute Cloud Scheduler trigger, Secret Manager binding, and least-privilege IAM.

## Owned & Referenced GCP Resources (`alchemy.run.ts`)

- **GCS State Backend (`GCP.state()`):** `gs://oa-alchemy-state-openagentsgemini/rsi-capacity-hunter`
- **Secret Manager (`GCP.SecretManager.Secret.lookup`):** References `openagents-resend-api-key` (or creates a stage-isolated secret when `HUNTER_CREATE_STAGE_SECRET=true`) and mounts it as `RESEND_API_KEY` via `valueSource.secretKeyRef`.
- **Least-Privilege IAM (`GCP.IAM.ServiceAccount` + `GCP.IAM.Member`):**
  - Mints a dedicated scheduler service account (`oa-rsi-sched-<stage>`) granted **only** `roles/run.invoker` on the target `GCP.Run.Job` (`kind: "run.job"`).
  - Non-prod stages (`--stage dev`) also mint an isolated runner service account (`oa-rsi-hunter-dev`) granted **only** `roles/secretmanager.secretAccessor` on `openagents-resend-api-key` and `roles/storage.objectUser` on `openagentsgemini-psionic-ergo-us`, with `MAX_ACTIVE_VMS=0` so zero VMs can be requested.
- **Cloud Run Job (`GCP.Run.Job`):**
  - `oa-rsi-capacity-hunter` in `prod`; `oa-rsi-capacity-hunter-<stage>` in non-prod.
  - `taskCount: 1`, `maxRetries: 0`, `timeout: "180s"`, `limits: { cpu: "1", memory: "512Mi" }`.
- **Cloud Scheduler Job (`GCP.CloudScheduler.Job`):**
  - `oa-rsi-capacity-hunter-15m` in `prod`; `oa-rsi-capacity-hunter-15m-<stage>` in non-prod.
  - `schedule: "*/15 * * * *"`, `timeZone: "America/Chicago"`, `httpMethod: "POST"`, OAuth token scoped to `schedulerSa.email`, with `httpTarget.uri` interpolated directly from `hunterJob.{location,project,jobId}`.

## Image Build Modes

1. **Prebuilt Artifact Registry Image (`HUNTER_IMAGE_MODE=prebuilt`, default when local Docker is unavailable):**
   ```sh
   IMAGE="$(./scripts/gcp-rsi-capacity-hunter/alchemy.sh build-image)"
   HUNTER_IMAGE="$IMAGE" ./scripts/gcp-rsi-capacity-hunter/alchemy.sh deploy --stage prod
   ```
2. **Local Docker / Effect-Native Build (`HUNTER_IMAGE_MODE=local`, when local Docker is running):**
   ```sh
   HUNTER_IMAGE_MODE=local ./scripts/gcp-rsi-capacity-hunter/alchemy.sh deploy --stage dev
   ```
   Bundles `hunter.job.ts` and pushes directly to Artifact Registry via BuildKit.

## Stage Lifecycle & Verification

```sh
# Install pinned Alchemy + Effect 4.2.0 deps and run typecheck + unit tests
pnpm --dir scripts/gcp-rsi-capacity-hunter install
pnpm --dir scripts/gcp-rsi-capacity-hunter check
pnpm --dir scripts/gcp-rsi-capacity-hunter test

# Isolated dev stage dry-run deploy, zero-diff plan, and full teardown
./scripts/gcp-rsi-capacity-hunter/alchemy.sh deploy --stage dev
./scripts/gcp-rsi-capacity-hunter/alchemy.sh plan --stage dev
./scripts/gcp-rsi-capacity-hunter/alchemy.sh destroy --stage dev
```

## Production Cutover / Adoption Note (`deploy.sh` → `alchemy.run.ts`)

Production resources (`oa-rsi-capacity-hunter` and `oa-rsi-capacity-hunter-15m` in `us-central1`) were adopted in-place into Alchemy state via:

```sh
./scripts/gcp-rsi-capacity-hunter/alchemy.sh deploy --stage prod --adopt
```

In-place `--adopt` stamps Alchemy ownership onto the existing `oa-rsi-capacity-hunter` Cloud Run Job and `oa-rsi-capacity-hunter-15m` Cloud Scheduler Job without creating a parallel cron, guaranteeing **exactly one** 15-minute scheduler triggers `oa-rsi-capacity-hunter` in production. `deploy.sh` is deprecated and now delegates to `alchemy.sh`.
