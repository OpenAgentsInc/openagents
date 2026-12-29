/**
 * Thin Headless Print Client (`psionic-code -p "..." [--output-format=text|json|stream-json]`).
 *
 * Routes daemon-attachable `-p` invocations directly over `ServerConnection.resolve` + `PsionicClient`
 * (`tryRunAttachedDaemonHeadlessTurn`) with zero engine imports, and delegates standalone /
 * bidirectional / schema / `/goal` / `/rsi` sessions lazily to `../server/headlessHost.ts`.
 */
import { PSIONIC_HEADLESS_SCHEMA_VERSION } from "@openagentsinc/shared/psionic-code-wire.ts"
import { resolveUiJarvisConfig } from "@openagentsinc/shared/ui-jarvis.ts"
import { writeCliDebugLog } from "../cliArgs.ts"
import { getOrCreateTuiJarvisExecutor } from "../tui/uiJarvisTuiExecutor.ts"
import { updateDaemonDayToDayConfig } from "../tui/daemonZeratulClient.ts"
import type { HeadlessRunOptions, HeadlessSlashDispatchResult } from "../server/headlessHost.ts"
import {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  DEFAULT_MAX_STDIN_BYTES,
  DEFAULT_STDIN_READINESS_TIMEOUT_MS,
  HeadlessControlChannel,
  StreamJsonInputReader,
  buildHeadlessWorktreeInfo,
  combinePromptWithStdin,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  finalizeHeadlessWorktree,
  formatHeadlessWorktreeNotice,
  loadJsonSchemaInput,
  readPipedStdin,
  shouldAutoEnterPrintMode,
  tryRunAttachedDaemonHeadlessTurn,
  validateJsonAgainstSchema,
  type AutoPrintDetectionResult,
  type AutoPrintReason,
  type AutoPrintStdinOptions,
  type HeadlessControlChannelOptions,
  type HeadlessControlHandlers,
  type ReadPipedStdinOptions,
  type StreamJsonInputReaderOptions
} from "./headlessSupport.ts"
import {
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  HeadlessBudgetAbortPhaseSchema,
  HeadlessBudgetStateSchema,
  HeadlessControlSubtypeSchema,
  HeadlessGoalBudgetStateSchema,
  HeadlessGoalPartialProgressSchema,
  HeadlessInputFormatSchema,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  HeadlessOutputFormatSchema,
  HeadlessUsageSchema,
  HeadlessWorktreeInfoSchema,
  createHeadlessEventEmitter,
  extractUserMessageText,
  installStdoutGuard,
  isPartialChatTurnEvent,
  ndjsonSafeStringify,
  parseCanUseToolControlResponse,
  parseHeadlessStreamInputLine,
  type HeadlessBudgetAbortPhase,
  type HeadlessBudgetState,
  type HeadlessControlRequestBody,
  type HeadlessControlRequestEnvelope,
  type HeadlessControlResponseBody,
  type HeadlessControlResponseEnvelope,
  type HeadlessControlSubtype,
  type HeadlessEventEmitter,
  type HeadlessEventEmitterOptions,
  type HeadlessGoalBudgetState,
  type HeadlessGoalPartialProgress,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessOutputFormat,
  type HeadlessStreamInputMessage,
  type HeadlessUsage,
  type HeadlessUserInputMessage,
  type HeadlessWorktreeInfo,
  type ParsedStreamInputLineResult,
  type StdoutGuardHandle,
  type StdoutGuardOptions
} from "./streamJsonProtocol.ts"

export const HEADLESS_SCHEMA_VERSION = PSIONIC_HEADLESS_SCHEMA_VERSION

