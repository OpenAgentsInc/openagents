---
name: mira
description: Run a bounded command on Tailnet Mira (100.118.76.123) wrapped in oa-gpu-lease with a hard timeout.
usage: "<cmd>"
---

Call `fleet_mira_exec` with `requireGpuLease: true` for GPU jobs and a bounded `timeoutSec`.
