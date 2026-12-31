import os from "node:os";
import path from "node:path";
import type { AcpHarnessConfigPatch } from "@openagentsinc/app-contracts";
import type { DesktopSecureStore } from "../secureStore.ts";

const HARNESS_CONFIG_STORAGE_KEY = "acp.harnessConfig.v1";
const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED_ENV_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
]);

export interface PersistedHarnessConfigEntry {
  readonly binaryPath?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

type SecureStoreLike = Pick<DesktopSecureStore, "get" | "set">;

function normalizeBinaryPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function isAllowedHarnessEnvKey(key: string): boolean {
  if (!VALID_ENV_KEY_RE.test(key)) return false;
  if (BLOCKED_ENV_KEYS.has(key) || BLOCKED_ENV_KEYS.has(key.toUpperCase())) return false;
  return true;
}

/**
 * Persists per-harness overrides (custom binary path + encrypted environment variables)
 * in `DesktopSecureStore` (`0600` AES-256-GCM at rest).
 */
export class HarnessConfigStore {
  private readonly store: SecureStoreLike | null;
  private entries: Record<string, PersistedHarnessConfigEntry>;

  constructor(store?: SecureStoreLike | null) {
    this.store = store ?? null;
    this.entries = this.load();
  }

  private load(): Record<string, PersistedHarnessConfigEntry> {
    const out: Record<string, PersistedHarnessConfigEntry> = Object.create(null);
    if (!this.store) return out;
    const raw = this.store.get(HARNESS_CONFIG_STORAGE_KEY);
    if (!raw) return out;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return out;
      }
      for (const [agentId, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (!agentId || !val || typeof val !== "object" || Array.isArray(val)) continue;
        const rec = val as Record<string, unknown>;
        const binaryPath =
          typeof rec.binaryPath === "string" && rec.binaryPath.trim()
            ? normalizeBinaryPath(rec.binaryPath)
            : undefined;
        let env: Record<string, string> | undefined;
        if (rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)) {
          const cleanEnv: Record<string, string> = {};
          for (const [k, v] of Object.entries(rec.env as Record<string, unknown>)) {
            if (isAllowedHarnessEnvKey(k) && typeof v === "string" && v.length > 0) {
              cleanEnv[k] = v;
            }
          }
          if (Object.keys(cleanEnv).length > 0) {
            env = cleanEnv;
          }
        }
        if (binaryPath || env) {
          out[agentId] = {
            ...(binaryPath ? { binaryPath } : {}),
            ...(env ? { env } : {}),
          };
        }
      }
    } catch {
      // Ignore corrupt JSON; return clean defaults.
    }
    return out;
  }

  private save(): void {
    if (!this.store) return;
    this.store.set(HARNESS_CONFIG_STORAGE_KEY, JSON.stringify(this.entries));
  }

  getConfig(agentId: string): PersistedHarnessConfigEntry {
    if (!agentId || !Object.prototype.hasOwnProperty.call(this.entries, agentId)) {
      return {};
    }
    return this.entries[agentId] ?? {};
  }

  getConfiguredEnvKeys(agentId: string): readonly string[] {
    const env = this.getConfig(agentId).env;
    if (!env) return [];
    return Object.keys(env).sort();
  }

  applyPatch(patch: AcpHarnessConfigPatch): PersistedHarnessConfigEntry {
    const agentId = patch.agentId.trim();
    if (!agentId) {
      throw new Error("Harness agentId is required");
    }

    const existing = this.getConfig(agentId);
    let nextBinaryPath = existing.binaryPath;
    if (patch.binaryPath !== undefined) {
      if (patch.binaryPath === null || patch.binaryPath.trim() === "") {
        nextBinaryPath = undefined;
      } else {
        nextBinaryPath = normalizeBinaryPath(patch.binaryPath);
      }
    }

    const nextEnv: Record<string, string> = { ...(existing.env ?? {}) };
    if (patch.env) {
      for (const [rawKey, rawVal] of Object.entries(patch.env)) {
        const key = rawKey.trim();
        if (!isAllowedHarnessEnvKey(key)) continue;
        if (rawVal === null || rawVal === "") {
          delete nextEnv[key];
        } else {
          nextEnv[key] = rawVal;
        }
      }
    }

    const hasEnv = Object.keys(nextEnv).length > 0;
    if (!nextBinaryPath && !hasEnv) {
      delete this.entries[agentId];
      this.save();
      return {};
    }

    const updated: PersistedHarnessConfigEntry = {
      ...(nextBinaryPath ? { binaryPath: nextBinaryPath } : {}),
      ...(hasEnv ? { env: nextEnv } : {}),
    };
    this.entries[agentId] = updated;
    this.save();
    return updated;
  }
}
