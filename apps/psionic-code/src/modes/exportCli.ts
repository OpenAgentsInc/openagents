/**
 * Layer 8 — `psionic-code export [session-id]` CLI command.
 *
 * Exports a saved Psionic Code session (default: latest for the current workspace)
 * to a validated `ATIF-v2.0` trajectory (`.atif.jsonl` default, `.atif-e.jsonl`, or `.md`),
 * or upgrades existing non-2.0 ATIF files/directories via `--upgrade <path>`.
 */
import {
  exportSession,
  formatExportNotice,
  upgradeAtifPathToV2,
  type ExportFormat
} from "../chat/atif.ts"
import { loadSavedSession } from "../chat/transcript.ts"

export interface RunExportCliOptions {
  readonly selector?: string | undefined
  readonly outputPath?: string | undefined
  readonly format?: ExportFormat | undefined
  readonly redact?: boolean | undefined
  readonly force?: boolean | undefined
  readonly upgradePath?: string | undefined
  readonly json?: boolean | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
}

export async function runExportCli(options: RunExportCliOptions): Promise<number> {
  if (options.upgradePath && options.upgradePath.trim().length > 0) {
    try {
      const res = upgradeAtifPathToV2(options.upgradePath.trim(), {
        inPlace: true,
        force: options.force !== false
      })
      if (options.json) {
        process.stdout.write(`${JSON.stringify(res)}\n`)
      } else {
        process.stdout.write(
          `Upgraded ${res.upgraded} of ${res.scanned} ATIF file(s) to ATIF-v2.0 (${res.alreadyV2} already ATIF-v2.0).\n`
        )
      }
      return 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`ATIF upgrade failed: ${message}\n`)
      return 1
    }
  }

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
