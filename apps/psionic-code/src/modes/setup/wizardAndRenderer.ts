/**
 * Terminal compatibility report, onboarding model choice builder, and interactive OpenTUI wizard.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  createCliRenderer,
  fg,
  t,
  type CliRenderer,
  type KeyEvent
} from "@opentui/core"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  buildPlannedPack,
  formatGiB,
  type FirstRunLocalRecommendation
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled
} from "../../features.ts"
import {
  applyTerminalFullBleedBackground,
  restoreTerminalDefaultBackgroundSync
} from "../../runtime/shutdown.ts"
import { PSIONIC_GLYPHS } from "../../tui/layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../../tui/modalPrimitives.ts"
import {
  maybeGetTmuxMouseHint,
  probeTerminalCapabilities,
  resolveKeyboardProtocolConfig,
  resolveTuiScreenMode,
  shouldEnableMouseCapture
} from "../../tui/terminalProtocol.ts"
import {
  detectTerminalColorDepth,
  resolveThemePreset,
  type ResolvedThemePreset,
  type ThemePreferenceName
} from "../../tui/theme.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../../version.ts"
import {
  formatHardwareLine,
  LOCAL_DOWNLOAD_SOURCES_SUMMARY,
  ONBOARDING_THEME_OPTIONS,
  ONBOARDING_WIZARD_HINTS,
  ONBOARDING_WIZARD_STEPS,
  resolveTerminalColumns,
  type CollectTerminalCompatibilityOptions,
  type CreateOnboardingWizardOptions,
  type OnboardingWizardModelChoice,
  type OnboardingWizardResult,
  type OnboardingWizardState,
  type OnboardingWizardStep,
  type TerminalCompatibilityCheckItem,
  type TerminalCompatibilityReport
} from "./typesAndProgress.ts"

/**
 * Probe terminal capabilities (`XTVERSION` + `DA1`, Kitty keyboard, truecolor/256/16,
 * tmux control-mode & mouse option, OSC 8 hyperlinks, OSC 9;4 tab progress) for the
 * onboarding Terminal Compatibility Check step.
 */
