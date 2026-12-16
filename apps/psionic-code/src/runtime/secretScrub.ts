/**
 * Layer 2 — Subprocess secret scrubbing facade for Psionic Code.
 *
 * Re-exports the canonical `@openagentsinc/agent/sandbox/secretScrub.ts` scrubber so
 * `bashTool`, `ChatSession`, and `McpManager` share identical credential stripping rules.
 */
export {
  DEFAULT_SENSITIVE_ENV_NAMES,
  DEFAULT_SENSITIVE_ENV_PATTERNS,
  SAFE_RUNTIME_ENV_NAMES,
  isSensitiveEnvKey,
  scrubSubprocessEnv,
  scrubSubprocessEnvWithReport,
  type ScrubSubprocessEnvOptions,
  type ScrubSubprocessEnvReport
} from "@openagentsinc/agent/sandbox/secretScrub.ts"
