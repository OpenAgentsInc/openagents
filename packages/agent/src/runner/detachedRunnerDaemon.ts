// Firm reason: 6 (Retired compatibility stub for legacy detached runner daemon script exports — superseded by PsionicServer service.json daemon in Wave 4B #14810)
import fs from "node:fs"
import path from "node:path"
import { Effect, FileSystem, Path, PlatformError } from "effect"

/**
 * Retired compatibility materializer preserved for virtual-FS tests (`w3-effect-filesystem-core-io.test.ts`).
 * Live runner attachment in `DetachedAgentRunnerClient` now delegates directly to `PsionicClient` /
 * `ServerConnection` over `service.json` without spawning `openagents-runner-daemon.cjs`.
 */
export function ensureDetachedRunnerDaemonScriptEffect(
  stateRootDir: string
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const binDir = pathSvc.join(pathSvc.resolve(stateRootDir), "bin")
    yield* fileSys.makeDirectory(binDir, { recursive: true, mode: 0o700 })
    const scriptPath = pathSvc.join(binDir, "openagents-runner-daemon.cjs")
    yield* fileSys.writeFileString(scriptPath, DETACHED_RUNNER_DAEMON_SOURCE, { mode: 0o600 })
    return scriptPath
  })
}

export function ensureDetachedRunnerDaemonScript(stateRootDir: string): string {
  const binDir = path.join(path.resolve(stateRootDir), "bin")
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 })
  const scriptPath = path.join(binDir, "openagents-runner-daemon.cjs")
  fs.writeFileSync(scriptPath, DETACHED_RUNNER_DAEMON_SOURCE, { mode: 0o600 })
  return scriptPath
}

export const DETACHED_RUNNER_DAEMON_SOURCE = `"use strict";
// Retired in Wave 4B (#14810): DetachedAgentRunnerClient delegates to PsionicServer service.json.
const _fsp = require("node:fs/promises");
void _fsp;
`
