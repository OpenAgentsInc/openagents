import type { PsionicSkillSummary } from "../../host/hostClient.ts";
import { GroupedRow, GroupedSection, TogglePill } from "../../ui/Grouped.tsx";
import { SettingsFilterInput } from "./SettingsFilterInput.tsx";

export interface PsionicSkillsTabProps {
  readonly filteredSkills: ReadonlyArray<PsionicSkillSummary>;
  readonly onChangeFilter: (text: string) => void;
  readonly onToggleSkill: (name: string, enabled: boolean) => Promise<void>;
}

export function PsionicSkillsTab(props: PsionicSkillsTabProps) {
  return (
    <>
      <SettingsFilterInput placeholder="Filter skills" onChangeText={props.onChangeFilter} />

      <GroupedSection title={`Skills (${props.filteredSkills.length})`}>
        {props.filteredSkills.length === 0 ? (
          <GroupedRow title="No skills matched" />
        ) : (
          props.filteredSkills.map((skill) => (
            <GroupedRow
              key={`${skill.scope}:${skill.name}`}
              title={skill.displayName ?? skill.name}
              subtitle={skill.description}
              trailing={
                <TogglePill
                  value={skill.enabled}
                  onToggle={(v: boolean) => void props.onToggleSkill(skill.name, v)}
                />
              }
            />
          ))
        )}
      </GroupedSection>
    </>
  );
}
