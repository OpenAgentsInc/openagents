import { View } from "nitro-ui-renderer";
import { LocalAiSettingsSection } from "../LocalAiSettingsSection.tsx";
import type {
  HostHealth,
  PairedHostRecord,
  PsionicSetupStatus,
  RemoteSessionSummary,
} from "../../host/hostClient.ts";
import {
  EXECUTION_STRATEGY_OPTIONS,
  formatModelDisplayName,
  formatPermissionModeLabel,
  formatReasoningEffortLabel,
  PERMISSION_MODE_OPTIONS,
  REASONING_EFFORT_OPTIONS,
  type ExecutionStrategyId,
  type PermissionModeId,
  type PsionicMobilePrefs,
  type ReasoningEffortId,
} from "../../host/psionicPrefs.ts";
import type {
  PsionicSessionPatch,
  PsionicSettingsPickerKey,
} from "../../host/psionicSettingsModel.ts";
import { formatShortCwd as shortCwd } from "../../host/shared.ts";
import { GroupedRow, GroupedSection, TogglePill } from "../../ui/Grouped.tsx";
import { InlinePickerList } from "./InlinePickerList.tsx";

export interface PsionicSessionTabProps {
  readonly host: PairedHostRecord;
  readonly health: HostHealth | null;
  readonly setup: PsionicSetupStatus | null;
  readonly prefs: PsionicMobilePrefs;
  readonly recentCwds: ReadonlyArray<string>;
  readonly activeSession: RemoteSessionSummary | null;
  readonly availableModels: ReadonlyArray<string>;
  readonly currentModel: string;
  readonly currentPermission: PermissionModeId;
  readonly currentEffort: ReasoningEffortId;
  readonly currentStrategyLabel: string;
  readonly openPicker: PsionicSettingsPickerKey;
  readonly busyKey: string | null;
  readonly onTogglePicker: (key: Exclude<PsionicSettingsPickerKey, null>) => void;
  readonly onClosePicker: () => void;
  readonly onUpdatePrefs: (patch: Partial<PsionicMobilePrefs>) => void;
  readonly onApplySessionPatch: (
    key: string,
    patch: PsionicSessionPatch,
    successLabel: string,
  ) => Promise<void>;
  readonly onRunSessionAction: (
    action: "compact" | "prewarm" | "clear" | "rewind",
  ) => Promise<void>;
  readonly onOpenConnectApps?: () => void;
  readonly onFeedback: (message: string) => void;
}

