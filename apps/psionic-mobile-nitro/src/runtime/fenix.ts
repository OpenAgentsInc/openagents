import { PsiFenix } from "psi-fenix";

export type FenixBuiltinCoreId =
  | "psi-core:ast-delim-balance"
  | "psi-core:secret-entropy-luhn"
  | "psi-core:conservation-check"
  | "psi-core:diff-hunk-offsets";

export interface FenixBuiltinCoreDescriptor {
  readonly id: FenixBuiltinCoreId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly samplePayload: string;
}

export const FENIX_BUILTIN_CORES: ReadonlyArray<FenixBuiltinCoreDescriptor> = [
  {
    id: "psi-core:ast-delim-balance",
    label: "AST Delimiter Balance",
    shortLabel: "AST Balance",
    description: "Verifies balanced braces, brackets, and parentheses offline.",
    samplePayload:
      'fn admit(headroom: u64) -> bool { let tiers = vec![(128, "metal"), (32, "neon")]; headroom >= tiers[0].0 }',
  },
  {
    id: "psi-core:secret-entropy-luhn",
    label: "Secret Entropy & Luhn Scan",
    shortLabel: "Secret Scan",
    description: "Detects high-entropy credentials and payment digits before egress.",
    samplePayload:
      '{"host":"studio-mac.local","route":"lan","mode":"mode1_zero_cloud","tokenHint":"redacted_ok"}',
  },
  {
    id: "psi-core:conservation-check",
    label: "Conservation Check",
    shortLabel: "Conservation",
    description: "Audits ledger input/output conservation invariants deterministically.",
    samplePayload: '{"inputs":[1200,300],"outputs":[950,550]}',
  },
  {
    id: "psi-core:diff-hunk-offsets",
    label: "Diff Hunk Offsets",
    shortLabel: "Diff Hunks",
    description: "Validates unified diff hunk headers against line delta counts.",
    samplePayload: [
      "@@ -18,4 +18,5 @@",
      " export async function wakeAndRace() {",
      "-  return raceHosts();",
      "+  const states = await raceHosts();",
      "+  return states;",
      " }",
    ].join("\n"),
  },
];

export interface FenixSandboxPolicy {
  readonly lazyInit: boolean;
  readonly zeroNetwork: boolean;
  readonly deterministicFuel: boolean;
}

export interface FenixStatus {
  readonly schema: string;
  readonly tier: string;
  readonly cartridgeDir: string;
  readonly installedCount: number;
  readonly builtinCores: ReadonlyArray<string>;
  readonly sandbox: FenixSandboxPolicy;
}

export interface FenixCartridgeEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: "builtin" | "cartridge";
  readonly format: string;
  readonly sha256: string;
  readonly sizeBytes?: number | undefined;
  readonly path?: string | undefined;
}

export interface FenixExecReceiptV1 {
  readonly exitCode: number;
  readonly fuelUsed: number;
  readonly execMs: number;
  readonly vmCommitSha256: string;
  readonly inputSha256?: string | undefined;
  readonly stdoutSha256?: string | undefined;
  readonly coreId?: string | undefined;
}

export interface FenixCoreExecResult {
  readonly ok: boolean;
  readonly coreId: string;
  readonly stdout: string;
  readonly stderr?: string | undefined;
  readonly error?: string | undefined;
  readonly receipt: FenixExecReceiptV1;
}

export interface FenixInstallResult {
  readonly ok: boolean;
  readonly cartridgeId?: string | undefined;
  readonly sha256?: string | undefined;
  readonly format?: string | undefined;
  readonly sizeBytes?: number | undefined;
  readonly path?: string | undefined;
  readonly error?: string | undefined;
}

let sharedFenix: PsiFenix | undefined;