export async function collectTerminalCompatibilityReport(
  options: CollectTerminalCompatibilityOptions = {}
): Promise<TerminalCompatibilityReport> {
  const env = options.env ?? process.env
  const columns = options.columns ?? resolveTerminalColumns(env as NodeJS.ProcessEnv)
  const probeFn = options.probeTerminalCapabilitiesFn ?? probeTerminalCapabilities
  const probe = await probeFn({
    env,
    timeoutMs: options.probeTimeoutMs ?? 120
  })

  const colorDepth = detectTerminalColorDepth(env)
  const inTmux = Boolean((env["TMUX"] ?? "").trim().length > 0)
  const screenMode = resolveTuiScreenMode({
    env,
    columns,
    probeTmuxControlMode: options.probeTmuxControlMode
  })
  const keyboardProtocol = resolveKeyboardProtocolConfig(env, probe.rawXtVersion)
  const tmuxMouseHint = maybeGetTmuxMouseHint({
    env,
    probeMouse: options.probeTmuxMouseFn
  })

  const termProgram = (env["TERM_PROGRAM"] ?? "").trim()
  const termName = (env["TERM"] ?? "").trim()
  const terminalLabel =
    probe.rawXtVersion ??
    (termProgram.length > 0 ? termProgram : termName.length > 0 ? termName : "unknown")

  const checks: Array<TerminalCompatibilityCheckItem> = []

  // 1. Color depth
  checks.push({
    id: "color-depth",
    label: "Color depth",
    status: colorDepth === "truecolor" ? "pass" : colorDepth === "ansi256" ? "info" : "warn",
    value:
      colorDepth === "truecolor"
        ? "24-bit truecolor"
        : colorDepth === "ansi256"
          ? inTmux
            ? "256-color (tmux clamped)"
            : "256-color"
          : colorDepth === "ansi16"
            ? "ANSI-16"
            : "Monochrome (NO_COLOR / dumb)",
    ...(colorDepth === "ansi256" && inTmux
      ? { hint: "Set PSIONIC_TMUX_TRUECOLOR=1 for 24-bit colors inside tmux" }
      : colorDepth === "ansi16"
        ? { hint: "Select Dark ANSI-16 or Light ANSI-16 theme for best readability" }
        : {})
  })

  // 2. Keyboard protocol (Kitty CSI-u vs modifyOtherKeys)
  checks.push({
    id: "keyboard-protocol",
    label: "Keyboard protocol",
    status: keyboardProtocol.useKittyKeyboard
      ? "pass"
      : keyboardProtocol.useModifyOtherKeys
        ? "info"
        : "warn",
    value: keyboardProtocol.useKittyKeyboard
      ? "Kitty CSI-u (Shift+Enter, full chords)"
      : keyboardProtocol.useModifyOtherKeys
        ? "modifyOtherKeys (>4;2m fallback)"
        : "Basic terminal input",
    ...(!keyboardProtocol.useKittyKeyboard && !keyboardProtocol.useModifyOtherKeys
      ? { hint: "TERM=dumb disables enhanced keybindings" }
      : {})
  })

  // 3. Screen mode & tmux compatibility
  checks.push({
    id: "screen-mode",
    label: "TUI screen mode",
    status: screenMode.source === "auto-fallback" ? "warn" : "pass",
    value:
      screenMode.screenMode === "alternate-screen"
        ? `Fullscreen (${columns} cols)`
        : `Split-footer classic (${columns} cols)`,
    ...(screenMode.fallbackReason ? { hint: screenMode.fallbackReason } : {})
  })

  // 4. Multiplexer / tmux check
  if (inTmux) {
    checks.push({
      id: "tmux",
      label: "tmux multiplexer",
      status: tmuxMouseHint ? "warn" : "pass",
      value: tmuxMouseHint ? "Detected (mouse off)" : "Detected (passthrough ready)",
      ...(tmuxMouseHint ? { hint: tmuxMouseHint } : {})
    })
  } else {
    checks.push({
      id: "tmux",
      label: "Multiplexer",
      status: "info",
      value: "Direct terminal session"
    })
  }

  // 5. Hyperlinks & Tab progress
  checks.push({
    id: "osc-features",
    label: "Hyperlinks & progress",
    status: probe.supportsOsc8 ? "pass" : "info",
    value: `OSC 8 links: ${probe.supportsOsc8 ? "yes" : "off"} · OSC 9;4 tab progress: ${probe.supportsOsc94 ? "yes" : "off"}`
  })

  return {
    terminalLabel,
    columns,
    colorDepth,
    inTmux,
    screenMode,
    keyboardProtocol,
    probe,
    ...(tmuxMouseHint ? { tmuxMouseHint } : {}),
    checks,
    hasWarnings: checks.some((c) => c.status === "warn")
  }
}

