import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useState } from "react";
import type {
  EnableRoutineOfferResult,
  OfferRoutineCardProps,
  RoutineUpsertWriter,
} from "../contracts/index.ts";
import {
  enableRoutineFromOffer,
  formatOfferScheduleLabel,
} from "../models/offerRoutineLogic.ts";
import { Badge } from "./Badge.tsx";
import { Button } from "./Button.tsx";

export { enableRoutineFromOffer, formatOfferScheduleLabel };
export type { EnableRoutineOfferResult, OfferRoutineCardProps, RoutineUpsertWriter };

const sx = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
    padding: noirSpace.lg,
    marginBlock: noirSpace.xs,
    borderRadius: noirRadii.lg,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderThin,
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
    color: noirColors.inkSecondary,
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
    color: noirColors.inkSecondary,
  },
});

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
  initialStatus = "idle",
  initialError,
}: OfferRoutineCardProps) {
  const [status, setStatus] = useState<"idle" | "saving" | "enabled" | "dismissed">(
    initialStatus,
  );
  const [error, setError] = useState<string | null>(initialError ?? null);

  if (status === "dismissed") {
    return null;
  }

  const scheduleLabel = formatOfferScheduleLabel(offer);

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
            <Badge
              size="small"
              tone="neutral"
              title="Runs a local check before waking Autopilot"
              label="Local check"
            />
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
            <Button
              type="button"
              kind="primary"
              size="normal"
              disabled={status === "saving"}
              onClick={() => void handleEnable()}
            >
              {status === "saving" ? "Enabling…" : "Enable routine"}
            </Button>
            <Button
              type="button"
              kind="secondary"
              size="normal"
              disabled={status === "saving"}
              onClick={handleDismiss}
            >
              Not now
            </Button>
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
