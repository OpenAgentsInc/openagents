# Two-Track Architecture (`Local` vs. `Pro`) — Qualification & Verification Receipt

**Date:** 2026-12-07  
**Master Roadmap:** `#14465` (Waves `T0`–`T6`: `#14458`, `#14459`, `#14460`, `#14461`, `#14462`, `#14463`, `#14464`)  
**Canonical Spec:** [docs/audits/2026-12-07-local-vs-pro-two-track-architecture-audit.md](2026-12-07-local-vs-pro-two-track-architecture-audit.md)

---

## 1. Landed Commits on `origin/main`

| Wave | Issue | Commit | Scope |
| --- | --- | --- | --- |
| Spec | — | `c5d2303e93` | Full Two-Track Local vs. Pro architecture audit & specification |
| **T0** | `#14458` | `dfb92e0ea0` | `#authority` Coax policies (`mode-authority.coax`, `usd-credit-policy.coax`, `sync-egress-gate.coax`, `placement-policy.coax`, `q_authority.coax`, `q_split_routing.coax`, `flags.coax`), `apps/daemon/host.coax --mode local\|pro`, and 4 registered protocol schemas (`protocols/proto/registry.json`) |
| **T1** | `#14459` | `6580e4d1bc` | `@openagentsinc/shared/mode.ts` TS parity + Effect Schemas, Confect `accounts.plan`/`offlineSyncPreference`, `CreditLedgerService.grantCredits`, `stripeCreditsRoutes.ts` (`GET /api/mode`, `POST /api/credits/checkout`, HMAC-SHA256 `POST /api/webhooks/stripe-credits`), Desktop zero-gate Local boot |
| **T2** | `#14460` | `72ceb150da` | iOS/Android on-device Local dictation flags, Desktop offline `localTranscriptsStore.ts` SQLite, Confect `audioTranscripts` table, `proAudioRoutes.ts` (`POST /api/voice/token`, `POST /api/audio/transcriptions`, `GET/POST /api/audio/transcripts`) |
| **T3** | `#14461` | `6f836f96b1` | Desktop `localProjectsStore.ts` (Projects, Library, Work checklist, Local Routines), `localMemoryBridge.ts` (`VerifiedMemoryLedger`), `localEnvironmentsProvider.ts`, CLI `apps/cli/vault.coax --local` / `OPENAGENTS_MODE=local`, sidebar parity |
| **T4** | `#14462` | `063acd2e50` | `syncPromoteRoutes.ts` (`POST /api/sync/promote`, `GET /api/sync/promoted`), Desktop `localSyncPromoter.ts`, `OfflineOutbox.setOfflineForced`, iOS/Android `MobileCloudSessionBridge` Local Direct Pairing |
| **T5** | `#14463` | `48b37016cd` | Darklit `mainShellView.ts` / `settingsPaneView.ts` Local parity, `/pricing` Two-Track statements, `/AGENTS.md` + `public/AGENTS.md`, `oa-desktop doctor --json` `mode` block, superseded banners on `docs/v1/README.md` & `docs/sync/README.md`, `AGENTS.md` & `docs/REPO-MAP.md` `runtime/` cleanup |

---

## 2. Empirical Verification Matrix (Exact Commands & Observed Outputs)

### A. Coax `#authority` Policies & Mutation Testing (0 Surviving Mutants)
- `./vendor/coax/coax/bin/coax test` across all 7 touched `#authority` files: **33 checks, 33 passed, 0 failed**:
  - `runtime/agent/mode-authority.coax` (`2/2` checks; `91/91` mutants killed, `0` survived)
  - `runtime/pay/usd-credit-policy.coax` (`2/2` checks; `77/78` killed, `1` equiv, `0` survived)
  - `runtime/convex-sync/sync-egress-gate.coax` (`2/2` checks; `35/35` killed, `0` survived)
  - `runtime/agent/engine/placement-policy.coax` (`4/4` checks; `21/21` `--changed` killed, `0` survived)
  - `runtime/agent/q_authority.coax` (`7/7` checks; `21/21` `--changed` killed, `0` survived)
  - `runtime/agent/q_split_routing.coax` (`12/12` checks; `31/31` `--changed` killed, `0` survived)
  - `runtime/agent/desktop/flags.coax` (`4/4` checks; `54/55` `--changed` killed, `1` equiv, `0` survived)