export function getPsiFenix(): PsiFenix {
  if (sharedFenix === undefined) {
    sharedFenix = new PsiFenix();
  }
  return sharedFenix;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseJsonStrict<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new Error(
      `PsiFenix.${context} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function getFenixBuiltinSamplePayload(coreId: FenixBuiltinCoreId): string {
  const match = FENIX_BUILTIN_CORES.find((entry) => entry.id === coreId);
  return match ? match.samplePayload : "";
}

class FenixRuntime {
  getStatus(): FenixStatus {
    const rec = asRecord(parseJsonStrict<unknown>(getPsiFenix().getStatusJson(), "getStatusJson"));
    const sandboxRec = asRecord(rec.sandbox);
    const rawCores = Array.isArray(rec.builtinCores)
      ? rec.builtinCores.filter((c): c is string => typeof c === "string")
      : FENIX_BUILTIN_CORES.map((c) => c.id);
    return {
      schema: asString(rec.schema, "fenix-pmw1"),
      tier: asString(rec.tier, "Class-E"),
      cartridgeDir: asString(rec.cartridgeDir, "Documents/fenix/cartridges"),
      installedCount: asNumber(rec.installedCount, 0),
      builtinCores: rawCores,
      sandbox: {
        lazyInit: asBoolean(sandboxRec.lazyInit, true),
        zeroNetwork: asBoolean(sandboxRec.zeroNetwork, true),
        deterministicFuel: asBoolean(sandboxRec.deterministicFuel, true),
      },
    };
  }

  listCartridges(): ReadonlyArray<FenixCartridgeEntry> {
    const parsed = parseJsonStrict<unknown>(
      getPsiFenix().listCartridgesJson(),
      "listCartridgesJson",
    );
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(asRecord(parsed).cartridges)
        ? (asRecord(parsed).cartridges as unknown[])
        : [];
    return list.map((item, idx) => {
      const rec = asRecord(item);
      const id = asString(rec.id ?? rec.cartridgeId ?? rec.coreId, `cartridge-${idx}`);
      const isBuiltin =
        rec.kind === "builtin" ||
        rec.builtin === true ||
        id.startsWith("psi-core:");
      return {
        id,
        name: asString(rec.name ?? rec.title, id),
        kind: isBuiltin ? "builtin" : "cartridge",
        format: asString(rec.format, isBuiltin ? "Class-E" : "PMW1"),
        sha256: asString(rec.sha256 ?? rec.digest, ""),
        sizeBytes: typeof rec.sizeBytes === "number" ? rec.sizeBytes : undefined,
        path: typeof rec.path === "string" ? rec.path : undefined,
      };
    });
  }

  async runBuiltinCore(
    coreId: FenixBuiltinCoreId | string,
    payload: string,
  ): Promise<FenixCoreExecResult> {
    const json = await getPsiFenix().runBuiltinCoreJson(coreId, payload);
    const rec = asRecord(parseJsonStrict<unknown>(json, "runBuiltinCoreJson"));
    const receiptRec = asRecord(rec.receipt);
    const exitCode = asNumber(
      receiptRec.exitCode ?? rec.exitCode,
      rec.ok === false ? 1 : 0,
    );
    const receipt: FenixExecReceiptV1 = {
      exitCode,
      fuelUsed: asNumber(receiptRec.fuelUsed ?? rec.fuelUsed, 0),
      execMs: asNumber(receiptRec.execMs ?? receiptRec.durationMs ?? rec.execMs, 0),
      vmCommitSha256: asString(
        receiptRec.vmCommitSha256 ?? receiptRec.commitSha256 ?? rec.vmCommitSha256,
        "",
      ),
      inputSha256:
        typeof receiptRec.inputSha256 === "string" ? receiptRec.inputSha256 : undefined,
      stdoutSha256:
        typeof receiptRec.stdoutSha256 === "string" ? receiptRec.stdoutSha256 : undefined,
      coreId: asString(receiptRec.coreId, coreId),
    };
    const stdout =
      typeof rec.stdout === "string"
        ? rec.stdout
        : rec.stdout !== undefined
          ? JSON.stringify(rec.stdout)
          : "";
    return {
      ok: asBoolean(rec.ok, exitCode === 0),
      coreId: asString(rec.coreId, coreId),
      stdout,
      stderr: typeof rec.stderr === "string" ? rec.stderr : undefined,
      error: typeof rec.error === "string" ? rec.error : undefined,
      receipt,
    };
  }

  async installCartridgeFromPath(path: string): Promise<FenixInstallResult> {
    const json = await getPsiFenix().installCartridgeFromPathJson(path);
    const rec = asRecord(parseJsonStrict<unknown>(json, "installCartridgeFromPathJson"));
    return {
      ok: asBoolean(rec.ok, Boolean(rec.cartridgeId ?? rec.id)),
      cartridgeId:
        typeof rec.cartridgeId === "string"
          ? rec.cartridgeId
          : typeof rec.id === "string"
            ? rec.id
            : undefined,
      sha256: typeof rec.sha256 === "string" ? rec.sha256 : undefined,
      format: typeof rec.format === "string" ? rec.format : undefined,
      sizeBytes: typeof rec.sizeBytes === "number" ? rec.sizeBytes : undefined,
      path: typeof rec.path === "string" ? rec.path : undefined,
      error: typeof rec.error === "string" ? rec.error : undefined,
    };
  }

  removeCartridge(id: string): boolean {
    return getPsiFenix().removeCartridge(id);
  }
}

export const fenix = new FenixRuntime();
