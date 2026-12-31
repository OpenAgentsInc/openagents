/**
 * `coax compat` Persisted Surface Schema Evolution Verifier (`@openagentsinc/coalesce/server/coaxMigrations`).
 *
 * Composes atop `@openagentsinc/server-core/server`'s `MigrationError` to verify `.coax` `#persisted`
 * binary/struct compatibility via `./vendor/coax/coax/bin/coax compat` before shipping rollouts.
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

export const verifyCoaxPersistedCompat = Effect.fn("Coalesce.verifyCoaxPersistedCompat")(
  function* (options: VerifyCoaxCompatOptions) {
    const cwd = options.cwd ?? process.cwd()
    const coaxBin =
      options.coaxBinPath ?? path.resolve(cwd, "vendor/coax/coax/bin/coax")
    const baseline = path.resolve(cwd, options.baselineSurfacePath)
    const candidate = path.resolve(cwd, options.candidateCoaxPath)
    const timeoutMs = options.timeoutMs ?? 15_000

    const out = yield* Effect.tryPromise({
      try: () =>
        new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve, reject) => {
          execFile(
            coaxBin,
            ["compat", baseline, candidate],
            { cwd, timeout: timeoutMs, encoding: "utf8" },
            (err, stdout, stderr) => {
              if (err) {
                reject(
                  new MigrationError({
                    code: "compat_failed",
                    message: `coax compat check failed for ${options.candidateCoaxPath}: ${(stderr || stdout || err.message).trim()}`,
                    cause: err
                  })
                )
              } else {
                resolve({ stdout, stderr })
              }
            }
          )
        }),
      catch: (cause) =>
        cause instanceof MigrationError
          ? cause
          : new MigrationError({
              code: "compat_failed",
              message: `coax compat invocation failed: ${String(cause)}`,
              cause
            })
    })

    return {
      compatible: true as const,
      stdout: out.stdout.trim()
    } satisfies CoaxCompatResult
  }
)
