---
name: fleet
description: Inspect Ironwood TPU, GCS artifacts, and Tailnet Mira status safely with #14680 prod-VM protection.
usage: "[status|tpu|mira|gcs <prefix>]"
---

Use `fleet_tpu_probe`, `fleet_mira_exec`, and `fleet_gcs_ls` to check fleet health under `CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops`, `SSH_CONNECTION=1`, and hard OS timeouts.
