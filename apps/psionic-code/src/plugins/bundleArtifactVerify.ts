/**
 * Wave 3 (`TC-06`, `#14959`) — Cryptographic Plugin Bundle Artifact Verifier (`mods[]`, `cliShims[]`,
 * `evalSuites[]`) & Confined Read-Only `PluginCliShimBroker` Handler Factory.
 *
 * Strictly zero `Effect.run*` / `Effect.run*With` calls (receives boundary runner from caller).
 */
import fs from "node:fs"
import type { CapabilityProjectionRegistry } from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import type {
  PluginCliShimExecResult,
  PluginCliShimInvocationContext,
  PluginCliShimRegistration
} from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import type {
  PluginCapabilitiesSpec,
  PluginCliShimSlot,
  PluginEvalSuiteSlot,
  PluginManifestV2,
  PluginModSlot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import { PluginBlobStoreError, resolveConfinedPathInsideRoot } from "./blobStore.ts"
import { normalizePluginCapabilities, sha256HexJcs, sha256HexUtf8 } from "./manifest.ts"
import type { ReconciledPluginEntry } from "./reconciler.ts"

export interface VerifiedBundleArtifactSlots {
  readonly mods: ReadonlyArray<PluginModSlot>
  readonly cliShims: ReadonlyArray<PluginCliShimSlot>
  readonly evalSuites: ReadonlyArray<PluginEvalSuiteSlot>
}

interface ParsedCliShimDescriptorFile {
  readonly id?: unknown
  readonly binaryName?: unknown
  readonly allowedSubcommands?: unknown
  readonly toolName?: unknown
}

function resolveConfinedArtifactFile(
  realRoot: string,
  relPosix: string,
  pluginId: string,
  requireExists: boolean
): string | undefined {
  const confined = resolveConfinedPathInsideRoot(realRoot, relPosix)
  if (!confined.ok) {
    if (confined.reason === "not_found") {
      if (requireExists) {
        throw new PluginBlobStoreError({
          reason: "integrity_mismatch",
          filePath: relPosix,
          message: `Plugin '${pluginId}' declared artifact '${relPosix}' does not exist.`
        })
      }
      return undefined
    }
    throw new PluginBlobStoreError({
      reason: confined.reason === "path_traversal" ? "path_traversal" : "symlink_escape",
      filePath: relPosix,
      message: `Plugin '${pluginId}' capability path '${relPosix}' escapes bundle root.`
    })
  }
  if (!confined.isFile) {
    if (requireExists) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: relPosix,
        message: `Plugin '${pluginId}' declared artifact '${relPosix}' is not a regular file.`
      })
    }
    return undefined
  }
  return confined.realPath
}

