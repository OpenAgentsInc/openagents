import type { AgentPersonaRecord, MemoryRecord } from "@openagentsinc/app-contracts";
import { redactSecrets } from "@openagentsinc/shared/app";
import { scrubOtpAndMagicLinks } from "./scrubbing.ts";

export const DEFAULT_AUTOPILOT_MEMORY_MAX_ITEMS = 25;
export const DEFAULT_AUTOPILOT_MEMORY_MAX_CHARS = 3_000;
const MAX_SINGLE_MEMORY_ITEM_CHARS = 480;

export interface FormatAutopilotMemoryOptions {
  readonly maxItems?: number;
  readonly maxChars?: number;
  readonly includeHeading?: boolean;
}

const MEMORY_CATEGORY_ORDER: readonly string[] = [
  "preference",
  "project",
  "work",
  "person",
  "fact",
];

const MEMORY_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  preference: "Preferences",
  project: "Projects",
  work: "Work",
  person: "People",
  fact: "Facts",
};

function normalizeMemoryCategory(raw: unknown): string {
  if (typeof raw !== "string") return "fact";
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return cleaned || "fact";
}

function getMemoryCategoryLabel(category: string): string {
  const known = MEMORY_CATEGORY_LABELS[category];
  if (known) return known;
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function compareMemoryCategories(a: string, b: string): number {
  const idxA = MEMORY_CATEGORY_ORDER.indexOf(a);
  const idxB = MEMORY_CATEGORY_ORDER.indexOf(b);
  if (idxA !== -1 && idxB !== -1) return idxA - idxB;
  if (idxA !== -1) return -1;
  if (idxB !== -1) return 1;
  return a.localeCompare(b);
}

function sanitizeMemoryText(rawText: string): string {
  if (!rawText) return "";
  let cleaned = scrubOtpAndMagicLinks(redactSecrets(String(rawText)));
  cleaned = cleaned.replace(/<\/?AUTOPILOT_MEMORY>/gi, "");
  cleaned = cleaned
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*_]{3,}\s*)+/, "").trim())
    .filter(Boolean)
    .join(" ");
  cleaned = cleaned.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length > MAX_SINGLE_MEMORY_ITEM_CHARS) {
    cleaned = `${cleaned.slice(0, MAX_SINGLE_MEMORY_ITEM_CHARS - 1).trimEnd()}…`;
  }
  return cleaned;
}

/**
 * Formats persistent `memory_items` into a bounded, secret-scrubbed Markdown section
 * safe for injection into Autopilot `AGENTS.md` and session-bootstrap prompts.
 */
export function formatAutopilotMemorySection(
  memories: readonly MemoryRecord[],
  options: FormatAutopilotMemoryOptions = {},
): string {
  const maxItems =
    options.maxItems !== undefined
      ? Math.max(0, Math.floor(options.maxItems))
      : DEFAULT_AUTOPILOT_MEMORY_MAX_ITEMS;
  const maxChars =
    options.maxChars !== undefined
      ? Math.max(0, Math.floor(options.maxChars))
      : DEFAULT_AUTOPILOT_MEMORY_MAX_CHARS;
  const includeHeading = options.includeHeading !== false;

  if (!Array.isArray(memories) || memories.length === 0 || maxItems === 0 || maxChars === 0) {
    return "";
  }

  interface NormalizedMemoryEntry {
    readonly id: string;
    readonly category: string;
    readonly text: string;
    readonly updatedAt: number;
  }

  const active: NormalizedMemoryEntry[] = [];
  for (const item of memories) {
    if (!item || typeof item !== "object") continue;
    if (item.deletedAt !== undefined && item.deletedAt !== null) continue;
    if (typeof item.text !== "string") continue;
    const text = sanitizeMemoryText(item.text);
    if (!text) continue;
    const updatedAt =
      typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
    active.push({
      id: typeof item.id === "string" ? item.id : "",
      category: normalizeMemoryCategory(item.category),
      text,
      updatedAt,
    });
  }

  if (active.length === 0) return "";

  active.sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id.localeCompare(b.id);
  });

  const bounded = active.slice(0, maxItems);
  const byCategory = new Map<string, NormalizedMemoryEntry[]>();
  for (const entry of bounded) {
    const list = byCategory.get(entry.category);
    if (list) {
      list.push(entry);
    } else {
      byCategory.set(entry.category, [entry]);
    }
  }

  const categories = Array.from(byCategory.keys()).sort(compareMemoryCategories);
  let out = includeHeading ? "## Saved Memory" : "";
  let itemsWritten = 0;

  for (const category of categories) {
    const entries = byCategory.get(category);
    if (!entries || entries.length === 0) continue;
    const groupHeader = `### ${getMemoryCategoryLabel(category)}`;
    let groupStarted = false;

    for (const entry of entries) {
      const bullet = `- ${entry.text}`;
      const prefix = groupStarted
        ? "\n"
        : out.length > 0
          ? `\n\n${groupHeader}\n`
          : `${groupHeader}\n`;
      const candidate = `${prefix}${bullet}`;

      if (out.length + candidate.length <= maxChars) {
        out += candidate;
        groupStarted = true;
        itemsWritten += 1;
        continue;
      }

      const remainingForBullet = maxChars - out.length - prefix.length;
      if (remainingForBullet >= 18) {
        const truncatedText = `${entry.text.slice(0, remainingForBullet - 3).trimEnd()}…`;
        if (truncatedText.length > 1) {
          out += `${prefix}- ${truncatedText}`;
          itemsWritten += 1;
        }
      }
      return itemsWritten > 0 ? out : "";
    }
  }

  return itemsWritten > 0 ? out : "";
}

