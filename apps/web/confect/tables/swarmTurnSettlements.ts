import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const SwarmSettlementVerdictSchema = Schema.Literals(["pass", "skipped", "strike"]);
export const SwarmSettlementRoleSchema = Schema.Literals([
  "worker",
  "coordinator",
  "validator",
  "lora_author",
  "platform",
]);
export const SwarmSettlementLegStatusSchema = Schema.Literals([
  "credited",
  "already_credited",
  "withheld",
  "retained_platform",
]);

export const SwarmUsdSplitPlanRowSchema = Schema.Struct({
  schema: Schema.String,
  totalBuyerDebitMicros: Schema.Number,
  effectiveBuyerDebitMicros: Schema.Number,
  buyerRefundMicros: Schema.Number,
  remainderDustMicros: Schema.Number,
  stageWorkerMicros: Schema.Array(Schema.Number),
  coordinatorMicros: Schema.Number,
  validatorMicros: Schema.Number,
  loraAuthorMicros: Schema.Number,
  platformFeeMicros: Schema.Number,
  conserved: Schema.Boolean,
});

export const SwarmSettlementLegRowSchema = Schema.Struct({
  legKey: Schema.String,
  role: SwarmSettlementRoleSchema,
  stageIdx: Schema.Number,
  recipientAccountId: Schema.NullOr(Schema.String),
  allocatedMicros: Schema.Number,
  paidMicros: Schema.Number,
  withheldMicros: Schema.Number,
  status: SwarmSettlementLegStatusSchema,
});

export default Table.make(() =>
  Schema.Struct({
    receiptId: Schema.String,
    verdict: SwarmSettlementVerdictSchema,
    buyerAccountId: Schema.String,
    buyerDebitedMicros: Schema.Number,
    buyerBalanceAfterMicros: Schema.Number,
    plan: SwarmUsdSplitPlanRowSchema,
    legs: Schema.Array(SwarmSettlementLegRowSchema),
    totalCreditedMicros: Schema.Number,
    totalWithheldMicros: Schema.Number,
    settledAtMs: Schema.Number,
  }),
)
  .index("by_receiptId", ["receiptId"])
  .index("by_buyerAccount_settledAt", ["buyerAccountId", "settledAtMs"]);
