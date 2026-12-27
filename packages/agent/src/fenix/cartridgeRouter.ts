/**
 * Fenix Tier-1 Bundled `PMW1` WASI Cartridge Router (`cartridgeRouter.ts`, `#15112`).
 *
 * Routes Zeratul and agent tool invocations cleanly across all 5 compiled `wasm32-wasi`
 * cartridges (`jq.wasm`, `rg.wasm`, `sqlite3.wasm`, `tree-sitter.wasm`, `psionic-rc.wasm`)
 * with mandatory pinned SHA-256 verification and deny-by-default `ro:`/`rw:` `FenixNamespace`
 * enforcement over `FenixCowfsWorkspace`.
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import { FenixCowfsWorkspace } from "./fenixCowfs.ts"
import { FenixNamespace } from "./fenixPolicy.ts"
import {
  DEFAULT_FENIX_WASI_BUDGETS,
  FENIX_TIER1_CARTRIDGE_CATALOG,
  type FenixWasiDualBudgets
} from "./pluginUnification.ts"
import {
  FenixWasiModuleCache,
  FenixWasiRuntime,
  type FenixWasiRunResult
} from "./wasiRunner.ts"

export type FenixBundledCartridgeId =
  | "jq.wasm"
  | "rg.wasm"
  | "sqlite3.wasm"
  | "tree-sitter.wasm"
  | "psionic-rc.wasm"

export const FENIX_BUNDLED_CARTRIDGE_IDS: ReadonlyArray<FenixBundledCartridgeId> = [
  "psionic-rc.wasm",
  "jq.wasm",
  "rg.wasm",
  "sqlite3.wasm",
  "tree-sitter.wasm"
]

export interface FenixCartridgeRouteRequest {
  readonly cartridge: FenixBundledCartridgeId
  readonly args: ReadonlyArray<string>
  readonly workspace: FenixCowfsWorkspace
  readonly namespace: FenixNamespace
  readonly branchId?: string | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly budgets?: FenixWasiDualBudgets | undefined
  readonly signal?: AbortSignal | undefined
  readonly dumpOnTrap?: boolean | undefined
  readonly secretValues?: ReadonlyArray<string> | undefined
  readonly cartridgeDir?: string | undefined
}

const PINNED_SHA_BY_ID: ReadonlyMap<string, string> = new Map(
  FENIX_TIER1_CARTRIDGE_CATALOG.map((entry) => [entry.id, entry.sha256])
)

/**
 * Resolves the on-disk `.wasm` binary for a bundled Fenix Tier-1 cartridge under
 * `runtime/local/fenix/cartridges/` (or an explicit `cartridgeDir` override).
 */
export function resolveBundledFenixCartridgePath(
  cartridge: FenixBundledCartridgeId,
  cartridgeDir?: string | undefined
): string {
  const candidates = [
    ...(cartridgeDir ? [path.resolve(cartridgeDir, cartridge)] : []),
    path.resolve(import.meta.dirname, "../../../../runtime/local/fenix/cartridges", cartridge),
    path.resolve(process.cwd(), "runtime/local/fenix/cartridges", cartridge)
  ]
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand
  }
  throw new Error(`fenix_cartridge_not_found: ${cartridge} (searched ${candidates.join(", ")})`)
}

export function getPinnedFenixCartridgeSha256(cartridge: FenixBundledCartridgeId): string {
  const sha = PINNED_SHA_BY_ID.get(cartridge)
  if (!sha) {
    throw new Error(`fenix_cartridge_unpinned: ${cartridge}`)
  }
  return sha
}

/**
 * Shared cached router for Zeratul's Tier-1 ephemeral WASI utility cartridges.
 * Enforces pinned SHA-256 verification before compilation, `FenixNamespace` `ro:`/`rw:`
 * capability mounts, and per-branch isolated cancellation (`EXT-A1..A7`).
 */
export class FenixWasiCartridgeRouter {
  private readonly runtime: FenixWasiRuntime
  private readonly bytesCache = new Map<string, Uint8Array>()

  constructor(cache?: FenixWasiModuleCache) {
    this.runtime = new FenixWasiRuntime(cache ?? new FenixWasiModuleCache(16))
  }

  async run(request: FenixCartridgeRouteRequest): Promise<FenixWasiRunResult> {
    const expectedSha256 = getPinnedFenixCartridgeSha256(request.cartridge)
    const filePath = resolveBundledFenixCartridgePath(request.cartridge, request.cartridgeDir)
    let bytes = this.bytesCache.get(filePath)
    if (!bytes) {
      bytes = new Uint8Array(await fsp.readFile(filePath))
      this.bytesCache.set(filePath, bytes)
    }

    return this.runtime.run({
      cartridgeId: request.cartridge,
      source: bytes,
      expectedSha256,
      requiredExports: ["memory", "_start"],
      workspace: request.workspace,
      namespace: request.namespace,
      args: request.args,
      budgets: request.budgets ?? DEFAULT_FENIX_WASI_BUDGETS,
      ...(request.branchId !== undefined ? { branchId: request.branchId } : {}),
      ...(request.env !== undefined ? { env: request.env } : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      ...(request.dumpOnTrap !== undefined ? { dumpOnTrap: request.dumpOnTrap } : {}),
      ...(request.secretValues !== undefined ? { secretValues: request.secretValues } : {})
    })
  }
}

let sharedDefaultRouter: FenixWasiCartridgeRouter | undefined

export function getDefaultFenixWasiCartridgeRouter(): FenixWasiCartridgeRouter {
  if (!sharedDefaultRouter) {
    sharedDefaultRouter = new FenixWasiCartridgeRouter()
  }
  return sharedDefaultRouter
}