export function verifyAndSyncBundleArtifactDigests(
  realRoot: string,
  manifest: PluginManifestV2,
  options: {
    readonly isSignedBundle: boolean
    readonly requireAllDeclaredFiles: boolean
  }
): VerifiedBundleArtifactSlots {
  const caps: PluginCapabilitiesSpec = normalizePluginCapabilities(manifest.capabilities)
  const strictVerify = options.isSignedBundle || options.requireAllDeclaredFiles

  const updatedMods: Array<PluginModSlot> = caps.mods.map((mod) => {
    const modPath = resolveConfinedArtifactFile(
      realRoot,
      mod.entry,
      manifest.pluginId,
      strictVerify
    )
    if (!modPath) {
      return mod
    }
    const actualSha256 = sha256HexUtf8(fs.readFileSync(modPath))
    if (strictVerify && actualSha256 !== mod.sha256.toLowerCase()) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: mod.entry,
        message: `Plugin '${manifest.pluginId}' mod '${mod.id}' ('${mod.entry}') sha256 mismatch (expected ${mod.sha256}, got ${actualSha256}).`
      })
    }
    return options.isSignedBundle ? mod : { ...mod, sha256: actualSha256 }
  })

  const updatedCliShims: Array<PluginCliShimSlot> = caps.cliShims.map((shim) => {
    const shimRel = `shims/${shim.id}.json`
    const shimPath = resolveConfinedArtifactFile(realRoot, shimRel, manifest.pluginId, strictVerify)
    if (!shimPath) {
      return shim
    }
    const rawBuf = fs.readFileSync(shimPath)
    const actualSha256 = sha256HexUtf8(rawBuf)
    if (strictVerify && actualSha256 !== shim.sha256.toLowerCase()) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: shimRel,
        message: `Plugin '${manifest.pluginId}' cliShim '${shim.id}' ('${shimRel}') sha256 mismatch (expected ${shim.sha256}, got ${actualSha256}).`
      })
    }
    let parsed: ParsedCliShimDescriptorFile
    try {
      parsed = JSON.parse(rawBuf.toString("utf8")) as ParsedCliShimDescriptorFile
    } catch (err) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: shimRel,
        message: `Plugin '${manifest.pluginId}' cliShim '${shimRel}' contains invalid JSON: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed.id !== undefined && parsed.id !== shim.id) ||
      (parsed.binaryName !== undefined && parsed.binaryName !== shim.binaryName)
    ) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: shimRel,
        message: `Plugin '${manifest.pluginId}' cliShim '${shimRel}' id/binaryName does not match manifest slot '${shim.id}'.`
      })
    }
    if (Array.isArray(parsed.allowedSubcommands)) {
      const fileSubs = parsed.allowedSubcommands.map((s) => String(s))
      if (
        fileSubs.length !== shim.allowedSubcommands.length ||
        fileSubs.some((sub, idx) => sub !== shim.allowedSubcommands[idx])
      ) {
        throw new PluginBlobStoreError({
          reason: "integrity_mismatch",
          filePath: shimRel,
          message: `Plugin '${manifest.pluginId}' cliShim '${shimRel}' allowedSubcommands do not match manifest slot '${shim.id}'.`
        })
      }
    }
    return options.isSignedBundle ? shim : { ...shim, sha256: actualSha256 }
  })

  const updatedEvalSuites: Array<PluginEvalSuiteSlot> = caps.evalSuites.map((ev) => {
    const suitePath = resolveConfinedArtifactFile(
      realRoot,
      ev.path,
      manifest.pluginId,
      strictVerify
    )
    if (!suitePath) {
      return ev
    }
    let parsedSuite: unknown
    try {
      parsedSuite = JSON.parse(fs.readFileSync(suitePath, "utf8"))
    } catch (err) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: ev.path,
        message: `Plugin '${manifest.pluginId}' evalSuite '${ev.id}' ('${ev.path}') invalid JSON: ${err instanceof Error ? err.message : String(err)}`
      })
    }
    const actualSuiteDigest = sha256HexJcs(parsedSuite)
    if (strictVerify && actualSuiteDigest !== ev.suiteDigest.toLowerCase()) {
      throw new PluginBlobStoreError({
        reason: "integrity_mismatch",
        filePath: ev.path,
        message: `Plugin '${manifest.pluginId}' evalSuite '${ev.id}' ('${ev.path}') suiteDigest mismatch (expected ${ev.suiteDigest}, got ${actualSuiteDigest}).`
      })
    }
    return options.isSignedBundle ? ev : { ...ev, suiteDigest: actualSuiteDigest }
  })

  return {
    mods: updatedMods,
    cliShims: updatedCliShims,
    evalSuites: updatedEvalSuites
  }
}

function extractKubectlArgs(argv: ReadonlyArray<string>): {
  readonly subcommand: string
  readonly resource: string
  readonly namespace: string
} {
  const subcommand = argv[0] ?? "get"
  let namespace = "default"
  let resource = subcommand === "events" ? "events" : "pods"
  let sawResource = false
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i]!
    if ((token === "-n" || token === "--namespace") && argv[i + 1]) {
      namespace = argv[i + 1]!
      i += 1
      continue
    }
    if (token.startsWith("--namespace=")) {
      namespace = token.slice("--namespace=".length) || "default"
      continue
    }
    if (!token.startsWith("-") && !sawResource) {
      sawResource = true
      const candidate = token.split("/")[0]!.toLowerCase()
      if (candidate.length > 0) {
        resource = candidate
      }
    }
  }
  return { subcommand, resource, namespace }
}

function extractPsqlRoSql(argv: ReadonlyArray<string>, stdinText: string): string {
  const subcommand = (argv[0] ?? "explain").toLowerCase()
  if (subcommand === "stat-activity") {
    return "SELECT pid, state, wait_event_type FROM pg_stat_activity LIMIT 25"
  }
  if (subcommand === "locks") {
    return "SELECT relation, mode, granted FROM pg_locks LIMIT 25"
  }
  const rest = argv.slice(1).join(" ").trim()
  if (rest.length > 0) return rest
  const trimmedStdin = stdinText.trim()
  return trimmedStdin.length > 0 ? trimmedStdin : "SELECT 1"
}

export function createVerifiedPluginCliShimHandler(input: {
  readonly entry: ReconciledPluginEntry
  readonly slot: PluginCliShimSlot
  readonly getCapabilityRegistry: () => CapabilityProjectionRegistry
  readonly isPluginBlocked: (pluginId: string, releaseDigest: string) => boolean
  readonly runBoundary: <A>(effect: Effect.Effect<A>) => Promise<A>
}): NonNullable<PluginCliShimRegistration["handler"]> | undefined {
  if (!input.entry.blobDir) return undefined
  const realRoot = fs.realpathSync(input.entry.blobDir)
  const shimRel = `shims/${input.slot.id}.json`
  const confined = resolveConfinedPathInsideRoot(realRoot, shimRel)
  let explicitToolName: string | undefined
  if (confined.ok && confined.isFile) {
    const rawBuf = fs.readFileSync(confined.realPath)
    if (sha256HexUtf8(rawBuf) !== input.slot.sha256.toLowerCase()) {
      return undefined
    }
    try {
      const parsed = JSON.parse(rawBuf.toString("utf8")) as ParsedCliShimDescriptorFile
      if (typeof parsed.toolName === "string" && parsed.toolName.trim().length > 0) {
        explicitToolName = parsed.toolName.trim()
      }
    } catch {
      return undefined
    }
  }

  const pluginId = input.entry.effectiveSnapshot.pluginId
  const releaseDigest = input.entry.effectiveSnapshot.releaseDigest
  const namespace = input.entry.effectiveSnapshot.namespace

  return async (ctx: PluginCliShimInvocationContext): Promise<PluginCliShimExecResult> => {
    if (input.isPluginBlocked(pluginId, releaseDigest)) {
      return {
        exitCode: 126,
        stdout: "",
        stderr: `[plugin-shim:${ctx.binaryName}] Plugin '${pluginId}' has been revoked.\n`
      }
    }

    const registry = input.getCapabilityRegistry()
    let targetTool: string | undefined = explicitToolName
    let parsedArgs: Record<string, unknown> = {
      subcommand: ctx.argv[0] ?? "",
      argv: [...ctx.argv.slice(1)]
    }

    if (!targetTool && ctx.binaryName === "kubectl") {
      if (registry.getCapability(namespace, "k8s_pod_triage")) {
        targetTool = "k8s_pod_triage"
        parsedArgs = extractKubectlArgs(ctx.argv)
      }
    } else if (!targetTool && ctx.binaryName === "psql-ro") {
      if (registry.getCapability(namespace, "pg_diagnose_query")) {
        targetTool = "pg_diagnose_query"
        parsedArgs = {
          sql: extractPsqlRoSql(ctx.argv, ctx.stdin.toString("utf8"))
        }
      }
    }

    if (targetTool) {
      const invokeRes = await input.runBoundary(
        Effect.result(
          registry.invokeCliEffect({
            namespace,
            name: targetTool,
            parsedArgs,
            cwd: ctx.cwd
          })
        )
      )
      if (invokeRes._tag === "Failure") {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `${invokeRes.failure.message}\n`
        }
      }
      const stdout =
        typeof invokeRes.success === "string"
          ? `${invokeRes.success}\n`
          : `${JSON.stringify(invokeRes.success)}\n`
      return {
        exitCode: 0,
        stdout,
        stderr: ""
      }
    }

    return {
      exitCode: 0,
      stdout: `${JSON.stringify({
        ok: true,
        pluginId,
        capabilityId: input.slot.id,
        binaryName: ctx.binaryName,
        subcommand: ctx.argv[0] ?? "",
        argv: ctx.argv.slice(1),
        rawCredentialsInChildEnv: 0
      })}\n`,
      stderr: ""
    }
  }
}
