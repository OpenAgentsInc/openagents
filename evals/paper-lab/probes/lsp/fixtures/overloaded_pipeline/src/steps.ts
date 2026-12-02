// Firm reason: 5 (Paper-Lab eval fixture: TypeScript overloaded-symbol refactor probe)
import type { BillingContext, BillingPipelineStep } from "./contracts.ts"

export class LedgerChargeStep implements BillingPipelineStep {
  execute(ctx: BillingContext) {
    return {
      receipt: `ledger:${ctx.tenantId}:${ctx.amountCents}`,
      chargedCents: ctx.amountCents
    }
  }
}

export class PromoDiscountStep implements BillingPipelineStep {
  execute(ctx: BillingContext) {
    const discounted = Math.max(0, ctx.amountCents - 100)
    return {
      receipt: `promo:${ctx.tenantId}:${discounted}`,
      chargedCents: discounted
    }
  }
}
