import { useCallback, useMemo, useState } from "react";
import {
  bulkPsionicPlugins,
  configureHostSession,
  executeHostSessionCommand,
  rewindHostSession,
  setPsionicSkillEnabled,
  togglePsionicPlugin,
  updatePsionicDayToDay,
  type PairedHostRecord,
  type PsionicHostCapabilities,
  type RemoteSessionSummary,
} from "./hostClient.ts";
import {
  formatDayToDayProfileLabel,
  type DayToDayProfileId,
  type PermissionModeId,
  type PsionicMobilePrefs,
  type ReasoningEffortId,
} from "./psionicPrefs.ts";
import {
  buildHostSessionConfigPatch,
  buildSessionPrefsPatch,
  collectAvailableModels,
  filterPsionicPlugins,
  filterPsionicSkills,
  resolveExecutionStrategyLabel,
  type PsionicSessionPatch,
  type PsionicSettingsPickerKey,
  type PsionicSettingsTab,
} from "./psionicSettingsModel.ts";
import { triggerHaptic } from "../ui/haptics.ts";

export interface UsePsionicSettingsControllerParams {
  readonly host: PairedHostRecord;
  readonly capabilities: PsionicHostCapabilities | null;
  readonly prefs: PsionicMobilePrefs;
  readonly activeSession?: RemoteSessionSummary | null;
  readonly initialTab?: PsionicSettingsTab;
  readonly onUpdatePrefs: (patch: Partial<PsionicMobilePrefs>) => void;
  readonly onSessionUpdated?: (session: RemoteSessionSummary) => void;
  readonly onRefreshCapabilities: () => Promise<void>;
}