export {
  DEFAULT_AUTO_PRINT_STDIN_PEEK_TIMEOUT_MS,
  DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_STDIN_BYTES,
  DEFAULT_STDIN_READINESS_TIMEOUT_MS,
  HeadlessBudgetAbortPhaseSchema,
  HeadlessBudgetStateSchema,
  HeadlessControlChannel,
  HeadlessControlSubtypeSchema,
  HeadlessGoalBudgetStateSchema,
  HeadlessGoalPartialProgressSchema,
  HeadlessInputFormatSchema,
  HeadlessJsonResultSchema,
  HeadlessNdjsonEvent,
  HeadlessOutputFormatSchema,
  HeadlessUsageSchema,
  HeadlessWorktreeInfoSchema,
  StreamJsonInputReader,
  buildHeadlessWorktreeInfo,
  combinePromptWithStdin,
  createHeadlessEventEmitter,
  detectNonTtyAutoPrint,
  estimateUsageCostUsd,
  extractJsonFromModelOutput,
  extractUserMessageText,
  finalizeHeadlessWorktree,
  formatHeadlessWorktreeNotice,
  installStdoutGuard,
  isPartialChatTurnEvent,
  loadJsonSchemaInput,
  ndjsonSafeStringify,
  parseCanUseToolControlResponse,
  parseHeadlessStreamInputLine,
  readPipedStdin,
  shouldAutoEnterPrintMode,
  tryRunAttachedDaemonHeadlessTurn,
  validateJsonAgainstSchema,
  type AutoPrintDetectionResult,
  type AutoPrintReason,
  type AutoPrintStdinOptions,
  type HeadlessBudgetAbortPhase,
  type HeadlessBudgetState,
  type HeadlessControlChannelOptions,
  type HeadlessControlHandlers,
  type HeadlessControlRequestBody,
  type HeadlessControlRequestEnvelope,
  type HeadlessControlResponseBody,
  type HeadlessControlResponseEnvelope,
  type HeadlessControlSubtype,
  type HeadlessEventEmitter,
  type HeadlessEventEmitterOptions,
  type HeadlessGoalBudgetState,
  type HeadlessGoalPartialProgress,
  type HeadlessInputFormat,
  type HeadlessJsonResult,
  type HeadlessOutputFormat,
  type HeadlessRunOptions,
  type HeadlessSlashDispatchResult,
  type HeadlessStreamInputMessage,
  type HeadlessUsage,
  type HeadlessUserInputMessage,
  type HeadlessWorktreeInfo,
  type ParsedStreamInputLineResult,
  type ReadPipedStdinOptions,
  type StdoutGuardHandle,
  type StdoutGuardOptions,
  type StreamJsonInputReaderOptions
}

export async function dispatchHeadlessSlashCommand(
  ...args: Parameters<typeof import("../server/headlessHost.ts")["dispatchHeadlessSlashCommand"]>
): Promise<HeadlessSlashDispatchResult> {
  const { dispatchHeadlessSlashCommand: run } = await import("../server/headlessHost.ts")
  return run(...args)
}

