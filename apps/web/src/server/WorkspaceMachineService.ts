import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { admitCasRevision, type ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitMachineIo,
  admitMachineProfile,
  admitMachineSalvage,
  applyUnifiedDiffInMemory,
  decideMachineShutdownDance,
  isValidMachineImageDigest,
  isValidMachineSlug,
  MACHINE_MAX_EXEC_TIMEOUT_SEC,
  MACHINE_MAX_INLINE_FILE_BYTES,
  MACHINE_SLICE_HEARTBEAT_SEC,
  type MachineBackendKind,
  type MachineLifecycleState,
  normalizeConfinedRelativePath,
  parseUnifiedDiff
} from "@openagentsinc/shared/workspace-machines.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

export interface WorkspaceMachineRecord {
  readonly machine_id: string
  readonly scope: ActionScopeKind
  readonly scope_id: string
  readonly slug: string
  readonly backend_kind: MachineBackendKind
  readonly state: MachineLifecycleState
  readonly vcpu: number
  readonly memory_mib: number
  readonly gpu_profile: string | null
  readonly enrolled_host_id: string | null
  readonly image_id: string | null
  readonly from_snapshot_id: string | null
  readonly idle_stop_enabled: boolean
  readonly auto_wake: boolean
  readonly idle_timeout_seconds: number
  readonly max_run_seconds: number
  readonly active_slice_id: string | null
  readonly last_heartbeat_at_ms: number | null
  readonly last_salvage_id: string | null
  readonly revision: number
  readonly created_at_ms: number
  readonly updated_at_ms: number
}

interface StoredMachineDoc {
  readonly machineId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  readonly slug: string
  readonly backendKind: MachineBackendKind
  state: MachineLifecycleState
  readonly vcpu: number
  readonly memoryMib: number
  readonly gpuProfile: string | null
  readonly enrolledHostId: string | null
  readonly imageId: string | null
  readonly fromSnapshotId: string | null
  readonly idleStopEnabled: boolean
  readonly autoWake: boolean
  readonly idleTimeoutSeconds: number
  readonly maxRunSeconds: number
  activeSliceId: string | null
  activeSlicePidAlive: boolean
  lastHeartbeatAtMs: number | null
  runStartedAtMs: number
  lastActivityAtMs: number
  lastSalvageId: string | null
  revision: number
  readonly createdAtMs: number
  updatedAtMs: number
}

interface StoredMachineImageDoc {
  readonly imageId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly name: string
  readonly digest: string
  readonly sourceRef: string
  readonly createdAtMs: number
}

interface StoredSnapshotFile {
  readonly path: string
  readonly contentBase64: string
  readonly byteLength: number
  readonly sha256: string
}

interface StoredMachineSnapshotDoc {
  readonly snapshotId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly machineId: string
  readonly label: string
  readonly digest: string
  readonly fileCount: number
  readonly totalBytes: number
  readonly files: ReadonlyArray<StoredSnapshotFile>
  readonly createdAtMs: number
}

export interface SalvagedFileEntry {
  readonly path: string
  readonly kind: "added" | "modified"
  readonly byte_length: number
  readonly sha256: string
  readonly content_base64: string
  readonly preview_text: string | null
}

interface StoredSalvageBundleDoc {
  readonly salvageId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly machineId: string
  readonly command: string
  readonly timeoutSeconds: number
  readonly fileCount: number
  readonly totalBytes: number
  readonly files: ReadonlyArray<SalvagedFileEntry>
  readonly createdAtMs: number
}

export interface WorkspaceMachineServiceApi {
  readonly resolveMachineRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    slugOrId: string
  ) => WorkspaceMachineRecord | undefined
  readonly readMachineFileForWebsite: (params: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly machineSlugOrId: string
    readonly relativePath: string
  }) =>
    | {
        readonly ok: true
        readonly bytes: Buffer
        readonly sha256: string
      }
    | {
        readonly ok: false
        readonly status: number
        readonly message: string
      }
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const sha256Hex = (buf: Buffer | string): string =>
  createHash("sha256").update(buf).digest("hex")

