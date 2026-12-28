---
name: fleet-ops
description: Safe Ironwood TPU, GCS, and Tailnet Mira operations (/fleet, /tpu-status, /mira) enforcing CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops, SSH_CONNECTION=1, oa-gpu-lease, hard timeouts, and fail-closed #14680 prod-VM protection.
---

# Safe Ironwood TPU & Tailnet Mira Ops (`fleet_tpu_probe`, `fleet_mira_exec`, `fleet_gcs_ls`)

Use `psionic/oa-fleet-ops` for remote TPU, GCS, and Mira GPU workflows with zero accidental prod disruption:

1. **Non-Expiring Service Account & Safe Env**: Every `gcloud` command enforces `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops` (`oa-tpu-ops@openagentsgemini.iam.gserviceaccount.com`) and `SSH_CONNECTION=1` with hard OS `timeout`s (never `sleep` polling loops).
2. **Fail-Closed `#14680` Prod-VM Deny List**: Refuses ANY probe/stop/restart/compile/benchmark targeting production serving VMs (`oa-conf-*`, `oa-serve-*`, or locked prod systemd units `psionic-qwen4-conf.service`, `psionic-inkling-*.service`).
3. **Tailnet Mira GPU Lease (`fleet_mira_exec`)**: Wraps GPU commands on Mira (`100.118.76.123`) in `oa-gpu-lease` so concurrent jobs never collide.
4. **Slash Commands**: `/fleet`, `/tpu-status`, `/mira <cmd>`.
