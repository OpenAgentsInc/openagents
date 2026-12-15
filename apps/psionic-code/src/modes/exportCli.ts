/**
 * Layer 8 — `psionic-code export [session-id]` CLI command.
 *
 * Exports a saved Psionic Code session (default: latest for the current workspace)
 * to a validated `ATIF-v1.8` trajectory (`.atif.json` default, `.atif.jsonl`, or `.md`).
 */
import {
  exportSession,
  formatExportNotice,
  type ExportFormat
} from "../chat/atif.ts"
import { loadSavedSession } from "../chat/transcript.ts"

export interface RunExportCliOptions {
  readonly selector?: string | undefined
  readonly outputPath?: string | undefined
  readonly format?: ExportFormat | undefined
  readonly redact?: boolean | undefined
  readonly force?: boolean | undefined
  readonly json?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
}

export async function runExportCli(options: RunExportCliOptions): Promise<number> {
  const cwd = options.cwd ?? process.cwd()
  const loaded = loadSavedSession(options.selector, {
    cwd,
    homeDir: options.homeDir
  })
  if (!loaded) {
    process.stderr.write(
      `No saved Psionic Code session matched '${options.selector ?? "latest"}' for ${cwd}.\n`
    )
    return 1
  }

  try {
    const exported = exportSession({
      sessionId: loaded.summary.sessionId,
      cwd: loaded.summary.cwd || cwd,
      model: loaded.summary.model,
      provider: loaded.summary.provider,
      history: loaded.history,
      totalInputTokens: loaded.totalInputTokens,
      totalOutputTokens: loaded.totalOutputTokens,
      startedAt: loaded.summary.startedAt,
      format: options.format,
      outputPath: options.outputPath,
      homeDir: options.homeDir,
      redact: options.redact,
      force: options.force
    })

    if (options.json) {
      process.stdout.write(`${JSON.stringify(exported)}\n`)
    } else {
      process.stdout.write(`${formatExportNotice(exported)}\n`)
    }
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`Export failed: ${message}\n`)
    return 1
  }
}
