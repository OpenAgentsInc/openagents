---
name: upgrading-effuse
description: Upgrade @openagentsinc/effuse, @openagentsinc/effuse-cli, and effect safely across minor and major releases and verify forward-only migrations.
---

# Upgrading Effuse

Always inspect the version-matched upgrade and deployment guides bundled inside the newly installed package first:

```sh
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs upgrade
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs deployment
node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs migrations
```

## Safe Upgrade Checklist

1. **Bump Lockstep Packages Together**:
   - Upgrade `@openagentsinc/effuse`, `@openagentsinc/effuse-cli`, and `effect` (`^4.2.0`) together in `package.json`, then run `pnpm install`.
2. **Diff Offline Docs & Starter Skills**:
   - Run `node .agents/skills/writing-effuse-apps/scripts/docs-path.mjs upgrade` (or `effuse docs upgrade`) to read behavioral changes for the exact installed version.
   - Sync `.agents/skills/*` with the latest starter templates so coding agents pick up new API contracts immediately.
3. **Verify Client/Server Subpath Purity**:
   - Confirm browser entrypoints import only `@openagentsinc/effuse` and `@openagentsinc/effuse/page` (zero `@openagentsinc/effuse/server` or `node:*` leakage).
4. **Run Boot Validation & Forward-Only Migrations**:
   - Verify `EffuseApp.define(...)` boots with `0` `EffuseBootValidationError` issues (`effuse route:list --json`).
   - Run forward-only `effuse migrate` against staging before switching traffic; keep the 5 durable workflow tables (`workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, `workflow_inbox`) backward-compatible for in-flight runs.
5. **Run Full Verification Suite**:
   - Execute `pnpm check && pnpm test` (including `DbTestLayer`, `WorkflowTestLayer`, `AiTestLayer`, and `VirtualClock` suites) before deploying.
