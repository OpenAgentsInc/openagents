import type { DesktopBridgeApi } from "@openagentsinc/app-contracts";
import {
  buildRoutineRecordFromOffer,
  type RoutineOfferDirective,
} from "@openagentsinc/shared/app";
import type {
  EnableRoutineOfferResult,
  RoutineUpsertWriter,
} from "../contracts/index.ts";

export type { EnableRoutineOfferResult, RoutineUpsertWriter };

export function formatOfferScheduleLabel(
  offer: Pick<RoutineOfferDirective, "cron" | "timezone">,
): string {
  return offer.timezone ? `${offer.cron} · ${offer.timezone}` : offer.cron;
}

function resolveDesktopRoutineWriter(
  override?: RoutineUpsertWriter | null,
): RoutineUpsertWriter | null {
  if (override !== undefined) return override;
  const api = (
    globalThis as { window?: { openAgentsDesktop?: DesktopBridgeApi } }
  ).window?.openAgentsDesktop;
  return api ?? null;
}

/**
 * Fail-closed 1-tap routine persistence helper for `OfferRoutineCard`.
 * Converts the validated `RoutineOfferDirective` into a `RoutineRecord` and
 * persists it via `window.openAgentsDesktop.upsertRoutine(...)`.
 */
export async function enableRoutineFromOffer(
  offer: RoutineOfferDirective,
  desktopApi?: RoutineUpsertWriter | null,
): Promise<EnableRoutineOfferResult> {
  const writer = resolveDesktopRoutineWriter(desktopApi);
  if (!writer || typeof writer.upsertRoutine !== "function") {
    return {
      ok: false,
      error: "Routines are unavailable in this environment.",
    };
  }

  const record = buildRoutineRecordFromOffer(offer);
  try {
    const saved = await writer.upsertRoutine(record);
    if (!saved) {
      return {
        ok: false,
        error: "Could not save this routine. Please try again.",
      };
    }
    return { ok: true, routine: saved };
  } catch {
    return {
      ok: false,
      error: "Failed to save this routine. Please try again.",
    };
  }
}
