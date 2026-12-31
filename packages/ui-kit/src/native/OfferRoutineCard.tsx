import { HIT_TARGET, RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { buildRoutineRecordFromOffer } from "@openagentsinc/shared/app";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type {
  EnableRoutineOfferResult,
  OfferRoutineCardProps,
  RoutineUpsertWriter,
} from "../contracts/index.ts";
import {
  enableRoutineFromOffer,
  formatOfferScheduleLabel,
} from "../models/offerRoutineLogic.ts";
import { NativePressable } from "./NativePressable.tsx";

export { enableRoutineFromOffer, formatOfferScheduleLabel };
export type { EnableRoutineOfferResult, OfferRoutineCardProps, RoutineUpsertWriter };

const CARD_LAYOUT = {
  padding: SPACING.md,
  gap: SPACING.sm,
  borderWidth: 1,
} as const;

const CARD_STYLE = {
  background: THEME.surface0,
  borderColor: THEME.border,
  cornerRadius: RADIUS.container,
} as const;

const PRIMARY_CTA_LAYOUT = {
  alignItems: "center" as const,
  justifyContent: "center" as const,
  minHeight: HIT_TARGET,
  paddingHorizontal: SPACING.md,
  paddingVertical: SPACING.sm,
};

export function OfferRoutineCard({
  offer,
  onEnableRoutine,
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

    if (onEnableRoutine) {
      try {
        const record = buildRoutineRecordFromOffer(offer);
        const saved = await onEnableRoutine(record);
        setStatus("enabled");
        onEnabled?.(saved ?? record);
      } catch {
        setStatus("idle");
        setError("Could not enable this routine. Try again.");
      }
      return;
    }

    const result = await enableRoutineFromOffer(offer, desktopApi);
    if (!result.ok) {
      setStatus("idle");
      setError(result.error);
      return;
    }
    setStatus("enabled");
    onEnabled?.(result.routine);
  };

  return (
    <View layout={CARD_LAYOUT} style={CARD_STYLE}>
      <View layout={{ gap: SPACING.xxs }}>
        <Text color={THEME.inkPrimary} fontWeight="bold" fontSize={15}>
          {offer.name}
        </Text>
        <Text color={THEME.inkMuted} fontWeight="regular" fontSize={12}>
          {offer.gateCommand ? `${scheduleLabel} · Runs when needed` : scheduleLabel}
        </Text>
      </View>

      {offer.description ? (
        <Text color={THEME.inkSecondary} fontWeight="regular" fontSize={13} lineHeight={19}>
          {offer.description}
        </Text>
      ) : null}

      {status === "enabled" ? (
        <View layout={{ gap: SPACING.xxs }}>
          <Text color={THEME.ok} fontWeight="bold" fontSize={14}>
            Routine enabled
          </Text>
          <Text color={THEME.inkMuted} fontWeight="regular" fontSize={12}>
            Scheduled in Routines · editable anytime.
          </Text>
        </View>
      ) : (
        <View layout={{ gap: SPACING.xs }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.md }}>
            <NativePressable
              onPress={() => void handleEnable()}
              disabled={status === "saving"}
              accessibilityTitle="Enable routine"
              layout={PRIMARY_CTA_LAYOUT}
              style={{
                background: THEME.inkPrimary,
                cornerRadius: RADIUS.pill,
                opacity: status === "saving" ? 0.5 : 1,
              }}
            >
              <Text
                color={THEME.bg}
                fontWeight="bold"
                fontSize={14}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {status === "saving" ? "Enabling…" : "Enable routine"}
              </Text>
            </NativePressable>
            <NativePressable
              onPress={() => {
                setStatus("dismissed");
                onDismiss?.();
              }}
              disabled={status === "saving"}
              accessibilityTitle="Not now"
              layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.sm }}
            >
              <Text
                color={THEME.inkSecondary}
                fontWeight="medium"
                fontSize={14}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Not now
              </Text>
            </NativePressable>
          </View>
          {error ? (
            <Text color={THEME.danger} fontWeight="regular" fontSize={12}>
              {error}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
