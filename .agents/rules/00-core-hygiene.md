---
trigger: always_on
description: Core anti-friction execution, verification, worktree, and context hygiene for OpenAgents.
---

# Core Execution Hygiene

- **Canonical ground truth first:** Before editing or auditing, run `git fetch origin main` and inspect canonical files via `origin/main` (never trust a lagging local main checkout). Never edit `/Users/christopherdavid/work/openagents`; work in a fresh worktree (`git worktree add ../oa-<topic> origin/main`) and remove it when done.
- **No polling, ever:** Never loop on `manage_task(status)` or `sleep N`. Let background commands wake you reactively, or do parallel work while they run.
- **Hard timeouts + watchdogs:** Every live test, server probe, or subprocess MUST carry an explicit OS/script timeout (`timeout 60` or `select`/deadline). Never yield on an unbounded background test without a `schedule` watchdog timer.
- **Bounded output & targeted reads:** Pipe verbose shell commands (`| head -n 80`, `--stat`); prefer `rg`/`git grep` over dumping whole files; never re-read unchanged line ranges in the same context window.
- **Real E2E verification before claiming done:** Compile checks, unit tests, and static PNGs are necessary, not sufficient. Verify the actual installed artifact end-to-end (real UI clicks/inputs, live RPCs against real user state, cold `req#1` streaming). Never hide user-requested core flows behind feature flags unless explicitly asked.
- **Darklit v2 & wordiness discipline:** Read `docs/design/DESIGN-BIBLE.md` before touching UI (`apps/web/src/client/`, `packages/ui/`). Use `RingGlyph`, `InlinePair`, `Row`, `RowList`, and `Advanced` on `#000000` ground with `Inter Variable` only (`0` ALL-CAPS labels, `0` chrome monospace, `0` rest descriptions, `<= 35` words per inspector, `"Log in"` never `"Sign in"`). Always run `pnpm audit:wordiness:check && pnpm design:lint:check` and inspect screenshots against `DESIGN-BIBLE.md` §5 word budgets.
- **Convex-before-Vercel lockstep (ZERO drift):** Whenever a change touches `apps/web/convex/` or `apps/web/confect/` and is bumped into `~/work/openagents.com`, run `pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `openagents.com` BEFORE pushing `openagents.com` to `origin/main`, and verify the live `https://openagents.com` route after deploy. Never treat in-memory unit tests or isolated `build-vercel.mjs` probes as proof that production Convex has the new tables or functions.
- **Safe probes:** Always set `SSH_CONNECTION=1` when running diagnostic `agy` / OAuth commands so macOS `open` never hijacks Chrome.
- **Clarify upfront, ship completely:** Use structured `ask_question` upfront for genuine ambiguity instead of guessing or appending trailing `"Would you like me to...?"` offers. Include `Co-Authored-By:` and `Agent: <id>` on every commit; verify `git show --stat` before pushing.
- **Local macOS Metal & swap admission (`#14688`):** Never bypass `/tmp/psionic-metal-heavy.lock` (`metal-host.m` / `metal-guard.coax`), never auto-load idle `> 4 GiB` local Metal LaunchAgents, keep `>= 80 GiB` free on `/System/Volumes/Data` (`scripts/mac/disk-janitor.sh`), and cap local `coax mutate --jobs 4` / `vitest --maxWorkers=4` in multi-agent sessions.
- **Long-session hygiene:** Keep a compact scratch ledger (`*_log.md`/`.json`) so compactions lose zero state. After ~4–6 compactions or a shipped milestone, emit a concise handoff summary and recommend a fresh chat.
