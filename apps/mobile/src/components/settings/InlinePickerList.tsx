import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface InlinePickerOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export function InlinePickerList(props: {
  readonly options: ReadonlyArray<InlinePickerOption>;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <View layout={{ paddingLeft: SPACING.md }} style={{ background: THEME.bg }}>
      {props.options.map((opt, idx) => {
        const active = opt.id === props.selectedId;
        return (
          <View key={opt.id}>
            {idx > 0 ? (
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            ) : null}
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                props.onSelect(opt.id);
              }}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: SPACING.sm,
                paddingRight: SPACING.md,
                paddingVertical: SPACING.sm,
                minHeight: HIT_TARGET,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text
                  color={active ? THEME.accent : THEME.inkPrimary}
                  font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.regular}
                  fontSize={14}
                >
                  {opt.label}
                </Text>
                {opt.description ? (
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={12}
                    numberOfLines={1}
                  >
                    {opt.description}
                  </Text>
                ) : null}
              </View>
              {active ? <Icon name="checkmark" size={14} color={THEME.accent} /> : null}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}
