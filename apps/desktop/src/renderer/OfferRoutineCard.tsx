import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi, RoutineRecord } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  buildRoutineRecordFromOffer,
  type RoutineOfferDirective,
} from "@openagentsinc/shared/app";
import { useState } from "react";

export type RoutineUpsertWriter = Pick<DesktopBridgeApi, "upsertRoutine">;

export type EnableRoutineOfferResult =
  | {
      readonly ok: true;
      readonly routine: RoutineRecord;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface OfferRoutineCardProps {
  readonly offer: RoutineOfferDirective;
  readonly onEnabled?: (routine: RoutineRecord) => void;
  readonly onDismiss?: () => void;
  readonly desktopApi?: RoutineUpsertWriter | null;
}

const sx = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    padding: noirSpace.lg,
    marginBlock: noirSpace.xs,
    borderRadius: noirRadii.lg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.shell,
  },
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    rowGap: noirSpace.sm,
    columnGap: noirSpace.md,
  },
  name: {
    fontSize: noirType.base,
    fontWeight: 600,
    color: noirColors.ink,
  },
  meta: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  schedule: {
    fontSize: noirType.xs,
    fontFamily: noirType.mono,
    color: noirColors.inkMuted,
  },
  localCheck: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    borderRadius: noirRadii.pill,
    paddingBlock: "1px",
    paddingInline: noirSpace.sm,
  },
  desc: {
    margin: 0,
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
  },
  footer: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
  },
  primaryBtn: {
    height: "32px",
    paddingInline: noirSpace.lg,
    borderRadius: noirRadii.pill,
    borderWidth: 0,
    backgroundColor: {
      default: noirColors.accent,
      ":hover": noirColors.accentHover,
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    fontSize: noirType.sm,
    fontWeight: 600,
    cursor: "pointer",
    transitionProperty: "background-color, opacity",
    transitionDuration: noirMotion.fast,
  },
  primaryDisabled: {
    opacity: 0.45,
    cursor: "not-allowed",
  },
  secondaryBtn: {
    height: "32px",
    paddingInline: noirSpace.md,
    borderRadius: noirRadii.pill,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":hover": noirColors.borderStrong,
    },
    backgroundColor: "transparent",
    color: {
      default: noirColors.inkSecondary,
      ":hover": noirColors.ink,
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "border-color, color",
    transitionDuration: noirMotion.fast,
  },
  error: {
    fontSize: noirType.sm,
    color: noirColors.danger,
  },
  enabled: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: noirSpace.sm,
    fontSize: noirType.md,
    fontWeight: 500,
    color: noirColors.ink,
  },
  hint: {
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
});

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

/**
 * Inline 1-Tap Routine Offer Card (`RoutineOffer`).
 * Renders a restrained Coder Noir hairline card proposing a repeatable routine
 * with schedule, optional local check indicator, `"Enable routine"` primary CTA,
 * and `"Not now"` dismiss action.
 */
export function OfferRoutineCard({
  offer,
  onEnabled,
  onDismiss,
  desktopApi,
}: OfferRoutineCardProps) {
  const [status, setStatus] = useState<"idle" | "saving" | "enabled" | "dismissed">("idle");
  const [error, setError] = useState<string | null>(null);

  if (status === "dismissed") {
    return null;
  }

  const scheduleLabel = offer.timezone
    ? `${offer.cron} · ${offer.timezone}`
    : offer.cron;

  const handleEnable = async () => {
    if (status === "saving" || status === "enabled") return;
    setStatus("saving");
    setError(null);
    const result = await enableRoutineFromOffer(offer, desktopApi);
    if (!result.ok) {
      setStatus("idle");
      setError(result.error);
      return;
    }
    setStatus("enabled");
    onEnabled?.(result.routine);
  };

  const handleDismiss = () => {
    setStatus("dismissed");
    onDismiss?.();
  };

  return (
    <section
      {...stylex.props(sx.card)}
      aria-label={`Routine offer: ${offer.name}`}
      data-routine-cron={offer.cron}
    >
      <div {...stylex.props(sx.head)}>
        <span {...stylex.props(sx.name)}>{offer.name}</span>
        <div {...stylex.props(sx.meta)}>
          <span {...stylex.props(sx.schedule)}>{scheduleLabel}</span>
          {offer.gateCommand && (
            <span
              {...stylex.props(sx.localCheck)}
              title="Runs a local check before waking Autopilot"
            >
              Local check
            </span>
          )}
        </div>
      </div>

      {offer.description && (
        <p {...stylex.props(sx.desc)}>{offer.description}</p>
      )}

      {status === "enabled" ? (
        <div {...stylex.props(sx.enabled)} role="status">
          <span>Routine enabled</span>
          <span {...stylex.props(sx.hint)}>
            Scheduled in Routines · editable anytime.
          </span>
        </div>
      ) : (
        <div {...stylex.props(sx.footer)}>
          <div {...stylex.props(sx.actions)}>
            <button
              type="button"
              {...stylex.props(sx.primaryBtn, status === "saving" && sx.primaryDisabled)}
              disabled={status === "saving"}
              onClick={() => void handleEnable()}
            >
              {status === "saving" ? "Enabling…" : "Enable routine"}
            </button>
            <button
              type="button"
              {...stylex.props(sx.secondaryBtn)}
              disabled={status === "saving"}
              onClick={handleDismiss}
            >
              Not now
            </button>
          </div>
          {error && (
            <div {...stylex.props(sx.error)} role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
