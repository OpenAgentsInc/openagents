---
name: scheduler
description: Schedule 5-field cron tasks (cron_create, cron_list, cron_delete) and interruptible zero-process sleep waits (waking on user_input or task_notification).
---

# Cron Scheduler & Interruptible Sleep (`cron_create`, `cron_list`, `cron_delete`, `sleep`)

Use `psionic/oa-scheduler` for recurring schedules and zero-process reactive waits:

1. **Cron Schedules (`cron_create`, `cron_list`, `cron_delete`)**: Validates 5-field cron expressions (`*/5 * * * *`, `0 9 * * 1-5`, `@hourly`) across `session` or `durable` scopes with multi-session lease safety.
2. **Interruptible Zero-Process Wait (`sleep`)**: Waits up to `3600` seconds without spawning `bash sleep`, waking in `< 10ms` on `AbortSignal`, queued `user_input`, or background `task_notification`.
