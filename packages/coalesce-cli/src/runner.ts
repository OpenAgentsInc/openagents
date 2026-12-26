/**
 * Coalesce Project Command Runner (`@openagentsinc/coalesce-cli/runner`).
 *
 * Delegates `migrate`, `migrate:fresh`, `schema:dump`, `route:list`, `workflow:list`,
 * `event:list`, and `build` to `@openagentsinc/effuse-cli` (`runEffuseAppCommand`),
 * while providing Coalesce's `bridge:check` command (`49` host RPCs + `CSHM` v1).
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  COALESCE_CONTROL_RPC_METHODS,
  COALESCE_SHM_SCHEMA_V1,
  CSHM_DTYPE_F32,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  decodeCoalesceShmFrame,
  encodeCoalesceShmFrame,
  isAdmittedCoalesceRpcMethod
} from "@openagentsinc/coalesce"
import type { DefinedCoalesceApp } from "@openagentsinc/coalesce/server"
import {
  type CliSession,
  findEffuseProjectRoot,
  loadEffuseProjectApp,
  loadProjectEnv,
  parseDotEnvText,
  resolveAppEntryFile,
  runEffuseAppCommand,
  verifyEffuseClientBundlePurity
} from "@openagentsinc/effuse-cli"
import { computeCoalesceRuntimeFingerprint } from "./otaSign.ts"

export { loadProjectEnv, parseDotEnvText, resolveAppEntryFile }

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export const findCoalesceProjectRoot = findEffuseProjectRoot

export async function loadCoalesceProjectApp(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>
): Promise<DefinedCoalesceApp> {
  const app = await loadEffuseProjectApp(projectRoot, env)
  return app as unknown as DefinedCoalesceApp
}

export async function runInspectCommand(params: {
  readonly kind: "route:list" | "workflow:list" | "event:list"
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  return runEffuseAppCommand({
    command: params.kind,
    argv: params.argv,
    cwd: params.cwd,
    env: params.env,
    session: params.session
  })
}

export async function runMigrateCommand(params: {
  readonly mode: "migrate" | "migrate:fresh" | "schema:dump"
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  return runEffuseAppCommand({
    command: params.mode,
    argv: params.argv,
    cwd: params.cwd,
    env: params.env,
    session: params.session
  })
}

export async function runBuildCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  return runEffuseAppCommand({
    command: "build",
    argv: params.argv,
    cwd: params.cwd,
    env: params.env,
    session: params.session,
    extraForbiddenClientImports: ["@openagentsinc/coalesce/server"]
  })
}

function findMonorepoBridgeScript(startDir: string): string | null {
  const rootsToCheck = [path.resolve(startDir), path.resolve(__dirname, "../../..")]
  for (const base of rootsToCheck) {
    let cur = base
    for (let depth = 0; depth < 6; depth++) {
      const candidate = path.join(cur, "scripts", "check-coalesce-bridge.mjs")
      const protoCandidate = path.join(
        cur,
        "protocols",
        "proto",
        "mobile",
        "mobile-bridge-rpc-v1.json"
      )
      if (fs.existsSync(candidate) && fs.existsSync(protoCandidate)) {
        return candidate
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }
  return null
}

export async function runBridgeCheckCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { cwd, env, session } = params
  try {
    if (COALESCE_CONTROL_RPC_METHODS.length !== 49) {
      throw new Error(
        `Expected 49 locked COALESCE_CONTROL_RPC_METHODS, got ${COALESCE_CONTROL_RPC_METHODS.length}`
      )
    }
    const uniqueRpcs = new Set<string>(COALESCE_CONTROL_RPC_METHODS)
    if (uniqueRpcs.size !== 49) {
      throw new Error("Duplicate method detected in COALESCE_CONTROL_RPC_METHODS.")
    }
    for (const method of COALESCE_CONTROL_RPC_METHODS) {
      if (!isAdmittedCoalesceRpcMethod(method)) {
        throw new Error(`isAdmittedCoalesceRpcMethod rejected canonical method "${method}"`)
      }
    }
    if (isAdmittedCoalesceRpcMethod("unadmitted.rogue.rpc")) {
      throw new Error("isAdmittedCoalesceRpcMethod failed to reject unadmitted RPC.")
    }

    if (
      COALESCE_SHM_SCHEMA_V1 !== "oa.coalesce.shm.v1" ||
      CSHM_MAGIC !== "CSHM" ||
      CSHM_VERSION !== 1 ||
      CSHM_HEADER_BYTES !== 32 ||
      CSHM_MAX_SLOT_BYTES !== 67_108_864
    ) {
      throw new Error("Canonical CSHM v1 header constants drifted.")
    }

    const samplePayload = new Uint8Array(new Float32Array([1.0, 2.5, -0.5, 4.0]).buffer)
    const encodedFrame = encodeCoalesceShmFrame({
      dtype: CSHM_DTYPE_F32,
      generation: 1n,
      dim0: 4,
      dim1: 1,
      payload: samplePayload
    })
    if (encodedFrame.byteLength !== CSHM_HEADER_BYTES + samplePayload.byteLength) {
      throw new Error("CSHM frame header byteLength mismatch.")
    }
    const decodedFrame = decodeCoalesceShmFrame(encodedFrame)
    if (
      decodedFrame === null ||
      decodedFrame.header.magic !== "CSHM" ||
      decodedFrame.header.version !== 1 ||
      decodedFrame.header.generation !== 1n ||
      decodedFrame.payload.byteLength !== samplePayload.byteLength
    ) {
      throw new Error("CSHM round-trip decode verification failed.")
    }

    let monorepoScriptChecked = false
    const monorepoScript = findMonorepoBridgeScript(cwd)
    if (monorepoScript && findCoalesceProjectRoot(cwd) === null) {
      const out = execFileSync(process.execPath, [monorepoScript], {
        cwd: path.dirname(path.dirname(monorepoScript)),
        encoding: "utf8",
        timeout: 20_000
      })
      session.logRaw(out)
      monorepoScriptChecked = true
    }

    const projectRoot = findCoalesceProjectRoot(cwd)
    const grantedCapabilities: Array<string> = []
    if (projectRoot) {
      const app = await loadCoalesceProjectApp(projectRoot, env)
      const issues = app.validateBoot()
      const bridgeIssues = issues.filter(
        (i) =>
          i.code === "unadmitted_rpc_method" ||
          i.code === "invalid_grant_chain" ||
          i.code === "cloud_url_forbidden"
      )
      if (bridgeIssues.length > 0) {
        throw new Error(
          `Project bridge/grant check failed: ${bridgeIssues.map((i) => `${i.path}: ${i.message}`).join("; ")}`
        )
      }
      for (const g of app.options.grants ?? []) {
        for (const cap of g.capabilities) {
          if (!grantedCapabilities.includes(cap)) {
            grantedCapabilities.push(cap)
          }
        }
      }
      const purityViolations = verifyEffuseClientBundlePurity(projectRoot, [
        "@openagentsinc/coalesce/server"
      ])
      if (purityViolations.length > 0) {
        throw new Error(`Client/server boundary violations: ${purityViolations.join("; ")}`)
      }
    }

    const runtimeFingerprint = computeCoalesceRuntimeFingerprint(projectRoot ?? cwd)
    if (session.jsonOutput) {
      session.emitSuccess({
        ...(projectRoot ? { path: projectRoot } : { path: path.resolve(cwd) }),
        rpcCount: COALESCE_CONTROL_RPC_METHODS.length,
        cshm: {
          schema: COALESCE_SHM_SCHEMA_V1,
          magic: CSHM_MAGIC,
          version: CSHM_VERSION,
          headerBytes: CSHM_HEADER_BYTES,
          maxSlotBytes: CSHM_MAX_SLOT_BYTES
        },
        grantedCapabilities,
        monorepoScriptChecked,
        runtimeFingerprint
      })
    } else {
      session.printHuman(
        `Bridge OK — ${COALESCE_CONTROL_RPC_METHODS.length}/49 control RPCs + CSHM (${CSHM_HEADER_BYTES}B, v${CSHM_VERSION}, max=${CSHM_MAX_SLOT_BYTES}B) verified (fp=${runtimeFingerprint.slice(0, 12)}…).`
      )
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
