import { RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import type { RoutineRecord, RoutineRunRecord } from "@openagentsinc/app-contracts";
import {
  buildRoutineInputFromPreset,
  isPresetInstalled,
  ROUTINE_PRESETS,
  type RoutinePresetId,
} from "@openagentsinc/shared/app";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { RoutinesPanelProps } from "../contracts/index.ts";
import {
  type FormattedRoutineStatus,
  formatRoutineNextRun,
  formatRoutineSchedule,
  formatRoutineStatus,
  formatRunDuration,
  formatTargetLabel,
} from "../models/routinesPanelLogic.ts";
import { EmptyState } from "./EmptyState.tsx";
import { HairlineRow } from "./HairlineRow.tsx";
import { NativePressable } from "./NativePressable.tsx";
import { SectionHeader } from "./SectionHeader.tsx";
import { Switch } from "./Switch.tsx";

export * from "../models/routinesPanelLogic.ts";
export type { RoutinesPanelProps };

function statusColor(tone: FormattedRoutineStatus["tone"]): string {
  switch (tone) {
    case "ok":
      return THEME.ok;
    case "error":
      return THEME.danger;
    case "warn":
      return THEME.warn;
    case "active":
      return THEME.inkPrimary;
    default:
      return THEME.inkMuted;
  }
}

export function RoutinesPanel({
  desktopApi,
  initialRoutines,
  initialRunsByRoutine,
  initialExpandedId = null,
}: RoutinesPanelProps) {
  const [routines, setRoutines] = useState<readonly RoutineRecord[]>(() =>
    initialRoutines ? initialRoutines.slice() : [],
  );
  const [runsByRoutine] = useState<Readonly<Record<string, readonly RoutineRunRecord[]>>>(() =>
    initialRunsByRoutine ? { ...initialRunsByRoutine } : {},
  );
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId);

  const handleToggleEnabled = (routine: RoutineRecord, nextEnabled: boolean) => {
    const updated: RoutineRecord = { ...routine, enabled: nextEnabled, updatedAt: Date.now() };
    setRoutines((prev) => prev.map((r) => (r.id === routine.id ? updated : r)));
    if (desktopApi?.upsertRoutine) {
      void desktopApi.upsertRoutine(updated).catch(() => {});
    }
  };

  const handleInstallPreset = (presetId: RoutinePresetId) => {
    const nextRoutine = buildRoutineInputFromPreset(presetId);
    setRoutines((prev) => [nextRoutine, ...prev.filter((r) => r.id !== nextRoutine.id)]);
    if (desktopApi?.upsertRoutine) {
      void desktopApi.upsertRoutine(nextRoutine).catch(() => {});
    }
  };

  return (
    <View layout={{ gap: SPACING.md }}>
      <SectionHeader title="Routines" count={routines.length} />

      {routines.length === 0 ? (
        <EmptyState
          title="No scheduled routines yet."
          hint="Add a preset below to start running scheduled Autopilot checks."
        />
      ) : (
        <View>
          {routines.map((routine) => {
            const isExpanded = expandedId === routine.id;
            const status = formatRoutineStatus(routine.lastRunStatus);
            const runs = runsByRoutine[routine.id] ?? [];
            const metaParts = [
              formatRoutineSchedule(routine.cronExpression, routine.timezone),
              formatRoutineNextRun(routine.nextRunAt, routine.enabled),
              formatTargetLabel(routine.target),
              ...(routine.gateCommand ? ["Local check"] : []),
            ];

            return (
              <View key={routine.id}>
                <HairlineRow
                  title={routine.title}
                  badge={status.label}
                  meta={metaParts.join(" · ")}
                  ariaExpanded={isExpanded}
                  onPress={() => setExpandedId((prev) => (prev === routine.id ? null : routine.id))}
                  trailing={
                    <Switch
                      checked={routine.enabled}
                      ariaLabel={`Toggle ${routine.title}`}
                      onCheckedChange={(next) => handleToggleEnabled(routine, next)}
                    />
                  }
                />
                {isExpanded ? (
                  <View
                    layout={{
                      paddingHorizontal: SPACING.sm,
                      paddingVertical: SPACING.xs,
                      gap: SPACING.xs,
                      marginBottom: SPACING.xs,
                      borderWidth: 1,
                    }}
                    style={{
                      background: THEME.surface0,
                      borderColor: THEME.separator,
                      cornerRadius: RADIUS.container,
                    }}
                  >
                    {runs.length === 0 ? (
                      <Text color={THEME.inkMuted} fontWeight="regular" fontSize={12}>
                        No runs recorded yet.
                      </Text>
                    ) : (
                      runs.map((run) => {
                        const runStatus = formatRoutineStatus(run.status);
                        return (
                          <View key={run.id} layout={{ gap: 2 }}>
                            <View
                              layout={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                              }}
                            >
                              <Text
                                color={statusColor(runStatus.tone)}
                                fontWeight="medium"
                                fontSize={12}
                                numberOfLines={1}
                                iosRenderer="core-text"
                              >
                                {runStatus.label}
                              </Text>
                              <Text
                                color={THEME.inkMuted}
                                fontWeight="regular"
                                fontSize={11}
                                numberOfLines={1}
                                iosRenderer="core-text"
                              >
                                {formatRunDuration(run.startedAt, run.finishedAt)}
                              </Text>
                            </View>
                            {run.summary ? (
                              <Text
                                color={THEME.inkSecondary}
                                fontWeight="regular"
                                fontSize={12}
                                lineHeight={17}
                              >
                                {run.summary}
                              </Text>
                            ) : null}
                          </View>
                        );
                      })
                    )}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      <View layout={{ gap: SPACING.xs }}>
        <Text color={THEME.inkMuted} fontWeight="medium" fontSize={12}>
          Presets
        </Text>
        <View>
          {ROUTINE_PRESETS.map((preset) => {
            const installed = isPresetInstalled(preset, routines);
            return (
              <HairlineRow
                key={preset.id}
                title={preset.title}
                subtitle={preset.description}
                meta={preset.cronExpression}
                badge={preset.gateCommand ? "Local check" : undefined}
                trailing={
                  installed ? (
                    <Text
                      color={THEME.inkMuted}
                      fontWeight="regular"
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Added
                    </Text>
                  ) : (
                    <NativePressable
                      accessibilityTitle={`Add ${preset.title}`}
                      onPress={() => handleInstallPreset(preset.id)}
                      layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xxs }}
                    >
                      <Text
                        color={THEME.inkPrimary}
                        fontWeight="medium"
                        fontSize={13}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        Add
                      </Text>
                    </NativePressable>
                  )
                }
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}
