// Firm reason: 5 (Paper-Lab eval fixture: TypeScript overloaded-symbol refactor probe)
export interface BillingContext {
  readonly tenantId: string
  readonly amountCents: number
}

export interface BillingPipelineStep {
  execute(ctx: BillingContext): { readonly receipt: string; readonly chargedCents: number }
}
