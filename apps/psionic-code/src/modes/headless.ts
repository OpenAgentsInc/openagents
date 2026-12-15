/**
 * Layer 8 — Headless streaming print mode (`psionic-code -p "..." [--json]`).
 *
 * Runs cleanly under both Node 24+ and Bun 1.4+ without importing `@opentui/core`.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import {
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences,
  type DecoderHarnessProfile
} from "../chat/preferences.ts"
import { ChatTurnEvent, resolveChatSelection, type ExecutionMode } from "../chat/provider.ts"
import { ChatSession } from "../chat/session.ts"

export interface HeadlessRunOptions {
  readonly prompt: string
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly model?: string | undefined
  readonly subagentModel?: string | undefined
  readonly apiKey?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly homeDir?: string | undefined
  readonly json?: boolean | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export async function runHeadlessPrompt(options: HeadlessRunOptions): Promise<number> {
  const writeStdout = options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk))
  const writeStderr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))

  const resolved = await Effect.runPromise(
    resolveChatSelection({
      mode: options.mode,
      baseUrl: options.baseUrl,
      model: options.model,
      apiKey: options.apiKey,
      homeDir: options.homeDir,
      fetchImpl: options.fetchImpl
    }).pipe(
      Effect.match({
        onSuccess: (selection) => ({ ok: true as const, selection }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
  )

  if (!resolved.ok) {
    writeStderr(`${resolved.error.message}\n`)
    return 1
  }

  const { endpoint, catalog, cloudAuth, mode } = resolved.selection
  const storedPrefs = readStoredPreferences(options.homeDir)
  const decoderHarness: DecoderHarnessProfile =
    options.decoderHarness ?? storedPrefs?.decoderHarness ?? DEFAULT_DECODER_HARNESS_PROFILE
  const reasoningEffort: ReasoningEffortProfile =
    options.reasoningEffort ?? storedPrefs?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
  const subagentModel = options.subagentModel ?? storedPrefs?.subagentModel
  const rawSubagentEffort =
    options.subagentEffort === "inherit"
      ? undefined
      : (options.subagentEffort ?? storedPrefs?.subagentEffort)
  const decodedSubagentEffort =
    rawSubagentEffort !== undefined
      ? Schema.decodeUnknownOption(ReasoningEffortProfile)(rawSubagentEffort)
      : Option.none()
  const subagentEffort = Option.isSome(decodedSubagentEffort)
    ? decodedSubagentEffort.value
    : undefined

  const session = new ChatSession(
    endpoint,
    options.systemPrompt,
    catalog,
    mode,
    cloudAuth,
    undefined,
    process.cwd(),
    undefined,
    { decoderHarness, reasoningEffort, subagentModel, subagentEffort }
  )

  if (options.json) {
    writeStdout(
      `${JSON.stringify({
        type: "session",
        provider: endpoint.provider,
        model: endpoint.model,
        subagentModel: session.getSubagentModel() ?? "inherit",
        subagentEffort: session.getSubagentEffort() ?? "inherit",
        baseUrl: endpoint.baseUrl,
        decoderHarness,
        reasoningEffort
      })}\n`
    )
  }

  let wroteText = false

  const exit = await Effect.runPromise(
    session.streamTurn(options.prompt, { fetchImpl: options.fetchImpl }).pipe(
      Stream.runForEach((event: ChatTurnEvent) =>
        Effect.sync(() => {
          if (options.json) {
            writeStdout(`${JSON.stringify(event)}\n`)
            return
          }
          if (ChatTurnEvent.guards.Delta(event)) {
            wroteText = true
            writeStdout(event.text)
          }
        })
      ),
      Effect.match({
        onSuccess: () => ({ ok: true as const }),
        onFailure: (error) => ({ ok: false as const, error })
      })
    )
  )

  if (!exit.ok) {
    writeStderr(`${exit.error.message}\n`)
    return 1
  }

  if (!options.json && wroteText) {
    writeStdout("\n")
  }
  return 0
}
