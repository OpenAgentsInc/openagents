import { View } from "nitro-ui-renderer";
import type { PsionicDayToDayState } from "../../host/hostClient.ts";
import {
  DAYTODAY_PROFILE_OPTIONS,
  formatDayToDayProfileLabel,
  type DayToDayProfileId,
} from "../../host/psionicPrefs.ts";
import {
  BUDGET_PRESETS,
  type PsionicSettingsPickerKey,
} from "../../host/psionicSettingsModel.ts";
import { GroupedRow, GroupedSection, TogglePill } from "../../ui/Grouped.tsx";
import { InlinePickerList } from "./InlinePickerList.tsx";

export interface PsionicProfileTabProps {
  readonly daytoday: PsionicDayToDayState | null;
  readonly openPicker: PsionicSettingsPickerKey;
  readonly onTogglePicker: (key: Exclude<PsionicSettingsPickerKey, null>) => void;
  readonly onUpdateDayToDay: (patch: {
    readonly enabled?: boolean;
    readonly profile?: DayToDayProfileId;
    readonly budgetUsd?: number;
    readonly enableCompanions?: boolean;
  }) => Promise<void>;
  readonly onTogglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
}

export function PsionicProfileTab(props: PsionicProfileTabProps) {
  const { daytoday } = props;

  return (
    <>
      <GroupedSection
        title="Day-to-Day Dev"
        footer="Synced with your Psionic Code daemon at published GA list rates."
      >
        <GroupedRow
          title="Enabled"
          trailing={
            <TogglePill
              value={Boolean(daytoday?.enabled)}
              onToggle={(v: boolean) => void props.onUpdateDayToDay({ enabled: v })}
            />
          }
        />
        <View>
          <GroupedRow
            title="Profile"
            value={daytoday ? formatDayToDayProfileLabel(daytoday.profile) : "Balanced"}
            chevron={true}
            onPress={() => props.onTogglePicker("profile")}
          />
          {props.openPicker === "profile" ? (
            <InlinePickerList
              options={DAYTODAY_PROFILE_OPTIONS.map((o) => ({
                id: o.id,
                label: o.label,
                description: o.description,
              }))}
              selectedId={daytoday?.profile ?? "balanced"}
              onSelect={(id) =>
                void props.onUpdateDayToDay({ profile: id as DayToDayProfileId })
              }
            />
          ) : null}
        </View>
        <View>
          <GroupedRow
            title="Budget Cap"
            value={`$${daytoday?.budgetUsd ?? 100}`}
            valueMono={true}
            chevron={true}
            onPress={() => props.onTogglePicker("budget")}
          />
          {props.openPicker === "budget" ? (
            <InlinePickerList
              options={BUDGET_PRESETS.map((amt) => ({
                id: String(amt),
                label: `$${amt}`,
              }))}
              selectedId={String(daytoday?.budgetUsd ?? 100)}
              onSelect={(id) => void props.onUpdateDayToDay({ budgetUsd: Number(id) })}
            />
          ) : null}
        </View>
      </GroupedSection>

      <GroupedSection title="Companion Plugins">
        <GroupedRow
          title="Issue Closer"
          subtitle="Disjoint worktree waves"
          trailing={
            <TogglePill
              value={Boolean(daytoday?.companionsEnabled?.issueCloser)}
              onToggle={(v: boolean) => void props.onTogglePlugin("psionic/oa-issue-closer", v)}
            />
          }
        />
        <GroupedRow
          title="Chat Forensics"
          subtitle="Turn latency and loop audit"
          trailing={
            <TogglePill
              value={Boolean(daytoday?.companionsEnabled?.chatForensics)}
              onToggle={(v: boolean) =>
                void props.onTogglePlugin("psionic/oa-chat-forensics", v)
              }
            />
          }
        />
        <GroupedRow
          title="Fleet Ops"
          subtitle="TPU, GCS, and GPU lease inspection"
          trailing={
            <TogglePill
              value={Boolean(daytoday?.companionsEnabled?.fleetOps)}
              onToggle={(v: boolean) => void props.onTogglePlugin("psionic/oa-fleet-ops", v)}
            />
          }
        />
      </GroupedSection>
    </>
  );
}
