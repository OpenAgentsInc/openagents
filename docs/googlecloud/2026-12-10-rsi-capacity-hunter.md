# OpenAgents GCP RSI Flex-Start Capacity Hunter (`oa-rsi-capacity-hunter`)

**Date:** 2026-12-10  
**Project:** `openagentsgemini` (`us-central1`)  
**Source:** [`scripts/gcp-rsi-capacity-hunter/`](../../scripts/gcp-rsi-capacity-hunter/hunter.ts)  
**Aligned With:** [`docs/rsi/MASTER_SPEC.md`](../rsi/MASTER_SPEC.md) · [`docs/rsi/DOGFOODING_CATALOG.md`](../rsi/DOGFOODING_CATALOG.md) · [`2026-12-10-provisioning-and-hosting-master-plan.md`](./2026-12-10-provisioning-and-hosting-master-plan.md)

---

## What It Does

Runs every **15 minutes** inside Google Cloud (**Cloud Run Job `oa-rsi-capacity-hunter`** triggered by **Cloud Scheduler `oa-rsi-capacity-hunter-15m`**), holding a rolling 14-minute **DWS Flex-Start** reservation window (`params.requestValidForDuration = 840s`) at `$0.00` queue cost across our preferred scarce accelerator profiles:

| Priority | Profile ID | Device & Zone | Mode | RSI Loop & Auto-Dispatched Workload | Hard Cap |
|---|---|---|---|---|---|
| 1 | `tpu7x-1t-sarah-surgery` | `tpu7x-standard-1t` (`1×` Ironwood / `192 GiB`, `us-central1-c`) | Auto-grab | **`D6` (`rsi:behavioral-surgery`)** — runs staged zero-Python `run-sarah-ironwood.sh` (40-layer `Qwen4-35B-A3B` Sarah-Soul / org Bounded-IPO LoRA, uploads PEFT + GGUF LoRA + receipt JSON to GCS, self-deletes) | `3h` (`~$15`) |
| 2 | `tpu7x-4t-sarah-batch` | `tpu7x-standard-4t` (`4×` Ironwood / `768 GiB`, `us-central1-c`) | Auto-grab | **`D6`** — EP8 long-context (`seq_len=1024`) multi-cartridge Behavioral Surgery run, uploads artifacts, self-deletes | `2h` (`~$36`) |
| 3 | `g4-rtx6000-e1d-rsi-bench` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`, `us-east1-d`) | Auto-grab | **`D1+D9`** — Sarah Voice Coding Agent + multi-LoRA serving & Terminal-Bench 4.1 eval runner | `4h` (`~$12`) |
| 4 | `g4-rtx6000-c1b-rsi-bench` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`, `us-central1-b`) | Auto-grab | **`D1+D9`** — fallback zone for RTX PRO 6000 96 GB | `4h` (`~$12`) |
| 5 | `h100-1g-voice-rsi` | `a3-highgpu-1g` (`1× H100 80 GB`, `us-central1-a`) | **Queue-only** | **`D6-voice`** — grabs immediately (`< 30s`) **only when a job JSON is queued** in GCS (`Orpheus-3B` / `CSM-1B` voice LoRA or org-specific RSI shift) so it never burns budget on empty runs | `2h` (`~$8`) |

---

## Email Notifications & Spend Safety Rails

- **Instant Resend Email (`chris@openagents.com`):** Uses existing GCP Secret Manager key `openagents-resend-api-key` (`OpenAgents RSI <no-reply@openagents.com>`):
  - **On Grab:** Device, zone, RSI loop, exact workload, hard auto-delete timer, monthly budget used, GCS output URI, `gcloud compute ssh` command, and one-line early-kill command.
  - **On Completion:** Reads `gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/runs/<runId>/receipt.json`, reaps any terminated tombstone, and emails exit code + artifact paths.
- **Hard Financial Guardrails:**
  - `MAX_ACTIVE_VMS=1` (counts both running hunter VMs and pending Flex-Start ops — never stacks multiple grabs).
  - `MAX_MONTHLY_USD=300` (sub-budget well inside the `$1,500/mo` project ceiling, tracked in `gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/state.json`).
  - Every VM enforces `scheduling.instanceTerminationAction = DELETE` + `scheduling.maxRunDuration <= 6h` at the GCP hypervisor level.
  - `PROFILE_COOLDOWN_HOURS=12` prevents repeat grabs of the same scarce profile within 12 hours unless explicitly queued.

---

## Everyday Commands

```bash
# Queue an org-specific Sarah or RSI LoRA training job (triggers H100 < 30s or TPU7x on next tick)
cat <<'EOF' | gcloud storage cp - gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/queue/org-job-01.json
{
  "jobId": "org-job-01",
  "loopId": "D6",
  "title": "Org Custom Sarah-Soul Surgical LoRA",
  "preferredProfiles": ["tpu7x-1t-sarah-surgery", "h100-1g-voice-rsi"],
  "startupScriptUrl": "gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/sarah-v1/run-sarah-ironwood.sh",
  "maxRunSeconds": 7200,
  "notifyEmail": "chris@openagents.com"
}
EOF

# Inspect live hunter state & stockout telemetry
gcloud storage cat gs://openagentsgemini-psionic-ergo-us/rsi-capacity-hunter/state.json

# Pause or resume instantly
gcloud scheduler jobs pause oa-rsi-capacity-hunter-15m --location=us-central1
gcloud scheduler jobs resume oa-rsi-capacity-hunter-15m --location=us-central1

# Run locally in dry-run mode (or via an OpenAgents recurring routine)
node --experimental-strip-types scripts/gcp-rsi-capacity-hunter/hunter.ts --dry-run
```
