import { Text, View } from "nitro-ui-renderer";
import type { SsoProvider } from "../../host/cloudAccount.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

const SECONDARY_SSO_OPTIONS: ReadonlyArray<{
  readonly provider: SsoProvider;
  readonly label: string;
}> = [
  { provider: "google", label: "Continue with Google" },
  { provider: "github", label: "Continue with GitHub" },
  { provider: "openagents", label: "Log in with OpenAgents" },
];

export function OnboardingWelcomeStep(props: {
  readonly topPad: number;
  readonly bottomPad: number;
  readonly loadingProvider?: SsoProvider | null;
  readonly errorMessage?: string | null;
  readonly showOtherSignIn: boolean;
  readonly onRevealOtherSignIn: () => void;
  readonly onSelectSsoProvider: (provider: SsoProvider) => void;
  readonly onPairLocalComputer: () => void;
}) {
  const anyBusy = props.loadingProvider != null;

  return (
    <View
      layout={{
        flexGrow: 1,
        paddingTop: props.topPad,
        paddingBottom: props.bottomPad,
        paddingHorizontal: SCREEN_MARGIN.entry,
        justifyContent: "space-between",
      }}
      style={{ background: THEME.bg }}
    >
      <View layout={{ height: SPACING.md }} />

      <View layout={{ alignItems: "center", gap: SPACING.md }}>
        <View
          layout={{
            width: 56,
            height: 56,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: THEME.surface1,
            cornerRadius: RADIUS.sheet,
          }}
        >
          <Icon name="sparkles" size={26} color={THEME.inkPrimary} />
        </View>

        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={32}>
          OpenAgents
        </Text>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={16}
          lineHeight={24}
          textAlign="center"
        >
          Calm AI agents for your computer and cloud.
        </Text>
      </View>

      <View layout={{ gap: SPACING.sm }}>
        {props.errorMessage ? (
          <Text
            color={THEME.danger}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            textAlign="center"
          >
            {props.errorMessage}
          </Text>
        ) : null}

        <Button
          label={anyBusy ? "Opening…" : "Log in with OpenAgents"}
          variant="primary"
          size="lg"
          fullWidth={true}
          disabled={anyBusy}
          onPress={() => props.onSelectSsoProvider("openagents")}
        />

        {props.showOtherSignIn ? (
          <View layout={{ paddingTop: SPACING.xs }}>
            {SECONDARY_SSO_OPTIONS.map((opt, idx) => (
              <View key={opt.provider}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  disabled={anyBusy}
                  onPress={() => props.onSelectSsoProvider(opt.provider)}
                  layout={{
                    alignItems: "center",
                    paddingVertical: SPACING.sm,
                  }}
                >
                  <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                    {props.loadingProvider === opt.provider ? "Opening…" : opt.label}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : (
          <Pressable
            onPress={props.onRevealOtherSignIn}
            layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
          >
            <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              Other log-in options
            </Text>
          </Pressable>
        )}

        <Pressable
          onPress={props.onPairLocalComputer}
          layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
        >
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            Pair Local Computer
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
