// Firm reason: 5 (Paper-Lab eval fixture: TypeScript overloaded-symbol refactor probe)
import type { BillingContext, BillingPipelineStep } from "./contracts.ts"

export function runBillingPipeline(
  steps: ReadonlyArray<BillingPipelineStep>,
  ctx: BillingContext
): Array<string> {
  return steps.map((step) => step.execute(ctx).receipt)
}