### B. Live Offline Local-Track E2E Probes (Zero WAN Egress, `$0.00`)
1. **Daemon Local Mode (`apps/daemon/host.coax`):**
   - Command: `HOME="$TMP_D" ./vendor/coax/coax/web/tool.sh apps/daemon/host.coax serve --mode local --for 1`
   - Observed: `Coder host npub1... in local mode (cloud relay disabled), engine claude`
   - Persisted `daemon.json`: `{"schema":"openagents.environment.daemon.v1alpha1",...,"mode":"local","relay":"",...}`
2. **CLI Local PQ Vault (`apps/cli/vault.coax`):**
   - Command: `./apps/cli/build.sh --cli` + `HOME="$TMP_HOME" OPENAGENTS_MODE=local ./apps/cli/build/openagents vault put/list/get/rm`
   - Observed: Sealed (`b5cb38a9bdd8e8afd00941d385a8c6ef demo-note 34 bytes`), listed, unsealed with byte-for-byte `diff -u` match, deleted (`no files`), zero GCS/WAN requests.

### C. TypeScript Packages, Desktop, Web & Mobile Gates
- `pnpm check:packages`: **7/7 packages passed** (`shared`, `ui`, `agent`, `effect-acp`, `effect-3d`, `worlds`, `voice`, `0` TS errors).
- Package unit/integration suites:
  - `pnpm --dir packages/shared test`: **20/20 files, 90/90 tests passed** (includes `tests/mode.test.ts`).
  - `pnpm --dir packages/ui test`: **40/40 files passed**.
  - `pnpm --dir packages/effect-acp test`, `packages/effect-3d test`, `packages/worlds test`, `packages/voice test` (`14/14` tests): **all passed**.
  - `pnpm --dir packages/agent exec vitest run tests/p2p-relay-v2.test.ts tests/p2p-sandbox-blob.test.ts`: **2/2 files passed**.
- Desktop (`apps/desktop`):
  - `pnpm --dir apps/desktop typecheck`: **0 errors**.
  - `pnpm --dir apps/desktop test`: **32/32 files, 147/147 tests passed** (note: `src/main/psionic/qwen4-ui-ipc.test.ts` initially hit a 5s timeout under heavy parallel load and passed `4/4` in `102ms` on immediate rerun; includes `localTranscriptsStore.test.ts`, `localProjectsStore.test.ts`, `localSyncPromoter.test.ts`, `authSessionRecovery.test.ts`, `desktop.test.ts`).
- Web (`apps/web`):
  - `pnpm --dir apps/web check`: **0 errors** (root + `confect` + `convex`).
  - Two-Track HTTP & contract suites (`StripeCreditsAndMode.test.ts`, `ProAudioRoutes.test.ts`, `SyncPromote.test.ts`, `AgentDocsContract.test.ts`, `AgentReady.test.ts`): **5/5 files, 23/23 tests passed**.
  - `pnpm audit:wordiness:check`: **9,248 words <= 9,330 ceiling** (passed).
  - `pnpm design:lint:check` + `css-audit`: **0 regressions, `css-audit: ok`**.
- Mobile (`apps/ios` & `apps/android`):
  - `xcrun swiftc -parse apps/ios/Sources/MobileCloudSessionBridge.swift`: **0 syntax errors**.

---

## 3. Honest Remaining Production-Environment Prerequisites (Owner Actions)

All code, policies, schemas, and automated unit/HTTP/offline-E2E checks are verified and pushed to `origin/main`. Live hosted production validation against external third-party services remains gated on owner secrets already recorded in [NEEDS_OWNER.md](../../NEEDS_OWNER.md):
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `OA_PUBLIC_ORIGIN` for live Stripe Checkout & production webhook delivery (`POST /api/credits/checkout`, `POST /api/webhooks/stripe-credits`).
- `GEMINI_API_KEY` for live Pro Gemini 4 Live ephemeral token minting (`POST /api/voice/token`).
- `OA_PRO_ASR_URL` (pointing to a live hosted `psionic-transcribe-serve` 2B worker) for live Pro cloud transcription (`POST /api/audio/transcriptions`).
- Real iOS Xcode/TestFlight and Android Gradle signing builds on a device for on-device dictation and LAN/Tailscale direct pairing smoke testing.
- Unrelated pre-existing `wire-check` failures in commit `303ae9ef48` (`evals/fastpath-bench/*.mjs`, 5 unregistered `openagents.agent-q.*` schema IDs) were observed on `origin/main` during Wave T5 push and left untouched so we did not clobber sibling agent work.