export async function runHeadlessPrompt(options: HeadlessRunOptions): Promise<number> {
  const inputFormat: HeadlessInputFormat = options.inputFormat ?? "text"
  const isBidirectional = inputFormat === "stream-json"
  const outputFormat: HeadlessOutputFormat =
    options.outputFormat ?? (options.json || isBidirectional ? "stream-json" : "text")

  if (!isBidirectional && resolveUiJarvisConfig().enabled) {
    const rawPrompt = (options.prompt ?? "").trim()
    if (rawPrompt.length > 0 && !rawPrompt.startsWith("/")) {
      const effectiveCwd = options.cwd ?? process.cwd()
      const jarvisExec = getOrCreateTuiJarvisExecutor(effectiveCwd, {
        enabled: true,
        persistDocsToDisk: true,
        fetchImpl: options.fetchImpl
      })
      const jRes = await jarvisExec.handleUtterance(rawPrompt)
      if (jRes.intercepted) {
        const writeStdout = options.writeStdout ?? ((c: string) => process.stdout.write(c))
        if (outputFormat === "json") {
          writeStdout(
            `${ndjsonSafeStringify({
              type: "result",
              subtype: jRes.ok ? "success" : "error",
              is_error: !jRes.ok,
              result: jRes.message,
              ui_scene: jRes.scene
            })}\n`
          )
        } else {
          writeStdout(`${jRes.message}\n`)
        }
        return jRes.ok ? 0 : 1
      }
    }
  }

  if (options.profile) {
    await updateDaemonDayToDayConfig(
      { profile: options.profile },
      { daemonDir: options.daemonDir, homeDir: options.homeDir }
    ).catch(() => undefined)
  }

  const canFastAttachDaemon =
    options.server !== undefined ||
    (options.standalone !== true &&
      options.mode === undefined &&
      options.fetchImpl === undefined &&
      !isBidirectional &&
      options.jsonSchema === undefined &&
      options.goal === undefined &&
      options.rsi === undefined &&
      options.mcpManager === undefined &&
      options.mcpServers === undefined &&
      options.hooks === undefined &&
      options.maxBudgetUsd === undefined &&
      options.maxTurns === undefined &&
      options.policyPath === undefined &&
      options.appendSystemPrompt === undefined &&
      options.bare !== true &&
      !(options.allowedTools && options.allowedTools.length > 0) &&
      !(options.disallowedTools && options.disallowedTools.length > 0) &&
      options.tools === undefined &&
      options.permissionPromptTool === undefined)

  if (canFastAttachDaemon) {
    let stdinText = options.stdinText
    if (stdinText === undefined && options.stdinStream !== undefined) {
      stdinText = await readPipedStdin({
        stream: options.stdinStream,
        isTTY: false,
        readinessTimeoutMs: options.stdinReadinessTimeoutMs
      })
    }
    const combinedPrompt = combinePromptWithStdin(options.prompt, stdinText)
    if (
      combinedPrompt.trim().length > 0 &&
      (options.server !== undefined || !combinedPrompt.trim().startsWith("/"))
    ) {
      const isStreamJson = outputFormat === "stream-json"
      const isJsonEnvelope = outputFormat === "json"
      const isMachineOutput = isStreamJson || isJsonEnvelope
      const rawWriteStderr = options.writeStderr ?? ((c: string) => process.stderr.write(c))
      const stdoutGuard =
        isMachineOutput && options.enableStdoutGuard !== false
          ? installStdoutGuard({
              writeProtocol: options.writeStdout,
              onDiverted: options.writeStderr ? rawWriteStderr : undefined
            })
          : undefined
      const writeStdout = stdoutGuard
        ? stdoutGuard.writeProtocol
        : (options.writeStdout ?? ((c: string) => process.stdout.write(c)))
      const emitNdjson = (ev: HeadlessNdjsonEvent): void => {
        writeStdout(`${ndjsonSafeStringify(ev)}\n`)
      }
      const eventEmitter = createHeadlessEventEmitter({
        emit: emitNdjson,
        includePartialMessages: options.includePartialMessages !== false,
        includeHookEvents: options.includeHookEvents === true
      })
      try {
        const effectiveCwd = options.cwd ?? process.cwd()
        writeCliDebugLog("headless", `fast-attach probe cwd=${effectiveCwd}`, {
          headless: true,
          writeStderr: rawWriteStderr
        })
        const daemonOutcome = await tryRunAttachedDaemonHeadlessTurn({
          prompt: combinedPrompt,
          cwd: effectiveCwd,
          worktree: options.worktree,
          worktreeCleanup: options.worktreeCleanup,
          server: options.server,
          token: options.token,
          standalone: options.standalone,
          serviceFile: options.serviceFile,
          daemonDir: options.daemonDir,
          sessionId: options.sessionId,
          resumeSessionId: options.resumeSessionId,
          model: options.model,
          baseUrl: options.baseUrl,
          executionStrategy: options.executionStrategy,
          systemPrompt: options.systemPrompt,
          permissionMode: options.permissionMode,
          reasoningEffort: options.reasoningEffort,
          profile: options.profile,
          analysis: options.analysis,
          outputFormat,
          eventEmitter,
          emitNdjson,
          emitJsonEnvelope: (env) => writeStdout(`${ndjsonSafeStringify(env)}\n`),
          writeStdout,
          writeStderr: rawWriteStderr,
          estimateCost: (inTok, outTok, mdl) =>
            options.estimateCostUsd
              ? options.estimateCostUsd({ inputTokens: inTok, outputTokens: outTok, model: mdl })
              : estimateUsageCostUsd(inTok, outTok, mdl),
          signal: options.signal
        })
        if (daemonOutcome.handled) {
          return daemonOutcome.exitCode
        }
      } finally {
        stdoutGuard?.restore()
      }
      const { runHeadlessPrompt: runHost } = await import("../server/headlessHost.ts")
      return runHost({
        ...options,
        ...(stdinText !== undefined ? { stdinText } : {}),
        stdinStream: undefined,
        standalone: true
      })
    }
  }

  const { runHeadlessPrompt: runHost } = await import("../server/headlessHost.ts")
  return runHost(options)
}
