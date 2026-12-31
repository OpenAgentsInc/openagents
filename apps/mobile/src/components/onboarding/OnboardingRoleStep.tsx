import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { ONBOARDING_ROLE_METADATA, type OnboardingRole } from "../../host/cloudAccount.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function OnboardingRoleStep(props: {
  readonly selectedRole: OnboardingRole;
  readonly topPad: number;
  readonly bottomPad: number;
  readonly onSelectRole: (role: OnboardingRole) => void;
  readonly onFinish: () => void;
}) {
  return (
    <View
      layout={{
        flexGrow: 1,
        paddingTop: props.topPad,
        paddingBottom: props.bottomPad,
      }}
      style={{ background: THEME.bg }}
    >
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: SCREEN_MARGIN.sheet,
            gap: SPACING.lg,
            paddingBottom: SPACING.lg,
          }}
        >
          <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Pressable onPress={props.onFinish} accessibilityTitle="Skip">
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
                Skip
              </Text>
            </Pressable>
          </View>

          <View layout={{ gap: SPACING.xs }}>
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={26}>
              What will you work on?
            </Text>
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={15}
              lineHeight={22}
            >
              Sets your starter suggestions.
            </Text>
          </View>

          <View>
            {ONBOARDING_ROLE_METADATA.map((roleMeta, idx) => {
              const active = roleMeta.id === props.selectedRole;
              return (
                <View key={roleMeta.id}>
                  {idx > 0 ? (
                    <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                  <Pressable
                    onPress={() => props.onSelectRole(roleMeta.id)}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingVertical: SPACING.md,
                      gap: SPACING.sm,
                    }}
                  >
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.sm }}>
                      <Icon
                        name={roleMeta.icon}
                        size={18}
                        color={active ? THEME.accent : THEME.inkSecondary}
                      />
                      <Text
                        color={active ? THEME.inkPrimary : THEME.inkSecondary}
                        font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                        fontSize={16}
                      >
                        {roleMeta.label}
                      </Text>
                    </View>
                    {active ? <Icon name="checkmark" size={16} color={THEME.accent} /> : null}
                  </Pressable>
                </View>
              );
            })}
          </View>
        </ScrollViewContent>
      </ScrollView>

      <View layout={{ paddingHorizontal: SCREEN_MARGIN.sheet, paddingTop: SPACING.sm }}>
        <Button
          label="Continue"
          variant="primary"
          size="lg"
          fullWidth={true}
          onPress={props.onFinish}
        />
      </View>
    </View>
  );
}
