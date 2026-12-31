import { Text, View } from "nitro-ui-renderer";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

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

export function OnboardingSlidesStep(props: {
  readonly slideIndex: number;
  readonly topPad: number;
  readonly bottomPad: number;
  readonly onSkip: () => void;
  readonly onNext: () => void;
}) {
  const slide = ONBOARDING_SLIDES[props.slideIndex] ?? ONBOARDING_SLIDES[0]!;
  const isLastSlide = props.slideIndex === ONBOARDING_SLIDES.length - 1;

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
              layout={{ width: idx === props.slideIndex ? 24 : 8, height: 4 }}
              style={{
                background: idx === props.slideIndex ? THEME.inkPrimary : THEME.borderStrong,
                cornerRadius: RADIUS.pill,
              }}
            />
          ))}
        </View>

        <Pressable onPress={props.onSkip} accessibilityTitle="Skip intro">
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
        onPress={props.onNext}
      />
    </View>
  );
}
