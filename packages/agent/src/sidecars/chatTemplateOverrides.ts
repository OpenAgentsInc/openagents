// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
/**
 * Content-addressed SHA-256 Jinja chat-template override registry (`#14360`).
 *
 * Maps known-broken community GGUF `embeddedTemplateSha256` digests + `engineBuild` selectors
 * to local `.jinja` hotfix files verified atomically by exact `fileSha256` before passing
 * `--chat-template-file` to `psionic-qwen4-serve` — with zero network fetches.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeAtomicFile } from "./storeHelpers.ts";

export const MAX_CHAT_TEMPLATE_BYTES = 1024 * 1024; // 1 MiB safety cap

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function isValidSha256Hex(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string") return false;
  return SHA256_HEX_RE.test(raw.trim().toLowerCase());
}

export function computeSha256Hex(content: string | Uint8Array): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function timingSafeHexEqual(hexA: string, hexB: string): boolean {
  const a = hexA.trim().toLowerCase();
  const b = hexB.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(a) || !SHA256_HEX_RE.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export interface ChatTemplateOverrideEntry {
  readonly id: string;
  /** Lowercase 64-hex SHA-256 of the broken GGUF `tokenizer.chat_template`. */
  readonly embeddedTemplateSha256: string;
  /** Engine build selectors (`["*"]` matches all builds, or exact/prefix strings like `"psionic-0.9.*"`). */
  readonly engineBuilds: ReadonlyArray<string>;
  /** Relative `.jinja` file name inside `templatesDir`. */
  readonly templateFileName: string;
  /** Expected lowercase 64-hex SHA-256 of the local `.jinja` override file on disk. */
  readonly fileSha256: string;
  readonly description: string;
}

export type ChatTemplateOverrideResolution =
  | {
      readonly status: "none";
      readonly embeddedTemplateSha256: string | null;
      readonly engineBuild: string;
      readonly cliArgs: readonly [];
    }
  | {
      readonly status: "applied";
      readonly overrideId: string;
      readonly embeddedTemplateSha256: string;
      readonly engineBuild: string;
      readonly templatePath: string;
      readonly fileSha256: string;
      readonly cliArgs: readonly ["--chat-template-file", string];
    }
  | {
      readonly status: "missing_override_file" | "sha256_mismatch" | "invalid_override_path";
      readonly overrideId: string;
      readonly embeddedTemplateSha256: string;
      readonly engineBuild: string;
      readonly reason: string;
      readonly cliArgs: readonly [];
    };

export interface ChatTemplateOverrideIndexFile {
  readonly schemaVersion: 1;
  readonly updatedAt: number;
  readonly entries: ReadonlyArray<ChatTemplateOverrideEntry>;
}

export interface ChatTemplateOverrideIndexOptions {
  readonly homeDir?: string | undefined;
  readonly templatesDir?: string | undefined;
  readonly indexFilePath?: string | undefined;
  readonly entries?: ReadonlyArray<ChatTemplateOverrideEntry> | undefined;
  /**
   * When `true` (default), writes a content-addressed verified snapshot under
   * `<templatesDir>/.verified/<fileSha256>.jinja` via atomic rename before returning its path.
   */
  readonly stageVerifiedCopy?: boolean | undefined;
}

function matchesEngineBuild(pattern: string, engineBuild: string): boolean {
  const p = pattern.trim();
  if (p === "*") return true;
  if (p.endsWith("*")) {
    return engineBuild.startsWith(p.slice(0, -1));
  }
  return p === engineBuild;
}

function validateRelativeJinjaFileName(fileName: string): string | null {
  const trimmed = fileName.trim();
  if (!trimmed || !trimmed.toLowerCase().endsWith(".jinja")) {
    return "Override template file must have a .jinja extension.";
  }
  if (/^[a-zA-Z]+:\/\//.test(trimmed)) {
    return "Remote URLs are forbidden in ChatTemplateOverrideIndex; only local .jinja files are allowed.";
  }
  if (path.isAbsolute(trimmed) || trimmed.includes("\\")) {
    return "Override template file must be a relative path inside templatesDir.";
  }
  const normalized = path.posix.normalize(trimmed);
  if (normalized.startsWith("../") || normalized === ".." || normalized.includes("/../")) {
    return "Path traversal outside templatesDir is forbidden.";
  }
  return null;
}

