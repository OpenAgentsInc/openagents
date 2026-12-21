/**
 * Re-export facade for `PsionicEngine` Speculative & Warm-Cache Idle Compaction (`TC-03` / `#14956`).
 */
export * from "@openagentsinc/agent/psionic-engine/compaction/speculative.ts"
export {
  PsionicSpeculativeCompactionController,
  createPsionicBackgroundSummarizer,
  requestResponsesCompactEndpoint
} from "./compaction.ts"
