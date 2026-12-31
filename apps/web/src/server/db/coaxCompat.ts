/**
 * `verifyCoaxPersistedCompat` — `#persisted` Coax Surface Schema Evolution Gate
 * (`apps/web/src/server/db/coaxCompat.ts`).
 *
 * Uses pure `Effect.callback` over `node:child_process` (`0` manual `new Promise`, `0` `fs.*Sync`)
 * and raises Effuse `MigrationError({ code: "compat_failed" })` on incompatible `#persisted` edits.
 */
import { execFile } from "node:child_process"
import * as path from "node:path"
import { MigrationError } from "@openagentsinc/server-core/server"
import { Effect } from "effect"

export interface VerifyCoaxCompatOptions {
  readonly baselineSurfacePath: string
  readonly candidateCoaxPath: string
  readonly coaxBinPath?: string | undefined
  readonly cwd?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface CoaxCompatResult {
  readonly compatible: true
  readonly stdout: string
}

export const verifyCoaxPersistedCompat = Effect.fn("WebDb.verifyCoaxPersistedCompat")(
  function* (options: VerifyCoaxCompatOptions) {
    const cwd = options.cwd ?? process.cwd()
    const coaxBin = options.coaxBinPath ?? path.resolve(cwd, "vendor/coax/coax/bin/coax")
    const baseline = path.resolve(cwd, options.baselineSurfacePath)
    const candidate = path.resolve(cwd, options.candidateCoaxPath)
    const timeoutMs = options.timeoutMs ?? 15_000

    const out = yield* Effect.callback<
      { readonly stdout: string; readonly stderr: string },
      MigrationError
    >((resume) => {
      const child = execFile(
        coaxBin,
        ["compat", baseline, candidate],
        { cwd, timeout: timeoutMs, encoding: "utf8" },
        (err, stdout, stderr) => {
          if (err) {
            resume(
              Effect.fail(
                new MigrationError({
                  code: "compat_failed",
                  message: `coax compat check failed for ${options.candidateCoaxPath}: ${(stderr || stdout || err.message).trim()}`,
                  cause: err
                })
              )
            )
          } else {
            resume(Effect.succeed({ stdout, stderr }))
          }
        }
      )
      return Effect.sync(() => {
        child.kill("SIGTERM")
      })
    })

    return {
      compatible: true as const,
      stdout: out.stdout.trim()
    } satisfies CoaxCompatResult
  }
)
