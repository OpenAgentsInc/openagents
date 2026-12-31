import type { AgentPersonaRecord } from "@openagentsinc/app-contracts";
import { detectSecrets } from "@openagentsinc/shared/app";
import type {
  NewPersonaFormInput,
  NewPersonaValidationResult,
} from "../contracts/index.ts";

export type { NewPersonaFormInput, NewPersonaValidationResult };

export const MAX_PERSONA_NAME_LENGTH = 120;
export const MAX_PERSONA_ROLE_LENGTH = 240;
export const MAX_PERSONA_INSTRUCTIONS_LENGTH = 8_000;
export const DEFAULT_SUMMARY_PREVIEW_LENGTH = 140;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateText(value: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  if (value.length <= maxLength) return value;
  if (maxLength === 1) return "…";
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

export function formatPersonaSummary(
  persona: Pick<AgentPersonaRecord, "role" | "instructions">,
  maxLength: number = DEFAULT_SUMMARY_PREVIEW_LENGTH,
): string {
  const role = collapseWhitespace(persona.role);
  const instructions = collapseWhitespace(persona.instructions);

  if (role && instructions) {
    return truncateText(`${role} · ${instructions}`, maxLength);
  }
  if (role) return truncateText(role, maxLength);
  if (instructions) return truncateText(instructions, maxLength);
  return "No instructions set.";
}

export function sortPersonaRecords(
  items: readonly AgentPersonaRecord[],
): readonly AgentPersonaRecord[] {
  return items
    .filter((item) => item.deletedAt === undefined)
    .slice()
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
}

export function validateNewPersonaForm(
  input: NewPersonaFormInput,
): NewPersonaValidationResult {
  const name = collapseWhitespace(input.name);
  if (!name) return { ok: false, error: "Persona name is required." };
  if (name.length > MAX_PERSONA_NAME_LENGTH) {
    return {
      ok: false,
      error: `Persona name must be ${MAX_PERSONA_NAME_LENGTH} characters or fewer.`,
    };
  }

  const role = input.role.replace(/\r\n/g, "\n").trim();
  if (role.length > MAX_PERSONA_ROLE_LENGTH) {
    return {
      ok: false,
      error: `Persona role must be ${MAX_PERSONA_ROLE_LENGTH} characters or fewer.`,
    };
  }

  const instructions = input.instructions.replace(/\r\n/g, "\n").trim();
  if (!instructions) return { ok: false, error: "System instructions are required." };
  if (instructions.length > MAX_PERSONA_INSTRUCTIONS_LENGTH) {
    return {
      ok: false,
      error: `Instructions must be ${MAX_PERSONA_INSTRUCTIONS_LENGTH} characters or fewer.`,
    };
  }

  const detected = detectSecrets(`${name}\n${role}\n${instructions}`);
  if (detected.length > 0) {
    return {
      ok: false,
      error: `Remove sensitive credentials (${detected[0]!.label}) before saving a persona.`,
    };
  }

  return {
    ok: true,
    value: { name, role, instructions, pinned: Boolean(input.pinned) },
  };
}
