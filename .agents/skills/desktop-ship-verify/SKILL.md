---
name: desktop-ship-verify
description: >-
  Use when building, packaging, shipping, or verifying changes to OpenAgents
  Desktop (apps/desktop/ Electron + StyleX), OpenAgents Mobile
  (apps/mobile/ Nitro UI), OpenAgents Web (apps/web/), or shared packages (packages/@openagentsinc/*).
---

# OpenAgents Desktop, Mobile & Web Ship & Verification Runbook

## 1. Ground-Truth Check (Before Debugging or Editing)
Always inspect canonical `origin/main` first:

```sh
git fetch origin main && git rev-parse --short origin/main
```

## 2. Develop & Test in a Fresh Worktree
- Branch from `origin/main`: `git worktree add ../oa-<topic> origin/main`.
- Install workspace links once at repo root (`pnpm install --prefer-offline`).
- Run shared package checks & tests:
  ```sh
  pnpm check:packages
  pnpm test:packages
  ```
- Run Desktop, Mobile, UI Kit, and Storybook gates:
  ```sh
  pnpm run desktop:check && pnpm run desktop:test && pnpm run desktop:build
  pnpm run mobile:check && pnpm run mobile:test
  pnpm run verify:ui-kit && pnpm run verify:design && pnpm run verify:cleanroom
  pnpm run storybook:build
  ```
- Run `apps/web/` verification gate:
  ```sh
  pnpm --dir apps/web verify
  ```
- Verify Coalesce dual-plane bridge lockstep and instant-launch perf ratchets:
  ```sh
  node scripts/check-coalesce-bridge.mjs
  pnpm perf:psionic:check
  ```

## 3. Mandatory Live E2E Verification (Do NOT Skip)
Verify the **actual user flow** affected by your change before claiming done:
- **Pure-GPU Desktop (`apps/psionic-desktop/`):** Exercise real keyboard focus, command palette, scrolling, and live daemon streaming against `psionic-code`.
- **Web (`apps/web/`):** Run `pnpm --dir apps/web shots` on touched screens and inspect rendered screenshots against `docs/design/DESIGN-BIBLE.md` §5 word budgets.
- **Hosted `openagents.com` + Convex lockstep:** Whenever `apps/web/convex/` or `apps/web/confect/` changed, run `pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `openagents.com` BEFORE pushing `openagents.com`, and verify live `https://openagents.com` routes.
- **Safe probes:** Always set `SSH_CONNECTION=1` for any diagnostic `agy` / OAuth CLI commands so macOS `open` never hijacks Chrome.

## 4. Ship & Clean Up
1. Rebase onto `origin/main`, verify `git show --stat`, and push (`git push origin HEAD:main`, with `Co-Authored-By:` and `Agent:` trailers).
2. Remove your temporary worktree (`git worktree remove ../oa-<topic>`).