export const BUILTIN_CHAT_TEMPLATE_OVERRIDES: ReadonlyArray<ChatTemplateOverrideEntry> = [];

export class ChatTemplateOverrideIndex {
  readonly templatesDir: string;
  readonly indexFilePath: string;
  private readonly stageVerifiedCopy: boolean;
  private readonly entries = new Map<string, ChatTemplateOverrideEntry[]>();

  constructor(opts?: ChatTemplateOverrideIndexOptions) {
    const home = opts?.homeDir ?? os.homedir();
    this.templatesDir =
      opts?.templatesDir ?? path.join(home, ".openagents", "models", "template-overrides");
    this.indexFilePath = opts?.indexFilePath ?? path.join(this.templatesDir, "index.json");
    this.stageVerifiedCopy = opts?.stageVerifiedCopy ?? true;

    const initial = opts?.entries ?? BUILTIN_CHAT_TEMPLATE_OVERRIDES;
    for (const entry of initial) {
      this.register(entry);
    }
  }

  register(entry: ChatTemplateOverrideEntry): void {
    const embeddedSha = entry.embeddedTemplateSha256.trim().toLowerCase();
    const fileSha = entry.fileSha256.trim().toLowerCase();
    if (!isValidSha256Hex(embeddedSha)) {
      throw new Error(
        `Invalid embeddedTemplateSha256 on override '${entry.id}': expected 64-char hex digest.`,
      );
    }
    if (!isValidSha256Hex(fileSha)) {
      throw new Error(
        `Invalid fileSha256 on override '${entry.id}': expected 64-char hex digest.`,
      );
    }
    const pathErr = validateRelativeJinjaFileName(entry.templateFileName);
    if (pathErr !== null) {
      throw new Error(`Invalid templateFileName on override '${entry.id}': ${pathErr}`);
    }
    if (entry.engineBuilds.length === 0) {
      throw new Error(`Override '${entry.id}' must specify at least one engineBuild selector.`);
    }

    const normalizedEntry: ChatTemplateOverrideEntry = {
      ...entry,
      embeddedTemplateSha256: embeddedSha,
      fileSha256: fileSha,
      templateFileName: entry.templateFileName.trim(),
    };
    const bucket = this.entries.get(embeddedSha) ?? [];
    const existingIdx = bucket.findIndex((e) => e.id === normalizedEntry.id);
    if (existingIdx >= 0) {
      bucket[existingIdx] = normalizedEntry;
    } else {
      bucket.push(normalizedEntry);
    }
    this.entries.set(embeddedSha, bucket);
  }

  listEntries(): ReadonlyArray<ChatTemplateOverrideEntry> {
    const out: ChatTemplateOverrideEntry[] = [];
    for (const bucket of this.entries.values()) {
      out.push(...bucket);
    }
    return out;
  }