export function buildOnboardingModelChoices(
  rec: FirstRunLocalRecommendation,
  cloudEnabled: boolean = cloudCapabilities.cloudEnabled,
  hardware?: PsionicHardwareSelectionReport | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<OnboardingWizardModelChoice> {
  const choices: Array<OnboardingWizardModelChoice> = []
  const downloadTag = "HF · PirateFace · NostrFace · Swarm"

  if (rec.tier === "pq4a-ready") {
    choices.push({
      kind: "local",
      id: rec.primary.pack.id,
      modelId: "local/pq4a",
      label: "PQ4A 1217 + DFlash2",
      detail: `${rec.primary.baseVariant.quantization} · ${formatGiB(rec.primary.totalBytes)} · Default · $0`,
      tagline:
        "Qwen4-35B-A3B + v35_L11_24 surgical LoRA (#1 across all 7 Qwen4 benchmarks) + 3-4x DFlash2 drafter",
      sourcesLabel: downloadTag,
      planned: rec.primary,
      includeDecision: false
    })

    const altNano =
      rec.alternatives.find((a) => a.pack.id === MISTRAL_5_NANO_MODEL_PACK.id) ??
      (hardware
        ? (() => {
            const nb = MISTRAL_5_NANO_MODEL_PACK.selectBaseVariant(hardware)
            return nb ? buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, nb) : undefined
          })()
        : undefined)
    if (altNano && isExperimentalMistral5NanoEnabled(env)) {
      const nanoAccelLabel =
        hardware?.platform === "linux" ? "NVIDIA CUDA + DDR5" : "Apple Metal 4"
      choices.push({
        kind: "local",
        id: altNano.pack.id,
        modelId: "local/mistral-5-nano",
        label: "Mistral 5 Nano (NemoChonk 95B-A7B)",
        detail: `${altNano.baseVariant.quantization} · ${formatGiB(altNano.totalBytes)} · ${nanoAccelLabel} · $0`,
        tagline:
          "95B total / 7B active Shortcut MoE · 32 Gated DeltaProduct + 8 Sparse MQA · 262K Tekken v15",
        sourcesLabel: "Hugging Face CDN (4 safetensors shards)",
        planned: altNano,
        includeDecision: false
      })
    }

    const altGlimmer =
      rec.alternatives.find((a) => a.pack.id === MUSE_GLIMMER_1_5_MODEL_PACK.id) ??
      (hardware
        ? (() => {
            const gb = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant(hardware)
            return gb ? buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, gb) : undefined
          })()
        : undefined)
    if (altGlimmer && isExperimentalMuseGlimmerEnabled(env)) {
      const glimmerAccelLabel =
        hardware?.platform === "linux" ? "NVIDIA CUDA" : "Apple Metal 4"
      choices.push({
        kind: "local",
        id: altGlimmer.pack.id,
        modelId: "local/muse-glimmer-1.5",
        label: "Muse Glimmer 1.5 (Meta 30B + DFlash2)",
        detail: `${altGlimmer.baseVariant.quantization} · ${formatGiB(altGlimmer.totalBytes)} · ${glimmerAccelLabel} · $0`,
        tagline:
          "30B Dense [SWA-2048×3, Global]×13 · DFlash-2 B=16 speculative drafter · 201K ATEM",
        sourcesLabel: "Hugging Face CDN (GGUF + DFlash-2 + MMPROJ)",
        planned: altGlimmer,
        includeDecision: false
      })
    }
  }

  // Strictly omit Cloud option in local-psionic v0.2 builds (!cloudEnabled).
  if (cloudEnabled) {
    choices.push({
      kind: "cloud",
      id: "cloud",
      label: "OpenAgents Cloud",
      detail: "Gemini Helium · free after login",
      sourcesLabel: "OpenAgents Cloud"
    })
  }

  return choices
}

export function createOnboardingWizardState(
  options: CreateOnboardingWizardOptions & { readonly initialStep?: OnboardingWizardStep | undefined }
): OnboardingWizardState {
  const env = options.env ?? process.env
  const cloudEnabled = options.cloudEnabled ?? cloudCapabilities.cloudEnabled
  const initialTheme: ThemePreferenceName = options.initialTheme ?? "dark"
  const foundIdx = ONBOARDING_THEME_OPTIONS.findIndex((o) => o.id === initialTheme)
  const selectedThemeIndex = foundIdx >= 0 ? foundIdx : 0
  const selectedTheme = ONBOARDING_THEME_OPTIONS[selectedThemeIndex]!.id
  const activeTheme = resolveThemePreset(selectedTheme, env)
  const modelChoices = buildOnboardingModelChoices(
    options.recommendation,
    cloudEnabled,
    options.hardware,
    env
  )
  const firstLocal = modelChoices.find((c) => c.kind === "local")

  return {
    step: options.initialStep ?? "theme",
    steps: ONBOARDING_WIZARD_STEPS,
    hardware: options.hardware,
    hardwareLine: formatHardwareLine(options.hardware),
    recommendation: options.recommendation,
    terminalReport: options.terminalReport,
    themeOptions: ONBOARDING_THEME_OPTIONS,
    selectedThemeIndex,
    selectedTheme,
    activeTheme,
    modelChoices,
    selectedModelIndex: 0,
    checkedModelIds: firstLocal ? [firstLocal.id] : [],
    hasToggledMultiSelect: false,
    cloudEnabled,
    downloadSourcesSummary: LOCAL_DOWNLOAD_SOURCES_SUMMARY
  }
}

