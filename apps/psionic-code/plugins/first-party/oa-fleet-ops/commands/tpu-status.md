---
name: tpu-status
description: Probe read-only Ironwood TPU VM status via CLOUDSDK_ACTIVE_CONFIG_NAME=tpu-ops.
usage: "<tpu-vm-name> [zone]"
---

Call `fleet_tpu_probe` in read-only mode on the specified non-prod TPU VM and report concise health metrics.
