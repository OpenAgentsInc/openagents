/**
 * Top-level `runFirstRunOnboarding` flow and `psionic-code models` standalone CLI handler.
 */
import os from "node:os"
import readline from "node:readline/promises"
import {
  ensurePsionicCudaKernel,
  ensurePsionicReleaseBinaries
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import type { PsionicHardwareSelectionReport } from "@openagentsinc/agent/sidecars/catalog.ts"
import { probeHardware } from "@openagentsinc/agent/sidecars/hardware.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  MUSE_GLIMMER_1_5_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  formatGiB,
  type FirstRunLocalRecommendation,
  type PlannedLocalModelPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { downloadLocalModelPack } from "../../chat/localPsionic.ts"
import {
  deleteManagedLocalModel,
  inspectLocalModelsCatalog,
  startBackgroundPq4aLoraUpgrade,
  unloadManagedLocalModel,
  type ManagedModelId
} from "../../chat/modelManager.ts"
import { readStoredPreferences, saveStoredPreferences } from "../../chat/preferences.ts"
import {
  PSIONIC_BLUE_SPECTRUM,
  renderPsionicPylonAnsi,
  supportsAnsiColor
} from "../../tui/psionicLoader.ts"
import {
  controlDaemonLocalJob,
  fetchDaemonLocalJobs,
  isTerminalLocalJobStage,
  postDaemonSetupSkip,
  resolveActiveDaemonEndpoint,
  startDaemonLocalQuickstart,
  streamDaemonLocalJobEvents
} from "../../tui/daemonSetupClient.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../../version.ts"
import {
  formatHardwareLine,
  installPlannedPack,
  isProviderlessLocalSlashPrompt,
  MUTED_HEX,
  planFirstRunPq4aPack,
  resolveTerminalColumns,
  runCloudSetupStep,
  styleText,
  type OnboardingOutcome,
  type OnboardingWizardResult,
  type RunFirstRunOnboardingOptions
} from "./typesAndProgress.ts"
import {
  collectTerminalCompatibilityReport,
  runOpenTuiOnboardingWizard
} from "./wizardAndRenderer.ts"

/**
 * Interactive local-PQ4A-first onboarding flow executed before chat starts on a fresh install
 * (or on demand via `psionic-code setup`).
 *
 * Uses the OpenTUI arrow-key wizard (Theme live preview -> Terminal compatibility check ->
 * Local model selection) on interactive TTYs, with a concise non-TTY / readline fallback path.
 */
export async function runFirstRunOnboarding(
  options: RunFirstRunOnboardingOptions = {}
): Promise<OnboardingOutcome> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  if (
    options.force !== true &&
    (options.bare === true ||
      env["PSIONIC_BARE"] === "1" ||
      isProviderlessLocalSlashPrompt(options.prompt))
  ) {
    return {
      action: cloudCapabilities.cloudEnabled ? "cloud-ready" : "local-ready",
      mode: cloudCapabilities.cloudEnabled ? "auto" : "local"
    }
  }
  const writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
  const writeErr = options.writeErr ?? ((chunk: string) => process.stderr.write(chunk))
  const runCloudLoginFn = options.runCloudLoginFn
  const downloadPackFn = options.downloadPackFn ?? downloadLocalModelPack
  const ensureBinariesFn = options.ensureBinariesFn ?? ensurePsionicReleaseBinaries
  const ensureCudaKernelFn = options.ensureCudaKernelFn ?? ensurePsionicCudaKernel
  const interactive = options.writeOut === undefined && Boolean(process.stdout.isTTY)

  let rl: readline.Interface | undefined
  const isReadlineCancelError = (err: unknown): boolean => {
    if (!(err instanceof Error)) return false
    const code = (err as NodeJS.ErrnoException).code
    return err.name === "AbortError" || code === "ABORT_ERR" || code === "ERR_USE_AFTER_CLOSE"
  }
  const ask =
    options.askFn ??
    (async (prompt: string): Promise<string> => {
      if (!rl) {
        rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      }
      return rl.question(prompt)
    })

  try {
    const useColor = supportsAnsiColor(env, interactive)
    const termCols = resolveTerminalColumns(env)

    const hw: PsionicHardwareSelectionReport = options.probeHardwareFn
      ? await options.probeHardwareFn()
      : await probeHardware({ homeDir, env })

    if (options.requestedMode === "cloud") {
      const banner = renderPsionicPylonAnsi(4, {
        color: useColor,
        maxColumns: Math.max(40, termCols - 1),
        statusLines: [
          "",
          styleText(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`, PSIONIC_BLUE_SPECTRUM.core, useColor, true),
          styleText(formatHardwareLine(hw), PSIONIC_BLUE_SPECTRUM.cyan, useColor),
          "",
          ""
        ]
      })
      writeOut(`\n${banner}\n\n`)
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }

    const rec: FirstRunLocalRecommendation = planFirstRunPq4aPack(hw)
    const shouldLaunchTuiWizard =
      options.useTuiWizard === true ||
      (options.useTuiWizard !== false &&
        interactive &&
        options.askFn === undefined &&
        env["PSIONIC_PLAIN_SETUP"] !== "1")

    if (shouldLaunchTuiWizard) {
      const savedPrefs = readStoredPreferences(homeDir)
      const terminalReport = await collectTerminalCompatibilityReport({
        env,
        columns: termCols,
        probeTerminalCapabilitiesFn: options.probeTerminalCapabilitiesFn
      })
      const wizardRunner = options.runTuiWizardFn ?? runOpenTuiOnboardingWizard
      let wizardResult: OnboardingWizardResult | undefined
      try {
        wizardResult = await wizardRunner({
          hardware: hw,
          recommendation: rec,
          terminalReport,
          env,
          initialTheme: savedPrefs?.theme ?? "dark",
          cloudEnabled: cloudCapabilities.cloudEnabled
        })
      } catch {
        // Fall through cleanly to the concise readline prompt path if OpenTUI init fails
        wizardResult = undefined
      }

      if (wizardResult) {
        if (wizardResult.action === "cancelled") {
          return { action: "cancelled" }
        }
        saveStoredPreferences({ theme: wizardResult.theme }, homeDir)

        if (wizardResult.action === "cloud") {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }

        writeOut("\n")
        const packsToInstall =
          wizardResult.plannedPacks && wizardResult.plannedPacks.length > 0
            ? wizardResult.plannedPacks
            : [wizardResult.planned]
        for (const pack of packsToInstall) {
          const ok = await installPlannedPack(pack, {
            homeDir,
            env,
            writeOut,
            writeErr,
            interactive,
            downloadPackFn,
            ensureBinariesFn,
            ensureCudaKernelFn
          })
          if (!ok) return { action: "cancelled" }
        }
        const chosenModelId =
          wizardResult.primaryModelId ??
          (wizardResult.planned.pack.id === "mistral-5-nano"
            ? "local/mistral-5-nano"
            : wizardResult.planned.pack.id === "muse-glimmer-1.5"
              ? "local/muse-glimmer-1.5"
              : "psionic/zeratul")
        saveStoredPreferences(
          {
            mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
            model: chosenModelId,
            onboardingCompleted: true,
            swarmSeeding: true
          },
          homeDir
        )
        writeOut("\n")

        return {
          action: "local-ready",
          mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
          model: chosenModelId,
          theme: wizardResult.theme
        }
      }
    }

    const banner = renderPsionicPylonAnsi(4, {
      color: useColor,
      maxColumns: Math.max(40, termCols - 1),
      statusLines: [
        "",
        styleText(`${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`, PSIONIC_BLUE_SPECTRUM.core, useColor, true),
        styleText(formatHardwareLine(hw), PSIONIC_BLUE_SPECTRUM.cyan, useColor),
        "",
        ""
      ]
    })
    writeOut(`\n${banner}\n\n`)

    if (rec.tier === "pq4a-ready") {
      const altNano = rec.alternatives.find((a) => a.pack.id === MISTRAL_5_NANO_MODEL_PACK.id)
      writeOut(
        `  [1] PQ4A + DFlash2  ${styleText(`(${formatGiB(rec.primary.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
      )
      if (altNano && !cloudCapabilities.cloudEnabled) {
        writeOut(
          `  [2] Mistral 5 Nano  ${styleText(`(${formatGiB(altNano.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
        )
        writeOut(
          `  [3] Both models  ${styleText(`(${formatGiB(rec.primary.totalBytes + altNano.totalBytes)} · $0)`, MUTED_HEX, useColor)}\n`
        )
      }
      let raw: string
      if (cloudCapabilities.cloudEnabled) {
        writeOut("  [2] OpenAgents Cloud  ($5.00 credit)\n")
        writeOut("  [3] Choose later\n\n")
        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
        if (raw === "3" || raw === "later") {
          saveStoredPreferences({ firstRunSkipped: true }, homeDir)
          const daemonEp = await resolveActiveDaemonEndpoint({
            homeDir,
            daemonDir: options.daemonDir,
            env,
            noDaemon: options.noDaemon
          })
          if (daemonEp) await postDaemonSetupSkip(daemonEp, true)
          return { action: "cloud-ready", mode: "auto" }
        }
        if (raw === "cloud" || raw === "2" || raw === "s" || raw === "skip") {
          return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
        }
      } else {
        writeOut("\n")
        raw = (await ask("  Choice [1]: ")).trim().toLowerCase()
        if (raw === "q" || raw === "quit") return { action: "cancelled" }
      }

      const packs: Array<PlannedLocalModelPack> =
        altNano && !cloudCapabilities.cloudEnabled && raw === "2"
          ? [altNano]
          : altNano && !cloudCapabilities.cloudEnabled && (raw === "3" || raw === "both" || raw === "all")
            ? [rec.primary, altNano]
            : [rec.primary]
      const chosenModel =
        altNano && !cloudCapabilities.cloudEnabled && raw === "2"
          ? "local/mistral-5-nano"
          : "psionic/zeratul"

      writeOut("\n")
      for (const pack of packs) {
        const ok = await installPlannedPack(pack, {
          homeDir,
          env,
          writeOut,
          writeErr,
          interactive,
          downloadPackFn,
          ensureBinariesFn,
          ensureCudaKernelFn
        })
        if (!ok) return { action: "cancelled" }
      }
      saveStoredPreferences(
        {
          mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
          model: chosenModel,
          onboardingCompleted: true,
          swarmSeeding: true
        },
        homeDir
      )
      writeOut("\n")

      return {
        action: "local-ready",
        mode: cloudCapabilities.cloudEnabled ? "auto" : "local",
        model: chosenModel
      }
    }

    // Hardware/disk insufficient for PQ4A (PQ4A is required in v0.2)
    writeOut(`  ${rec.tier === "cloud-only" ? rec.reason : rec.summary}\n`)
    if (cloudCapabilities.cloudEnabled) {
      return await runCloudSetupStep({ ask, writeOut, homeDir, env, runCloudLoginFn })
    }
    writeOut(
      "  PQ4A is required in Psionic Code v0.2. Free disk space or connect psionic-qwen4-serve on http://127.0.0.1:8093/v1, then re-run `psionic-code setup`.\n"
    )
    return { action: "cancelled" }
  } catch (err) {
    if (isReadlineCancelError(err)) {
      rl?.close()
      rl = undefined
      writeOut("\n")
      return { action: "cancelled" }
    }
    throw err
  } finally {
    rl?.close()
  }
}

/**
 * `psionic-code models [list|install pq4a]` standalone CLI handler.
 */
export async function runModelsCli(options: {
  readonly subcommand?: string | undefined
  readonly packId?: string | undefined
  readonly homeDir?: string | undefined
  readonly daemonDir?: string | undefined
  readonly noDaemon?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly writeOut?: ((chunk: string) => void) | undefined
  readonly writeErr?: ((chunk: string) => void) | undefined
} = {}): Promise<number> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const writeOut = options.writeOut ?? ((chunk: string) => process.stdout.write(chunk))
  const writeErr = options.writeErr ?? ((chunk: string) => process.stderr.write(chunk))
  const rawSub = (options.subcommand ?? "list").trim().toLowerCase()
  const action =
    rawSub === "install" && options.packId?.trim().toLowerCase() === "quickstart"
      ? "quickstart"
      : rawSub

  if (action === "quickstart") {
    const daemonEp = await resolveActiveDaemonEndpoint({
      homeDir,
      daemonDir: options.daemonDir,
      env,
      noDaemon: options.noDaemon
    })
    if (daemonEp) {
      const existingJobs = await fetchDaemonLocalJobs(daemonEp)
      let job = existingJobs?.activeJob ?? undefined
      if (!job || isTerminalLocalJobStage(job.stage)) {
        const started = await startDaemonLocalQuickstart(daemonEp)
        if (!started.ok || !started.job) {
          writeErr(`Quickstart failed: ${started.error ?? "unknown error"}\n`)
          return 1
        }
        job = started.job
      } else {
        writeOut(`Attaching to active local-models job ${job.jobId} (${job.stage} · ${job.percent.toFixed(0)}%)…\n`)
      }
      const jobId = job.jobId
      const abortCtrl = new AbortController()
      let onKey: ((chunk: Buffer) => void) | undefined
      if (process.stdin.isTTY && options.writeOut === undefined) {
        writeOut("Controls: [p] Pause · [r] Resume · [Ctrl+C] Detach (transfer continues in daemon)\n")
        process.stdin.setRawMode?.(true)
        process.stdin.resume()
        onKey = (chunk: Buffer) => {
          const k = chunk.toString("utf8")
          if (k === "\u0003") {
            abortCtrl.abort()
            return
          }
          if (k.toLowerCase() === "p") {
            void controlDaemonLocalJob(daemonEp, jobId, "pause")
          } else if (k.toLowerCase() === "r") {
            void controlDaemonLocalJob(daemonEp, jobId, "resume")
          }
        }
        process.stdin.on("data", onKey)
      }
      try {
        const finalJob = await streamDaemonLocalJobEvents(
          daemonEp,
          jobId,
          (next) => {
            const mbps =
              typeof next.bytesPerSec === "number" && next.bytesPerSec > 0
                ? `${(next.bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
                : "preparing"
            const eta =
              typeof next.etaSec === "number" && next.etaSec > 0
                ? ` (${Math.ceil(next.etaSec)}s left)`
                : ""
            writeOut(
              `\r  [${next.stage.toUpperCase()}] ${next.percent.toFixed(0)}% · ${mbps}${eta}    `
            )
          },
          abortCtrl.signal
        )
        writeOut("\n")
        if (finalJob?.stage === "failed" || finalJob?.stage === "cancelled") {
          writeErr(`Local quickstart ${finalJob.stage}: ${finalJob.error ?? "unknown"}\n`)
          return 1
        }
        writeOut("✓ Local runtime & weights ready.\n")
        return 0
      } finally {
        if (onKey) {
          process.stdin.off("data", onKey)
          process.stdin.setRawMode?.(false)
          process.stdin.pause()
        }
      }
    }
    // Standalone (`--standalone` / `--no-daemon`) fallback: run local pack install in-process
    return runModelsCli({ ...options, subcommand: "install", packId: "pq4a" })
  }

  if (action === "list" || action === "status" || action === "check") {
    const snap = await inspectLocalModelsCatalog({ homeDir, env })
    writeOut(`${PSIONIC_CODE_NAME} Local Models (${snap.hardwareSummary})\n\n`)
    for (const m of snap.models) {
      const ckptNote = m.checkpoint
        ? m.checkpoint.upgradeAvailable
          ? ` [Checkpoint: ${m.checkpoint.installedLabel} → ${m.checkpoint.latestLabel} (${m.checkpoint.latestTag}) upgrade available]`
          : ` [Checkpoint: ${m.checkpoint.installedLabel} (${m.checkpoint.installedTag})]`
        : ""
      writeOut(
        `  • ${m.id} — ${m.displayName} [${m.state}${m.state === "loaded" ? ` :${m.port}` : ""}] · ${m.disk.shardSummary}${ckptNote}\n`
      )
    }
    writeOut(
      "\nManage interactively inside Psionic Code with `/models`, or via CLI:\n" +
        "  psionic-code models [list|check|upgrade|install <pq4a|mistral-5-nano|muse-glimmer-1.5|all>|unload [id]|delete <id>]\n"
    )
    return 0
  }

  if (action === "upgrade") {
    const snap = await inspectLocalModelsCatalog({ homeDir, env })
    const pq4a = snap.models.find((m) => m.id === "local/pq4a")
    if (pq4a?.checkpoint && !pq4a.checkpoint.upgradeAvailable) {
      writeOut(
        `PQ4A is already on the latest checkpoint: ${pq4a.checkpoint.installedLabel} (${pq4a.checkpoint.installedTag}).\n`
      )
      return 0
    }
    writeOut("Downloading & SHA-256 verifying PQ4A 1217 (v35_L11_24 · 86.3 MB)…\n")
    const { promise } = startBackgroundPq4aLoraUpgrade({ homeDir })
    await promise
    const after = await inspectLocalModelsCatalog({ homeDir, env })
    const updated = after.models.find((m) => m.id === "local/pq4a")
    if (updated?.checkpoint && !updated.checkpoint.upgradeAvailable) {
      writeOut(`✓ Upgraded to ${updated.checkpoint.installedLabel} (${updated.checkpoint.installedTag}).\n`)
      return 0
    }
    writeErr("Failed to verify PQ4A 1217 upgrade.\n")
    return 1
  }

  if (action === "unload") {
    const target = (options.packId ?? "all").trim().toLowerCase()
    if (target === "all" || target === "pq4a" || target === "local/pq4a") {
      await unloadManagedLocalModel("local/pq4a", { homeDir })
      writeOut("Unloaded local/pq4a (:8093).\n")
    }
    if (
      target === "all" ||
      target === "mistral-5-nano" ||
      target === "local/mistral-5-nano" ||
      target === "nemochonk"
    ) {
      await unloadManagedLocalModel("local/mistral-5-nano", { homeDir })
      writeOut("Unloaded local/mistral-5-nano (:8095).\n")
    }
    if (
      target === "all" ||
      target === "muse-glimmer-1.5" ||
      target === "local/muse-glimmer-1.5" ||
      target === "muse-glimmer" ||
      target === "glimmer-1.5" ||
      target === "glimmer"
    ) {
      await unloadManagedLocalModel("local/muse-glimmer-1.5", { homeDir })
      writeOut("Unloaded local/muse-glimmer-1.5 (:8096).\n")
    }
    return 0
  }

  if (action === "delete" || action === "rm" || action === "remove") {
    const target = (options.packId ?? "").trim().toLowerCase()
    const modelId: ManagedModelId | undefined =
      target === "pq4a" || target === "local/pq4a"
        ? "local/pq4a"
        : target === "mistral-5-nano" || target === "local/mistral-5-nano" || target === "nemochonk"
          ? "local/mistral-5-nano"
          : target === "muse-glimmer-1.5" ||
              target === "local/muse-glimmer-1.5" ||
              target === "muse-glimmer" ||
              target === "glimmer-1.5" ||
              target === "glimmer"
            ? "local/muse-glimmer-1.5"
            : undefined
    if (!modelId) {
      writeErr(
        "Specify model to delete: `psionic-code models delete <pq4a|mistral-5-nano|muse-glimmer-1.5>`.\n"
      )
      return 2
    }
    const res = await deleteManagedLocalModel(modelId, { homeDir })
    writeOut(`Deleted ${modelId} (${res.deletedDir}).\n`)
    return 0
  }

  if (action === "install" || action === "download") {
    const targetId = (options.packId ?? PQ4A_MODEL_PACK.id).trim().toLowerCase()
    const wantsPq4a =
      targetId === "pq4a" || targetId === "local/pq4a" || targetId === "pq4a-dflash" || targetId === "all"
    const wantsNano =
      targetId === "mistral-5-nano" ||
      targetId === "local/mistral-5-nano" ||
      targetId === "nemochonk" ||
      targetId === "all"
    const wantsGlimmer =
      targetId === "muse-glimmer-1.5" ||
      targetId === "local/muse-glimmer-1.5" ||
      targetId === "muse-glimmer" ||
      targetId === "glimmer-1.5" ||
      targetId === "glimmer" ||
      targetId === "all"
    if (!wantsPq4a && !wantsNano && !wantsGlimmer) {
      writeErr(
        `Model pack '${options.packId}' is not supported in Psionic Code v0.2. Supported packs: 'pq4a', 'mistral-5-nano', 'muse-glimmer-1.5', 'all'.\n`
      )
      return 2
    }
    const hw = await probeHardware({ homeDir, env })
    const plannedList: Array<PlannedLocalModelPack> = []
    if (wantsPq4a) {
      const base = PQ4A_MODEL_PACK.selectBaseVariant(hw)
      if (!base) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${PQ4A_MODEL_PACK.id}'.\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(PQ4A_MODEL_PACK, base))
    }
    if (wantsNano) {
      const nanoBase = MISTRAL_5_NANO_MODEL_PACK.selectBaseVariant(hw)
      if (!nanoBase) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${MISTRAL_5_NANO_MODEL_PACK.id}' (requires >= 64 GB Apple Silicon Mac or >= 16 GB NVIDIA CUDA + >= 64 GB RAM, plus sufficient free disk).\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, nanoBase))
    }
    if (wantsGlimmer) {
      const glimmerBase = MUSE_GLIMMER_1_5_MODEL_PACK.selectBaseVariant(hw)
      if (!glimmerBase) {
        writeErr(
          `Host hardware (${formatHardwareLine(hw)}) does not meet minimum memory/disk requirements for '${MUSE_GLIMMER_1_5_MODEL_PACK.id}' (requires >= 24 GB Apple Silicon Mac or >= 20 GB NVIDIA CUDA + >= 24 GB RAM, plus sufficient free disk).\n`
        )
        return 1
      }
      plannedList.push(buildPlannedPack(MUSE_GLIMMER_1_5_MODEL_PACK, glimmerBase))
    }
    for (const planned of plannedList) {
      const ok = await installPlannedPack(planned, {
        homeDir,
        env,
        writeOut,
        writeErr,
        interactive: options.writeOut === undefined && Boolean(process.stdout.isTTY),
        downloadPackFn: downloadLocalModelPack,
        ensureBinariesFn: ensurePsionicReleaseBinaries,
        ensureCudaKernelFn: ensurePsionicCudaKernel
      })
      if (!ok) return 1
    }
    return 0
  }

  writeErr(
    `Unknown models subcommand '${action}'. Usage: psionic-code models [list|check|upgrade|install <pq4a|mistral-5-nano|muse-glimmer-1.5|all>|unload|delete]\n`
  )
  return 2
}
