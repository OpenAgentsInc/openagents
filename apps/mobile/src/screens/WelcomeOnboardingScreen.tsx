import { useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import {
  buildSsoAuthorizeUrl,
  markOnboardingCompleted,
  ONBOARDING_ROLE_METADATA,
  saveOnboardingRole,
  skipCloudForLocalMode,
  type OnboardingRole,
  type SsoProvider,
} from "../host/cloudAccount.ts";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export type WelcomeOnboardingStep = "welcome" | "slides" | "role";

export interface OnboardingSlideDescriptor {
  readonly id: string;
  readonly icon: string;
  readonly accentColor: string;
  readonly title: string;
  readonly body: string;
  readonly detailChip: string;
}

export const ONBOARDING_SLIDES: ReadonlyArray<OnboardingSlideDescriptor> = [
  {
    id: "meet",
    icon: "sparkles",
    accentColor: THEME.accent,
    title: "Meet OpenAgents",
    body: "Hand off real work from one calm thread. Draft replies, review PRs, and ship code on the move.",
    detailChip: "One thread",
  },
  {
    id: "compute",
    icon: "cloud",
    accentColor: THEME.verified,
    title: "Cloud or paired computer",
    body: "Run inside a Cloud Computer or connect directly to your own Mac or Linux machine.",
    detailChip: "Cloud and local",
  },
  {
    id: "scheduled",
    icon: "alarm",
    accentColor: THEME.ok,
    title: "On-demand or scheduled",
    body: "Set quiet routines that check in and notify you only when something changes.",
    detailChip: "Routines",
  },
];

const SECONDARY_SSO_OPTIONS: ReadonlyArray<{
  readonly provider: SsoProvider;
  readonly label: string;
}> = [
  { provider: "google", label: "Continue with Google" },
  { provider: "github", label: "Continue with GitHub" },
  { provider: "openagents", label: "Log in with OpenAgents" },
];

export interface WelcomeOnboardingScreenProps {
  readonly initialStep?: WelcomeOnboardingStep;
  readonly initialRole?: OnboardingRole | null;
  readonly redirectUri?: string;
  readonly apiOrigin?: string;
  readonly loadingProvider?: SsoProvider | null;
  readonly errorMessage?: string | null;
  readonly onSelectSsoProvider: (provider: SsoProvider, authorizeUrl: string) => void;
  readonly onPairLocalComputer: () => void;
  readonly onCompleteOnboarding: (role: OnboardingRole) => void;
  readonly onSkipOnboarding?: (role: OnboardingRole | null) => void;
}

/**
 * Entry / Onboarding following `docs/DESIGN_GUIDE.md` Blueprint A:
 * - Single brand mark + `OpenAgents` + 1-line subtitle on an open canvas (`32pt` margins)
 * - 1 unmistakable primary CTA + 1 quiet secondary link (`Other sign-in options` / `Pair local computer`)
 * - Zero 3-box collages, zero promo pills, zero 5-button stacked walls
 */
export function WelcomeOnboardingScreen(props: WelcomeOnboardingScreenProps) {
  const safeArea = useSafeAreaInsets();
  const [step, setStep] = useState<WelcomeOnboardingStep>(props.initialStep ?? "welcome");
  const [slideIndex, setSlideIndex] = useState(0);
  const [selectedRole, setSelectedRole] = useState<OnboardingRole>(
    props.initialRole ?? "engineering",
  );
  const [showOtherSignIn, setShowOtherSignIn] = useState(false);

  const handleSsoPress = (provider: SsoProvider) => {
    triggerHaptic("light");
    const authorizeUrl = buildSsoAuthorizeUrl(provider, props.redirectUri, {
      apiOrigin: props.apiOrigin,
    });
    props.onSelectSsoProvider(provider, authorizeUrl);
  };

  const handlePairLocalPress = () => {
    triggerHaptic("medium");
    skipCloudForLocalMode();
    props.onPairLocalComputer();
  };

  const handleNextSlide = () => {
    triggerHaptic("light");
    if (slideIndex < ONBOARDING_SLIDES.length - 1) {
      setSlideIndex((prev) => prev + 1);
    } else {
      setStep("role");
    }
  };

  const handleSkipSlides = () => {
    triggerHaptic("light");
    if (props.onSkipOnboarding) {
      markOnboardingCompleted(selectedRole);
      props.onSkipOnboarding(selectedRole);
      return;
    }
    setStep("role");
  };

  const handleSelectRole = (role: OnboardingRole) => {
    triggerHaptic("light");
    setSelectedRole(role);
    saveOnboardingRole(role);
  };

  const handleFinishRole = () => {
    triggerHaptic("success");
    markOnboardingCompleted(selectedRole);
    props.onCompleteOnboarding(selectedRole);
  };

  const topPad = Math.max(safeArea.top, SPACING.xxl) + SPACING.xs;
  const bottomPad = Math.max(safeArea.bottom, SPACING.lg) + SPACING.sm;

  if (step === "slides") {
    const slide = ONBOARDING_SLIDES[slideIndex] ?? ONBOARDING_SLIDES[0]!;
    const isLastSlide = slideIndex === ONBOARDING_SLIDES.length - 1;

    return (
      <View
        layout={{
          flexGrow: 1,
          paddingTop: topPad,
          paddingBottom: bottomPad,
          paddingHorizontal: SCREEN_MARGIN.entry,
          justifyContent: "space-between",
        }}
        style={{ background: THEME.bg }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
            {ONBOARDING_SLIDES.map((item, idx) => (
              <View
                key={item.id}
                layout={{ width: idx === slideIndex ? 24 : 8, height: 4 }}
                style={{
                  background: idx === slideIndex ? THEME.inkPrimary : THEME.borderStrong,
                  cornerRadius: RADIUS.pill,
                }}
              />
            ))}
          </View>

          <Pressable onPress={handleSkipSlides} accessibilityTitle="Skip intro">
            <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
              Skip
            </Text>
          </Pressable>
        </View>

        <View layout={{ alignItems: "center", gap: SPACING.md }}>
          <Icon name={slide.icon} size={36} color={slide.accentColor} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={28}
            textAlign="center"
          >
            {slide.title}
          </Text>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={16}
            lineHeight={24}
            textAlign="center"
          >
            {slide.body}
          </Text>
        </View>

        <Button
          label={isLastSlide ? "Continue" : "Next"}
          variant="primary"
          size="lg"
          fullWidth={true}
          onPress={handleNextSlide}
        />
      </View>
    );
  }

  if (step === "role") {
    return (
      <View
        layout={{
          flexGrow: 1,
          paddingTop: topPad,
          paddingBottom: bottomPad,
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
              <Pressable onPress={handleFinishRole} accessibilityTitle="Skip">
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
                const active = roleMeta.id === selectedRole;
                return (
                  <View key={roleMeta.id}>
                    {idx > 0 ? (
                      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                    ) : null}
                    <Pressable
                      onPress={() => handleSelectRole(roleMeta.id)}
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
            onPress={handleFinishRole}
          />
        </View>
      </View>
    );
  }

  // Default step === "welcome"
  const anyBusy = props.loadingProvider != null;

  return (
    <View
      layout={{
        flexGrow: 1,
        paddingTop: topPad,
        paddingBottom: bottomPad,
        paddingHorizontal: SCREEN_MARGIN.entry,
        justifyContent: "space-between",
      }}
      style={{ background: THEME.bg }}
    >
      {/* Top breathing space */}
      <View layout={{ height: SPACING.md }} />

      {/* Centered Single Brand Mark + Wordmark + 1-Line Subtitle */}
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

      {/* Bottom Action Block: 1 Primary CTA + Quiet Secondary Links */}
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
          onPress={() => handleSsoPress("openagents")}
        />

        {showOtherSignIn ? (
          <View layout={{ paddingTop: SPACING.xs }}>
            {SECONDARY_SSO_OPTIONS.map((opt, idx) => (
              <View key={opt.provider}>
                {idx > 0 ? (
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
                ) : null}
                <Pressable
                  disabled={anyBusy}
                  onPress={() => handleSsoPress(opt.provider)}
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
            onPress={() => {
              triggerHaptic("light");
              setShowOtherSignIn(true);
            }}
            layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
          >
            <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              Other log-in options
            </Text>
          </Pressable>
        )}

        <Pressable
          onPress={handlePairLocalPress}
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
