import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import type { PairedHostRecord } from "@openagentsinc/app-contracts";
import { buildRoutineInputFromPreset, type RoutinePreset } from "@openagentsinc/shared/app";
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import {
  HairlineRow,
  SectionBlock,
  TextAction,
} from "../components/RoutinesListPrimitives.tsx";
import { RoutinesPersonasSection } from "../components/RoutinesPersonasSection.tsx";
import {
  AssistantSyncStore,
  type AssistantSyncFailure,
  type AssistantSyncState,
} from "../host/assistantSync.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { TogglePill } from "../ui/Grouped.tsx";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";
import {
  formatMemorySubtitle,
  formatRoutineSubtitle,
  getUninstalledPresets,
  resolveOfflineNotice,
  sortMemoriesForDisplay,
  sortRoutinesForDisplay,
  sortSyncedPersonas,
} from "./routinesScreenModel.ts";

export interface RoutinesScreenProps {
  readonly host: PairedHostRecord | null;
  readonly onBack: () => void;
  readonly onOpenThread?: (sessionId: string) => void;
  readonly store?: AssistantSyncStore;
}

export function RoutinesScreen(props: RoutinesScreenProps) {
  const safeArea = useSafeAreaInsets();
  const store = useMemo(
    () => props.store ?? new AssistantSyncStore({ host: props.host }),
    [props.store, props.host?.serverId, props.host?.activeUrl, props.host?.sessionToken],
  );

  const [syncState, setSyncState] = useState<AssistantSyncState>(() => store.getState());
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<AssistantSyncFailure | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [addingPresetId, setAddingPresetId] = useState<string | null>(null);
  const [deletingMemoryId, setDeletingMemoryId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [statusThreadId, setStatusThreadId] = useState<string | null>(null);

  useEffect(() => {
    setSyncState(store.getState());
    return store.subscribe(setSyncState);
  }, [store]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    setStatusNote(null);
    const result = await store.sync();
    setSyncError(result.ok ? null : (result.error ?? null));
    setSyncing(false);
  }, [store]);

  useEffect(() => {
    if (!props.host && !props.store) return;
    void handleSync();
  }, [handleSync, props.host, props.store]);

  const routines = useMemo(() => sortRoutinesForDisplay(syncState.routines), [syncState.routines]);
  const uninstalledPresets = useMemo(
    () => getUninstalledPresets(syncState.routines),
    [syncState.routines],
  );
  const memories = useMemo(() => sortMemoriesForDisplay(syncState.memory), [syncState.memory]);
  const personas = useMemo(() => sortSyncedPersonas(syncState.personas), [syncState.personas]);
  const offlineNotice = useMemo(
    () =>
      resolveOfflineNotice({
        host: props.host,
        error: syncError,
        hasCachedData: routines.length > 0 || memories.length > 0 || personas.length > 0,
      }),
    [props.host, syncError, routines.length, memories.length, personas.length],
  );

  const handleToggleRoutine = useCallback(
    async (routineId: string, nextEnabled: boolean) => {
      triggerHaptic("light");
      setStatusNote(null);
      const result = await store.toggleAndSyncRoutine(routineId, nextEnabled);
      setSyncError(result.ok ? null : (result.error ?? null));
    },
    [store],
  );

  const handleRunRoutine = useCallback(
    async (routineId: string, title: string) => {
      if (runningId) return;
      triggerHaptic("medium");
      setRunningId(routineId);
      setStatusNote(null);
      setStatusThreadId(null);
      const result = await store.runDesktopRoutineNow(routineId);
      setRunningId(null);
      if (result.ok) {
        setSyncError(null);
        const run = result.run;
        if (run?.status === "skipped-gate") {
          setStatusNote(`${title} skipped — nothing pending.`);
        } else if (run?.status === "failed") {
          setStatusNote(run.summary ? `${title} failed: ${run.summary}` : `${title} failed.`);
          if (run.threadId) setStatusThreadId(run.threadId);
        } else {
          setStatusNote(run?.summary ? `${title}: ${run.summary}` : `${title} ran.`);
          if (run?.threadId) setStatusThreadId(run.threadId);
        }
      } else {
        setSyncError(result.error ?? null);
      }
    },
    [runningId, store],
  );

  const handleInstallPreset = useCallback(
    async (preset: RoutinePreset) => {
      if (addingPresetId) return;
      triggerHaptic("success");
      setAddingPresetId(preset.id);
      setStatusNote(null);
      const result = await store.createAndSyncRoutine(buildRoutineInputFromPreset(preset.id));
      setAddingPresetId(null);
      setSyncError(result.ok ? null : (result.error ?? null));
    },
    [addingPresetId, store],
  );

  const handleDeleteMemory = useCallback(
    async (memoryId: string) => {
      if (deletingMemoryId) return;
      triggerHaptic("warning");
      setDeletingMemoryId(memoryId);
      setStatusNote(null);
      const result = await store.deleteAndSyncMemory(memoryId);
      setDeletingMemoryId(null);
      setSyncError(result.ok ? null : (result.error ?? null));
    },
    [deletingMemoryId, store],
  );

  const handleClearStatusNote = useCallback(() => setStatusNote(null), []);

  const noticeColor =
    offlineNotice?.tone === "danger"
      ? THEME.danger
      : offlineNotice?.tone === "warn"
        ? THEME.warn
        : THEME.inkSecondary;

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(SPACING.xxl, safeArea.top + SPACING.xs),
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
      >
        <BackButton onPress={props.onBack} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Routines
        </Text>
        <TextAction
          label={syncing ? "Syncing…" : "Sync"}
          accessibilityTitle="Sync routines and memory"
          disabled={syncing}
          muted={syncing}
          onPress={() => {
            triggerHaptic("light");
            void handleSync();
          }}
        />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingTop: SPACING.md,
            paddingBottom: Math.max(SPACING.xxl, safeArea.bottom + SPACING.lg),
            gap: SPACING.lg,
          }}
        >
          {offlineNotice ? (
            <Text
              color={noticeColor}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={13}
              lineHeight={19}
              layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}
            >
              {offlineNotice.message}
            </Text>
          ) : null}

          {statusNote ? (
            <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, gap: SPACING.xs }}>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                lineHeight={19}
              >
                {statusNote}
              </Text>
              {statusThreadId && props.onOpenThread ? (
                <TextAction
                  label="Open Autopilot thread"
                  accessibilityTitle="Open Autopilot thread"
                  onPress={() => props.onOpenThread?.(statusThreadId)}
                />
              ) : null}
            </View>
          ) : null}

          <SectionBlock
            title="Routines"
            isEmpty={routines.length === 0}
            emptyText="No routines yet. Add a preset below."
          >
            {routines.map((routine, index) => (
              <HairlineRow
                key={routine.id}
                index={index}
                title={routine.title}
                subtitle={formatRoutineSubtitle(routine)}
                trailing={
                  <Fragment>
                    <TextAction
                      label={runningId === routine.id ? "Running…" : "Run"}
                      accessibilityTitle={`Run ${routine.title}`}
                      disabled={runningId !== null}
                      muted={runningId === routine.id}
                      onPress={() => void handleRunRoutine(routine.id, routine.title)}
                    />
                    <TogglePill
                      value={routine.enabled}
                      onToggle={(next) => void handleToggleRoutine(routine.id, next)}
                    />
                  </Fragment>
                }
              />
            ))}
          </SectionBlock>

          {uninstalledPresets.length > 0 ? (
            <SectionBlock title="Presets">
              {uninstalledPresets.map((preset, index) => (
                <HairlineRow
                  key={preset.id}
                  index={index}
                  title={preset.title}
                  subtitle={preset.description}
                  subtitleTone="secondary"
                  trailing={
                    <TextAction
                      label={addingPresetId === preset.id ? "Adding…" : "Add"}
                      accessibilityTitle={`Add ${preset.title}`}
                      disabled={addingPresetId !== null}
                      muted={addingPresetId === preset.id}
                      paddingHorizontal={SPACING.sm}
                      onPress={() => void handleInstallPreset(preset)}
                    />
                  }
                />
              ))}
            </SectionBlock>
          ) : null}

          <SectionBlock
            title="Memory"
            isEmpty={memories.length === 0}
            emptyText="No saved memories yet."
          >
            {memories.map((memory, index) => (
              <HairlineRow
                key={memory.id}
                index={index}
                title={memory.text}
                multilineTitle={true}
                subtitle={formatMemorySubtitle(memory)}
                trailing={
                  <Pressable
                    onPress={() => void handleDeleteMemory(memory.id)}
                    disabled={deletingMemoryId === memory.id}
                    accessibilityTitle={`Delete memory ${memory.text.slice(0, 32)}`}
                    layout={{
                      width: HIT_TARGET,
                      height: HIT_TARGET,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name="trash" size={16} color={THEME.inkMuted} />
                  </Pressable>
                }
              />
            ))}
          </SectionBlock>
          <RoutinesPersonasSection
            personas={personas}
            store={store}
            onSyncError={setSyncError}
            onClearStatusNote={handleClearStatusNote}
          />
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
