/**
 * Pure subscription plan & account tier schemas shared between `mode.ts` and `credits.ts`
 * (`#15123`, Epic `#15128`).
 *
 * Kept free of cloud capability gate literals so local-only bundles stay 100% pure.
 */
import * as Schema from "effect/Schema"

export const AccountPlanSchema = Schema.Literals(["local", "pro", "enterprise"])
export type AccountPlan = typeof AccountPlanSchema.Type

export const SubscriptionPlanIdSchema = Schema.Literals([
  "free",
  "plus",
  "super",
  "ultra",
  "payg",
  "enterprise"
])
export type SubscriptionPlanId = typeof SubscriptionPlanIdSchema.Type

export const RecurringSubscriptionTierSchema = Schema.Literals(["plus", "super", "ultra"])
export type RecurringSubscriptionTier = typeof RecurringSubscriptionTierSchema.Type

export const SubscriptionPausedReasonSchema = Schema.Literals([
  "payment_required",
  "cancelled",
  "manual"
])
export type SubscriptionPausedReason = typeof SubscriptionPausedReasonSchema.Type

export function normalizeAccountPlan(raw: unknown): AccountPlan {
  if (raw === "enterprise") return "enterprise"
  if (
    raw === "pro" ||
    raw === "plus" ||
    raw === "super" ||
    raw === "ultra" ||
    raw === "payg"
  ) {
    return "pro"
  }
  return "local"
}

export function normalizeSubscriptionPlanId(raw: unknown): SubscriptionPlanId {
  if (
    raw === "plus" ||
    raw === "super" ||
    raw === "ultra" ||
    raw === "payg" ||
    raw === "enterprise"
  ) {
    return raw
  }
  if (raw === "pro") return "payg"
  return "free"
}

export function isRecurringSubscriptionTier(raw: unknown): raw is RecurringSubscriptionTier {
  return raw === "plus" || raw === "super" || raw === "ultra"
}
