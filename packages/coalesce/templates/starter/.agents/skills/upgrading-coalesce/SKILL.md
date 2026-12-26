---
name: upgrading-coalesce
description: Upgrade @openagentsinc/coalesce and @openagentsinc/ui safely across minor and major releases, verify forward-only migrations, and check Coax persisted wire compatibility.
---

# Upgrading Coalesce

Always inspect the version-matched upgrade and deployment guides bundled inside the newly installed packages first:

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs upgrade
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse deployment
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --effuse migrations
```

## Safe Upgrade Checklist

1. **Bump Lockstep Packages Together**:
   - Upgrade `@openagentsinc/coalesce`, `@openagentsinc/ui`, and `effect` (`^4.2.0`) together in `package.json`, then run `pnpm install`.
2. **Diff Offline Docs & Starter Skills**:
   - Run `node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs upgrade` to read breaking/behavioral changes for the exact installed version.
   - Sync `.agents/skills/*` with the latest starter templates so coding agents pick up new API contracts immediately.
3. **Verify Client/Server Subpath Purity**:
   - Confirm browser entrypoints import only `@openagentsinc/coalesce` and `@openagentsinc/ui` (zero `@openagentsinc/coalesce/server` or `node:*` leakage).
4. **Run Boot Validation, Persisted Wire Compat & Forward-Only Migrations**:
   - Verify `CoalesceApp.define(...)` boots with `0` `CoalesceBootValidationError` issues (`APP_KEY`, `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, capability `grants`).
   - Run `verifyCoaxPersistedCompat` (`coax compat`) and forward-only `coalesce migrate` against staging before switching traffic; keep the 5 durable workflow tables (`workflow_runs`, `workflow_steps`, `workflow_waits`, `workflow_tokens`, `workflow_inbox`) backward-compatible for in-flight runs.
5. **Run Full Verification Suite**:
   - Execute `pnpm check && pnpm test` (including `DbTestLayer`, `WorkflowTestLayer`, `AiTestLayer`, and `CoalesceTearTestLayer` suites) before deploying.
