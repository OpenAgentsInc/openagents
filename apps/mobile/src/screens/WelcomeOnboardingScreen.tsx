import { useState } from "react";
import { useSafeAreaInsets } from "nitro-ui-renderer";
import { OnboardingRoleStep } from "../components/onboarding/OnboardingRoleStep.tsx";
import {
  ONBOARDING_SLIDES,
  OnboardingSlidesStep,
  type OnboardingSlideDescriptor,
} from "../components/onboarding/OnboardingSlidesStep.tsx";
import { OnboardingWelcomeStep } from "../components/onboarding/OnboardingWelcomeStep.tsx";
import {
  buildSsoAuthorizeUrl,
  markOnboardingCompleted,
  saveOnboardingRole,
  skipCloudForLocalMode,
  type OnboardingRole,
  type SsoProvider,
} from "../host/cloudAccount.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { SPACING } from "../ui/spacing.ts";

export { ONBOARDING_SLIDES, type OnboardingSlideDescriptor };

export type WelcomeOnboardingStep = "welcome" | "slides" | "role";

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
 * - 1 unmistakable primary CTA + 1 quiet secondary link (`Other log-in options` / `Pair Local Computer`)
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
    return (
      <OnboardingSlidesStep
        slideIndex={slideIndex}
        topPad={topPad}
        bottomPad={bottomPad}
        onSkip={handleSkipSlides}
        onNext={handleNextSlide}
      />
    );
  }

  if (step === "role") {
    return (
      <OnboardingRoleStep
        selectedRole={selectedRole}
        topPad={topPad}
        bottomPad={bottomPad}
        onSelectRole={handleSelectRole}
        onFinish={handleFinishRole}
      />
    );
  }

  return (
    <OnboardingWelcomeStep
      topPad={topPad}
      bottomPad={bottomPad}
      loadingProvider={props.loadingProvider}
      errorMessage={props.errorMessage}
      showOtherSignIn={showOtherSignIn}
      onRevealOtherSignIn={() => {
        triggerHaptic("light");
        setShowOtherSignIn(true);
      }}
      onSelectSsoProvider={handleSsoPress}
      onPairLocalComputer={handlePairLocalPress}
    />
  );
}