export function usePsionicSettingsController(params: UsePsionicSettingsControllerParams) {
  const [tab, setTabState] = useState<PsionicSettingsTab>(params.initialTab ?? "Session");
  const [openPicker, setOpenPicker] = useState<PsionicSettingsPickerKey>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pluginFilter, setPluginFilter] = useState("");
  const [skillFilter, setSkillFilter] = useState("");

  const activeSession = params.activeSession ?? null;
  const caps = params.capabilities;
  const setup = caps?.setup ?? null;
  const daytoday = caps?.daytoday ?? null;
  const pluginsSnap = caps?.plugins ?? null;
  const skills = caps?.skills ?? [];

  const availableModels = useMemo(
    () =>
      collectAvailableModels({
        activeSessionModels: activeSession?.availableModels,
        activeSessionModel: activeSession?.model,
        capabilityModels: caps?.availableModels,
        defaultModel: params.prefs.defaultModel,
      }),
    [
      activeSession?.availableModels,
      activeSession?.model,
      caps?.availableModels,
      params.prefs.defaultModel,
    ],
  );

  const currentModel = activeSession?.model ?? params.prefs.defaultModel;
  const currentPermission = (activeSession?.permissionMode ??
    params.prefs.defaultPermissionMode) as PermissionModeId;
  const currentEffort = (activeSession?.reasoningEffort ??
    params.prefs.defaultReasoningEffort) as ReasoningEffortId;

  const flashFeedback = useCallback((msg: string) => {
    setFeedback(msg);
  }, []);

  const clearFeedback = useCallback(() => {
    setFeedback(null);
  }, []);

  const setTab = useCallback((next: PsionicSettingsTab) => {
    setOpenPicker(null);
    setTabState(next);
  }, []);

  const togglePicker = useCallback((key: Exclude<PsionicSettingsPickerKey, null>) => {
    setOpenPicker((prev) => (prev === key ? null : key));
  }, []);

  const closePicker = useCallback(() => {
    setOpenPicker(null);
  }, []);

  const applySessionPatch = useCallback(
    async (key: string, patch: PsionicSessionPatch, successLabel: string) => {
      setOpenPicker(null);
      params.onUpdatePrefs(buildSessionPrefsPatch(patch));

      if (!activeSession) {
        flashFeedback(`${successLabel} saved`);
        return;
      }

      setBusyKey(key);
      const res = await configureHostSession(
        params.host,
        activeSession.id,
        buildHostSessionConfigPatch(patch),
      );
      setBusyKey(null);
      if (res.ok) {
        params.onSessionUpdated?.(res.session);
        flashFeedback(successLabel);
      } else {
        flashFeedback(res.error);
      }
    },
    [activeSession, flashFeedback, params],
  );

  const runSessionAction = useCallback(
    async (action: "compact" | "prewarm" | "clear" | "rewind") => {
      if (!activeSession || busyKey) return;
      setBusyKey(action);
      triggerHaptic("medium");
      if (action === "rewind") {
        const res = await rewindHostSession(params.host, activeSession.id, 1, "conversation");
        setBusyKey(null);
        if (res.session) params.onSessionUpdated?.(res.session);
        flashFeedback(res.message);
        return;
      }
      const res = await executeHostSessionCommand(params.host, activeSession.id, `/${action}`);
      setBusyKey(null);
      if (res.session) params.onSessionUpdated?.(res.session);
      flashFeedback(res.output || `Ran /${action}`);
    },
    [activeSession, busyKey, flashFeedback, params],
  );

  const handleTogglePlugin = useCallback(
    async (pluginId: string, enabled: boolean) => {
      setBusyKey(`plugin:${pluginId}`);
      const snap = await togglePsionicPlugin(params.host, pluginId, enabled);
      setBusyKey(null);
      if (snap) {
        await params.onRefreshCapabilities();
        flashFeedback(`${enabled ? "Enabled" : "Disabled"} ${pluginId}`);
      } else {
        flashFeedback(`Could not update ${pluginId}`);
      }
    },
    [flashFeedback, params],
  );

  const handleBulkPlugins = useCallback(
    async (action: "disable-all" | "reset-defaults") => {
      setBusyKey(`bulk:${action}`);
      const snap = await bulkPsionicPlugins(params.host, action);
      setBusyKey(null);
      if (snap) {
        await params.onRefreshCapabilities();
        flashFeedback(
          action === "disable-all"
            ? "Bare Model Mode enabled"
            : "Reset plugins to defaults",
        );
      }
    },
    [flashFeedback, params],
  );

  const handleUpdateDayToDay = useCallback(
    async (patch: {
      readonly enabled?: boolean;
      readonly profile?: DayToDayProfileId;
      readonly budgetUsd?: number;
      readonly enableCompanions?: boolean;
    }) => {
      setOpenPicker(null);
      setBusyKey("daytoday");
      const res = await updatePsionicDayToDay(params.host, patch);
      setBusyKey(null);
      if (res) {
        await params.onRefreshCapabilities();
        flashFeedback(
          `${formatDayToDayProfileLabel(res.daytoday.profile)} · $${res.daytoday.budgetUsd}`,
        );
      } else {
        flashFeedback("Could not update Day-to-Day profile");
      }
    },
    [flashFeedback, params],
  );

  const handleToggleSkill = useCallback(
    async (name: string, enabled: boolean) => {
      setBusyKey(`skill:${name}`);
      const ok = await setPsionicSkillEnabled(params.host, name, enabled, "user");
      setBusyKey(null);
      if (ok) {
        await params.onRefreshCapabilities();
        flashFeedback(`${enabled ? "Enabled" : "Disabled"} ${name}`);
      } else {
        flashFeedback(`Could not update ${name}`);
      }
    },
    [flashFeedback, params],
  );

  const filteredPlugins = useMemo(
    () => filterPsionicPlugins(pluginsSnap?.plugins ?? [], pluginFilter),
    [pluginFilter, pluginsSnap?.plugins],
  );

  const filteredSkills = useMemo(
    () => filterPsionicSkills(skills, skillFilter),
    [skillFilter, skills],
  );

  const currentStrategyLabel = resolveExecutionStrategyLabel(params.prefs.executionStrategy);

  return {
    tab,
    setTab,
    openPicker,
    togglePicker,
    closePicker,
    busyKey,
    feedback,
    flashFeedback,
    clearFeedback,
    activeSession,
    setup,
    daytoday,
    pluginsSnap,
    availableModels,
    currentModel,
    currentPermission,
    currentEffort,
    currentStrategyLabel,
    filteredPlugins,
    filteredSkills,
    setPluginFilter,
    setSkillFilter,
    applySessionPatch,
    runSessionAction,
    handleTogglePlugin,
    handleBulkPlugins,
    handleUpdateDayToDay,
    handleToggleSkill,
  };
}
