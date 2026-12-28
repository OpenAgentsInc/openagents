/**
 * Slash command, cloud auth (`/login`, `/logout`, `/whoami`, `/credits`, `/claim`),
 * `/tui`, `/export`, `/diff`, `/checkpoint`, `/theme`, `/config`, `!bash` escape,
 * `/todos`, and `/plugin-studio` (`PluginTuiSlotRegistry`) action handlers for `chatApp`.
 */
import * as path from "node:path"
import { BoxRenderable } from "@opentui/core"
import type { SlashActionResult } from "../../chat/commandRegistry.ts"
import {
  legacyScreenModeToTuiScreenMode,
  saveStoredPreferences,
  tuiScreenModeToLegacyScreenMode
} from "../../chat/preferences.ts"
import type { ExecutionMode } from "../../chat/provider.ts"
import type { SubagentRecordView } from "../../contracts/sessionView.ts"
import { isThemePreferenceName } from "../chromeHelpers.ts"
import { isHostSlashCommandEnabled } from "../../plugins/coreCommandContributors.ts"
import { createUnconnectedSlashController } from "../clientSession.ts"
import { executeBashEscapeCommand } from "../composerController.ts"
import { formatDurationHuman, stripBashEscapePrefix } from "../layout.ts"
import { preferenceToOpenTuiScreenMode, writeOsc52Clipboard } from "../terminalProtocol.ts"
import { createTodosModalDescriptor, renderTodosModal } from "../todoOverlay.ts"
import { createToolCallRenderable, renderToolCall, type ToolRenderInput } from "../toolRenderers.ts"
import { ChatAppToolStreamManager } from "../transcriptController.ts"
import {
  errorToString,
  type ChatAppContext,
  type ChatSessionWave2BSeam,
  type RunPromptOptions
} from "./typesAndEnvSetup.ts"

export interface ChatAppActionHandlers {
  readonly getActiveBusyTaskLabel: () => string | undefined
  readonly runBusyTask: (
    spinnerLabel: string,
    work: () => Promise<void>,
    opts?: { readonly errorPrefix?: string; readonly stopOnFinish?: boolean }
  ) => Promise<void>
  readonly handleAuthAndModeAction: (action: SlashActionResult) => Promise<boolean>
  readonly executeTuiModeAction: (
    action: Extract<SlashActionResult, { readonly kind: "tui-mode" }>
  ) => void
  readonly executeBashEscapePrompt: (rawCommand: string) => Promise<void>
  readonly createUnconnectedFallbackSession: () => Promise<
    ReturnType<typeof createUnconnectedSlashController>
  >
  readonly handleOutputActionOverlays: (
    action: Extract<SlashActionResult, { readonly kind: "output" }>
  ) => Promise<boolean>
  readonly handleSharedSlashAction: (
    action: SlashActionResult,
    isMidTurn: boolean
  ) => Promise<boolean>
  readonly executeSafeImmediateSlashCommand: (trimmed: string) => Promise<void>
}

