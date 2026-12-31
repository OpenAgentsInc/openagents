import { TextInput, View } from "nitro-ui-renderer";
import { Icon } from "../../ui/Icon.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function SettingsFilterInput(props: {
  readonly placeholder: string;
  readonly onChangeText: (text: string) => void;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACING.xs,
        height: 40,
        paddingHorizontal: SPACING.sm,
      }}
      style={{
        background: THEME.surface1,
        cornerRadius: RADIUS.container,
      }}
    >
      <Icon name="magnifyingglass" size={14} color={THEME.inkMuted} />
      <TextInput
        placeholder={props.placeholder}
        verbatim={true}
        defaultValue=""
        onTextChanged={(ev) => props.onChangeText(ev.text)}
        layout={{ flex: 1, height: 32 }}
      />
    </View>
  );
}