/**
 * Deterministic OpenTUI arrow-key onboarding wizard controller:
 *   Step 1: Theme live preview (`↑↓` cycles Dark/Light/Daltonized/ANSI presets live)
 *   Step 2: Terminal compatibility check (`probeTerminalCapabilities`, Kitty, truecolor, tmux)
 *   Step 3: Local Psionic model selection (HF / PirateFace / NostrFace / Swarm; zero Cloud step in v0.2)
 */
export class OnboardingWizardController {
  private state: OnboardingWizardState
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly onThemePreview?:
    | ((resolved: ResolvedThemePreset, preference: ThemePreferenceName) => void)
    | undefined
  private readonly onResolve?: ((result: OnboardingWizardResult) => void) | undefined

  constructor(options: CreateOnboardingWizardOptions) {
    this.env = options.env ?? process.env
    this.onThemePreview = options.onThemePreview
    this.onResolve = options.onResolve
    this.state = createOnboardingWizardState(options)
  }

  getState(): OnboardingWizardState {
    return this.state
  }

  getActiveTheme(): ResolvedThemePreset {
    return this.state.activeTheme
  }

  private selectThemeAt(index: number): void {
    const count = this.state.themeOptions.length
    if (count === 0) return
    const nextIdx = ((index % count) + count) % count
    const preset = this.state.themeOptions[nextIdx]!.id
    const resolved = resolveThemePreset(preset, this.env)
    this.state = {
      ...this.state,
      selectedThemeIndex: nextIdx,
      selectedTheme: preset,
      activeTheme: resolved
    }
    this.onThemePreview?.(resolved, preset)
  }

  private setStep(step: OnboardingWizardStep): void {
    this.state = { ...this.state, step }
  }