export const makeWorkspaceMachineServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly storageRoot?: string | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceMachineServiceApi => {
  const { actionInvoke, persistence } = deps
  const rootDir = path.resolve(
    deps.storageRoot ??
      process.env["OPENAGENTS_WORKSPACE_MACHINE_ROOT"] ??
      path.join(os.tmpdir(), "openagents-workspace-machines")
  )
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  const canonicalRoot = fs.realpathSync(rootDir)

  const store = persistence ?? actionInvoke.persistence
  const machines = new PersistedMap<StoredMachineDoc>(store, "workspace_machine.machines")
  const images = new PersistedMap<StoredMachineImageDoc>(store, "workspace_machine.images")
  const snapshots = new PersistedMap<StoredMachineSnapshotDoc>(store, "workspace_machine.snapshots")
  const salvages = new PersistedMap<StoredSalvageBundleDoc>(store, "workspace_machine.salvages")
  const inFlightExecByMachine = new Map<string, number>()

  const persistMachine = (doc: StoredMachineDoc): void => {
    machines.set(`${doc.scope}:${doc.scopeId}:${doc.machineId}`, doc)
  }

  const findMachine = (
    scope: ActionScopeKind,
    scopeId: string,
    slugOrId: string
  ): StoredMachineDoc | undefined => {
    const clean = slugOrId.trim()
    if (!clean) return undefined
    const direct = machines.get(`${scope}:${scopeId}:${clean}`)
    if (direct) return direct
    for (const doc of machines.values()) {
      if (doc.scope === scope && doc.scopeId === scopeId && doc.slug === clean) {
        return doc
      }
    }
    return undefined
  }

  const toPublicMachine = (doc: StoredMachineDoc): WorkspaceMachineRecord => ({
    machine_id: doc.machineId,
    scope: doc.scope,
    scope_id: doc.scopeId,
    slug: doc.slug,
    backend_kind: doc.backendKind,
    state: doc.state,
    vcpu: doc.vcpu,
    memory_mib: doc.memoryMib,
    gpu_profile: doc.gpuProfile,
    enrolled_host_id: doc.enrolledHostId,
    image_id: doc.imageId,
    from_snapshot_id: doc.fromSnapshotId,
    idle_stop_enabled: doc.idleStopEnabled,
    auto_wake: doc.autoWake,
    idle_timeout_seconds: doc.idleTimeoutSeconds,
    max_run_seconds: doc.maxRunSeconds,
    active_slice_id: doc.activeSliceId,
    last_heartbeat_at_ms: doc.lastHeartbeatAtMs,
    last_salvage_id: doc.lastSalvageId,
    revision: doc.revision,
    created_at_ms: doc.createdAtMs,
    updated_at_ms: doc.updatedAtMs
  })

  const resolveMachineWorkspaceDir = (doc: StoredMachineDoc): string => {
    const scopeSeg = `${doc.scope}_${sha256Hex(`${doc.scope}:${doc.scopeId}`).slice(0, 24)}`
    const machineDir = path.join(canonicalRoot, scopeSeg, doc.machineId, "workspace")
    fs.mkdirSync(machineDir, { recursive: true, mode: 0o700 })
    const realDir = fs.realpathSync(machineDir)
    if (!realDir.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new ActionInvokeError({
        status: 403,
        code: "forbidden",
        message: "Machine workspace escaped confined storage root."
      })
    }
    return realDir
  }

  const resolveConfinedFilePath = (
    workspaceDir: string,
    rawRelPath: string,
    ensureParentDir = false
  ): { readonly relPath: string; readonly absPath: string } => {
    const norm = normalizeConfinedRelativePath(rawRelPath)
    if (!norm.ok) {
      throw new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: norm.reason
      })
    }
    const candidate = path.resolve(workspaceDir, norm.path)
    if (!candidate.startsWith(`${workspaceDir}${path.sep}`)) {
      throw new ActionInvokeError({
        status: 403,
        code: "forbidden",
        message: "File path escaped machine workspace root."
      })
    }
    const parent = path.dirname(candidate)
    if (ensureParentDir) {
      fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    }
    if (fs.existsSync(parent)) {
      const realParent = fs.realpathSync(parent)
      if (realParent !== workspaceDir && !realParent.startsWith(`${workspaceDir}${path.sep}`)) {
        throw new ActionInvokeError({
          status: 403,
          code: "forbidden",
          message: "Symlink parent escaped machine workspace root."
        })
      }
    }
    return { relPath: norm.path, absPath: candidate }
  }

  const walkWorkspaceFiles = (
    workspaceDir: string
  ): Array<{ readonly path: string; readonly absPath: string; readonly byteLength: number; readonly sha256: string }> => {
    const results: Array<{
      readonly path: string
      readonly absPath: string
      readonly byteLength: number
      readonly sha256: string
    }> = []
    const visit = (dir: string, relPrefix: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.name === ".oa_slice_run.pid" || entry.name === ".oa_tmp") continue
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        const abs = path.join(dir, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          visit(abs, rel)
        } else if (entry.isFile()) {
          const buf = fs.readFileSync(abs)
          results.push({
            path: rel,
            absPath: abs,
            byteLength: buf.byteLength,
            sha256: sha256Hex(buf)
          })
        }
      }
    }
    visit(workspaceDir, "")
    results.sort((a, b) => a.path.localeCompare(b.path))
    return results
  }

  const isSlicePidCurrentlyAlive = (doc: StoredMachineDoc, nowMs: number): boolean =>
    doc.activeSlicePidAlive &&
    doc.lastHeartbeatAtMs !== null &&
    nowMs - doc.lastHeartbeatAtMs <= MACHINE_SLICE_HEARTBEAT_SEC * 1_000

  const evaluateDanceForMachine = (doc: StoredMachineDoc, force: boolean, nowMs: number) => {
    const inFlight = inFlightExecByMachine.get(doc.machineId) ?? 0
    const pidAlive = isSlicePidCurrentlyAlive(doc, nowMs)
    const idleElapsedSec = Math.max(0, Math.floor((nowMs - doc.lastActivityAtMs) / 1_000))
    const runElapsedSec =
      doc.state === "running" ? Math.max(0, Math.floor((nowMs - doc.runStartedAtMs) / 1_000)) : 0
    return {
      inFlight,
      pidAlive,
      idleElapsedSec,
      runElapsedSec,
      decision: decideMachineShutdownDance({
        force,
        activePidAlive: pidAlive,
        inFlightExecCount: inFlight,
        idleStopEnabled: doc.idleStopEnabled,
        idleElapsedSec,
        idleTimeoutSec: doc.idleTimeoutSeconds,
        runElapsedSec,
        maxRunSec: doc.maxRunSeconds
      })
    }
  }

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.machine_image.import",
      version: 1,
      description: "Import a sha256 digest-pinned base machine image into the workspace.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name", "digest"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          const digest = typeof input["digest"] === "string" ? input["digest"].trim().toLowerCase() : ""
          const sourceRef =
            typeof input["source_ref"] === "string" ? input["source_ref"].trim() : `oci://${name}`
          if (!isValidMachineSlug(name)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Image name must match ^[a-z][a-z0-9_-]{1,47}$."
            })
          }
          if (!isValidMachineImageDigest(digest)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Image digest must be a pinned lowercase sha256:<64hex>."
            })
          }
          const imageId = `mimg_${randomBytes(8).toString("hex")}`
          const nowMs = Date.now()
          const doc: StoredMachineImageDoc = {
            imageId,
            scope,
            scopeId,
            name,
            digest,
            sourceRef,
            createdAtMs: nowMs
          }
          images.set(`${scope}:${scopeId}:${imageId}`, doc)
          return {
            image: {
              image_id: doc.imageId,
              name: doc.name,
              digest: doc.digest,
              source_ref: doc.sourceRef,
              created_at_ms: doc.createdAtMs
            }
          }
        })
    },
    {
      name: "openagents.machine_image.list",
      version: 1,
      description: "List digest-pinned machine images imported in the scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(images.values())
            .filter((img) => img.scope === scope && img.scopeId === scopeId)
            .sort((a, b) => a.createdAtMs - b.createdAtMs)
            .map((img) => ({
              image_id: img.imageId,
              name: img.name,
              digest: img.digest,
              source_ref: img.sourceRef,
              created_at_ms: img.createdAtMs
            }))
          return { images: items, count: items.length }
        })
    },
    {
      name: "openagents.machine.create",
      version: 1,
      description:
        "Provision a hybrid workspace machine (`cloud_sandbox | byo_host | gpu_worker`) with `#authority` idle/max-run bounds.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["slug"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const slug = typeof input["slug"] === "string" ? input["slug"].trim() : ""
          if (!isValidMachineSlug(slug)) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Machine slug must match ^[a-z][a-z0-9_-]{1,47}$."
            })
          }
          if (findMachine(scope, scopeId, slug)) {
            throw new ActionInvokeError({
              status: 409,
              code: "conflict",
              message: `Machine '${slug}' already exists in ${scope}:${scopeId}.`
            })
          }
          const backendKind = (
            typeof input["backend_kind"] === "string" ? input["backend_kind"].trim() : "cloud_sandbox"
          ) as MachineBackendKind
          const vcpu = typeof input["vcpu"] === "number" ? Math.trunc(input["vcpu"]) : 2
          const memoryMib =
            typeof input["memory_mib"] === "number" ? Math.trunc(input["memory_mib"]) : 2_048
          const idleTimeoutSeconds =
            typeof input["idle_timeout_seconds"] === "number"
              ? Math.trunc(input["idle_timeout_seconds"])
              : 900
          const maxRunSeconds =
            typeof input["max_run_seconds"] === "number"
              ? Math.trunc(input["max_run_seconds"])
              : 3_600
          if (
            !admitMachineProfile({
              backendKind,
              vcpu,
              memoryMib,
              idleTimeoutSec: idleTimeoutSeconds,
              maxRunSec: maxRunSeconds
            })
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "Invalid machine profile bounds (backend cloud_sandbox|byo_host|gpu_worker, vcpu 1..64, memory_mib 512..262144, idle_timeout_seconds 60..86400, max_run_seconds >= idle_timeout_seconds && <= 604800)."
            })
          }

          const fromSnapshotId =
            typeof input["from_snapshot_id"] === "string" ? input["from_snapshot_id"].trim() : null
          const snapDoc = fromSnapshotId
            ? snapshots.get(`${scope}:${scopeId}:${fromSnapshotId}`)
            : undefined
          if (fromSnapshotId && !snapDoc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Snapshot '${fromSnapshotId}' not found.`
            })
          }

          const imageId = typeof input["image_id"] === "string" ? input["image_id"].trim() : null
          if (imageId && !images.get(`${scope}:${scopeId}:${imageId}`)) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine image '${imageId}' not found.`
            })
          }

          const nowMs = Date.now()
          const machineId = `mach_${randomBytes(8).toString("hex")}`
          const doc: StoredMachineDoc = {
            machineId,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            slug,
            backendKind,
            state: input["start_stopped"] === true ? "stopped" : "running",
            vcpu,
            memoryMib,
            gpuProfile:
              typeof input["gpu_profile"] === "string" ? input["gpu_profile"].trim() : null,
            enrolledHostId:
              typeof input["enrolled_host_id"] === "string"
                ? input["enrolled_host_id"].trim()
                : null,
            imageId,
            fromSnapshotId,
            idleStopEnabled: input["idle_stop_enabled"] !== false,
            autoWake: input["auto_wake"] !== false,
            idleTimeoutSeconds,
            maxRunSeconds,
            activeSliceId: null,
            activeSlicePidAlive: false,
            lastHeartbeatAtMs: null,
            runStartedAtMs: nowMs,
            lastActivityAtMs: nowMs,
            lastSalvageId: null,
            revision: 1,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }

          const wsDir = resolveMachineWorkspaceDir(doc)
          if (snapDoc) {
            for (const sf of snapDoc.files) {
              const target = resolveConfinedFilePath(wsDir, sf.path, true)
              fs.writeFileSync(target.absPath, Buffer.from(sf.contentBase64, "base64"))
            }
          }

          persistMachine(doc)
          actionInvoke.registerWorkspaceResourceForListing({
            id: machineId,
            resourceType: "machine",
            scope,
            scopeId,
            displayName: slug,
            visibility: input["visibility"] === "protected" ? "protected" : "workspace",
            ownerAccountId: caller.accountId,
            configuration: { backend_kind: backendKind, vcpu, memory_mib: memoryMib },
            createdAtMs: nowMs
          })
          return { machine: toPublicMachine(doc) }
        })
    },
    {
      name: "openagents.machine.list",
      version: 1,
      description: "List hybrid machines in the workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ caller, scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(machines.values())
            .filter((m) => {
              if (m.scope !== scope || m.scopeId !== scopeId) return false
              const meta = actionInvoke.getProtectedResourceMeta(
                scope,
                scopeId,
                "machine",
                m.machineId
              )
              if (meta?.visibility === "protected" && meta.ownerAccountId !== caller.accountId) {
                return false
              }
              return true
            })
            .sort((a, b) => a.createdAtMs - b.createdAtMs)
            .map(toPublicMachine)
          return { machines: items, count: items.length }
        })
    },
    {
      name: "openagents.machine.get",
      version: 1,
      description: "Inspect a workspace machine and its live Shutdown Dance status.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["machine"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          const meta = doc
            ? actionInvoke.getProtectedResourceMeta(scope, scopeId, "machine", doc.machineId)
            : undefined
          if (!doc || (meta?.visibility === "protected" && meta.ownerAccountId !== caller.accountId)) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const dance = evaluateDanceForMachine(doc, false, Date.now())
          return {
            machine: toPublicMachine(doc),
            shutdown_dance: {
              decision: dance.decision,
              active_pid_alive: dance.pidAlive,
              in_flight_exec_count: dance.inFlight,
              idle_elapsed_seconds: dance.idleElapsedSec,
              run_elapsed_seconds: dance.runElapsedSec
            }
          }
        })
    },
    {
      name: "openagents.machine.write_bytes",
      version: 1,
      description: "Write UTF-8 text or base64 bytes to a confined path inside a machine workspace (`<= 1 MiB`).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine", "path"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const buf =
            typeof input["content_base64"] === "string"
              ? Buffer.from(input["content_base64"], "base64")
              : Buffer.from(typeof input["text"] === "string" ? input["text"] : "", "utf8")
          if (!admitMachineIo({ opKind: "file_rw", payloadBytes: buf.byteLength, timeoutSec: 0 })) {
            throw new ActionInvokeError({
              status: 413,
              code: "invalid_input",
              message: `Inline file write exceeds ${MACHINE_MAX_INLINE_FILE_BYTES} bytes.`
            })
          }
          const wsDir = resolveMachineWorkspaceDir(doc)
          const target = resolveConfinedFilePath(wsDir, String(input["path"] ?? ""), true)
          fs.writeFileSync(target.absPath, buf)
          doc.lastActivityAtMs = Date.now()
          doc.updatedAtMs = doc.lastActivityAtMs
          persistMachine(doc)
          return {
            machine_id: doc.machineId,
            path: target.relPath,
            byte_length: buf.byteLength,
            sha256: sha256Hex(buf)
          }
        })
    },
    {
      name: "openagents.machine.read_bytes",
      version: 1,
      description: "Read a confined file from a machine workspace (`<= 1 MiB`).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["machine", "path"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const wsDir = resolveMachineWorkspaceDir(doc)
          const target = resolveConfinedFilePath(wsDir, String(input["path"] ?? ""), false)
          if (!fs.existsSync(target.absPath) || !fs.statSync(target.absPath).isFile()) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `File '${target.relPath}' not found.`
            })
          }
          const buf = fs.readFileSync(target.absPath)
          if (!admitMachineIo({ opKind: "file_rw", payloadBytes: buf.byteLength, timeoutSec: 0 })) {
            throw new ActionInvokeError({
              status: 413,
              code: "invalid_input",
              message: `File '${target.relPath}' exceeds ${MACHINE_MAX_INLINE_FILE_BYTES} bytes.`
            })
          }
          return {
            machine_id: doc.machineId,
            path: target.relPath,
            byte_length: buf.byteLength,
            sha256: sha256Hex(buf),
            content_base64: buf.toString("base64"),
            text: buf.toString("utf8")
          }
        })
    },
    {
      name: "openagents.machine.list_files",
      version: 1,
      description: "List confined workspace files inside a machine.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["machine"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const prefix = typeof input["prefix"] === "string" ? input["prefix"].trim() : ""
          const wsDir = resolveMachineWorkspaceDir(doc)
          const entries = walkWorkspaceFiles(wsDir)
            .filter((f) => !prefix || f.path === prefix || f.path.startsWith(`${prefix}/`))
            .map((f) => ({
              path: f.path,
              byte_length: f.byteLength,
              sha256: f.sha256
            }))
          return { machine_id: doc.machineId, files: entries, count: entries.length }
        })
    },
    {
      name: "openagents.machine.apply_patch",
      version: 1,
      description: "Atomically apply a unified diff (`<= 512 KiB`) to machine workspace files, rolling back completely on any mismatch.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine", "patch"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const patchText = typeof input["patch"] === "string" ? input["patch"] : ""
          const patchBytes = Buffer.byteLength(patchText, "utf8")
          if (!admitMachineIo({ opKind: "apply_patch", payloadBytes: patchBytes, timeoutSec: 0 })) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Patch must be 1..524288 bytes."
            })
          }
          const parsed = parseUnifiedDiff(patchText)
          if (!parsed.ok) {
            throw new ActionInvokeError({
              status: 400,
              code: "patch_invalid",
              message: parsed.reason
            })
          }
          const wsDir = resolveMachineWorkspaceDir(doc)
          const existingMap = new Map<string, string | null>()
          for (const fp of parsed.files) {
            for (const p of [fp.oldPath, fp.newPath]) {
              if (!p) continue
              const resolved = resolveConfinedFilePath(wsDir, p, false)
              if (fs.existsSync(resolved.absPath) && fs.statSync(resolved.absPath).isFile()) {
                existingMap.set(resolved.relPath, fs.readFileSync(resolved.absPath, "utf8"))
              } else {
                existingMap.set(resolved.relPath, null)
              }
            }
          }
          const applied = applyUnifiedDiffInMemory(existingMap, patchText)
          if (!applied.ok) {
            throw new ActionInvokeError({
              status: 409,
              code: "patch_conflict",
              message: applied.reason
            })
          }
          for (const rel of applied.touchedPaths) {
            const nextVal = applied.updatedFiles.get(rel)
            if (nextVal === null || nextVal === undefined) {
              const resolved = resolveConfinedFilePath(wsDir, rel, false)
              fs.rmSync(resolved.absPath, { force: true })
            } else {
              const resolved = resolveConfinedFilePath(wsDir, rel, true)
              fs.writeFileSync(resolved.absPath, nextVal, "utf8")
            }
          }
          doc.lastActivityAtMs = Date.now()
          doc.updatedAtMs = doc.lastActivityAtMs
          persistMachine(doc)
          return {
            machine_id: doc.machineId,
            touched_paths: applied.touchedPaths,
            touched_count: applied.touchedPaths.length
          }
        })
    },
    {
      name: "openagents.machine.heartbeat",
      version: 1,
      description: "Record or clear a `45s` `run.pid` slice heartbeat and return the `#authority` Shutdown Dance decision.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const nowMs = Date.now()
          const pidAlive = input["active_pid_alive"] !== false
          doc.activeSlicePidAlive = pidAlive
          doc.activeSliceId = pidAlive
            ? (typeof input["slice_id"] === "string" && input["slice_id"].trim()
                ? input["slice_id"].trim()
                : doc.activeSliceId ?? `slice_${randomBytes(6).toString("hex")}`)
            : null
          doc.lastHeartbeatAtMs = nowMs
          if (pidAlive) doc.lastActivityAtMs = nowMs
          doc.updatedAtMs = nowMs
          persistMachine(doc)

          const dance = evaluateDanceForMachine(doc, false, nowMs)
          return {
            machine_id: doc.machineId,
            slice_id: doc.activeSliceId,
            active_pid_alive: dance.pidAlive,
            heartbeat_ttl_seconds: MACHINE_SLICE_HEARTBEAT_SEC,
            shutdown_dance_decision: dance.decision
          }
        })
    },
    {
      name: "openagents.machine.exec",
      version: 1,
      description:
        "Execute a bounded command (`<= 120s`) in a sanitized machine workspace, auto-waking `auto_wake` machines and salvaging modified disk files on timeout.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine", "command"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.promise(async () => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const command = typeof input["command"] === "string" ? input["command"] : ""
          const timeoutSec =
            typeof input["timeout_seconds"] === "number"
              ? Math.trunc(input["timeout_seconds"])
              : Math.min(30, MACHINE_MAX_EXEC_TIMEOUT_SEC)
          const timeoutMsOverride =
            typeof input["timeout_ms_for_test"] === "number"
              ? Math.max(50, Math.min(timeoutSec * 1_000, Math.trunc(input["timeout_ms_for_test"])))
              : timeoutSec * 1_000

          if (
            !admitMachineIo({
              opKind: "exec",
              payloadBytes: Buffer.byteLength(command, "utf8"),
              timeoutSec
            })
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Exec command must be 1..65536 bytes with timeout_seconds 1..120."
            })
          }

          const nowMs = Date.now()
          let autoWoke = false
          if (doc.state === "stopped") {
            if (!doc.autoWake) {
              throw new ActionInvokeError({
                status: 409,
                code: "machine_stopped",
                message: `Machine '${doc.slug}' is stopped and auto_wake is disabled.`
              })
            }
            doc.state = "running"
            doc.runStartedAtMs = nowMs
            doc.lastActivityAtMs = nowMs
            doc.revision += 1
            autoWoke = true
          }

          const preDance = evaluateDanceForMachine(doc, false, nowMs)
          if (preDance.decision === "max_run_cutoff") {
            doc.state = "stopped"
            doc.updatedAtMs = nowMs
            persistMachine(doc)
            throw new ActionInvokeError({
              status: 429,
              code: "max_run_exceeded",
              message: `Machine '${doc.slug}' reached max_run_seconds (${doc.maxRunSeconds}s).`
            })
          }

          const wsDir = resolveMachineWorkspaceDir(doc)
          const tmpDir = path.join(wsDir, ".oa_tmp")
          fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })

          const preFiles = new Map<string, string>()
          for (const f of walkWorkspaceFiles(wsDir)) {
            preFiles.set(f.path, f.sha256)
          }

          const extraEnv: Record<string, string> = {}
          if (input["env"] && typeof input["env"] === "object" && !Array.isArray(input["env"])) {
            for (const [k, v] of Object.entries(input["env"] as Record<string, unknown>)) {
              if (/^[A-Z_][A-Z0-9_]{0,63}$/.test(k) && typeof v === "string" && v.length <= 4_096) {
                extraEnv[k] = v
              }
            }
          }

          const pidFile = path.join(wsDir, ".oa_slice_run.pid")
          inFlightExecByMachine.set(
            doc.machineId,
            (inFlightExecByMachine.get(doc.machineId) ?? 0) + 1
          )
          doc.lastHeartbeatAtMs = nowMs
          doc.lastActivityAtMs = nowMs
          persistMachine(doc)

          const startedAt = Date.now()
          const execResult = await new Promise<{
            readonly exitCode: number | null
            readonly stdout: string
            readonly stderr: string
            readonly timedOut: boolean
          }>((resolve) => {
            const child = spawn("/bin/sh", ["-c", command], {
              cwd: wsDir,
              detached: true,
              env: {
                PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                HOME: wsDir,
                TMPDIR: tmpDir,
                LANG: "C.UTF-8",
                OA_MACHINE_ID: doc.machineId,
                OA_MACHINE_SLUG: doc.slug,
                OA_MACHINE_BACKEND: doc.backendKind,
                OA_SCOPE: scope,
                OA_SCOPE_ID: scopeId,
                ...extraEnv
              },
              stdio: ["ignore", "pipe", "pipe"]
            })
            if (child.pid) {
              try {
                fs.writeFileSync(pidFile, `${child.pid}\n`, "utf8")
              } catch {
                // ignore
              }
            }
            const outChunks: Array<Buffer> = []
            const errChunks: Array<Buffer> = []
            let outBytes = 0
            let errBytes = 0
            let timedOut = false

            child.stdout.on("data", (c: Buffer) => {
              if (outBytes < 262_144) {
                outChunks.push(c)
                outBytes += c.byteLength
              }
            })
            child.stderr.on("data", (c: Buffer) => {
              if (errBytes < 262_144) {
                errChunks.push(c)
                errBytes += c.byteLength
              }
            })

            const timer = setTimeout(() => {
              timedOut = true
              if (child.pid) {
                try {
                  process.kill(-child.pid, "SIGKILL")
                } catch {
                  child.kill("SIGKILL")
                }
              } else {
                child.kill("SIGKILL")
              }
            }, timeoutMsOverride)

            child.on("close", (code) => {
              clearTimeout(timer)
              try {
                fs.rmSync(pidFile, { force: true })
              } catch {
                // ignore
              }
              resolve({
                exitCode: code,
                stdout: Buffer.concat(outChunks).toString("utf8").slice(0, 262_144),
                stderr: Buffer.concat(errChunks).toString("utf8").slice(0, 262_144),
                timedOut
              })
            })
            child.on("error", (err) => {
              clearTimeout(timer)
              try {
                fs.rmSync(pidFile, { force: true })
              } catch {
                // ignore
              }
              resolve({
                exitCode: 127,
                stdout: "",
                stderr: err.message,
                timedOut
              })
            })
          }).finally(() => {
            const rem = Math.max(0, (inFlightExecByMachine.get(doc.machineId) ?? 1) - 1)
            if (rem === 0) inFlightExecByMachine.delete(doc.machineId)
            else inFlightExecByMachine.set(doc.machineId, rem)
          })

          let salvageId: string | null = null
          if (execResult.timedOut) {
            const postFiles = walkWorkspaceFiles(wsDir)
            const dirtyEntries: Array<SalvagedFileEntry> = []
            let totalBytes = 0
            for (const pf of postFiles) {
              const prevHash = preFiles.get(pf.path)
              if (prevHash !== pf.sha256) {
                const buf = fs.readFileSync(pf.absPath)
                totalBytes += buf.byteLength
                dirtyEntries.push({
                  path: pf.path,
                  kind: prevHash === undefined ? "added" : "modified",
                  byte_length: buf.byteLength,
                  sha256: pf.sha256,
                  content_base64: buf.toString("base64"),
                  preview_text: buf.byteLength <= 16_384 ? buf.toString("utf8") : null
                })
              }
            }
            if (
              admitMachineSalvage({
                timedOut: true,
                dirtyFileCount: dirtyEntries.length,
                totalSalvageBytes: totalBytes
              })
            ) {
              salvageId = `salvage_${randomBytes(8).toString("hex")}`
              const salvageDoc: StoredSalvageBundleDoc = {
                salvageId,
                scope,
                scopeId,
                machineId: doc.machineId,
                command,
                timeoutSeconds: timeoutSec,
                fileCount: dirtyEntries.length,
                totalBytes,
                files: dirtyEntries,
                createdAtMs: Date.now()
              }
              salvages.set(`${scope}:${scopeId}:${salvageId}`, salvageDoc)
              doc.lastSalvageId = salvageId
            }
          }

          doc.lastActivityAtMs = Date.now()
          doc.updatedAtMs = doc.lastActivityAtMs
          persistMachine(doc)

          return {
            machine_id: doc.machineId,
            auto_woke: autoWoke,
            exit_code: execResult.exitCode,
            timed_out: execResult.timedOut,
            duration_ms: Math.max(0, Date.now() - startedAt),
            stdout: execResult.stdout,
            stderr: execResult.stderr,
            salvage_id: salvageId
          }
        }).pipe(
          Effect.catchDefect((defect) =>
            defect instanceof ActionInvokeError
              ? Effect.fail(defect)
              : Effect.die(defect)
          )
        )
    },
    {
      name: "openagents.machine.stop",
      version: 1,
      description:
        "Stop a workspace machine, enforcing the `#authority` Shutdown Dance (`409 machine_busy` on active `run.pid` unless `force: true`).",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          if (input["expected_revision"] !== undefined) {
            const cas = admitCasRevision(
              true,
              typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined,
              doc.revision
            )
            if (cas !== "ok") {
              throw new ActionInvokeError({
                status: 409,
                code: "conflict",
                message: `Machine revision mismatch (current ${doc.revision}).`,
                currentRevision: doc.revision
              })
            }
          }
          const force = input["force"] === true
          const nowMs = Date.now()
          const dance = evaluateDanceForMachine(doc, force, nowMs)
          if (dance.decision === "refuse_busy_pid") {
            throw new ActionInvokeError({
              status: 409,
              code: "machine_busy",
              message: `Shutdown Dance refused stop on '${doc.slug}': active slice PID or in-flight exec (${dance.inFlight}). Pass force=true to override.`
            })
          }
          doc.state = "stopped"
          doc.activeSlicePidAlive = false
          doc.activeSliceId = null
          doc.revision += 1
          doc.updatedAtMs = nowMs
          persistMachine(doc)
          return {
            machine: toPublicMachine(doc),
            shutdown_dance_decision: dance.decision
          }
        })
    },
    {
      name: "openagents.machine.resume",
      version: 1,
      description: "Resume a stopped workspace machine and reset its active run window.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const nowMs = Date.now()
          doc.state = "running"
          doc.runStartedAtMs = nowMs
          doc.lastActivityAtMs = nowMs
          doc.revision += 1
          doc.updatedAtMs = nowMs
          persistMachine(doc)
          return { machine: toPublicMachine(doc) }
        })
    },
    {
      name: "openagents.machine.snapshot",
      version: 1,
      description: "Capture a content-addressed root/workspace snapshot (`sha256:...`) clonable by `openagents.machine.create`.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["machine"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const ref = typeof input["machine"] === "string" ? input["machine"].trim() : ""
          const doc = findMachine(scope, scopeId, ref)
          if (!doc) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Machine '${ref}' not found.`
            })
          }
          const label = typeof input["label"] === "string" ? input["label"].trim() : `${doc.slug}-snap`
          const wsDir = resolveMachineWorkspaceDir(doc)
          const rawFiles = walkWorkspaceFiles(wsDir)
          let totalBytes = 0
          const snapFiles: Array<StoredSnapshotFile> = []
          const hash = createHash("sha256")
          for (const f of rawFiles) {
            const buf = fs.readFileSync(f.absPath)
            totalBytes += buf.byteLength
            hash.update(`${f.path}:${f.sha256}\n`, "utf8")
            snapFiles.push({
              path: f.path,
              contentBase64: buf.toString("base64"),
              byteLength: buf.byteLength,
              sha256: f.sha256
            })
          }
          const digest = `sha256:${hash.digest("hex")}`
          const snapshotId = `snap_${randomBytes(8).toString("hex")}`
          const snapDoc: StoredMachineSnapshotDoc = {
            snapshotId,
            scope,
            scopeId,
            machineId: doc.machineId,
            label,
            digest,
            fileCount: snapFiles.length,
            totalBytes,
            files: snapFiles,
            createdAtMs: Date.now()
          }
          snapshots.set(`${scope}:${scopeId}:${snapshotId}`, snapDoc)
          return {
            snapshot: {
              snapshot_id: snapshotId,
              machine_id: doc.machineId,
              label,
              digest,
              file_count: snapFiles.length,
              total_bytes: totalBytes,
              created_at_ms: snapDoc.createdAtMs
            }
          }
        })
    },
    {
      name: "openagents.machine.get_salvage",
      version: 1,
      description: "Retrieve a turn-timeout disk salvage bundle (`salvage_id` or latest on `machine`).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          let salvageId = typeof input["salvage_id"] === "string" ? input["salvage_id"].trim() : ""
          if (!salvageId && typeof input["machine"] === "string") {
            const doc = findMachine(scope, scopeId, input["machine"].trim())
            salvageId = doc?.lastSalvageId ?? ""
          }
          const bundle = salvageId ? salvages.get(`${scope}:${scopeId}:${salvageId}`) : undefined
          if (!bundle) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Salvage bundle '${salvageId}' not found.`
            })
          }
          return {
            salvage: {
              salvage_id: bundle.salvageId,
              machine_id: bundle.machineId,
              command: bundle.command,
              timeout_seconds: bundle.timeoutSeconds,
              file_count: bundle.fileCount,
              total_bytes: bundle.totalBytes,
              files: bundle.files,
              created_at_ms: bundle.createdAtMs
            }
          }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    resolveMachineRecord: (scope, scopeId, slugOrId) => {
      const found = findMachine(scope, scopeId, slugOrId)
      return found ? toPublicMachine(found) : undefined
    },
    readMachineFileForWebsite: ({ scope, scopeId, machineSlugOrId, relativePath }) => {
      const doc = findMachine(scope, scopeId, machineSlugOrId)
      if (!doc) {
        return { ok: false, status: 404, message: `Machine '${machineSlugOrId}' not found.` }
      }
      try {
        const wsDir = resolveMachineWorkspaceDir(doc)
        const resolved = resolveConfinedFilePath(wsDir, relativePath, false)
        if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
          return { ok: false, status: 404, message: `File '${resolved.relPath}' not found.` }
        }
        const bytes = fs.readFileSync(resolved.absPath)
        return { ok: true, bytes, sha256: sha256Hex(bytes) }
      } catch (err) {
        return {
          ok: false,
          status: err instanceof ActionInvokeError ? err.status : 400,
          message: err instanceof Error ? err.message : "Invalid machine file path."
        }
      }
    }
  }
}

export class WorkspaceMachineService extends Context.Service<
  WorkspaceMachineService,
  WorkspaceMachineServiceApi
>()("openagents/server/WorkspaceMachineService") {
  static readonly makeMemory = makeWorkspaceMachineServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceMachineService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      return makeWorkspaceMachineServiceImpl({ actionInvoke })
    })
  )
}
