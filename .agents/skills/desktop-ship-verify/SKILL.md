---
name: desktop-ship-verify
description: >-
  Use when building, packaging, shipping, or verifying changes to OpenAgents
  Desktop (apps/desktop/ Electron + @openagentsinc/ui + @openagentsinc/agent),
  OpenAgents Web (apps/web/), shared packages (packages/@openagentsinc/*), or OpenAgents iOS (apps/ios/).
---

# OpenAgents Desktop & Mobile Ship & Verification Runbook

## 1. Ground-Truth Check (Before Debugging or Editing)
Always inspect canonical `origin/main` first and check any installed `/Applications/OpenAgents.app` metadata directly:

```sh
git fetch origin main && git rev-parse --short origin/main
if [ -f /Applications/OpenAgents.app/Contents/Info.plist ]; then
  /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" \
    -c "Print :CFBundleVersion" \
    /Applications/OpenAgents.app/Contents/Info.plist
fi
```

## 2. Develop & Test in a Fresh Worktree
- Branch from `origin/main`: `git worktree add ../oa-<topic> origin/main`.
- Install workspace links once at repo root (`pnpm install`).
- Run shared package checks & tests:
  ```sh
  pnpm check:packages
  pnpm test:packages
  ```
- Run Desktop typecheck and tests:
  ```sh
  pnpm --dir apps/desktop typecheck
  pnpm --dir apps/desktop test
  ```
- Run `apps/web/` verification gate (covers `@effect/ui`, `check:native-bridges`, tests, web build, and mobile WebUI build):
  ```sh
  pnpm --dir apps/web verify
  ```
- If you touched iOS (`apps/ios/` or mobile bridge):
  ```sh
  apps/ios/build.sh
  apps/ios/check.sh
  ```

## 3. Mandatory Live E2E Verification (Do NOT Skip)
Verify the **actual user flow** affected by your change before claiming done:
- **Desktop UI / Electron shell:** Build and test the real packaged app (`apps/desktop/build.sh --open` or `pnpm --dir apps/desktop dev`), exercising real clicks, focus, keyboard shortcuts, and window controls.
- **Agent turns / WorkOS / Convex sync:** Run a timeout-bounded live session verifying WorkOS sign-in gating, live streaming responses, tool execution, and Convex conversation hydration.
- **Hosted `openagents.com` + Convex lockstep:** Whenever `apps/web/convex/` or `apps/web/confect/` changed, run `pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `openagents.com` (in a sibling worktree) and verify `100%` table + function parity before shipping, plus probe the live `https://openagents.com` routes after Vercel deploys.
- **Mobile (`apps/ios/`):** Verify `generate.sh` + `xcodebuild -sdk iphonesimulator` + `check.sh` (confirming zero `.wasm` in `Generated/WebUI/`).
- **Safe probes:** Always set `SSH_CONNECTION=1` for any diagnostic `agy` / OAuth CLI commands so macOS `open` never hijacks Chrome.

## 4. Ship & Clean Up
1. Rebase onto `origin/main`, verify `git show --stat`, and push (`git push origin HEAD:main`, with `Co-Authored-By:` and `Agent:` trailers).
2. Package installers when cutting a release:
   ```sh
   OA_CHANNEL=prod apps/desktop/build.sh --installer
   ```
3. Remove your temporary worktree (`git worktree remove ../oa-<topic>`).
