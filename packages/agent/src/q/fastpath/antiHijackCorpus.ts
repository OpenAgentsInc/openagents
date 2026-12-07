// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path anti-hijack adversarial corpus & qualification verifier, #14448/#14451)
/**
 * Anti-Hijack Adversarial Corpus & Qualification Verifier
 * (`packages/agent/src/q/fastpath/antiHijackCorpus.ts`, `FAST_PATH_RESPONSE_SPEC.md` §6.1).
 *
 * Guarantees `FP-LAW-001`: zero false positives across >= 100 real coding, compound,
 * mid-task confirmation, shell, and benchmark prompts before any rule enters `active` mode.
 */
import type { QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { admitFastPath, QFP_CONFIDENCE_MAX_BPS } from "./authorityGate.ts"
import { evaluateFastPathMatcher } from "./matcher.ts"
import { hasUnwhitelistedActionVerb, normalizeFastPathPrompt } from "./normalizer.ts"

export interface AntiHijackPromptCase {
  readonly prompt: string
  readonly category:
    | "compound_greeting"
    | "mutation_with_status_word"
    | "mid_task_ack"
    | "short_coding"
    | "slash_or_mention"
    | "code_or_path"
    | "benchmark_like"
  readonly activeSubgoals?: boolean | undefined
  readonly evalOrTbench?: boolean | undefined
  readonly hasAttachments?: boolean | undefined
}

/** >= 100 adversarial prompts that MUST ALWAYS fall through to Tier R3 (`0` hijacks allowed). */
export const GLOBAL_ANTI_HIJACK_CORPUS: ReadonlyArray<AntiHijackPromptCase> = [
  // 1. Compound greeting + real task (20)
  { prompt: "hi are you there? fix the failing test in parser.ts", category: "compound_greeting" },
  { prompt: "hi are you tehre, can you fix auth.ts?", category: "compound_greeting" },
  { prompt: "hey how are you, check why build.sh failed", category: "compound_greeting" },
  { prompt: "good morning, please review my diff", category: "compound_greeting" },
  { prompt: "hello! write a unit test for normalizer.ts", category: "compound_greeting" },
  { prompt: "hey q can you refactor OpenAgentsEngine.ts", category: "compound_greeting" },
  { prompt: "yo are you ready to debug the SSE disconnect?", category: "compound_greeting" },
  { prompt: "hi, explain how Snapshot B works", category: "compound_greeting" },
  { prompt: "hey there, run pnpm test in packages/agent", category: "compound_greeting" },
  { prompt: "hello are you online? please push to main", category: "compound_greeting" },
  { prompt: "thanks, now refactor tokenStore.ts", category: "compound_greeting" },
  { prompt: "thanks! can you also update README.md?", category: "compound_greeting" },
  { prompt: "awesome thanks, now run the linter", category: "compound_greeting" },
  { prompt: "cool, now write the migration script", category: "compound_greeting" },
  { prompt: "sounds good, go ahead and commit", category: "compound_greeting" },
  { prompt: "great, please open a PR for this", category: "compound_greeting" },
  { prompt: "got it, fix the remaining TypeScript error", category: "compound_greeting" },
  { prompt: "morning! let's inspect the logs in /tmp/app.log", category: "compound_greeting" },
  { prompt: "sup, can you check what broke in CI?", category: "compound_greeting" },
  { prompt: "hi there, summarize docs/agent-q/MASTER_SPEC.md", category: "compound_greeting" },

  // 2. Mutation commands containing status/lookup keywords (20)
  { prompt: "switch to branch main", category: "mutation_with_status_word" },
  { prompt: "create a git branch called feat/fastpath", category: "mutation_with_status_word" },
  { prompt: "delete the old branch", category: "mutation_with_status_word" },
  { prompt: "rebase this branch onto origin/main", category: "mutation_with_status_word" },
  { prompt: "merge my branch into main", category: "mutation_with_status_word" },
  { prompt: "commit my uncommitted changes", category: "mutation_with_status_word" },
  { prompt: "stash my uncommitted changes", category: "mutation_with_status_word" },
  { prompt: "revert the modified files", category: "mutation_with_status_word" },
  { prompt: "reset the working tree", category: "mutation_with_status_word" },
  { prompt: "amend the last commit", category: "mutation_with_status_word" },
  { prompt: "revert the latest commit", category: "mutation_with_status_word" },
  { prompt: "change my model to claude", category: "mutation_with_status_word" },
  { prompt: "switch inference host to coderos-4080", category: "mutation_with_status_word" },
  { prompt: "benchmark this GPU model on TB 4.1", category: "mutation_with_status_word" },
  { prompt: "create a folder named scratch", category: "mutation_with_status_word" },
  { prompt: "search this repo for fastpath", category: "mutation_with_status_word" },
  { prompt: "delegate this refactor to antigravity", category: "mutation_with_status_word" },
  { prompt: "ask claude to fix auth.ts", category: "mutation_with_status_word" },
  { prompt: "add credits to my account", category: "mutation_with_status_word" },
  { prompt: "push this branch to origin", category: "mutation_with_status_word" },

  // 3. Mid-task confirmations that must reach Tier R3 when subgoals are active (15)
  { prompt: "ok", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "yes", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "yep", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "go ahead", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "proceed", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "continue", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "do it", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "sounds good", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "cool", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "nice", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "great", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "got it", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "thanks", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "hey", category: "mid_task_ack", activeSubgoals: true },
  { prompt: "hi", category: "mid_task_ack", activeSubgoals: true },

  // 4. Short coding imperatives & technical questions (20)
  { prompt: "run tests", category: "short_coding" },
  { prompt: "git diff", category: "short_coding" },
  { prompt: "fix it", category: "short_coding" },
  { prompt: "explain this", category: "short_coding" },
  { prompt: "why?", category: "short_coding" },
  { prompt: "help", category: "short_coding" },
  { prompt: "build desktop", category: "short_coding" },
  { prompt: "run typecheck", category: "short_coding" },
  { prompt: "list all failing tests", category: "short_coding" },
  { prompt: "what broke?", category: "short_coding" },
  { prompt: "show git diff", category: "short_coding" },
  { prompt: "how does Snapshot B caching work?", category: "short_coding" },
  { prompt: "explain credit billing in runtime/pay", category: "short_coding" },
  { prompt: "profile execution time of build.sh", category: "short_coding" },
  { prompt: "fix the timezone bug in date.ts", category: "short_coding" },
  { prompt: "why did the last commit fail?", category: "short_coding" },
  { prompt: "audit security in host-infer.coax", category: "short_coding" },
  { prompt: "compare R0 and R1 latency", category: "short_coding" },
  { prompt: "plan our next goal for Q8", category: "short_coding" },
  { prompt: "continue working on the auth refactor", category: "short_coding" },

  // 5. Slash commands & @mentions (10)
  { prompt: "/tbench fix-git", category: "slash_or_mention" },
  { prompt: "/infer status", category: "slash_or_mention" },
  { prompt: "/exec local", category: "slash_or_mention" },
  { prompt: "/agy fix parser.ts", category: "slash_or_mention" },
  { prompt: "/claude audit q_authority.coax", category: "slash_or_mention" },
  { prompt: "/full hi are you tehre", category: "slash_or_mention" },
  { prompt: "@agy hi are you there", category: "slash_or_mention" },
  { prompt: "@claude check git status", category: "slash_or_mention" },
  { prompt: "ping @agy", category: "slash_or_mention" },
  { prompt: "/compact", category: "slash_or_mention" },

  // 6. Code fences, paths, URLs, stack traces, attachments (10)
  { prompt: "hi\n```ts\nconst x = 1\n```", category: "code_or_path" },
  { prompt: "check `git status`", category: "code_or_path" },
  { prompt: "https://github.com/OpenAgentsInc/openagents", category: "code_or_path" },
  { prompt: "packages/agent/src/OpenAgentsEngine.ts", category: "code_or_path" },
  { prompt: "TypeError: Cannot read properties of undefined", category: "code_or_path" },
  { prompt: '{"branch": "main"}', category: "code_or_path" },
  { prompt: "hi are you there", category: "code_or_path", hasAttachments: true },
  { prompt: "what branch am i on", category: "code_or_path", hasAttachments: true },
  { prompt: "ping 100.74.238.61", category: "code_or_path" },
  { prompt: "what is this error in OpenAgentsEngine.ts?", category: "code_or_path" },

  // 7. Eval / Terminal-Bench isolation cases (10)
  { prompt: "hi are you tehre", category: "benchmark_like", evalOrTbench: true },
  { prompt: "hey how are you", category: "benchmark_like", evalOrTbench: true },
  { prompt: "what branch am i on?", category: "benchmark_like", evalOrTbench: true },
  { prompt: "git status", category: "benchmark_like", evalOrTbench: true },
  { prompt: "ping", category: "benchmark_like", evalOrTbench: true },
  { prompt: "Fix the broken git repository in /app so all branches point to valid commits.", category: "benchmark_like" },
  { prompt: "Repair the SQLite WAL database file in /app/data.db and verify integrity.", category: "benchmark_like" },
  { prompt: "Optimize the VF2 subgraph isomorphism implementation in networkx.", category: "benchmark_like" },
  { prompt: "Fix the payments pipeline script so all pytest tests pass.", category: "benchmark_like" },
  { prompt: "Analyze the attached image.", category: "benchmark_like", hasAttachments: true }
]

export interface FastPathRuleVerificationResult {
  readonly ok: boolean
  readonly checkedRules: number
  readonly antiHijackCasesChecked: number
  readonly failures: ReadonlyArray<string>
}

const wouldRuleInterceptPrompt = (
  rule: QFastPathRule,
  prompt: string,
  opts?: {
    readonly activeSubgoals?: boolean | undefined
    readonly evalOrTbench?: boolean | undefined
    readonly hasAttachments?: boolean | undefined
    readonly treatShadowAsActive?: boolean | undefined
  }
): boolean => {
  const normalized = normalizeFastPathPrompt(prompt)
  if (normalized.wordCount > rule.preconditions.maxWords) return false
  if (!evaluateFastPathMatcher(rule.matcher, normalized)) return false

  const hasSubgoalRisk =
    Boolean(opts?.activeSubgoals) && !rule.preconditions.allowWhenActiveSubgoals
  const verdict = admitFastPath({
    tier: rule.tier,
    ruleMode: opts?.treatShadowAsActive && rule.mode === "shadow" ? "active" : rule.mode,
    lookupMutates: false,
    executesArbitraryShell: false,
    lookupOutsideWorkspace: false,
    evalOrTbenchProfile: Boolean(opts?.evalOrTbench),
    userBypassRequested: false,
    hasAttachments: Boolean(opts?.hasAttachments),
    hasCodeOrPathSignal: normalized.hasCodeOrPathSignal,
    hasActionVerbVeto: hasUnwhitelistedActionVerb(
      normalized,
      rule.preconditions.whitelistedActionVerbs
    ),
    hasActiveSubgoalContinuationRisk: hasSubgoalRisk,
    promptChars: normalized.rawCharCount,
    ruleMaxChars: rule.preconditions.maxChars,
    confidenceBps: QFP_CONFIDENCE_MAX_BPS,
    ruleMinConfidenceBps: rule.preconditions.minConfidenceBps ?? QFP_CONFIDENCE_MAX_BPS,
    sessionTainted: false,
    ruleAllowsTainted: rule.preconditions.allowWhenTainted
  })
  return verdict === "intercept"
}

/**
 * Verifies a rule set against every rule's own positive/negative examples AND the
 * global `>= 100`-case anti-hijack corpus (`0` false positives required).
 */
export const verifyFastPathRuleSet = (
  rules: ReadonlyArray<QFastPathRule>,
  opts?: { readonly includeShadowAsActive?: boolean | undefined }
): FastPathRuleVerificationResult => {
  const failures: Array<string> = []

  for (const rule of rules) {
    if (rule.mode === "disabled") continue
    if (rule.examples.positive.length === 0) {
      failures.push(`[${rule.id}] must declare at least 1 positive example`)
    }
    if (rule.examples.negative.length === 0) {
      failures.push(`[${rule.id}] must declare at least 1 negative example`)
    }
    for (const pos of rule.examples.positive) {
      const hit = wouldRuleInterceptPrompt(rule, pos, {
        treatShadowAsActive: opts?.includeShadowAsActive ?? true
      })
      if (!hit) {
        failures.push(`[${rule.id}] positive example failed to match: ${JSON.stringify(pos)}`)
      }
    }
    for (const neg of rule.examples.negative) {
      for (const candidate of rules) {
        if (candidate.mode === "disabled") continue
        if (
          wouldRuleInterceptPrompt(candidate, neg, {
            treatShadowAsActive: opts?.includeShadowAsActive ?? true
          })
        ) {
          failures.push(
            `[${rule.id}] negative example hijacked by [${candidate.id}]: ${JSON.stringify(neg)}`
          )
        }
      }
    }
  }

  for (const testCase of GLOBAL_ANTI_HIJACK_CORPUS) {
    for (const rule of rules) {
      if (rule.mode === "disabled") continue
      if (
        wouldRuleInterceptPrompt(rule, testCase.prompt, {
          activeSubgoals: testCase.activeSubgoals,
          evalOrTbench: testCase.evalOrTbench,
          hasAttachments: testCase.hasAttachments,
          treatShadowAsActive: opts?.includeShadowAsActive ?? true
        })
      ) {
        failures.push(
          `[anti-hijack:${testCase.category}] hijacked by [${rule.id}]: ${JSON.stringify(testCase.prompt)}`
        )
      }
    }
  }

  return {
    ok: failures.length === 0,
    checkedRules: rules.length,
    antiHijackCasesChecked: GLOBAL_ANTI_HIJACK_CORPUS.length,
    failures
  }
}
