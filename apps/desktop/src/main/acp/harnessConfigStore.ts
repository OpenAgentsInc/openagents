import os from "node:os";
import path from "node:path";
import type {
  AcpHarnessConfigPatch,
  AntigravityAccountAuthMode,
  AntigravityAccountProfile,
  AntigravityAccountProfileInput,
} from "@openagentsinc/app-contracts";
import type { DesktopSecureStore } from "../secureStore.ts";

const HARNESS_CONFIG_STORAGE_KEY = "acp.harnessConfig.v1";
const ANTIGRAVITY_PROFILES_STORAGE_KEY = "acp.antigravityProfiles.v1";
const VALID_ANTIGRAVITY_PROFILE_ID_RE = /^antigravity(?::[a-z0-9][a-z0-9_-]{0,31})?$/;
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

function slugifyProfileLabel(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "")
    .slice(0, 28);
  return slug || "account";
}

function normalizeAuthMode(raw: unknown): AntigravityAccountAuthMode | null {
  return raw === "oauth" || raw === "adc" ? raw : null;
}

function normalizeGcpLocation(raw: unknown): string {
  if (typeof raw !== "string") return "global";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "global";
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
  private antigravityProfiles: AntigravityAccountProfile[];

  constructor(store?: SecureStoreLike | null) {
    this.store = store ?? null;
    this.entries = this.load();
    this.antigravityProfiles = this.loadAntigravityProfiles();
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

  private loadAntigravityProfiles(): AntigravityAccountProfile[] {
    if (!this.store) return [];
    const raw = this.store.get(ANTIGRAVITY_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<string>();
      const out: AntigravityAccountProfile[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
        const label = typeof rec.label === "string" ? rec.label.trim() : "";
        const authMode = normalizeAuthMode(rec.authMode);
        if (!id || !VALID_ANTIGRAVITY_PROFILE_ID_RE.test(id) || seen.has(id)) continue;
        if (!label || !authMode) continue;
        seen.add(id);
        const gcpProject =
          authMode === "adc" && typeof rec.gcpProject === "string" && rec.gcpProject.trim()
            ? rec.gcpProject.trim()
            : undefined;
        const gcpLocation = authMode === "adc" ? normalizeGcpLocation(rec.gcpLocation) : undefined;
        const adcCredentialsPath =
          authMode === "adc" &&
          typeof rec.adcCredentialsPath === "string" &&
          rec.adcCredentialsPath.trim()
            ? normalizeBinaryPath(rec.adcCredentialsPath)
            : undefined;
        out.push({
          id,
          label,
          authMode,
          ...(gcpProject ? { gcpProject } : {}),
          ...(gcpLocation ? { gcpLocation } : {}),
          ...(adcCredentialsPath ? { adcCredentialsPath } : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private saveAntigravityProfiles(): void {
    if (!this.store) return;
    this.store.set(ANTIGRAVITY_PROFILES_STORAGE_KEY, JSON.stringify(this.antigravityProfiles));
  }

  listAntigravityProfiles(): readonly AntigravityAccountProfile[] {
    return this.antigravityProfiles;
  }

  getAntigravityProfile(agentId: string): AntigravityAccountProfile | undefined {
    const normalized = agentId.trim().toLowerCase();
    return this.antigravityProfiles.find((p) => p.id === normalized);
  }

  upsertAntigravityProfile(input: AntigravityAccountProfileInput): AntigravityAccountProfile {
    const label = input.label.trim();
    if (!label) {
      throw new Error("Antigravity account label is required");
    }
    const authMode = normalizeAuthMode(input.authMode);
    if (!authMode) {
      throw new Error('Antigravity authMode must be "oauth" or "adc"');
    }

    let id = typeof input.id === "string" ? input.id.trim().toLowerCase() : "";
    if (id) {
      if (!VALID_ANTIGRAVITY_PROFILE_ID_RE.test(id)) {
        throw new Error(
          'Antigravity profile ID must be "antigravity" or "antigravity:<slug>" (letters, digits, "-", "_")',
        );
      }
    } else {
      const baseSlug = slugifyProfileLabel(label);
      const existingIds = new Set(this.antigravityProfiles.map((p) => p.id));
      let candidate = `antigravity:${baseSlug}`;
      let suffix = 2;
      while (existingIds.has(candidate)) {
        candidate = `antigravity:${baseSlug.slice(0, 24)}-${suffix}`;
        suffix += 1;
      }
      id = candidate;
    }

    const gcpProject =
      authMode === "adc" && typeof input.gcpProject === "string" && input.gcpProject.trim()
        ? input.gcpProject.trim()
        : undefined;
    const gcpLocation = authMode === "adc" ? normalizeGcpLocation(input.gcpLocation) : undefined;
    const adcCredentialsPath =
      authMode === "adc" &&
      typeof input.adcCredentialsPath === "string" &&
      input.adcCredentialsPath.trim()
        ? normalizeBinaryPath(input.adcCredentialsPath)
        : undefined;

    const nextProfile: AntigravityAccountProfile = {
      id,
      label,
      authMode,
      ...(gcpProject ? { gcpProject } : {}),
      ...(gcpLocation ? { gcpLocation } : {}),
      ...(adcCredentialsPath ? { adcCredentialsPath } : {}),
    };

    const idx = this.antigravityProfiles.findIndex((p) => p.id === id);
    if (idx >= 0) {
      this.antigravityProfiles = this.antigravityProfiles.map((p, i) =>
        i === idx ? nextProfile : p,
      );
    } else {
      this.antigravityProfiles = [...this.antigravityProfiles, nextProfile];
    }
    this.saveAntigravityProfiles();
    return nextProfile;
  }

  deleteAntigravityProfile(profileId: string): boolean {
    const normalized = profileId.trim().toLowerCase();
    const before = this.antigravityProfiles.length;
    this.antigravityProfiles = this.antigravityProfiles.filter((p) => p.id !== normalized);
    if (this.antigravityProfiles.length === before) {
      return false;
    }
    this.saveAntigravityProfiles();
    if (normalized !== "antigravity" && Object.prototype.hasOwnProperty.call(this.entries, normalized)) {
      delete this.entries[normalized];
      this.save();
    }
    return true;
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