  private finalizeCurrentModelChoice(): OnboardingWizardResult {
    const cursorChoice = this.state.modelChoices[this.state.selectedModelIndex]
    if (!cursorChoice) {
      return { action: "cancelled" }
    }
    if (cursorChoice.kind === "cloud" && !this.state.hasToggledMultiSelect) {
      if (!this.state.cloudEnabled) {
        return { action: "cancelled" }
      }
      return { action: "cloud", theme: this.state.selectedTheme }
    }

    const localChoices = this.state.modelChoices.filter(
      (c): c is Extract<OnboardingWizardModelChoice, { readonly kind: "local" }> =>
        c.kind === "local"
    )
    const checkedLocal = localChoices.filter((c) => this.state.checkedModelIds.includes(c.id))
    const chosenList =
      checkedLocal.length > 0
        ? checkedLocal
        : cursorChoice.kind === "local"
          ? [cursorChoice]
          : localChoices.slice(0, 1)

    if (chosenList.length === 0) {
      return { action: "cancelled" }
    }

    const primaryChoice =
      cursorChoice.kind === "local" && chosenList.some((c) => c.id === cursorChoice.id)
        ? cursorChoice
        : chosenList[0]!

    return {
      action: "install-local",
      theme: this.state.selectedTheme,
      planned: primaryChoice.planned,
      plannedPacks: chosenList.map((c) => c.planned),
      primaryModelId: primaryChoice.modelId,
      includeDecision: primaryChoice.includeDecision,
      ...(primaryChoice.decisionPack ? { decisionPack: primaryChoice.decisionPack } : {})
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<OnboardingWizardResult> {
    if (key.ctrl && key.name === "c") {
      const result: OnboardingWizardResult = { action: "cancelled" }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (name === "escape" || (!key.ctrl && !key.meta && seq.toLowerCase() === "q")) {
      const result: OnboardingWizardResult = { action: "cancelled" }
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    const stepIdx = this.state.steps.indexOf(this.state.step)

    if (name === "left" || name === "backspace" || (name === "tab" && key.shift)) {
      if (stepIdx > 0) {
        this.setStep(this.state.steps[stepIdx - 1]!)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "right" || (name === "tab" && !key.shift)) {
      if (stepIdx < this.state.steps.length - 1) {
        this.setStep(this.state.steps[stepIdx + 1]!)
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.step === "theme") {
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.selectThemeAt(this.state.selectedThemeIndex - 1)
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.selectThemeAt(this.state.selectedThemeIndex + 1)
        return { handled: true, redraw: true }
      }
      const digit = !key.ctrl && !key.meta ? seq || name : ""
      if (/^[1-9]$/.test(digit)) {
        const idx = Number.parseInt(digit, 10) - 1
        if (idx >= 0 && idx < this.state.themeOptions.length) {
          this.selectThemeAt(idx)
          return { handled: true, redraw: true }
        }
      }
      if (name === "return" || name === "kpenter") {
        this.setStep("terminal")
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.step === "terminal") {
      if (name === "return" || name === "kpenter") {
        this.setStep("model")
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Step 3: "model" (supports single-select AND Space/a multi-download selection)
    const count = this.state.modelChoices.length
    if ((name === "up" || (!key.ctrl && !key.meta && seq === "k")) && count > 0) {
      const nextIdx = (this.state.selectedModelIndex - 1 + count) % count
      const nextChoice = this.state.modelChoices[nextIdx]
      this.state = {
        ...this.state,
        selectedModelIndex: nextIdx,
        checkedModelIds:
          !this.state.hasToggledMultiSelect && nextChoice?.kind === "local"
            ? [nextChoice.id]
            : this.state.checkedModelIds
      }
      return { handled: true, redraw: true }
    }
    if ((name === "down" || (!key.ctrl && !key.meta && seq === "j")) && count > 0) {
      const nextIdx = (this.state.selectedModelIndex + 1) % count
      const nextChoice = this.state.modelChoices[nextIdx]
      this.state = {
        ...this.state,
        selectedModelIndex: nextIdx,
        checkedModelIds:
          !this.state.hasToggledMultiSelect && nextChoice?.kind === "local"
            ? [nextChoice.id]
            : this.state.checkedModelIds
      }
      return { handled: true, redraw: true }
    }

    if ((name === "space" || seq === " ") && count > 0) {
      const cur = this.state.modelChoices[this.state.selectedModelIndex]
      if (cur && cur.kind === "local") {
        const exists = this.state.checkedModelIds.includes(cur.id)
        const nextChecked = exists
          ? this.state.checkedModelIds.filter((id) => id !== cur.id)
          : [...this.state.checkedModelIds, cur.id]
        this.state = {
          ...this.state,
          hasToggledMultiSelect: true,
          checkedModelIds: nextChecked.length > 0 ? nextChecked : [cur.id]
        }
        return { handled: true, redraw: true }
      }
    }

    if (!key.ctrl && !key.meta && seq.toLowerCase() === "a" && count > 0) {
      const allLocalIds = this.state.modelChoices
        .filter((c) => c.kind === "local")
        .map((c) => c.id)
      if (allLocalIds.length > 0) {
        const allSelected = allLocalIds.every((id) => this.state.checkedModelIds.includes(id))
        this.state = {
          ...this.state,
          hasToggledMultiSelect: true,
          checkedModelIds: allSelected ? [allLocalIds[0]!] : allLocalIds
        }
        return { handled: true, redraw: true }
      }
    }

    const digit = !key.ctrl && !key.meta ? seq || name : ""
    if (/^[1-9]$/.test(digit) && count > 0) {
      const idx = Number.parseInt(digit, 10) - 1
      if (idx >= 0 && idx < count) {
        const picked = this.state.modelChoices[idx]
        this.state = {
          ...this.state,
          selectedModelIndex: idx,
          checkedModelIds: picked?.kind === "local" ? [picked.id] : []
        }
        const result = this.finalizeCurrentModelChoice()
        this.onResolve?.(result)
        return { handled: true, close: true, result }
      }
    }

    if (name === "return" || name === "kpenter") {
      const result = this.finalizeCurrentModelChoice()
      this.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "first-run-onboarding-wizard"
  ): ModalOverlayDescriptor<OnboardingWizardState, OnboardingWizardResult> {
    return {
      id,
      kind: "onboarding-wizard",
      title: `${PSIONIC_CODE_NAME} Setup`,
      priority: "blocking",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => {
        if (result) {
          this.onResolve?.(result)
        }
      }
    }
  }
}

/**
 * Render the interactive OpenTUI first-run onboarding wizard inside `container`,
 * dynamically repainting every surface, accent, syntax swatch, and status badge
 * with `state.activeTheme.tokens`.
 */
export function renderOnboardingWizard(
  renderer: CliRenderer,
  container: BoxRenderable,
  state: OnboardingWizardState
): void {
  const theme = state.activeTheme.tokens

  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.backgroundColor = theme.surface.ground
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.text.accent
  container.paddingLeft = 2
  container.paddingRight = 2
  container.paddingTop = 1
  container.paddingBottom = 1
  container.flexDirection = "column"

  // Header
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`))}  ${fg(theme.text.secondary)(state.hardwareLine)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Step indicator
  const stepLabels: ReadonlyArray<readonly [OnboardingWizardStep, string]> = [
    ["theme", "1. Theme"],
    ["terminal", "2. Terminal"],
    ["model", "3. Base Models"]
  ]
  const stepText = stepLabels
    .map(([id, label]) => (id === state.step ? `[${label}]` : ` ${label} `))
    .join("  ·  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(stepText))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  container.add(
    new TextRenderable(renderer, {
      content: "",
      width: "100%",
      height: 1
    })
  )

  if (state.step === "theme") {
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)("Choose your terminal theme (live preview)"))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    for (let i = 0; i < state.themeOptions.length; i += 1) {
      const opt = state.themeOptions[i]!
      const selected = i === state.selectedThemeIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      container.add(
        new TextRenderable(renderer, {
          content: selected
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(`[${i + 1}] ${opt.label}`))}  ${fg(theme.text.secondary)(opt.description)}`
            : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.secondary)(`[${i + 1}] ${opt.label}`)}  ${fg(theme.text.muted)(opt.description)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    // Live syntax & diff preview box
    const previewBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      backgroundColor: theme.surface.code,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)(`Preview: ${state.activeTheme.name} (${state.activeTheme.colorDepth ?? "truecolor"})`)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.syntax.keyword)("export function")} ${fg(theme.syntax.fn)("greet")}${fg(theme.syntax.punctuation)("(")}${fg(theme.syntax.property)("name")}${fg(theme.syntax.punctuation)(": ")}${fg(theme.syntax.type)("string")}${fg(theme.syntax.punctuation)(") { ")}${fg(theme.syntax.keyword)("return")} ${fg(theme.syntax.string)("`Hello ${name}`")}${fg(theme.syntax.punctuation)(" }")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    previewBox.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.feedback.error)("- const endpoint = remoteUrl")}   ${fg(theme.feedback.success)("+ const endpoint = 'http://127.0.0.1:8093/v1'")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(previewBox)
  } else if (state.step === "terminal") {
    const report = state.terminalReport
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)(`Terminal compatibility check · ${report.terminalLabel}`))}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    const checksBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      border: true,
      borderStyle: "single",
      borderColor: theme.border.subtle,
      paddingLeft: 1,
      paddingRight: 1,
      marginTop: 1
    })