export const DEFAULT_AUTOPILOT_PERSONA_MAX_CHARS = 2_000;
const MAX_PERSONA_NAME_RENDER_CHARS = 120;
const MAX_PERSONA_ROLE_RENDER_CHARS = 240;

export interface FormatAutopilotPersonaOptions {
  readonly maxChars?: number;
  readonly includeHeading?: boolean;
}

function sanitizePersonaInlineText(rawText: string, maxChars: number): string {
  if (!rawText) return "";
  let cleaned = scrubOtpAndMagicLinks(redactSecrets(String(rawText)));
  cleaned = cleaned.replace(/<\/?AUTOPILOT_(?:PERSONA|MEMORY)>/gi, "");
  cleaned = cleaned
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*_]{3,}\s*)+/, "").trim())
    .filter(Boolean)
    .join(" ");
  cleaned = cleaned.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length > maxChars) {
    cleaned = `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
  }
  return cleaned;
}

function sanitizePersonaInstructions(rawText: string): string {
  if (!rawText) return "";
  let cleaned = scrubOtpAndMagicLinks(redactSecrets(String(rawText)));
  cleaned = cleaned.replace(/<\/?AUTOPILOT_(?:PERSONA|MEMORY)>/gi, "");
  const lines = cleaned
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, " ")
        .replace(/^\s*(?:#{1,6}\s+|[-*_]{3,}\s*)+/, "")
        .replace(/[ \t]+/g, " ")
        .trim(),
    )
    .filter(Boolean);
  return lines.join("\n");
}

/**
 * Selects the active/default Autopilot persona from SQLite records.
 * Ignores soft-deleted (`deletedAt`) personas and prefers the most recently
 * updated `pinned: true` persona, falling back to `null` when none is pinned
 * so the default Autopilot Chief-of-Staff identity is not accidentally overridden.
 */
export function selectActiveAutopilotPersona(
  personas: readonly AgentPersonaRecord[],
): AgentPersonaRecord | null {
  if (!Array.isArray(personas) || personas.length === 0) return null;

  const candidates: AgentPersonaRecord[] = [];
  for (const persona of personas) {
    if (!persona || typeof persona !== "object") continue;
    if (persona.deletedAt !== undefined && persona.deletedAt !== null) continue;
    if (persona.pinned !== true) continue;
    candidates.push(persona);
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const aUpdated =
      typeof a.updatedAt === "number" && Number.isFinite(a.updatedAt) ? a.updatedAt : 0;
    const bUpdated =
      typeof b.updatedAt === "number" && Number.isFinite(b.updatedAt) ? b.updatedAt : 0;
    if (bUpdated !== aUpdated) return bUpdated - aUpdated;
    const aId = typeof a.id === "string" ? a.id : "";
    const bId = typeof b.id === "string" ? b.id : "";
    return aId.localeCompare(bId);
  });

  return candidates[0] ?? null;
}

/**
 * Formats the active `AgentPersonaRecord` into a bounded, secret-scrubbed Markdown
 * section safe for injection into Autopilot `AGENTS.md` and session-bootstrap prompts.
 * Returns `""` when `persona` is `null` or contains no renderable content.
 */
export function formatAutopilotPersonaSection(
  persona: AgentPersonaRecord | null | undefined,
  options: FormatAutopilotPersonaOptions = {},
): string {
  if (!persona || typeof persona !== "object") return "";
  if (persona.deletedAt !== undefined && persona.deletedAt !== null) return "";

  const maxChars =
    options.maxChars !== undefined
      ? Math.max(0, Math.floor(options.maxChars))
      : DEFAULT_AUTOPILOT_PERSONA_MAX_CHARS;
  const includeHeading = options.includeHeading !== false;

  if (maxChars === 0) return "";

  const name = sanitizePersonaInlineText(
    typeof persona.name === "string" ? persona.name : "",
    MAX_PERSONA_NAME_RENDER_CHARS,
  );
  const role = sanitizePersonaInlineText(
    typeof persona.role === "string" ? persona.role : "",
    MAX_PERSONA_ROLE_RENDER_CHARS,
  );
  const instructions = sanitizePersonaInstructions(
    typeof persona.instructions === "string" ? persona.instructions : "",
  );

  if (!name && !role && !instructions) return "";

  let headerLine = "";
  if (name && role) {
    headerLine = `**${name}** — ${role}`;
  } else if (name) {
    headerLine = `**${name}**`;
  } else if (role) {
    headerLine = `**Role:** ${role}`;
  }

  const bodyParts: string[] = [];
  if (headerLine) bodyParts.push(headerLine);
  if (instructions) bodyParts.push(instructions);
  const body = bodyParts.join("\n\n");

  const headingPrefix = includeHeading ? "## Active Persona\n" : "";
  if (headingPrefix.length + body.length <= maxChars) {
    return `${headingPrefix}${body}`;
  }

  const remaining = maxChars - headingPrefix.length;
  if (remaining < 16) return "";

  const truncated = `${body.slice(0, remaining - 1).trimEnd()}…`;
  if (truncated.length <= 1) return "";
  return `${headingPrefix}${truncated}`;
}