  findMatchingEntry(
    embeddedTemplateSha256: string | null | undefined,
    engineBuild = "*",
  ): ChatTemplateOverrideEntry | null {
    if (!isValidSha256Hex(embeddedTemplateSha256)) return null;
    const sha = embeddedTemplateSha256.trim().toLowerCase();
    const bucket = this.entries.get(sha);
    if (!bucket || bucket.length === 0) return null;

    // Prefer exact/prefix engineBuild matches over wildcard "*" matches.
    for (const candidate of bucket) {
      if (
        candidate.engineBuilds.some(
          (pattern) => pattern.trim() !== "*" && matchesEngineBuild(pattern, engineBuild),
        )
      ) {
        return candidate;
      }
    }
    for (const candidate of bucket) {
      if (candidate.engineBuilds.some((pattern) => matchesEngineBuild(pattern, engineBuild))) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Resolves and SHA-256-verifies a local `.jinja` template override for `(embeddedTemplateSha256, engineBuild)`.
   * Never performs network I/O and refuses any modified, oversized, or symlink-escaped file.
   */
  async resolve(params: {
    readonly embeddedTemplateSha256: string | null | undefined;
    readonly engineBuild?: string | undefined;
  }): Promise<ChatTemplateOverrideResolution> {
    const engineBuild = params.engineBuild?.trim() || "unknown";
    const normalizedEmbedded =
      typeof params.embeddedTemplateSha256 === "string" &&
      params.embeddedTemplateSha256.trim().length > 0
        ? params.embeddedTemplateSha256.trim().toLowerCase()
        : null;

    const match = this.findMatchingEntry(normalizedEmbedded, engineBuild);
    if (!match || !normalizedEmbedded) {
      return {
        status: "none",
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        cliArgs: [],
      };
    }

    const pathErr = validateRelativeJinjaFileName(match.templateFileName);
    if (pathErr !== null) {
      return {
        status: "invalid_override_path",
        overrideId: match.id,
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        reason: pathErr,
        cliArgs: [],
      };
    }

    const candidatePath = path.resolve(this.templatesDir, match.templateFileName);
    let realTemplatesRoot: string;
    let realCandidatePath: string;
    try {
      realTemplatesRoot = await fsp.realpath(this.templatesDir);
      realCandidatePath = await fsp.realpath(candidatePath);
    } catch {
      return {
        status: "missing_override_file",
        overrideId: match.id,
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        reason: `Override template file '${match.templateFileName}' does not exist in templatesDir.`,
        cliArgs: [],
      };
    }

    const relCheck = path.relative(realTemplatesRoot, realCandidatePath);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      return {
        status: "invalid_override_path",
        overrideId: match.id,
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        reason: "Override template resolved outside templatesDir via symlink.",
        cliArgs: [],
      };
    }

    let rawBytes: Buffer;
    try {
      const st = await fsp.stat(realCandidatePath);
      if (!st.isFile() || st.size === 0 || st.size > MAX_CHAT_TEMPLATE_BYTES) {
        return {
          status: "invalid_override_path",
          overrideId: match.id,
          embeddedTemplateSha256: normalizedEmbedded,
          engineBuild,
          reason: `Override template must be a non-empty regular file <= ${MAX_CHAT_TEMPLATE_BYTES} bytes.`,
          cliArgs: [],
        };
      }
      rawBytes = await fsp.readFile(realCandidatePath);
    } catch {
      return {
        status: "missing_override_file",
        overrideId: match.id,
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        reason: `Unable to read override template '${match.templateFileName}'.`,
        cliArgs: [],
      };
    }

    const actualSha256 = computeSha256Hex(rawBytes);
    if (!timingSafeHexEqual(actualSha256, match.fileSha256)) {
      return {
        status: "sha256_mismatch",
        overrideId: match.id,
        embeddedTemplateSha256: normalizedEmbedded,
        engineBuild,
        reason: `Override template SHA-256 mismatch (expected ${match.fileSha256}, got ${actualSha256}).`,
        cliArgs: [],
      };
    }

    let verifiedPath = realCandidatePath;
    if (this.stageVerifiedCopy) {
      const stagedPath = path.join(this.templatesDir, ".verified", `${actualSha256}.jinja`);
      await writeAtomicFile(stagedPath, rawBytes.toString("utf8"));
      verifiedPath = stagedPath;
    }

    return {
      status: "applied",
      overrideId: match.id,
      embeddedTemplateSha256: normalizedEmbedded,
      engineBuild,
      templatePath: verifiedPath,
      fileSha256: actualSha256,
      cliArgs: ["--chat-template-file", verifiedPath],
    };
  }

  async saveIndex(): Promise<void> {
    const payload: ChatTemplateOverrideIndexFile = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      entries: this.listEntries(),
    };
    await writeAtomicFile(this.indexFilePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  async loadIndex(): Promise<number> {
    if (!fs.existsSync(this.indexFilePath)) return 0;
    const text = await fsp.readFile(this.indexFilePath, "utf8");
    const parsed = JSON.parse(text) as Partial<ChatTemplateOverrideIndexFile>;
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
      throw new Error("Invalid ChatTemplateOverrideIndex JSON schema.");
    }
    let count = 0;
    for (const entry of parsed.entries) {
      this.register(entry);
      count += 1;
    }
    return count;
  }
}