export function createChatAppActionHandlers(
  ctx: ChatAppContext,
  hooks: {
    readonly refreshSelection: (nextMode: ExecutionMode) => Promise<void>
    readonly runPrompt: (raw: string, opts?: RunPromptOptions) => Promise<void>
    readonly releaseTurnGeneration: (
      gen: number,
      opts?: { readonly skipDrain?: boolean | undefined }
    ) => void
    readonly executeExportOverride?:
      | ((
          ctx: ChatAppContext,
          action: Extract<SlashActionResult, { readonly kind: "export" }>,
          opts?: { readonly isMidTurn?: boolean }
        ) => Promise<void>)
      | undefined
  }
): ChatAppActionHandlers {
  const {
    renderer,
    input,
    uiEffectRunner,
    modalCoordinator,
    chrome,
    splitFooter,
    transcript,
    todoOverlay,
    overlayPickers,
    composer,
    wave3Modals,
    pluginSlots,
    mcpManager,
    ensureMcpManager,
    terminalTitle,
    tabProgress,
    turnGuard
  } = ctx

  let activeBusyTaskLabel: string | undefined

  const runBusyTask = async (
    spinnerLabel: string,
    work: () => Promise<void>,
    opts?: { readonly errorPrefix?: string; readonly stopOnFinish?: boolean }
  ): Promise<void> => {
    activeBusyTaskLabel = spinnerLabel
    ctx.setComposerBusy(true)
    chrome.startSpinner(spinnerLabel, false)
    try {
      await work()
      if (opts?.stopOnFinish) chrome.stopSpinner()
    } catch (error) {
      const theme = ctx.getTheme()
      if (opts?.errorPrefix) {
        transcript.appendNotice(
          `${opts.errorPrefix}: ${errorToString(error)}`,
          theme.feedback.error
        )
        chrome.stopSpinner(`${opts.errorPrefix}.`, theme.feedback.error)
      } else {
        throw error
      }
    } finally {
      activeBusyTaskLabel = undefined
      ctx.setComposerBusy(false)
      input.focus()
      renderer.requestRender()
    }
  }

  const executeWhoamiAction = async (): Promise<void> => {
    const theme = ctx.getTheme()
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const {
        fetchOpenAgentsWhoami,
        formatOpenAgentsOriginForDisplay,
        formatOpenAgentsWhoamiLines
      } = await import("../../auth/openagentsAuth.ts")
      const whoami = await fetchOpenAgentsWhoami()
      const displayOrigin = formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)
      if (!whoami.loggedIn) {
        transcript.appendNotice(
          `Not logged in to ${displayOrigin}. Run /login (or /login email <you@domain.com>).`,
          theme.text.secondary
        )
      } else {
        const lines = [...formatOpenAgentsWhoamiLines(whoami), `Mode:    ${ctx.getActiveMode()}`]
        transcript.appendNotice(lines.join("\n"), theme.feedback.success)
      }
      return
    }
    transcript.appendNotice(
      "Account status (/whoami) is not included in Psionic Code v0.2 (local Psionic build).",
      theme.text.secondary
    )
  }

  const executeCreditsAction = async (): Promise<void> => {
    const theme = ctx.getTheme()
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { fetchOpenAgentsCreditStatus } = await import("../../auth/openagentsAuth.ts")
      const st = await fetchOpenAgentsCreditStatus()
      if (!st.loggedIn) {
        transcript.appendNotice(
          `Not logged in to ${st.origin}. Run /login, then /claim to get $10 in free credits (requires GitHub).`,
          theme.text.secondary
        )
        return
      }
      if (st.error) {
        transcript.appendNotice(`Could not load credits: ${st.error}`, theme.feedback.error)
        return
      }
      const ghLine = st.githubConnected
        ? `GitHub:  @${st.githubLogin ?? "connected"}`
        : `GitHub:  not connected`
      const grantLine = st.starterClaimed
        ? `Grant:   $10 starter credits claimed`
        : st.starterCapReached
          ? `Grant:   all ${st.starterClaimsCap} starter spots claimed`
          : !st.githubConnected
            ? `Grant:   $10 available (${st.starterClaimsRemaining}/${st.starterClaimsCap} left) — run /claim to connect GitHub`
            : st.githubAccountTooNew
              ? `Grant:   GitHub account must be at least 30 days old`
              : st.githubAlreadyClaimedByOther
                ? `Grant:   @${st.githubLogin ?? "this GitHub account"} already claimed its $10 credits`
                : `Grant:   $10 ready to claim (${st.starterClaimsRemaining}/${st.starterClaimsCap} left) — run /claim`
      transcript.appendNotice(
        `Credits: ${st.balanceFormatted}\nHelium:  Free while logged in (network-wide $1,000/day cap)\n${ghLine}\n${grantLine}`,
        theme.feedback.success
      )
      return
    }
    transcript.appendNotice(
      "OpenAgents Cloud credits (/credits) are not included in the local-only build.",
      theme.text.secondary
    )
  }

  const executeClaimAction = async (): Promise<void> => {
    const theme = ctx.getTheme()
    if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
      const { claimOpenAgentsCredits, openUrlInBrowser } =
        await import("../../auth/openagentsAuth.ts")
      const res = await claimOpenAgentsCredits()
      if (!res.loggedIn) {
        transcript.appendNotice(
          `Not logged in to ${res.origin}. Run /login first, then /claim to get $10 credits.`,
          theme.text.secondary
        )
        return
      }
      if (res.ok) {
        const bal = res.balanceFormatted ? ` Balance: ${res.balanceFormatted}.` : ""
        transcript.appendNotice(
          res.claimed
            ? `Claimed $10.00 in OpenAgents Cloud credits!${bal}`
            : `Your $10.00 starter credits were already claimed.${bal}`,
          theme.feedback.success
        )
        return
      }
      if (res.code === "github_not_connected") {
        const claimUrl = `${res.origin}/claim`
        const opened = openUrlInBrowser(claimUrl)
        transcript.appendNotice(
          opened
            ? `Opened ${claimUrl} in your browser to connect GitHub and claim $10 credits.\nAfter connecting, run /credits to verify your balance.`
            : `Connect GitHub to claim $10 credits:\n  ${claimUrl}\nAfter connecting, run /credits to verify your balance.`,
          theme.feedback.info
        )
        return
      }
      transcript.appendNotice(res.error ?? "Could not claim credits.", theme.feedback.warning)
      return
    }
    transcript.appendNotice(
      "OpenAgents Cloud credit claiming (/claim) is not included in the local-only build.",
      theme.text.secondary
    )
  }

  const handleAuthAndModeAction = async (action: SlashActionResult): Promise<boolean> => {
    const theme = ctx.getTheme()
    const localBuildMsg = (subject: string) =>
      `${subject} is not included in Psionic Code v0.2 (local Psionic build).`

    if (
      ctx.isViewingEarnMode() &&
      (action.kind === "login-browser" ||
        action.kind === "login-email-start" ||
        action.kind === "login-email-verify" ||
        action.kind === "login-api-key" ||
        action.kind === "logout")
    ) {
      ctx.exitEarnMode()
    }

    if (action.kind === "login-browser") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        if (action.notice) {
          transcript.appendNotice(action.notice, theme.feedback.info)
        }
        let loggedIn = false
        await runBusyTask(
          "Starting OpenAgents login…",
          async () => {
            const {
              isHeadlessOrSshEnv,
              pollDaemonCloudAuthAttempt,
              resolveActiveDaemonEndpoint,
              startDaemonCloudAuth
            } = await import("../daemonSetupClient.ts")
            const sshOrHeadless = isHeadlessOrSshEnv(process.env)
            const bridge = ctx.getActiveServerBridge()
            const daemonEp = await resolveActiveDaemonEndpoint({
              noDaemon: Boolean(bridge?.inProcess)
            })
            if (sshOrHeadless) {
              if (daemonEp) {
                const attempt = await startDaemonCloudAuth(daemonEp, {
                  method: "device_code"
                })
                if (attempt && (attempt.status === "polling_device" || attempt.status === "starting")) {
                  const verifyUrl = attempt.verificationUri ?? attempt.authUrl ?? ""
                  const codeNote = attempt.userCode ? `\nCode: ${attempt.userCode}` : ""
                  transcript.appendNotice(
                    `SSH / headless session detected — RFC 8628 Device Flow:\nURL:  ${verifyUrl}${codeNote}\nWaiting for approval (or use /login email <you@domain.com>)…`,
                    ctx.getTheme().feedback.info
                  )
                  chrome.updateSpinnerVerb("Waiting for device approval…")
                  const deadline =
                    attempt.expiresAtMs > Date.now() ? attempt.expiresAtMs : Date.now() + 300_000
                  while (Date.now() < deadline && !ctx.isClosing()) {
                    await new Promise((r) => setTimeout(r, 2_000))
                    const next = await pollDaemonCloudAuthAttempt(daemonEp, attempt.attemptId)
                    if (!next) break
                    if (next.status === "success") {
                      loggedIn = true
                      transcript.appendNotice(
                        `Logged in as ${next.email || "OpenAgents user"}. Refreshing cloud models…`,
                        ctx.getTheme().feedback.success
                      )
                      const curMode = ctx.getActiveMode()
                      await hooks.refreshSelection(curMode === "local" ? "auto" : curMode)
                      return
                    }
                    if (next.status === "error" || next.status === "cancelled") {
                      throw new Error(next.error ?? `Device login ${next.status}`)
                    }
                  }
                }
              } else {
                const { createLiveSetupAuthControlAdapter } = await import("../../auth/openagentsAuth.ts")
                const adapter = createLiveSetupAuthControlAdapter({ openBrowser: false })
                try {
                  const attempt = await uiEffectRunner.run(
                    "auth.deviceStart",
                    adapter.startCloudAuth({ method: "device_code" })
                  )
                  const verifyUrl = attempt.verificationUri ?? attempt.authUrl ?? ""
                  const codeNote = attempt.userCode ? `\nCode: ${attempt.userCode}` : ""
                  transcript.appendNotice(
                    `SSH / headless session detected — RFC 8628 Device Flow:\nURL:  ${verifyUrl}${codeNote}\nWaiting for approval (or use /login email <you@domain.com>)…`,
                    ctx.getTheme().feedback.info
                  )
                  chrome.updateSpinnerVerb("Waiting for device approval…")
                  const deadline =
                    attempt.expiresAtMs > Date.now() ? attempt.expiresAtMs : Date.now() + 300_000
                  while (Date.now() < deadline && !ctx.isClosing()) {
                    await new Promise((r) => setTimeout(r, 2_000))
                    const next = await uiEffectRunner.run(
                      "auth.devicePoll",
                      adapter.getCloudAuthAttempt(attempt.attemptId)
                    )
                    if (!next) break
                    if (next.status === "success") {
                      loggedIn = true
                      transcript.appendNotice(
                        `Logged in as ${next.email || "OpenAgents user"}. Refreshing cloud models…`,
                        ctx.getTheme().feedback.success
                      )
                      const curMode = ctx.getActiveMode()
                      await hooks.refreshSelection(curMode === "local" ? "auto" : curMode)
                      return
                    }
                    if (next.status === "error" || next.status === "cancelled") {
                      throw new Error(next.errorMessage ?? `Device login ${next.status}`)
                    }
                  }
                } finally {
                  await uiEffectRunner.run("auth.deviceDispose", adapter.disposeAttemptsEffect())
                }
              }
            }
            const { loginWithBrowserOAuth } = await import("../../auth/openagentsAuth.ts")
            const auth = await uiEffectRunner.run(
              "auth.browserOAuth",
              loginWithBrowserOAuth({
                provider: action.provider,
                openBrowser: !sshOrHeadless,
                onUrlReady: (url, opened) => {
                  transcript.appendNotice(
                    `${opened ? "Opened OpenAgents login in your browser.\nURL: " : `${sshOrHeadless ? "SSH / headless session — open" : "Open"} this URL in your browser to log in:\n`}${url}\nWaiting for browser approval…`,
                    ctx.getTheme().feedback.info
                  )
                  chrome.updateSpinnerVerb("Waiting for browser approval…")
                }
              })
            )
            const { formatOpenAgentsOriginForDisplay } = await import("../../auth/openagentsAuth.ts")
            loggedIn = true
            transcript.appendNotice(
              `Logged in to ${formatOpenAgentsOriginForDisplay(auth.origin)} as ${auth.email || auth.label}. Refreshing cloud models…`,
              ctx.getTheme().feedback.success
            )
            const curMode = ctx.getActiveMode()
            await hooks.refreshSelection(curMode === "local" ? "auto" : curMode)
          },
          { errorPrefix: "Login failed" }
        )
        if (loggedIn && action.postLoginModel && ctx.getSession()) {
          await hooks.runPrompt(`/model ${action.postLoginModel}`)
        }
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-email-start") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask(
          `Sending 6-digit login code to ${action.email}…`,
          async () => {
            const { startMagicEmailLogin } = await import("../../auth/openagentsAuth.ts")
            await uiEffectRunner.run("auth.emailStart", startMagicEmailLogin(action.email))
            transcript.appendNotice(
              `Sent 6-digit login code to ${action.email}.\nFinish with: /login code ${action.email} <6-digits>`,
              ctx.getTheme().feedback.success
            )
            chrome.stopSpinner(
              `Check ${action.email}, then run /login code ${action.email} <6-digits>`,
              ctx.getTheme().feedback.success
            )
          },
          { errorPrefix: "Email login failed" }
        )
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-email-verify") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask(
          "Verifying 6-digit login code…",
          async () => {
            const { formatOpenAgentsOriginForDisplay, verifyMagicEmailLogin } =
              await import("../../auth/openagentsAuth.ts")
            const auth = await uiEffectRunner.run(
              "auth.emailVerify",
              verifyMagicEmailLogin(action.email, action.code)
            )
            transcript.appendNotice(
              `Logged in to ${formatOpenAgentsOriginForDisplay(auth.origin)} as ${auth.email || auth.label}. Refreshing cloud models…`,
              ctx.getTheme().feedback.success
            )
            const curMode = ctx.getActiveMode()
            await hooks.refreshSelection(curMode === "local" ? "auto" : curMode)
          },
          { errorPrefix: "Code verification failed" }
        )
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "login-api-key") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask(
          "Validating OpenAgents API key…",
          async () => {
            const { loginWithApiKey } = await import("../../auth/openagentsAuth.ts")
            const auth = await uiEffectRunner.run("auth.apiKey", loginWithApiKey(action.apiKey))
            transcript.appendNotice(
              `Saved API key for ${auth.origin} (${auth.email || auth.label}). Refreshing cloud models…`,
              ctx.getTheme().feedback.success
            )
            const curMode = ctx.getActiveMode()
            await hooks.refreshSelection(curMode === "local" ? "auto" : curMode)
          },
          { errorPrefix: "API key login failed" }
        )
      } else {
        transcript.appendNotice(localBuildMsg("Cloud login"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "logout") {
      if (typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__) {
        await runBusyTask("Logging out…", async () => {
          const { logoutOpenAgents } = await import("../../auth/openagentsAuth.ts")
          const removed = await logoutOpenAgents()
          transcript.appendNotice(
            removed ? "Logged out of OpenAgents Cloud." : "Not currently logged in.",
            ctx.getTheme().feedback.info
          )
          const curMode = ctx.getActiveMode()
          await hooks.refreshSelection(curMode === "cloud" ? "auto" : curMode)
        })
      } else {
        transcript.appendNotice(localBuildMsg("Cloud logout"), theme.text.secondary)
      }
      return true
    }
    if (action.kind === "whoami") {
      await executeWhoamiAction()
      return true
    }
    if (action.kind === "credits") {
      await executeCreditsAction()
      return true
    }
    if (action.kind === "claim") {
      await executeClaimAction()
      return true
    }
    if (action.kind === "provider-updated") {
      await runBusyTask("Refreshing model catalog…", async () => {
        const { discoverAvailableModelsDetailed } = await import("../../chat/provider.ts")
        const curMode = ctx.getActiveMode()
        const discovered = await discoverAvailableModelsDetailed({ mode: curMode })
        const session = ctx.getSession()
        if (session)
          session.updateSelection({
            endpoint: session.getEndpoint(),
            catalog: discovered.models,
            mode: curMode,
            cloudAuth: discovered.cloudAuth
          })
        chrome.stopSpinner()
        transcript.appendNotice(action.text, ctx.getTheme().feedback.success)
        chrome.updateChrome()
      })
      return true
    }
    if (action.kind === "switch-mode") {
      saveStoredPreferences({ mode: action.mode })
      await runBusyTask(`Switching to ${action.mode} mode…`, () =>
        hooks.refreshSelection(action.mode)
      )
      return true
    }
    return false
  }

  const executeTuiModeAction = (
    action: Extract<SlashActionResult, { readonly kind: "tui-mode" }>
  ): void => {
    const theme = ctx.getTheme()
    const resolvedScreenMode = ctx.getResolvedScreenMode()
    if (!action.mode) {
      const fallbackNote = resolvedScreenMode.fallbackReason
        ? ` (auto-fallback: ${resolvedScreenMode.fallbackReason})`
        : ""
      transcript.appendNotice(
        `TUI screen mode: ${resolvedScreenMode.preference} (${resolvedScreenMode.screenMode})${fallbackNote}\nUsage: /tui fullscreen | classic | split-footer`,
        theme.text.secondary
      )
      return
    }
    const nextScreenMode = preferenceToOpenTuiScreenMode(action.mode)
    const nextPref = tuiScreenModeToLegacyScreenMode(action.mode)
    ctx.setScreenModePref(nextPref)
    saveStoredPreferences({ tuiScreenMode: action.mode, screenMode: nextPref })
    ctx.setResolvedScreenMode({
      preference: action.mode,
      screenMode: nextScreenMode,
      source: "preference"
    })
    const switchedLive = splitFooter.switchScreenModeLive(nextScreenMode)
    if (switchedLive) todoOverlay.setScreenMode(nextScreenMode)
    ctx.syncActiveViewport()
    transcript.appendNotice(
      switchedLive
        ? `Switched TUI screen mode to ${action.mode} (${nextScreenMode}) and saved preference.`
        : `Saved TUI screen mode preference '${action.mode}' (${nextScreenMode}) for next launch.`,
      theme.feedback.success
    )
    renderer.requestRender()
  }

  const executeExportAction = async (
    action: Extract<SlashActionResult, { readonly kind: "export" }>,
    opts: { readonly isMidTurn?: boolean } = {}
  ): Promise<void> => {
    if (hooks.executeExportOverride) {
      await hooks.executeExportOverride(ctx, action, opts)
      return
    }
    const session = ctx.getSession()
    const theme = ctx.getTheme()
    const isMidTurn = opts.isMidTurn ?? session?.hasActiveTurn() ?? false
    if (!session) {
      transcript.appendNotice("No active session to export yet.", theme.feedback.warning)
      if (!isMidTurn) chrome.stopSpinner("No active session to export yet.", theme.feedback.warning)
      return
    }
    try {
      const { copyPathToClipboard, exportSession, exportSubagentAtif, formatExportNotice } =
        await import("../../chat/atif.ts")
      const viewingSubagentId = ctx.getViewingSubagentId()
      const viewedSubagent =
        viewingSubagentId !== undefined && !action.allSubagents && action.format !== "markdown"
          ? session.getSubagentRegistry().get(viewingSubagentId)
          : undefined
      const exported = viewedSubagent
        ? exportSubagentAtif({
            record: viewedSubagent as any,
            cwd: process.cwd(),
            provider: session.getEndpoint().provider,
            format: action.format && action.format !== "markdown" ? action.format : undefined,
            outputPath: action.outputPath,
            redact: action.redact,
            force: action.force
          })
        : (() => {
            const stats = session.getExportStats()
            return exportSession({
              sessionId: session.getSessionId(),
              cwd: process.cwd(),
              model: session.getEndpoint().model,
              provider: session.getEndpoint().provider,
              history: session.getExportHistory(),
              startedAt: session.getStartedAt(),
              executionMode: session.getMode(),
              reasoningEffort: session.getReasoningEffort(),
              totalInputTokens: stats.totalInputTokens,
              totalOutputTokens: stats.totalOutputTokens,
              state: isMidTurn ? "interrupted" : "ended",
              subagents: session
                .getSubagentRegistry()
                .listAll() as ReadonlyArray<SubagentRecordView> as any,
              goal: session.getGoalStore().getGoal(),
              persistentMode: session.isPersistentMode(),
              decisionReceipts: session.getDecisionReceipts(),
              policyManifest: session.getPolicyManifest(),
              componentSpans: session.getComponentSpans(),
              format: action.format,
              outputPath: action.outputPath,
              redact: action.redact,
              force: action.force
            })
          })()
      const copied =
        copyPathToClipboard(exported.filePath) || writeOsc52Clipboard(exported.filePath)
      transcript.appendNotice(
        formatExportNotice(
          exported,
          viewedSubagent
            ? { copied, subagentLabel: `${viewedSubagent.subagentType} (${viewedSubagent.id})` }
            : { copied }
        ),
        theme.feedback.success
      )
      if (!isMidTurn)
        chrome.stopSpinner(
          `Exported ${path.basename(exported.filePath)}${copied ? " (path copied)" : ""}`,
          theme.feedback.success
        )
    } catch (error) {
      const msg = errorToString(error)
      transcript.appendNotice(`Export failed: ${msg}`, theme.feedback.error)
      if (!isMidTurn) chrome.stopSpinner(`Export failed: ${msg}`, theme.feedback.error)
    }
  }

  const executeDiffAction = async (
    action: Extract<SlashActionResult, { readonly kind: "diff" }>
  ): Promise<void> => {
    const theme = ctx.getTheme()
    const { readWorkspaceGitDiff } = await import("../diff.ts")
    const diffResult = await readWorkspaceGitDiff(process.cwd(), { staged: action.staged })
    transcript.appendNotice(
      diffResult.summary,
      diffResult.ok ? theme.text.secondary : theme.feedback.error
    )
    transcript.appendDiffBlock(diffResult.lines)
  }

  const executeCheckpointListAction = async (): Promise<void> => {
    const theme = ctx.getTheme()
    const { listGitCheckpoints } =
      await import("@openagentsinc/agent/checkpoints/gitCheckpointer.ts")
    const list = await listGitCheckpoints(process.cwd())
    if (list.length === 0) {
      transcript.appendNotice(
        "No git checkpoints saved for this repository. Create one with `/checkpoint [label]`.",
        theme.text.secondary
      )
      return
    }
    transcript.appendNotice(
      [
        `Saved git checkpoints (${list.length}):`,
        ...list
          .slice(0, 15)
          .map(
            (c, idx) =>
              `  ${String(idx + 1).padStart(2, " ")}. ${c.checkpointId} (${c.commitSha.slice(0, 8)})`
          ),
        "",
        "Restore with: /undo [checkpoint-id]"
      ].join("\n"),
      theme.text.secondary
    )
  }

  const executeThemeAction = (
    action: Extract<SlashActionResult, { readonly kind: "theme" }>
  ): void => {
    saveStoredPreferences({ theme: action.name })
    chrome.applyThemeTokensLive(action.name)
    transcript.appendNotice(
      `Switched theme to '${action.name}' (${ctx.getActiveThemeName()}).`,
      ctx.getTheme().feedback.success
    )
  }

  const executeConfigAction = async (
    action: Extract<SlashActionResult, { readonly kind: "config" }>
  ): Promise<void> => {
    if (action.action === "open") {
      await wave3Modals.openModalAsync("config")
      return
    }
    const key = (action.key ?? "").trim().toLowerCase()
    const val = (action.value ?? "").trim().toLowerCase()
    if (key === "theme" && isThemePreferenceName(val)) {
      saveStoredPreferences({ theme: val })
      chrome.applyThemeTokensLive(val)
      transcript.appendNotice(
        `Switched theme to '${val}' (${ctx.getActiveThemeName()}).`,
        ctx.getTheme().feedback.success
      )
      return
    }
    if (
      (key === "screenmode" || key === "screen" || key === "tuiscreenmode") &&
      (val === "alternate-screen" || val === "inline" || val === "fullscreen" || val === "classic")
    ) {
      executeTuiModeAction({
        kind: "tui-mode",
        mode: val === "fullscreen" || val === "classic" ? val : legacyScreenModeToTuiScreenMode(val)
      })
      return
    }
    overlayPickers.openConfigPicker()
  }

  const executeBashEscapePrompt = async (rawCommand: string): Promise<void> => {
    const cmd = stripBashEscapePrefix(rawCommand).trim()
    if (cmd.length === 0) return
    transcript.appendUserMessage(`! ${cmd}`)
    const bashTurnGen = turnGuard.beginDispatch()
    if (bashTurnGen === undefined) {
      chrome.pushToast({
        key: "bash-busy",
        tier: "warning",
        message: "Wait for the current action before running !bash."
      })
      return
    }
    ctx.setActiveTurnGeneration(bashTurnGen)
    turnGuard.markRunning(bashTurnGen)
    composer.syncComposerVisualState()

    const bashAbort = new AbortController()
    ctx.setActiveAbort(bashAbort)
    const bashCallId = `bash-escape-${Date.now()}`
    const liveTools = new ChatAppToolStreamManager()
    transcript.setActiveTurnLiveTools(liveTools)
    const cardBox = new BoxRenderable(renderer, {
      id: `psionic-bash-escape-${bashCallId}`,
      width: "100%",
      marginTop: 1,
      flexDirection: "column"
    })
    const cardItemId = transcript.nextTranscriptItemId("bash-escape")
    let finalToolInput: ToolRenderInput | undefined
    const renderBashCard = (): BoxRenderable => {
      const th = ctx.getTheme()
      if (!finalToolInput) return transcript.createNoticeNode(`! ${cmd}`, th.text.secondary)
      return (
        createToolCallRenderable(
          renderer,
          renderToolCall(finalToolInput, transcript.buildToolRenderContext()),
          th
        ) ?? transcript.createNoticeNode(`! ${cmd}`, th.text.secondary)
      )
    }
    transcript.transcriptWindow.push({
      id: cardItemId,
      kind: "tool",
      estimatedLines: 4,
      initialNode: cardBox,
      pinned: true,
      createNode: renderBashCard
    })
    liveTools.startTool(
      { id: bashCallId, name: "bash", summary: cmd, rawArgs: JSON.stringify({ command: cmd }) },
      {
        renderer,
        turnContent: cardBox,
        getContext: transcript.buildToolRenderContext,
        onGroupChange: () => renderer.requestRender()
      }
    )
    terminalTitle.setState("busy")
    tabProgress.setIndeterminate()
    chrome.startSpinner(`Running !${cmd.slice(0, 48)}…`, true)

    try {
      const session = ctx.getSession()
      const res = await executeBashEscapeCommand(cmd, {
        cwd: session?.getCwd() ?? process.cwd(),
        signal: bashAbort.signal,
        onOutput: (stream, chunk) => {
          if (ctx.isClosing()) return
          liveTools.updateProgress(
            { id: bashCallId, name: "bash", detail: chunk.trim(), chunk, stream },
            { renderer, getContext: transcript.buildToolRenderContext }
          )
          renderer.requestRender()
        }
      })
      const previewFirstLine =
        res.stdout
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 0) ??
        res.stderr
          .split("\n")
          .map((l) => l.trim())
          .find((l) => l.length > 0) ??
        (res.aborted ? "Interrupted" : res.exitCode === 0 ? "(no output)" : `exit ${res.exitCode}`)
      finalToolInput = liveTools.finishTool(
        {
          id: bashCallId,
          name: "bash",
          summary: cmd,
          preview: previewFirstLine,
          ok: !res.aborted && res.exitCode === 0,
          durationMs: res.durationMs,
          stdout: res.stdout,
          stderr: res.stderr,
          fullOutput: [res.stdout, res.stderr].filter((s) => s.length > 0).join("\n"),
          exitCode: res.exitCode
        },
        { renderer, turnContent: cardBox, getContext: transcript.buildToolRenderContext }
      )
      transcript.transcriptWindow.updateItem(cardItemId, {
        pinned: false,
        estimatedLines: Math.max(2, res.stdout.split("\n").length + res.stderr.split("\n").length)
      })
      if (finalToolInput) splitFooter.emitToolResult(finalToolInput)
      const latestSession = ctx.getSession()
      if (latestSession)
        (latestSession as unknown as ChatSessionWave2BSeam).appendBashEscapeContext?.({
          command: cmd,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode
        })
      const th = ctx.getTheme()
      chrome.stopSpinner(
        res.aborted
          ? `Interrupted !${cmd.slice(0, 40)}`
          : `!${cmd.slice(0, 40)} exited ${res.exitCode} (${formatDurationHuman(res.durationMs)})`,
        res.aborted
          ? th.feedback.warning
          : res.exitCode === 0
            ? th.feedback.success
            : th.feedback.error
      )
      terminalTitle.setState("idle")
      tabProgress.clear()
      ctx.refreshGitBranchAsync()
    } finally {
      ctx.setActiveAbort(undefined)
      transcript.setActiveTurnLiveTools(undefined)
      liveTools.dispose()
      hooks.releaseTurnGeneration(bashTurnGen)
      if (!ctx.isClosing()) {
        input.focus()
        chrome.updateChrome()
        renderer.requestRender()
      }
    }
  }

  const createUnconnectedFallbackSession = async () =>
    createUnconnectedSlashController({
      cwd: process.cwd(),
      mode: ctx.getActiveMode(),
      reasoningEffort: ctx.getActiveEffort()
    })

  const openTodosModal = (store: import("../../tools/extraTools.ts").TodoStore): void => {
    composer.closeAutocomplete()
    const { descriptor } = createTodosModalDescriptor({
      getTodoStore: () => ctx.getSession()?.getTodoStore() ?? store,
      getOverlayMode: () => todoOverlay.getDisplayMode(),
      onCycleOverlayMode: () => todoOverlay.toggleDisplayMode(),
      onClearTodos: () => {
        ;(ctx.getSession()?.getTodoStore() ?? store).clear()
        chrome.pushToast({ key: "todos-cleared", tier: "info", message: "Cleared session todos." })
      },
      onClose: () => {
        ctx.syncActiveViewport()
        input.focus()
        renderer.requestRender()
      }
    })
    modalCoordinator.pushDescriptor(descriptor, (r, c, th) =>
      renderTodosModal(r, c, th, descriptor.getState())
    )
    ctx.syncActiveViewport()
    renderer.requestRender()
  }

  const handleOutputActionOverlays = async (
    action: Extract<SlashActionResult, { readonly kind: "output" }>
  ): Promise<boolean> => {
    const session = ctx.getSession()
    if (action.openModal === "todos" && session) {
      openTodosModal(session.getTodoStore())
      return true
    }
    if (action.openModal === "earn") {
      const payload =
        action.modalPayload && typeof action.modalPayload === "object"
          ? (action.modalPayload as { readonly initialPrompt?: string | undefined })
          : undefined
      const initialPrompt = payload?.initialPrompt ?? (action.modalArgs?.trim() || undefined)
      await ctx.enterEarnMode(initialPrompt)
      return true
    }
    if (
      action.openModal &&
      (await wave3Modals.openModalAsync(action.openModal, {
        args: action.modalArgs,
        payload: action.modalPayload
      }))
    )
      return true
    if (action.openPicker === "model")
      return (await wave3Modals.openModalAsync("model")) || (overlayPickers.openModelPicker(), true)
    if (action.openPicker === "theme") {
      overlayPickers.openThemePicker()
      return true
    }
    if (action.openPicker === "config")
      return (
        (await wave3Modals.openModalAsync("config")) || (overlayPickers.openConfigPicker(), true)
      )
    if (action.openPicker === "mcp")
      return (await wave3Modals.openModalAsync("mcp")) || (overlayPickers.openMcpPicker(), true)
    if (action.openPicker === "find") {
      overlayPickers.openTranscriptSearch(action.searchQuery ?? "")
      return true
    }
    return false
  }

  const handleSharedSlashAction = async (
    action: SlashActionResult,
    isMidTurn: boolean
  ): Promise<boolean> => {
    const theme = ctx.getTheme()
    const session = ctx.getSession()
    if (action.kind === "exit") {
      await ctx.finishAndExit()
      return true
    }
    if (action.kind === "tui-mode") {
      executeTuiModeAction(action)
      return true
    }
    if (action.kind === "todos-overlay") {
      if (action.action === "show") todoOverlay.setDisplayMode("auto", true)
      else if (action.action === "compact") todoOverlay.setDisplayMode("compact", true)
      else if (action.action === "hide") todoOverlay.setDisplayMode("hidden", true)
      else if (action.action === "clear") todoOverlay.sync()
      transcript.appendNotice(action.text, theme.feedback.info)
      chrome.pushToast({
        key: "todo-overlay-mode",
        tier: "info",
        dedupeMode: "replace",
        message: action.text
      })
      chrome.updateChrome()
      splitFooter.syncStickyFooter()
      renderer.requestRender()
      return true
    }
    if (action.kind === "export") {
      if (action.openModal === "export" && (await wave3Modals.openModalAsync("export"))) return true
      await executeExportAction(action, { isMidTurn })
      return true
    }
    if (action.kind === "diff") {
      if (await wave3Modals.openModalAsync("diff", { args: action.staged ? "staged" : "" }))
        return true
      await executeDiffAction(action)
      return true
    }
    if (action.kind === "checkpoint-list") {
      await executeCheckpointListAction()
      return true
    }
    if (action.kind === "theme") {
      executeThemeAction(action)
      return true
    }
    if (action.kind === "config") {
      await executeConfigAction(action)
      return true
    }
    if (action.kind === "permission-changed") {
      transcript.appendNotice(action.text, theme.feedback.info)
      chrome.updateChrome()
      return true
    }
    if (action.kind === "persistent-changed" || action.kind === "coordinator-changed") {
      transcript.appendNotice(
        action.text,
        action.enabled ? theme.feedback.success : theme.text.secondary
      )
      chrome.updateChrome()
      return true
    }
    if (action.kind === "plugin-studio-draft") {
      if (!session?.runPluginStudioWorkflow) {
        transcript.appendNotice(
          "Plugin Studio requires an active local session.",
          theme.feedback.warning
        )
        return true
      }
      chrome.startSpinner("Running Psionic Gym in isolated scratch…", false)
      try {
        const outcome = await session.runPluginStudioWorkflow(action.rawInput)
        if (outcome.actionCardTuiNode !== undefined) {
          try {
            pluginSlots.mountSlot("plugin-studio", "action-card", outcome.actionCardTuiNode)
          } catch {
            // Ignore malformed studio card AST
          }
        } else if (outcome.kind === "confirmed") {
          pluginSlots.unmountSlot("plugin-studio", "action-card")
        }
        transcript.appendNotice(
          outcome.text,
          outcome.kind === "error" ? ctx.getTheme().feedback.error : ctx.getTheme().feedback.info
        )
      } finally {
        chrome.stopSpinner()
        chrome.updateChrome()
        splitFooter.syncStickyFooter()
        renderer.requestRender()
      }
      return true
    }
    return false
  }

  const executeSafeImmediateSlashCommand = async (trimmed: string): Promise<void> => {
    const theme = ctx.getTheme()
    const curSession = ctx.getSession()
    if (
      isHostSlashCommandEnabled("rewind", curSession) &&
      /^\/(?:rewind|undo)\s*$/i.test(trimmed)
    ) {
      ctx.openRewindModal()
      return
    }
    if (
      isHostSlashCommandEnabled("status", curSession) &&
      /^\/status\s*$/i.test(trimmed) &&
      (await wave3Modals.openModalAsync("config", { initialTab: "status" }))
    )
      return
    if (
      isHostSlashCommandEnabled("usage", curSession) &&
      /^\/usage\s*$/i.test(trimmed) &&
      (await wave3Modals.openModalAsync("config", { initialTab: "usage" }))
    )
      return
    const activeOrFallback = curSession ?? (await createUnconnectedFallbackSession())
    const action = activeOrFallback.handleInput(trimmed)
    if (await handleSharedSlashAction(action, true)) return
    if (action.kind === "whoami") {
      await executeWhoamiAction()
      return
    }
    if (action.kind === "credits") {
      await executeCreditsAction()
      return
    }
    if (action.kind === "claim") {
      await executeClaimAction()
      return
    }
    if (action.kind === "output") {
      if (action.backgroundEffect) {
        ctx.uiEffectRunner.runFireAndForget("slash-background", action.backgroundEffect)
      }
      if (!(await handleOutputActionOverlays(action))) {
        if (ctx.isViewingEarnMode() && action.text.trim().length > 0) {
          ctx.appendEarnLocalNotice(action.text)
        } else {
          transcript.appendNotice(action.text, theme.text.secondary)
        }
        chrome.updateChrome()
      }
      return
    }
    if (action.kind === "mcp" && action.action === "status") {
      await ensureMcpManager()
      if (action.interactive) await wave3Modals.openModalAsync("mcp")
      else transcript.appendNotice(mcpManager.formatStatus(), theme.text.secondary)
      return
    }
    if (action.kind === "rsi-cloud-action") {
      const session = ctx.getSession()
      if (!session) {
        transcript.appendNotice(
          "No active session for Cloud RSI action yet.",
          theme.feedback.warning
        )
        return
      }
      const { invokeOpenAgentsRsiAction } = await import("../../chat/rsiMode.ts")
      const rsiInput: Record<string, unknown> = { workspaceDir: process.cwd() }
      if (action.loopRef) rsiInput["loopId"] = action.loopRef
      if (action.capUsdMicros !== undefined) rsiInput["monthlyCapUsdMicros"] = action.capUsdMicros
      const res = await invokeOpenAgentsRsiAction({
        verb: action.verb,
        input: rsiInput,
        auth: session.getCloudAuth()
      })
      transcript.appendNotice(
        res.ok
          ? `Cloud RSI (${res.action}):\n${JSON.stringify(res.result, null, 2)}`
          : `Cloud RSI (${res.action}) failed: ${res.error}`,
        res.ok ? theme.feedback.success : theme.feedback.error
      )
      chrome.updateChrome()
    }
  }

  return {
    getActiveBusyTaskLabel: () => activeBusyTaskLabel,
    runBusyTask,
    handleAuthAndModeAction,
    executeTuiModeAction,
    executeBashEscapePrompt,
    createUnconnectedFallbackSession,
    handleOutputActionOverlays,
    handleSharedSlashAction,
    executeSafeImmediateSlashCommand
  }
}
