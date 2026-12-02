---
name: desktop-ship-verify
description: >-
  Use when building, packaging, shipping, or verifying changes to OpenAgents
  Desktop (apps/desktop/ Electron + @effect/ui + @opencode/sdk/effect),
  OpenAgents Web (web/), or OpenAgents iOS (apps/openagents-ios/).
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
- Run Desktop typecheck and tests:
  ```sh
  pnpm --dir apps/desktop typecheck
  pnpm --dir apps/desktop test
  ```
- Run shared `web/` verification gate (covers `@effect/ui`, `effect-acp`, `effect-3d`, `check:native-bridges`, tests, web build, and mobile WebUI build):
  ```sh
  pnpm --dir web verify
  ```
- If you touched iOS (`apps/openagents-ios/` or mobile bridge):
  ```sh
  apps/openagents-ios/build.sh
  apps/openagents-ios/check.sh
  ```

## 3. Mandatory Live E2E Verification (Do NOT Skip)
Verify the **actual user flow** affected by your change before claiming done:
- **Desktop UI / Electron shell:** Build and test the real packaged app (`apps/desktop/build.sh --open` or `pnpm --dir apps/desktop dev`), exercising real clicks, focus, keyboard shortcuts, and window controls.
- **Agent turns / WorkOS / Convex sync:** Run a timeout-bounded live session verifying WorkOS sign-in gating, live streaming responses, tool execution, and Convex conversation hydration.
- **Mobile (`apps/openagents-ios/`):** Verify `generate.sh` + `xcodebuild -sdk iphonesimulator` + `check.sh` (confirming zero `.wasm` in `Generated/WebUI/`).
- **Safe probes:** Always set `SSH_CONNECTION=1` for any diagnostic `agy` / OAuth CLI commands so macOS `open` never hijacks Chrome.

## 4. Ship & Clean Up
1. Rebase onto `origin/main`, verify `git show --stat`, and push (`git push origin HEAD:main`, with `Co-Authored-By:` and `Agent:` trailers).
2. Package installers when cutting a release:
   ```sh
   OA_CHANNEL=prod apps/desktop/build.sh --installer
   ```
3. Remove your temporary worktree (`git worktree remove ../oa-<topic>`).
