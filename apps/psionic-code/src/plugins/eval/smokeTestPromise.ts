/**
 * Promise-native `ModWorkerSupervisor` smoke & contract/rollback runner (`PLG-05`),
 * composed directly over `ModWorkerSupervisor` Promise RPCs (`0` Effect.run* / ManagedRuntime escapes).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  createModWorkerSupervisor,
  ModWorkerError,
  type ModEnvironmentProbeReport,
  type ModInvocationFailure
} from "@openagentsinc/agent/plugin/modWorker.ts"
import { createOpaqueHandleTable } from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import type { RollbackReport } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import { ModHangEvictedError } from "@openagentsinc/agent/plugin/sabHangWatchdog.ts"
import {
  ModPromiseStalledError,
  sanitizeAndFreezeHostCallPayload,
  VmHardeningViolationError
} from "@openagentsinc/agent/plugin/vmHardening.ts"
import { normalizePluginCapabilities, type PluginManifestV2 } from "../manifest.ts"
import {
  computeSyncWorkspaceTreeDigest,
  deepSubsetMatch,
  loadDeclaredSmokeArgsByTool,
  type PluginSmokeTestReport,
  type RollbackRoundTripCaseSpec,
  type RollbackRoundTripResult,
  type RunPluginSmokeTestOptions,
  type SmokeToolInvocationSummary,
  type ToolContractAssertionResult,
  type ToolContractAssertionSpec
} from "./smokeTest.ts"

function classifyPromiseModError(err: unknown): {
  readonly isHang: boolean
  readonly isStall: boolean
  readonly isHardeningViolation: boolean
  readonly cleanValidationError: boolean
  readonly detail: string
} {
  if (err instanceof ModHangEvictedError) {
    return {
      isHang: true,
      isStall: false,
      isHardeningViolation: false,
      cleanValidationError: false,
      detail: `CPU hang detected (${err.message})`
    }
  }
  if (err instanceof ModPromiseStalledError) {
    return {
      isHang: false,
      isStall: true,
      isHardeningViolation: false,
      cleanValidationError: false,
      detail: `Unresolved Promise stall detected (${err.message})`
    }
  }
  if (err instanceof VmHardeningViolationError) {
    return {
      isHang: false,
      isStall: false,
      isHardeningViolation: true,
      cleanValidationError: false,
      detail: `VM hardening violation [${err.code}]: ${err.message}`
    }
  }
  if (
    err instanceof ModWorkerError &&
    err.code === "execution_failed" &&
    err.message.trim().length > 0
  ) {
    return {
      isHang: false,
      isStall: false,
      isHardeningViolation: false,
      cleanValidationError: true,
      detail: err.message
    }
  }
  const msg = err instanceof Error ? err.message : String(err as ModInvocationFailure)
  return {
    isHang: false,
    isStall: false,
    isHardeningViolation: false,
    cleanValidationError: false,
    detail: msg
  }
}

export async function runPluginSandboxSmokeTests(
  pluginDir: string,
  manifest: PluginManifestV2,
  options: RunPluginSmokeTestOptions = {}
): Promise<PluginSmokeTestReport> {
  const resolvedDir = path.resolve(pluginDir)
  const caps = normalizePluginCapabilities(manifest.capabilities)
  if (caps.mods.length === 0) {
    return {
      passed: true,
      pluginId: manifest.pluginId,
      modsLoaded: 0,
      toolsSmokeTested: 0,
      hangsDetected: 0,
      stallsDetected: 0,
      isolationProbe: null,
      toolResults: [],
      errors: []
    }
  }

  const smokeArgsByTool = loadDeclaredSmokeArgsByTool(resolvedDir, options.smokeArgsByTool)
  const cpuSliceBudgetMs = Math.max(40, options.cpuSliceBudgetMs ?? 180)
  const supervisor = createModWorkerSupervisor({
    workspaceRoot: resolvedDir,
    cpuSliceBudgetMs,
    sampleIntervalMs: 15
  })

  try {
    let modsLoaded = 0
    let hangsDetected = 0
    let stallsDetected = 0
    let isolationProbe: ModEnvironmentProbeReport | null = null
    const toolResults: Array<SmokeToolInvocationSummary> = []
    const errors: Array<string> = []

    for (const modSlot of caps.mods) {
      const entryPath = path.join(resolvedDir, ...modSlot.entry.split("/"))
      if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) {
        errors.push(`Mod '${modSlot.id}' entry '${modSlot.entry}' does not exist on disk.`)
        continue
      }

      const modSource = fs.readFileSync(entryPath, "utf8")
      const modKey =
        caps.mods.length === 1 ? manifest.pluginId : `${manifest.pluginId}#${modSlot.id}`

      let loadedSnap: Awaited<ReturnType<typeof supervisor.registerMod>>
      try {
        loadedSnap = await supervisor.registerMod({
          pluginId: modKey,
          code: modSource
        })
      } catch (err) {
        const classified = classifyPromiseModError(err)
        if (classified.isHang) hangsDetected += 1
        if (classified.isStall) stallsDetected += 1
        errors.push(`Mod '${modSlot.id}' failed to load in sandbox: ${classified.detail}`)
        continue
      }

      modsLoaded += 1

      if (isolationProbe === null) {
        try {
          isolationProbe = await supervisor.probeModIsolation(modKey)
          const comp = isolationProbe.compartment
          if (
            isolationProbe.workerEnvKeysCount !== 0 ||
            comp.hasProcess ||
            comp.hasRequire ||
            comp.hasFs ||
            comp.hasChildProcess ||
            comp.hasFetch ||
            comp.hasWebSocket ||
            !comp.objectProtoFrozen ||
            !comp.arrayProtoFrozen
          ) {
            errors.push(`Mod '${modSlot.id}' compartment failed zero-ambient isolation invariants.`)
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          errors.push(`Mod '${modSlot.id}' failed compartment isolation probe: ${msg}`)
        }
      }

      for (const toolMeta of loadedSnap.tools) {
        const declaredSmokeArgs =
          smokeArgsByTool[toolMeta.name] ??
          smokeArgsByTool[`${modSlot.id}.${toolMeta.name}`] ??
          smokeArgsByTool[`${manifest.pluginId}.${toolMeta.name}`]

        let emptyArgsClean = false
        let emptyArgsOutcome: SmokeToolInvocationSummary["emptyArgsOutcome"] = "failed"
        let failureReason: string | undefined

        try {
          const emptyOut = await supervisor.invokeModTool({
            pluginId: modKey,
            toolName: toolMeta.name,
            args: {}
          })
          try {
            sanitizeAndFreezeHostCallPayload(emptyOut ?? null, {
              pluginId: manifest.pluginId,
              hookName: toolMeta.name
            })
            emptyArgsClean = true
            emptyArgsOutcome = "returned_clean_json"
          } catch (shapeErr) {
            failureReason = shapeErr instanceof Error ? shapeErr.message : String(shapeErr)
            errors.push(`Tool '${toolMeta.name}' returned unsafe shape on {}: ${failureReason}`)
          }
        } catch (err) {
          const cls = classifyPromiseModError(err)
          if (cls.isHang) hangsDetected += 1
          if (cls.isStall) stallsDetected += 1
          if (cls.cleanValidationError) {
            emptyArgsClean = true
            emptyArgsOutcome = "clean_validation_error"
          } else {
            failureReason = cls.detail
            errors.push(`Tool '${toolMeta.name}' failed mandatory {} smoke check: ${cls.detail}`)
          }
        }

        let smokeArgsTested = false
        let smokeArgsClean = true

        if (emptyArgsClean) {
          smokeArgsTested = declaredSmokeArgs !== undefined
          try {
            await supervisor.smokeInvokeMod({
              pluginId: modKey,
              toolName: toolMeta.name,
              ...(declaredSmokeArgs !== undefined ? { smokeArgs: declaredSmokeArgs } : {})
            })
            if (declaredSmokeArgs !== undefined) {
              const valOut = await supervisor.invokeModTool({
                pluginId: modKey,
                toolName: toolMeta.name,
                args: declaredSmokeArgs
              })
              try {
                sanitizeAndFreezeHostCallPayload(valOut ?? null, {
                  pluginId: manifest.pluginId,
                  hookName: toolMeta.name
                })
              } catch (shapeErr) {
                smokeArgsClean = false
                failureReason = shapeErr instanceof Error ? shapeErr.message : String(shapeErr)
                errors.push(
                  `Tool '${toolMeta.name}' returned non-plain payload on smoke_args: ${failureReason}`
                )
              }
            }
          } catch (err) {
            smokeArgsClean = false
            const cls = classifyPromiseModError(err)
            if (cls.isHang) hangsDetected += 1
            if (cls.isStall) stallsDetected += 1
            failureReason = cls.detail
            errors.push(`Tool '${toolMeta.name}' failed smoke_args invocation: ${cls.detail}`)
          }
        } else {
          smokeArgsClean = false
        }

        toolResults.push({
          modId: modSlot.id,
          toolName: toolMeta.name,
          description: toolMeta.description,
          hasCompensate: toolMeta.hasCompensate,
          emptyArgsClean,
          emptyArgsOutcome,
          smokeArgsTested,
          smokeArgsClean,
          ...(failureReason !== undefined ? { failureReason } : {})
        })
      }
    }

    const passed =
      errors.length === 0 &&
      hangsDetected === 0 &&
      stallsDetected === 0 &&
      modsLoaded === caps.mods.length &&
      toolResults.every((r) => r.emptyArgsClean && r.smokeArgsClean)

    return {
      passed,
      pluginId: manifest.pluginId,
      modsLoaded,
      toolsSmokeTested: toolResults.length,
      hangsDetected,
      stallsDetected,
      isolationProbe,
      toolResults,
      errors
    }
  } finally {
    await supervisor.close()
  }
}

export async function runModContractsAndRollbackChecksPromise(input: {
  readonly resolvedDir: string
  readonly manifest: PluginManifestV2
  readonly assertions: ReadonlyArray<ToolContractAssertionSpec>
  readonly diskRollbackCases: ReadonlyArray<RollbackRoundTripCaseSpec>
  readonly cpuSliceBudgetMs?: number | undefined
}): Promise<{
  readonly toolAssertions: ReadonlyArray<ToolContractAssertionResult>
  readonly rollbackRoundTrips: ReadonlyArray<RollbackRoundTripResult>
  readonly errors: ReadonlyArray<string>
}> {
  const caps = normalizePluginCapabilities(input.manifest.capabilities)
  const toolAssertions: Array<ToolContractAssertionResult> = []
  const rollbackRoundTrips: Array<RollbackRoundTripResult> = []
  const errors: Array<string> = []

  if (caps.mods.length > 0) {
    const supervisor = createModWorkerSupervisor({
      workspaceRoot: input.resolvedDir,
      cpuSliceBudgetMs: input.cpuSliceBudgetMs ?? 200
    })
    try {
      const modKeyByTool = new Map<string, string>()
      const compensatorTools: Array<{ readonly modKey: string; readonly toolName: string }> = []

      for (const modSlot of caps.mods) {
        const modPath = path.join(input.resolvedDir, ...modSlot.entry.split("/"))
        if (!fs.existsSync(modPath)) continue
        const modKey =
          caps.mods.length === 1
            ? input.manifest.pluginId
            : `${input.manifest.pluginId}#${modSlot.id}`
        try {
          const loaded = await supervisor.registerMod({
            pluginId: modKey,
            code: fs.readFileSync(modPath, "utf8")
          })
          for (const tm of loaded.tools) {
            modKeyByTool.set(tm.name, modKey)
            if (tm.hasCompensate) compensatorTools.push({ modKey, toolName: tm.name })
          }
        } catch {
          // Handled via smoke validation report
        }
      }

      for (let idx = 0; idx < input.assertions.length; idx += 1) {
        const spec = input.assertions[idx]!
        const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
        const modKey = modKeyByTool.get(spec.toolName) ?? input.manifest.pluginId
        try {
          const actual = await supervisor.invokeModTool({
            pluginId: modKey,
            toolName: spec.toolName,
            args: spec.args
          })
          if (spec.expectError) {
            errors.push(`Contract assertion '${assertionId}' expected error but succeeded.`)
            toolAssertions.push({
              assertionId,
              toolName: spec.toolName,
              passed: false,
              detail: "Expected structured error, got success."
            })
            continue
          }
          let passed = true
          let detail = "ok"
          if (
            spec.expectedEquals !== undefined &&
            JSON.stringify(actual) !== JSON.stringify(spec.expectedEquals)
          ) {
            passed = false
            detail = `Expected ${JSON.stringify(spec.expectedEquals)}, got ${JSON.stringify(actual)}`
          } else if (spec.expectedSubset && !deepSubsetMatch(actual, spec.expectedSubset)) {
            passed = false
            detail = `Output ${JSON.stringify(actual)} missing expected subset ${JSON.stringify(spec.expectedSubset)}`
          }
          if (!passed) errors.push(`Contract assertion '${assertionId}': ${detail}`)
          toolAssertions.push({ assertionId, toolName: spec.toolName, passed, detail })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (spec.expectError) {
            toolAssertions.push({
              assertionId,
              toolName: spec.toolName,
              passed: true,
              detail: `Expected error verified (${msg})`
            })
          } else {
            errors.push(`Contract assertion '${assertionId}' failed: ${msg}`)
            toolAssertions.push({
              assertionId,
              toolName: spec.toolName,
              passed: false,
              detail: msg
            })
          }
        }
      }

      const rollbackSpecsByTool = new Map(
        input.diskRollbackCases.map((rc) => [rc.toolName, rc] as const)
      )
      for (const compTool of compensatorTools) {
        const scratchWs = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-rollback-"))
        const toolKey = `${input.manifest.namespace}.${compTool.toolName}`
        try {
          const customSpec = rollbackSpecsByTool.get(compTool.toolName)
          const relFile = customSpec?.targetRelativePath ?? "workspace-state.txt"
          const fullTarget = path.join(scratchWs, ...relFile.split("/"))
          fs.mkdirSync(path.dirname(fullTarget), { recursive: true })
          fs.writeFileSync(
            fullTarget,
            customSpec?.initialFileContent ?? "baseline-content-v1\n",
            "utf8"
          )
          const preTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
          const handleTable = createOpaqueHandleTable({ workspaceRoot: scratchWs })
          const fsDesc = await supervisor.mintFsHandle(handleTable, {
            relativePath: relFile,
            permissions: ["read", "write"],
            pluginId: compTool.modKey
          })
          const callArgs = { handleId: fsDesc.handleId, ...(customSpec?.args ?? {}) }
          let fwdResult: unknown
          try {
            fwdResult = await supervisor.invokeModTool({
              pluginId: compTool.modKey,
              toolName: compTool.toolName,
              args: callArgs,
              handles: handleTable
            })
          } catch (fwdErr) {
            const msg = fwdErr instanceof Error ? fwdErr.message : String(fwdErr)
            errors.push(`Rollback round-trip failed for '${toolKey}': ${msg}`)
            rollbackRoundTrips.push({
              toolKey,
              passed: false,
              byteIdenticalAfterRollback: false,
              preTreeDigest,
              postRollbackTreeDigest: "",
              report: null,
              error: msg
            })
            continue
          }

          let compErr: string | undefined
          try {
            await supervisor.compensateModTool({
              pluginId: compTool.modKey,
              toolName: compTool.toolName,
              args: callArgs,
              forwardResult: fwdResult,
              stepIndex: 0,
              failureReason: "roundtrip_verification",
              handles: handleTable
            })
          } catch (cErr) {
            compErr = cErr instanceof Error ? cErr.message : String(cErr)
          }

          const postRollbackTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
          const byteIdentical = compErr === undefined && preTreeDigest === postRollbackTreeDigest
          const report: RollbackReport = {
            triggeredByStep: 1,
            triggerReason: "roundtrip_verification",
            restoredFiles: [],
            compensatedCalls: [
              {
                stepIndex: 0,
                toolKey,
                status: compErr === undefined ? "compensated" : "compensate_failed",
                ...(compErr !== undefined ? { error: compErr } : {})
              }
            ],
            unrollableSteps:
              compErr === undefined
                ? []
                : [{ stepIndex: 0, toolKey, reason: "compensate_failed", error: compErr }]
          }
          if (!byteIdentical) {
            const msg =
              compErr ??
              `Workspace tree digest after compensate (${postRollbackTreeDigest}) did not match pre-execution digest (${preTreeDigest}).`
            errors.push(`Rollback round-trip failed for '${toolKey}': ${msg}`)
          }
          rollbackRoundTrips.push({
            toolKey,
            passed: byteIdentical,
            byteIdenticalAfterRollback: byteIdentical,
            preTreeDigest,
            postRollbackTreeDigest,
            report
          })
        } finally {
          fs.rmSync(scratchWs, { recursive: true, force: true })
        }
      }
    } finally {
      await supervisor.close()
    }
  } else {
    for (let idx = 0; idx < input.assertions.length; idx += 1) {
      const spec = input.assertions[idx]!
      const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
      const detail = `No Tier-2 mod registered to satisfy contract assertion '${assertionId}' on '${spec.toolName}'.`
      errors.push(detail)
      toolAssertions.push({ assertionId, toolName: spec.toolName, passed: false, detail })
    }
  }

  return { toolAssertions, rollbackRoundTrips, errors }
}
