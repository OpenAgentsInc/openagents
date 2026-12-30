import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/PsiFenix";

/**
 * Native Fenix x Tassadar (`PMW1` WASI Cartridge & Class-E Deterministic Core) sandbox module.
 * Executes offline deterministic verification cores with SHA-256 `ExecReceiptV1` commitments
 * and manages durable `Documents/fenix/cartridges/` `.pmw1`/`.wasm` cartridge storage.
 */
@iOS({ language: "swift", implementation: { className: "HybridPsiFenix" } })
@Android({ language: "kotlin", implementation: { className: "HybridPsiFenix" } })
export declare class PsiFenix extends HybridObject {
  public constructor();

  /**
   * Returns JSON `{ schema, tier, cartridgeDir, installedCount, builtinCores, sandbox: {
   * lazyInit, zeroNetwork, deterministicFuel } }`.
   */
  getStatusJson(): string;

  /** Returns JSON array of built-in Class-E cores and installed `.pmw1`/`.wasm` cartridges. */
  listCartridgesJson(): string;

  /**
   * Executes a built-in deterministic Class-E core (`oa.wasm.ast-delim-balance.v1`,
   * `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`,
   * `oa.wasm.diff-hunk-offsets.v1`) and returns JSON `{ ok, stdout, receipt }`.
   */
  runBuiltinCoreJson(coreId: string, payload: string): Promise<string>;

  /** Validates (`PMW1` / `\0asm` header + SHA-256) and installs a cartridge file into `Documents/fenix/cartridges/`. */
  installCartridgeFromPathJson(filePath: string): Promise<string>;

  /** Removes an installed cartridge by `cartridgeId`. Returns true when deleted. */
  removeCartridge(cartridgeId: string): boolean;
}
