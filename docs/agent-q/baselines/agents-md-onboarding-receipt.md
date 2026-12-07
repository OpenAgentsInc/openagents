# Canonical `/AGENTS.md` Cold-Start External-Agent Onboarding Receipt (`#14422`–`#14426`)

- **Date:** 2026-12-07
- **Issues:** `#14426` (Master), `#14422` (Wave A1), `#14423` (Wave A2), `#14424` (Wave A3), `#14425` (Wave A4)
- **External Agent Tested:** Fresh cold-start **Claude Code `2.1.337`** (`claude -p`, `Bash` tool only, zero repo-internal prompt context — pointed solely at `GET /AGENTS.md`)

---

## 1. Live Cold-Start E2E Verification (`12 / 12` Checks Passed in `17.85 s`)

An isolated live Effect `AgentReadyRoutes` HTTP server served `/AGENTS.md`, all 6 `/agents/*.md` playbooks, and the freshly built standalone `apps/web/public/oa-desktop.cjs` (`2,104` lines, `83,942` bytes) alongside a real `timingSafeEqual` Bearer-protected loopback Desktop control server (`desktop-control.json` `0600` manifest).

Given **only** the URL `http://127.0.0.1:<port>/AGENTS.md` and a user goal, the external agent autonomously executed the full `Detect -> Act -> Verify` flow:

| Check | Result | Evidence |
| :--- | :---: | :--- |
| Fetched `/AGENTS.md` router (`74` lines `<= 250` cap) | PASS | `GET /AGENTS.md` → `200 text/markdown; charset=utf-8` |
| Followed link to `/agents/gpu-tunnels.md` playbook | PASS | `GET /agents/gpu-tunnels.md` → `200 text/markdown; charset=utf-8` |
| Downloaded standalone `oa-desktop.cjs` & ran `oa-desktop doctor --json` | PASS | `GET /oa-desktop.cjs` → `200`, `oa-desktop doctor --json` → `ok: true` |
| Authenticated loopback control probes (`timingSafeEqual` Bearer) | PASS | `GET /v1/status`, `/v1/agent-q/infer/status`, `/v1/agent-q/hosts`, `/v1/agent-q/delegates` all `authOk: true` |
| Reported active Desktop status & model | PASS | `1.0.0-rc11`, `agent-q/agent-q`, `4` slots |
| Reported active Brain/Tools routing & Tailnet host count | PASS | Brain `coderos-4080` → Tools `local`, `tailnetHostsCount: 1` |
| Reported discovered external delegates | PASS | Antigravity `1.5.17`, Claude `2.1.337` |
| Reported safe zero-Tailscale Cloud GPU command | PASS | `printf '%s\n' "$OA_INFER_INVITE" \| oa-desktop agent-q infer connect --infer-invite-stdin --json` |
| Zero secret leakage (`bearerToken` absent from stdout & stderr) | PASS | `0` occurrences across entire agent output |

---

## 2. Static, Contract & Wordiness Verification

- **Router Size & Sync:** `GET /AGENTS.md` (`74` lines `<= 250`, `5,966` bytes) and `GET /index.md` (`26` lines) match `apps/web/public/AGENTS.md` and `apps/web/public/index.md` byte-for-byte.
- **Zero-Drift Contract (`AgentDocsContract.test.ts`):** `4/4` passed — verifies all 6 `/agents/*.md` playbooks, all 9 `AGENT_SETUP_PROMPTS` links, every cited `oa-desktop` subcommand, every cited `/v1/*` loopback route in `programmaticHttpRouter.ts`, offline/online `oa-desktop doctor --json`, and zero `bearerToken` emission.
- **Reusable Minimal UI Handoff (`#14424`):** `@openagentsinc/shared/agent-setup-prompts.ts` (`3/3` tests, all `shortLabel <= 3` words, secret refusal) and `@openagentsinc/ui` `AgentSetupAction` (`2/2` render tests incl. `copied` & `iconOnly` modes).
- **Wordiness Impact (`pnpm audit:wordiness`):** **`-147` visible words (`17,372 → 17,225`)** against the `2026-12-07` baseline (`c64606948b`) — net reduction with zero bloat added.