export function PsionicSessionTab(props: PsionicSessionTabProps) {
  return (
    <>
      <GroupedSection title="Host">
        <GroupedRow
          title={props.host.hostName}
          subtitle={props.setup?.local?.deviceSummary}
          value={`v${props.health?.version ?? props.host.version}`}
          valueMono={true}
        />
      </GroupedSection>

      <GroupedSection title={props.activeSession ? "Session" : "Defaults"}>
        <View>
          <GroupedRow
            title="Model"
            value={formatModelDisplayName(props.currentModel)}
            chevron={true}
            onPress={() => props.onTogglePicker("model")}
          />
          {props.openPicker === "model" ? (
            <InlinePickerList
              options={props.availableModels.map((m) => ({
                id: m,
                label: formatModelDisplayName(m),
              }))}
              selectedId={props.currentModel}
              onSelect={(id) =>
                void props.onApplySessionPatch(
                  "model",
                  { model: id },
                  `Model → ${formatModelDisplayName(id)}`,
                )
              }
            />
          ) : null}
        </View>

        <View>
          <GroupedRow
            title="Permissions"
            value={formatPermissionModeLabel(props.currentPermission)}
            chevron={true}
            onPress={() => props.onTogglePicker("permission")}
          />
          {props.openPicker === "permission" ? (
            <InlinePickerList
              options={PERMISSION_MODE_OPTIONS.map((o) => ({
                id: o.id,
                label: o.label,
                description: o.description,
              }))}
              selectedId={props.currentPermission}
              onSelect={(id) => {
                const opt = PERMISSION_MODE_OPTIONS.find((o) => o.id === id);
                void props.onApplySessionPatch(
                  "perm",
                  { permissionMode: id as PermissionModeId },
                  `Permissions → ${opt?.label ?? id}`,
                );
              }}
            />
          ) : null}
        </View>

        <View>
          <GroupedRow
            title="Reasoning Effort"
            value={formatReasoningEffortLabel(props.currentEffort)}
            chevron={true}
            onPress={() => props.onTogglePicker("effort")}
          />
          {props.openPicker === "effort" ? (
            <InlinePickerList
              options={REASONING_EFFORT_OPTIONS.map((o) => ({
                id: o.id,
                label: o.label,
                description: o.description,
              }))}
              selectedId={props.currentEffort}
              onSelect={(id) => {
                const opt = REASONING_EFFORT_OPTIONS.find((o) => o.id === id);
                void props.onApplySessionPatch(
                  "effort",
                  { reasoningEffort: id as ReasoningEffortId },
                  `Effort → ${opt?.label ?? id}`,
                );
              }}
            />
          ) : null}
        </View>

        <View>
          <GroupedRow
            title="Execution Strategy"
            value={props.currentStrategyLabel}
            chevron={true}
            onPress={() => props.onTogglePicker("strategy")}
          />
          {props.openPicker === "strategy" ? (
            <InlinePickerList
              options={EXECUTION_STRATEGY_OPTIONS.map((o) => ({
                id: o.id,
                label: o.label,
              }))}
              selectedId={props.prefs.executionStrategy}
              onSelect={(id) => {
                const opt = EXECUTION_STRATEGY_OPTIONS.find((o) => o.id === id);
                void props.onApplySessionPatch(
                  "strategy",
                  { executionStrategy: id as ExecutionStrategyId },
                  `Strategy → ${opt?.label ?? id}`,
                );
              }}
            />
          ) : null}
        </View>

        {!props.activeSession && props.recentCwds.length > 0 ? (
          <View>
            <GroupedRow
              title="Default Workspace"
              value={props.prefs.defaultCwd ? shortCwd(props.prefs.defaultCwd) : "~"}
              chevron={true}
              onPress={() => props.onTogglePicker("workspace")}
            />
            {props.openPicker === "workspace" ? (
              <InlinePickerList
                options={[
                  { id: "", label: "Default (~)" },
                  ...props.recentCwds.map((cwd) => ({
                    id: cwd,
                    label: shortCwd(cwd),
                  })),
                ]}
                selectedId={props.prefs.defaultCwd}
                onSelect={(id) => {
                  props.onClosePicker();
                  props.onUpdatePrefs({ defaultCwd: id });
                  props.onFeedback(`Workspace → ${id ? shortCwd(id) : "~"}`);
                }}
              />
            ) : null}
          </View>
        ) : null}
      </GroupedSection>

      {props.activeSession ? (
        <GroupedSection title="Session Actions">
          <GroupedRow
            title={props.busyKey === "compact" ? "Compacting…" : "Compact Context"}
            chevron={true}
            onPress={() => void props.onRunSessionAction("compact")}
          />
          <GroupedRow
            title={props.busyKey === "prewarm" ? "Prewarming…" : "Prewarm KV Cache"}
            chevron={true}
            onPress={() => void props.onRunSessionAction("prewarm")}
          />
          <GroupedRow
            title={props.busyKey === "rewind" ? "Rewinding…" : "Rewind Last Turn"}
            chevron={true}
            onPress={() => void props.onRunSessionAction("rewind")}
          />
          <GroupedRow
            title={props.busyKey === "clear" ? "Clearing…" : "Clear Context"}
            chevron={true}
            onPress={() => void props.onRunSessionAction("clear")}
          />
        </GroupedSection>
      ) : null}

      <GroupedSection title="Transcript">
        <GroupedRow
          title="Thinking Traces"
          trailing={
            <TogglePill
              value={props.prefs.showThinking}
              onToggle={(v: boolean) => props.onUpdatePrefs({ showThinking: v })}
            />
          }
        />
        <GroupedRow
          title="Verbose Transcript"
          trailing={
            <TogglePill
              value={props.prefs.verboseTranscript}
              onToggle={(v: boolean) => props.onUpdatePrefs({ verboseTranscript: v })}
            />
          }
        />
        <GroupedRow
          title="Collapse Read Bursts"
          trailing={
            <TogglePill
              value={props.prefs.collapsedReadGroups}
              onToggle={(v: boolean) => props.onUpdatePrefs({ collapsedReadGroups: v })}
            />
          }
        />
        <GroupedRow
          title="Show Token Speed"
          trailing={
            <TogglePill
              value={props.prefs.showTokenSpeed}
              onToggle={(v: boolean) => props.onUpdatePrefs({ showTokenSpeed: v })}
            />
          }
        />
        <GroupedRow
          title="Code Line Wrap"
          trailing={
            <TogglePill
              value={props.prefs.codeWrap}
              onToggle={(v: boolean) => props.onUpdatePrefs({ codeWrap: v })}
            />
          }
        />
        <GroupedRow
          title="Reduced Motion"
          trailing={
            <TogglePill
              value={props.prefs.reducedMotion}
              onToggle={(v: boolean) => props.onUpdatePrefs({ reducedMotion: v })}
            />
          }
        />
      </GroupedSection>

      {props.onOpenConnectApps ? (
        <GroupedSection title="Integrations">
          <GroupedRow
            title="Connect Apps & Phone Connectors"
            chevron={true}
            onPress={props.onOpenConnectApps}
          />
        </GroupedSection>
      ) : null}

      <LocalAiSettingsSection onFeedback={props.onFeedback} />
    </>
  );
}
