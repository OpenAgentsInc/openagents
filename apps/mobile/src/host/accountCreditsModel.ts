import {
  PLAN_TIER_METADATA,
  type BrowserDeviceAuthChallenge,
  type OpenAgentsPlanTier,
} from "./cloudAccount.ts";

export const PLAN_LADDER_ORDER: ReadonlyArray<OpenAgentsPlanTier> = [
  "free",
  "plus",
  "super",
  "ultra",
];

export type AccountAuthStep = "device" | "code" | "email";

export interface PlanLadderItem {
  readonly id: OpenAgentsPlanTier;
  readonly label: string;
  readonly active: boolean;
}

export interface DevicePollSchedule {
  readonly intervalMs: number;
  readonly maxDurationMs: number;
}

/**
 * Derives 1-2 uppercase avatar initials from a user's display name or email.
 */
export function initialsForName(displayName: string, email: string): string {
  const source = displayName.trim() || email.trim() || "OA";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/**
 * Formats the profile subtitle combining email and an optional normalized `@handle`.
 */
export function formatAccountSubtitle(email: string, handle?: string | null): string {
  const cleanedHandle = handle?.trim().replace(/^@+/, "");
  return cleanedHandle ? `${email} · @${cleanedHandle}` : email;
}

/**
 * Builds the ordered plan tier ladder items with active selection state.
 */
export function buildPlanLadderItems(
  currentTier: OpenAgentsPlanTier,
): ReadonlyArray<PlanLadderItem> {
  return PLAN_LADDER_ORDER.map((tierId) => ({
    id: tierId,
    label: PLAN_TIER_METADATA[tierId].badgeLabel,
    active: tierId === currentTier,
  }));
}

/**
 * Computes bounded browser device-auth polling interval and timeout in milliseconds.
 */
export function computeDevicePollSchedule(
  challenge: Pick<BrowserDeviceAuthChallenge, "expiresInSec" | "intervalSec">,
): DevicePollSchedule {
  const intervalMs = Math.max(2500, challenge.intervalSec * 1000);
  const maxDurationMs = Math.min(Math.max(0, challenge.expiresInSec), 600) * 1000;
  return { intervalMs, maxDurationMs };
}

/**
 * Resolves the active in-app login step from controller state.
 */
export function resolveAuthStep(state: {
  readonly deviceChallenge: BrowserDeviceAuthChallenge | null;
  readonly codeSent: boolean;
}): AccountAuthStep {
  if (state.deviceChallenge) return "device";
  if (state.codeSent) return "code";
  return "email";
}
