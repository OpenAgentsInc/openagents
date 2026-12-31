import * as stylex from "@stylexjs/stylex";
import type { AgentPersonaRecord, DesktopBridgeApi } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { detectSecrets } from "@openagentsinc/shared/app";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { panelSx } from "./autopilotPanelStyles.ts";

const MAX_PERSONA_NAME_LENGTH = 120;
const MAX_PERSONA_ROLE_LENGTH = 240;
const MAX_PERSONA_INSTRUCTIONS_LENGTH = 8_000;
const DEFAULT_SUMMARY_PREVIEW_LENGTH = 140;

export interface NewPersonaFormInput {
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly pinned?: boolean;
}

export type NewPersonaValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly name: string;
        readonly role: string;
        readonly instructions: string;
        readonly pinned: boolean;
      };
    }
  | { readonly ok: false; readonly error: string };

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

export interface PersonasPanelProps {
  readonly desktopApi?: DesktopBridgeApi;
  readonly initialItems?: readonly AgentPersonaRecord[];
}

const EMPTY_FORM: NewPersonaFormInput = {
  name: "",
  role: "",
  instructions: "",
  pinned: false,
};

const sx = stylex.create({
  titleLine: {
    display: "flex",
    alignItems: "baseline",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  name: {
    fontSize: noirType.base,
    fontWeight: 550,
    color: noirColors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  defaultTag: {
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  summary: {
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkMuted,
    wordBreak: "break-word",
  },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.sm,
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
    cursor: "pointer",
    userSelect: "none",
  },
});

export function PersonasPanel({ desktopApi, initialItems }: PersonasPanelProps) {
  const api =
    desktopApi ??
    (typeof window !== "undefined"
      ? (window as { openAgentsDesktop?: DesktopBridgeApi }).openAgentsDesktop
      : undefined);

  const [items, setItems] = useState<readonly AgentPersonaRecord[]>(() =>
    initialItems ? sortPersonaRecords(initialItems) : [],
  );
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<NewPersonaFormInput>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void api.listPersonas().then((list) => { if (!cancelled) setItems(sortPersonaRecords(list)); }).catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  const handleCreate = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (!api || saving) return;
    const validated = validateNewPersonaForm(form);
    if (!validated.ok) { setFormError(validated.error); return; }
    setSaving(true);
    setFormError(null);
    try {
      const saved = await api.upsertPersona({
        id: `persona-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: validated.value.name,
        role: validated.value.role,
        instructions: validated.value.instructions,
        icon: "sparkles",
        accentColor: "#ededed",
        allowedConnectors: [],
        skillIds: [],
        pinned: validated.value.pinned,
        updatedAt: Date.now(),
      });
      if (!saved) { setFormError("Could not save persona."); return; }
      setItems((prev) => sortPersonaRecords([saved, ...prev.filter((p) => p.id !== saved.id)]));
      setForm(EMPTY_FORM);
      setShowForm(false);
    } finally {
      setSaving(false);
    }
  }, [api, form, saving]);

  const handleDelete = useCallback(async (id: string) => {
    if (!api || deletingIds.has(id)) return;
    setDeletingIds((prev) => new Set(prev).add(id));
    try {
      if (await api.deletePersona(id)) {
        setItems((prev) => prev.filter((item) => item.id !== id));
      }
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, [api, deletingIds]);

  return (
    <section {...stylex.props(panelSx.panel)} aria-label="Autopilot personas">
      <div {...stylex.props(panelSx.header)}>
        <span {...stylex.props(panelSx.heading)}>Personas</span>
        {!showForm && (
          <button
            type="button"
            {...stylex.props(panelSx.primaryBtn)}
            onClick={() => { setFormError(null); setShowForm(true); }}
          >
            New persona
          </button>
        )}
      </div>

      {showForm && (
        <form {...stylex.props(panelSx.form)} onSubmit={(e) => void handleCreate(e)}>
          <div {...stylex.props(panelSx.formGrid)}>
            <input
              type="text"
              {...stylex.props(panelSx.input)}
              placeholder="Name (e.g. Code Reviewer)"
              aria-label="Persona name"
              maxLength={MAX_PERSONA_NAME_LENGTH}
              value={form.name}
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
            />
            <input
              type="text"
              {...stylex.props(panelSx.input)}
              placeholder="Role or summary (optional)"
              aria-label="Persona role"
              maxLength={MAX_PERSONA_ROLE_LENGTH}
              value={form.role}
              onChange={(e) => setForm((prev) => ({ ...prev, role: e.target.value }))}
            />
          </div>
          <textarea
            {...stylex.props(panelSx.textarea)}
            placeholder="Instructions for how Autopilot should behave…"
            aria-label="Persona instructions"
            rows={3}
            maxLength={MAX_PERSONA_INSTRUCTIONS_LENGTH}
            value={form.instructions}
            onChange={(e) => setForm((prev) => ({ ...prev, instructions: e.target.value }))}
          />
          <label {...stylex.props(sx.toggle)}>
            <input
              type="checkbox"
              checked={Boolean(form.pinned)}
              onChange={(e) => setForm((prev) => ({ ...prev, pinned: e.target.checked }))}
            />
            <span>Set as default persona</span>
          </label>
          <div {...stylex.props(panelSx.formFooter)}>
            <span {...stylex.props(panelSx.error)} role={formError ? "alert" : undefined}>
              {formError ?? ""}
            </span>
            <div {...stylex.props(panelSx.actions)}>
              <button
                type="button"
                {...stylex.props(panelSx.textBtn)}
                onClick={() => { setShowForm(false); setFormError(null); }}
              >
                Cancel
              </button>
              <button
                type="submit"
                {...stylex.props(panelSx.primaryBtn, saving && panelSx.btnDisabled)}
                disabled={saving}
              >
                {saving ? "Saving…" : "Save persona"}
              </button>
            </div>
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div {...stylex.props(panelSx.empty)}>No custom personas yet.</div>
      ) : (
        <div {...stylex.props(panelSx.list)}>
          {items.map((item) => {
            const isDeleting = deletingIds.has(item.id);
            return (
              <div key={item.id} {...stylex.props(panelSx.row)}>
                <div {...stylex.props(panelSx.rowMain)}>
                  <div {...stylex.props(sx.titleLine)}>
                    <span {...stylex.props(sx.name)}>{item.name}</span>
                    {item.pinned && <span {...stylex.props(sx.defaultTag)}>Default</span>}
                  </div>
                  <div {...stylex.props(sx.summary)}>{formatPersonaSummary(item)}</div>
                </div>
                <button
                  type="button"
                  {...stylex.props(
                    panelSx.textBtn,
                    panelSx.textBtnDanger,
                    isDeleting && panelSx.btnDisabled,
                  )}
                  disabled={isDeleting}
                  onClick={() => void handleDelete(item.id)}
                >
                  {isDeleting ? "Deleting…" : "Delete"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
