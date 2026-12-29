# Zeratul Regex & Negative-Rule Clean-Room Audit (`#15161`, `2026-12-28`)

## Summary

Full audit and retirement of regex cathedrals and negative (`NEVER` / `do NOT`) prompt rules across `packages/agent/src/psionic-engine/zeratul/` following `DEAD-TB-022`:

| Module | Before (`81ac6d2f`) | After (`#15161`) | Classification & Outcome |
| :--- | :---: | :---: | :--- |
| `promptGate.ts` | `47` regexes, `4` `NEVER` | **`0` regexes, `0` `NEVER`** | **(a) Deleted** all English domain/benchmark heuristics (`git_ssh` principal/HEAD, `hasSpeedupThreshold`, `hasPercentMatchThreshold`, `streamingParserCheckRequired`, `artifactInspectionPaths`, `requiredFileTokens`); **(b) Kept** typed `mutationEpoch` + actual `exitCode` + `detectMaskedVerificationCommand` invariant. |
| `promptGateContract.ts` | `49` regexes (`854` LOC) | **DELETED** | **(a) Deleted** entire file (`-854` LOC, `-49` regexes). |
| `textAndShellSyntax.ts` | — | **`0` regexes** | **(b) Added** quote-aware shell clause lexer (`splitShellClauses`, `stripShellHeredocBodies`, `isReadOnlyBashCommand`, `detectMaskedVerificationCommand`, `isVerificationShellCommand`, `extractBashWrittenTargetsForFlagSec`) and zero-regex string/path helpers. |
| `contextCompiler.ts` | `7` regexes | **`0` regexes** | **(a) Deleted** `isAuditOrDocumentationGoal` English regexes; **(b) Kept** structural path/cwd checks. `ZERATUL_LOCAL_SYSTEM_DIRECTIVE` pinned at **`105` fast-estimated tokens (`<= 120`)**, `100%` positive, core tools always attached. |
| `controller.ts` | `35` regexes | **`0` regexes** | **(c) Live Day-to-Day routing** via `oa.zealot.route-agy.v2` (`triageDayToDayAgyRouteEffect` + `DecisionSettingsArtifactV1`); retired `DAYTODAY_*_RE` regexes in favor of zero-regex structural offline fallback + `[fenix_exec_receipt.v1]` / XML string scanners. |
| `controllerGates.ts` | `41` regexes | **`2` regexes** | **(a) Retired** English prose regexes (`LEADING_ACTION_ANNOUNCEMENT_RE`, `TRAILING_ACTION_SENTENCE_RE`, `REPEATED_SELF_TALK_INTENT_RE`); **(b) Moved** shell checks to `textAndShellSyntax.ts`; kept strictly `2` `<tool_call>` XML wire-spill syntax regexes. |
| `workingMemory.ts` | `105` regexes | **`2` regexes** | **(a) Retired** prose checklist/goal regexes; **(b) Moved** shell classification to `textAndShellSyntax.ts`; kept strictly `2` read-tool wire format parsers (`File: ... (lines A-B of N)` header + numbered/hashline line parser). |
| `systemOneClient.ts` | `56` regexes | **`6` regexes** | **(a)/(c) Retired** English intent/route/recovery regexes (`ACTIONABLE_IMPLEMENTATION_GOAL_RE`, `PURE_READONLY_*_RE`, `PROSE_ACTION_INTENT_RE`, `deepCues`) in favor of typed runtime state + neural `oa.zealot.route` / `oa.zealot.verify`; kept `1` cartridge semver wire parser + `5` Layer-1 security diff rules (`hardcoded-secret`, `shell-injection-exec`, `unsafe-eval`, `sql-string-concat`, `tls-verification-disabled`). |
| `rlmRuntime.ts` | `5` regexes | **`0` regexes** | **(b) Moved** noisy-command and extension checks to `textAndShellSyntax.ts`. |
| `dragoonClient.ts` | `24` regexes | **`2` regexes** | **(b) Kept** strictly `FILE_PATH_ANCHOR_RE` + `STRUCTURED_ERROR_CODE_RE` syntax parsers for `#15072` path/error-code grounding. |
| `dragoonEvalWorker.ts` | `29` regexes | **`4` regexes** | **(b) Kept** strictly `3` secret/PII scrubbers + `1` unified diff hunk `^@@` header parser. |
| **Total (`zeratul/*.ts`)** | **`398` (`91` named rules)** | **`16` real regexes (`18` scanner count `<= 22`)** | **`-95.5%` reduction; `0` English intent/domain heuristics; guarded permanently by `zeratulPromptGate.pbt.test.ts`.** |
