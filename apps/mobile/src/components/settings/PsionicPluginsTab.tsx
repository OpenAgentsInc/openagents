import type { PsionicPluginSnapshot } from "../../host/hostClient.ts";
import type { PsionicPluginItem } from "../../host/psionicSettingsModel.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection, TogglePill } from "../../ui/Grouped.tsx";
import { SettingsFilterInput } from "./SettingsFilterInput.tsx";

export interface PsionicPluginsTabProps {
  readonly pluginsSnap: PsionicPluginSnapshot | null;
  readonly filteredPlugins: ReadonlyArray<PsionicPluginItem>;
  readonly busy: boolean;
  readonly onChangeFilter: (text: string) => void;
  readonly onTogglePlugin: (pluginId: string, enabled: boolean) => Promise<void>;
  readonly onResetDefaults: () => Promise<void>;
}

export function PsionicPluginsTab(props: PsionicPluginsTabProps) {
  return (
    <>
      <SettingsFilterInput placeholder="Filter plugins" onChangeText={props.onChangeFilter} />

      <GroupedSection
        title={`Plugins (${props.pluginsSnap?.enabledPluginIds.length ?? 0} of ${props.pluginsSnap?.plugins.length ?? 0})`}
      >
        {props.filteredPlugins.map((plugin) => (
          <GroupedRow
            key={plugin.pluginId}
            title={plugin.title}
            subtitle={plugin.description}
            trailing={
              <TogglePill
                value={plugin.enabled}
                onToggle={(v: boolean) => void props.onTogglePlugin(plugin.pluginId, v)}
              />
            }
          />
        ))}
      </GroupedSection>

      <Button
        label="Reset Plugin Defaults"
        variant="secondary"
        size="md"
        fullWidth={true}
        disabled={props.busy}
        onPress={() => void props.onResetDefaults()}
      />
    </>
  );
}
