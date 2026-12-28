/**
 * Layer 8 — First-run onboarding wizard & `psionic-code setup` / `psionic-code models` CLI facade.
 *
 * Decomposed into topical modules under `./setup/`:
 * - `typesAndProgress.ts` — onboarding types, theme options, download progress bar, pack installer
 * - `wizardAndRenderer.ts` — terminal compatibility check, model choices, OpenTUI wizard controller & renderer
 * - `onboardingAndModelsCli.ts` — `runFirstRunOnboarding` and `runModelsCli` entrypoints
 */
export {
  isProviderlessLocalSlashPrompt,
  needsFirstRunOnboarding,
  ONBOARDING_THEME_OPTIONS,
  ONBOARDING_WIZARD_HINTS,
  renderDownloadProgressLine,
  type FirstRunCheckOptions,
  type OnboardingOutcome,
  type OnboardingWizardStep,
  type OnboardingThemePresetOption,
  type TerminalCompatibilityCheckItem,
  type TerminalCompatibilityReport,
  type CollectTerminalCompatibilityOptions,
  type OnboardingWizardModelChoice,
  type OnboardingWizardState,
  type OnboardingWizardResult,
  type CreateOnboardingWizardOptions,
  type RunFirstRunOnboardingOptions
} from "./setup/typesAndProgress.ts"

export {
  collectTerminalCompatibilityReport,
  buildOnboardingModelChoices,
  createOnboardingWizardState,
  OnboardingWizardController,
  renderOnboardingWizard,
  runOpenTuiOnboardingWizard
} from "./setup/wizardAndRenderer.ts"

export {
  runFirstRunOnboarding,
  runModelsCli
} from "./setup/onboardingAndModelsCli.ts"