    for (const chk of report.checks) {
      const icon = chk.status === "pass" ? "✓" : chk.status === "warn" ? "⚠" : "ℹ"
      const iconColor =
        chk.status === "pass"
          ? theme.feedback.success
          : chk.status === "warn"
            ? theme.feedback.warning
            : theme.feedback.info
      checksBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(iconColor)(icon))} ${bold(fg(theme.text.primary)(`${chk.label}:`))} ${fg(theme.text.secondary)(chk.value)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      if (chk.hint) {
        checksBox.add(
          new TextRenderable(renderer, {
            content: `    ${chk.hint}`,
            fg: theme.text.muted,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }
    container.add(checksBox)

    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Local Psionic inference only · full workspace tools · zero cloud telemetry.")}`,
        width: "100%",
        height: 1,
        truncate: true,
        marginTop: 1
      })
    )
  } else {
    const isCloudOnlyWithCloudOption =
      state.recommendation.tier === "cloud-only" && state.modelChoices.length > 0
    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(
          fg(theme.text.primary)(
            isCloudOnlyWithCloudOption
              ? "Connect OpenAgents Cloud (Gemini Helium is free after login)"
              : "Select base model(s) to download ($0 · runs locally on your hardware)"
          )
        )}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    container.add(
      new TextRenderable(renderer, {
        content: isCloudOnlyWithCloudOption
          ? state.recommendation.reason
          : "Download one or multiple base models (Space to toggle, 'a' for all). Manage & switch anytime in /models.",
        fg: theme.text.secondary,
        width: "100%",
        ...(isCloudOnlyWithCloudOption ? { wrapMode: "word" as const } : { height: 1, truncate: true })
      })
    )

    if (state.modelChoices.length === 0) {
      const reason =
        state.recommendation.tier === "cloud-only"
          ? state.recommendation.reason
          : "No compatible local model pack found for current hardware."
      container.add(
        new TextRenderable(renderer, {
          content: reason,
          fg: theme.feedback.warning,
          width: "100%",
          wrapMode: "word",
          marginTop: 1
        })
      )
      container.add(
        new TextRenderable(renderer, {
          content:
            "Free disk space or start a local Psionic server on http://127.0.0.1:8093/v1, then re-run `psionic-code setup`.",
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      for (let i = 0; i < state.modelChoices.length; i += 1) {
        const choice = state.modelChoices[i]!
        const selected = i === state.selectedModelIndex
        const checked = choice.kind === "local" && state.checkedModelIds.includes(choice.id)
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const boxGlyph =
          choice.kind === "local" ? (checked ? "[✓] " : "[ ] ") : "    "
        const boxColor = checked ? theme.feedback.success : theme.text.muted

        container.add(
          new TextRenderable(renderer, {
            content: selected
              ? t`${fg(theme.text.accent)(pointer)}${fg(boxColor)(boxGlyph)}${bold(fg(theme.text.primary)(`[${i + 1}] ${choice.label}`))}  ${fg(theme.text.secondary)(`(${choice.detail})`)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(boxColor)(boxGlyph)}${fg(theme.text.secondary)(`[${i + 1}] ${choice.label}`)}  ${fg(theme.text.muted)(`(${choice.detail})`)}`,
            width: "100%",
            height: 1,
            truncate: true,
            marginTop: i === 0 ? 1 : 0
          })
        )
        if (choice.kind === "local" && choice.tagline) {
          container.add(
            new TextRenderable(renderer, {
              content: `          ${choice.tagline}`,
              fg: theme.text.muted,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      }

      const checkedLocalChoices = state.modelChoices.filter(
        (c): c is Extract<OnboardingWizardModelChoice, { readonly kind: "local" }> =>
          c.kind === "local" && state.checkedModelIds.includes(c.id)
      )
      const combinedBytes = checkedLocalChoices.reduce((sum, c) => sum + c.planned.totalBytes, 0)
      const cursorChoice = state.modelChoices[state.selectedModelIndex]
      const primaryChoice =
        cursorChoice?.kind === "local" && state.checkedModelIds.includes(cursorChoice.id)
          ? cursorChoice
          : checkedLocalChoices[0]

      if (checkedLocalChoices.length > 0 && primaryChoice) {
        container.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.accent)("Selected: ")}${bold(fg(theme.text.primary)(`${checkedLocalChoices.length} model${checkedLocalChoices.length > 1 ? "s" : ""} (${formatGiB(combinedBytes)})`))}${fg(theme.text.muted)(` · Active on launch: ${primaryChoice.label} · Switch/unload/delete anytime via /models`)}`,
            width: "100%",
            height: 1,
            truncate: true,
            marginTop: 1
          })
        )
      }

      if (state.modelChoices.some((c) => c.kind === "local")) {
        container.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.muted)(`Downloads: ${state.downloadSourcesSummary}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  }

  // Footer action hints
  const footerHints: ReadonlyArray<ModalActionHint> =
    state.step === "model" && state.modelChoices.filter((c) => c.kind === "local").length > 1
      ? [
          { key: "↑↓", label: "move" },
          { key: "Space", label: "toggle multi-download" },
          { key: "a", label: "all" },
          { key: "Enter", label: "download & start", emphasized: true },
          { key: "Esc", label: "cancel" }
        ]
      : ONBOARDING_WIZARD_HINTS
  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(footerHints),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true,
      marginTop: 1
    })
  )
}

/**
 * Launch the interactive OpenTUI arrow-key onboarding wizard in the active terminal,
 * repainting live as the user previews themes and resolving cleanly once a local pack
 * is chosen (or cancelled).
 */
export async function runOpenTuiOnboardingWizard(
  options: CreateOnboardingWizardOptions
): Promise<OnboardingWizardResult> {
  const env = options.env ?? process.env
  const controller = new OnboardingWizardController(options)
  const initialTheme = controller.getActiveTheme().tokens
  const keyboardProtocol = resolveKeyboardProtocolConfig(env, options.terminalReport.probe.rawXtVersion)

  const renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    consoleMode: "disabled",
    backgroundColor: initialTheme.surface.ground,
    exitOnCtrlC: false,
    useKittyKeyboard: keyboardProtocol.useKittyKeyboard
      ? { disambiguate: true, alternateKeys: true }
      : null,
    useMouse: shouldEnableMouseCapture(env)
  })

  const rootBox = new BoxRenderable(renderer, {
    width: "100%",
    height: "100%",
    flexDirection: "column"
  })
  renderer.root.add(rootBox)

  const repaint = (): void => {
    const state = controller.getState()
    renderer.setBackgroundColor(state.activeTheme.tokens.surface.ground)
    applyTerminalFullBleedBackground(state.activeTheme.tokens.surface.ground)
    renderOnboardingWizard(renderer, rootBox, state)
  }

  repaint()

  return await new Promise<OnboardingWizardResult>((resolve) => {
    let settled = false
    const finish = (result: OnboardingWizardResult): void => {
      if (settled) return
      settled = true
      renderer.keyInput.off("keypress", onKeypress)
      try {
        renderer.destroy()
      } catch {
        // Best-effort cleanup
      }
      restoreTerminalDefaultBackgroundSync()
      resolve(result)
    }

    const onKeypress = (key: KeyEvent): void => {
      const outcome = controller.handleKey({
        name: key.name,
        sequence: key.sequence,
        ctrl: key.ctrl,
        meta: key.meta,
        shift: key.shift,
        raw: key.raw
      })
      if (outcome.handled && outcome.close) {
        finish(outcome.result ?? { action: "cancelled" })
        return
      }
      if (outcome.handled && outcome.redraw) {
        repaint()
      }
    }

    renderer.keyInput.on("keypress", onKeypress)
  })
}
