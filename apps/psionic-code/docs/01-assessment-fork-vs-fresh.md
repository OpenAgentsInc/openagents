# 01 — Assessment: Fork vs. Start Fresh

## Decision

**Start fresh — do NOT fork the Claude Code source snapshot (`~/work/cc`).**

Build **Psionic Code** as a clean-room **Effect v4** workspace application in `apps/psionic-code/` on top of [`@openagentsinc/agent`](../../../packages/agent/package.json), [`@openagentsinc/shared`](../../../packages/shared/package.json), and [`@openagentsinc/effect-acp`](../../../packages/effect-acp/package.json), using the architectural lessons from the reverse-engineering study as a conceptual blueprint only.

---

## 1. Legal & IP Reality (Hard Blocker for Forking)

- The `~/work/cc` directory is a proprietary Anthropic source snapshot (v2.1.88) with **no open-source license**.
- This monorepo (`OpenAgentsInc/openagents`) is **Apache-2.0**.
- Forking, copying, or adapting source files, prompts, or UI components directly from `~/work/cc` creates unacceptable copyright liability and taints any Apache-2.0 release.
- Implementing the **architectural patterns** clean-room (fail-closed tool defaults, static/dynamic prompt-cache boundaries, concurrent-read/serial-write tool batching, closed permission decision unions, flicker-free terminal UX) gives us the same engineering quality with 100% clean Apache-2.0 ownership.

---

## 2. Technical Reality: Why Forking Is Slower Even Without IP Constraints

1. **Non-building snapshot:** `~/work/cc` has no `package.json`, `tsconfig.json`, lockfile, or test suite, and **187 imported module targets are missing** (including core type definitions such as `types/message.ts` and `query/transitions.ts`).
2. **Post-compiler & bundler artifacts:** `.tsx` files are post-React-Compiler transformed (`_c(slotCount)` memo slots), and 90+ inline `bun:bundle` `feature('...')` compile-time guards and internal `USER_TYPE === 'ant'` branches permeate the tree.
3. **Deep proprietary coupling:** 817+ `tengu_*` telemetry/GrowthBook gates, Anthropic OAuth, `claude.ai` remote bridge protocols, and first-party API beta headers are woven through all ~1,884 files.
4. **Fundamental paradigm conflict with Effect v4:**
   - The snapshot is imperative TypeScript using hand-rolled `AsyncGenerator` loops, manual `AbortController` propagation, a mutable leaf singleton (`bootstrap/state.ts`) plus lazy `require()` circular-import workarounds, Zod + lazy getter wrappers, and custom retry/cleanup registries.
   - "Syncing it with Effect" would require rewriting almost every file anyway—fighting the existing dependency graph instead of composing Effect `Layer`s cleanly.
5. **Repo toolchain alignment:** This monorepo's root [`vite.config.ts`](../../../vite.config.ts) explicitly strips React/JSX rules (`@effect/tsgo` + `@cloudflare/oxlint-config` + `anti-slop-effect`), standardizes on **Effect 4.2.0** (`effect`, `@effect/platform-node`, `@effect/language-service`, `@effect/vitest`), and tests concurrency with **`@anomaly/tear`**. A fresh Effect v4 package plugs straight into `pnpm lint`, `pnpm check`, `pnpm effect:diagnostics`, and `pnpm test:tear`.

---

## 3. Starting Fresh Does Not Mean Starting From Zero

Roughly **60–70% of the hard systems engineering** in Layers 0–6 already exists in Apache-2.0 Effect v4 right here in [`packages/agent/src/`](../../../packages/agent/src/):

- **Psionic & multi-provider inference:** `psionicProviderPlugin.ts`, `agentQProviderPlugin.ts`, `neonProviderPlugin.ts`, `fireworksProviderPlugin.ts`, `subqProviderPlugin.ts`.
- **Engine & orchestration:** `OpenAgentsEngine.ts` and `engine/` (`bootAndPrewarm.ts`, `backgroundJobTracker.ts`, `commandOutputStream.ts`, `sessionOperations.ts`, `subagentTracker.ts`, `eventProjector.ts`, `openCodeLayer.ts`).
- **Production harness guards:** `harness/` (`prefixStability.ts`, `prefixFingerprint.ts`, `compactionBuilder.ts`, `editGrounding.ts`, `loopBreaker.ts`, `streamLoopGuard.ts`, `locksAndBudget.ts`, `systemPrompt.ts`, `workingSetRecall.ts`, `worktreeScriptGate.ts`).
- **Context, memory, tools & protocols:** `speculativeCompaction.ts`, `verifiedMemory.ts`, `lspNamespace.ts`, `dynamicTools.ts`, `workspaceIndex.ts`, `conversationSearch.ts`, `mcp/`, `sandbox/`, `checkpoints/`, plus `@openagentsinc/effect-acp` and `@opencode/codemode`.

Forking an external engine would split engineering velocity across two incompatible runtimes. Building Psionic Code on `@openagentsinc/agent` means every compaction, prefix-cache, tool-safety, or Psionic inference improvement immediately benefits **Psionic Code CLI/TUI, OpenAgents Desktop, and OpenAgents Web** together.

---

## 4. Where Engineering Effort Actually Belongs

Because the backend engine already exists, our effort concentrates on the surfaces that give Psionic Code a best-in-class terminal coding experience:

1. **Layer 7 — Flicker-free Terminal UI & Interactive REPL** (streaming markdown/diffs, tool-call & thinking timelines, inline permission prompts, slash-command autocomplete, multi-line composer, keybindings, optional Vim mode).
2. **Layer 8 — Cold-start CLI & Machine-Readable Modes** (instant `--version`/`--help`, headless `-p` NDJSON streaming, interactive REPL, ACP/MCP server mode).
3. **Durable Harness Seams** (fail-closed `ToolContract` defaults + separate built-in/MCP sorted partitions, concurrent-read/serial-write streaming tool execution, bypass-immune permission & hook pipeline, and cache-sharing forked subagents).
