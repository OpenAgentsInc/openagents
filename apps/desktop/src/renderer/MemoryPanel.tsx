import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi, MemoryCategory, MemoryRecord } from "@openagentsinc/app-contracts";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { memorySx, panelSx } from "./autopilotPanelStyles.ts";
import {
  filterMemoryRecords,
  formatMemoryCategory,
  formatMemoryScope,
  formatMemoryUpdatedAt,
  MAX_MEMORY_TEXT_LENGTH,
  MEMORY_CATEGORIES,
  MEMORY_FILTER_TABS,
  type MemoryCategoryFilter,
  type NewMemoryFormInput,
  sortMemoryRecords,
  validateNewMemoryForm,
} from "./memoryPanelLogic.ts";

export * from "./memoryPanelLogic.ts";

export interface MemoryPanelProps {
  readonly desktopApi?: DesktopBridgeApi;
  readonly initialItems?: readonly MemoryRecord[];
}

const EMPTY_FORM: NewMemoryFormInput = {
  category: "preference",
  text: "",
  scope: "global",
};

export function MemoryPanel({ desktopApi, initialItems }: MemoryPanelProps) {
  const api =
    desktopApi ??
    (typeof window !== "undefined"
      ? (window as { openAgentsDesktop?: DesktopBridgeApi }).openAgentsDesktop
      : undefined);

  const [items, setItems] = useState<readonly MemoryRecord[]>(() =>
    initialItems ? sortMemoryRecords(initialItems) : [],
  );
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<NewMemoryFormInput>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState<MemoryCategory>("preference");
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void api.listMemory().then((list) => { if (!cancelled) setItems(sortMemoryRecords(list)); }).catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  const visibleItems = useMemo(
    () => filterMemoryRecords(items, categoryFilter, searchQuery),
    [items, categoryFilter, searchQuery],
  );

  const handleCreate = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (!api || saving) return;
    const validated = validateNewMemoryForm(form);
    if (!validated.ok) { setFormError(validated.error); return; }
    setSaving(true);
    setFormError(null);
    try {
      const saved = await api.upsertMemory({
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text: validated.value.text,
        category: validated.value.category,
        scope: validated.value.scope,
        source: "desktop-settings",
        updatedAt: Date.now(),
      });
      if (!saved) { setFormError("Could not save memory."); return; }
      setItems((prev) => sortMemoryRecords([saved, ...prev.filter((m) => m.id !== saved.id)]));
      setForm(EMPTY_FORM);
      setShowForm(false);
    } finally {
      setSaving(false);
    }
  }, [api, form, saving]);

  const handleStartEdit = useCallback((item: MemoryRecord) => {
    setEditingId(item.id);
    setEditCategory(item.category);
    setEditText(item.text);
    setEditError(null);
  }, []);

  const handleSaveEdit = useCallback(async (e: FormEvent, item: MemoryRecord) => {
    e.preventDefault();
    if (!api || savingEdit) return;
    const validated = validateNewMemoryForm({ category: editCategory, text: editText, scope: item.scope });
    if (!validated.ok) { setEditError(validated.error); return; }
    setSavingEdit(true);
    setEditError(null);
    try {
      const saved = await api.upsertMemory({
        id: item.id,
        text: validated.value.text,
        category: validated.value.category,
        scope: validated.value.scope,
        source: item.source ?? "desktop-settings",
        updatedAt: Date.now(),
      });
      if (!saved) { setEditError("Could not update memory."); return; }
      setItems((prev) => sortMemoryRecords([saved, ...prev.filter((m) => m.id !== saved.id)]));
      setEditingId(null);
    } finally {
      setSavingEdit(false);
    }
  }, [api, editCategory, editText, savingEdit]);

  const handleDelete = useCallback(async (id: string) => {
    if (!api || deletingIds.has(id)) return;
    setDeletingIds((prev) => new Set(prev).add(id));
    try {
      if (await api.deleteMemory(id)) {
        setItems((prev) => prev.filter((item) => item.id !== id));
        if (editingId === id) setEditingId(null);
      }
    } finally {
      setDeletingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, [api, deletingIds, editingId]);

  return (
    <section {...stylex.props(panelSx.panel)} aria-label="Autopilot memory">
      <div {...stylex.props(panelSx.header)}>
        <div {...stylex.props(memorySx.headingGroup)}>
          <span {...stylex.props(panelSx.heading)}>Memory</span>
          {items.length > 0 && <span {...stylex.props(memorySx.count)}>{items.length}</span>}
        </div>
        {!showForm && (
          <button type="button" {...stylex.props(panelSx.primaryBtn)} onClick={() => { setFormError(null); setShowForm(true); }}>
            Add memory
          </button>
        )}
      </div>

      {showForm && (
        <form {...stylex.props(panelSx.form)} onSubmit={(e) => void handleCreate(e)}>
          <select {...stylex.props(panelSx.input, memorySx.select)} aria-label="Memory category" value={form.category} onChange={(e) => setForm((prev) => ({ ...prev, category: e.target.value as MemoryCategory }))}>
            {MEMORY_CATEGORIES.map((category) => (
              <option key={category} value={category}>{formatMemoryCategory(category)}</option>
            ))}
          </select>
          <textarea {...stylex.props(panelSx.textarea)} placeholder="Something Autopilot should remember…" aria-label="Memory content" rows={2} maxLength={MAX_MEMORY_TEXT_LENGTH} value={form.text} onChange={(e) => setForm((prev) => ({ ...prev, text: e.target.value }))} />
          <div {...stylex.props(panelSx.formFooter)}>
            <span {...stylex.props(panelSx.error)} role={formError ? "alert" : undefined}>{formError ?? ""}</span>
            <div {...stylex.props(panelSx.actions)}>
              <button type="button" {...stylex.props(panelSx.textBtn)} onClick={() => { setShowForm(false); setFormError(null); }}>Cancel</button>
              <button type="submit" {...stylex.props(panelSx.primaryBtn, saving && panelSx.btnDisabled)} disabled={saving}>{saving ? "Saving…" : "Save memory"}</button>
            </div>
          </div>
        </form>
      )}

      <div {...stylex.props(memorySx.toolbar)}>
        <div {...stylex.props(memorySx.tabs)} role="tablist" aria-label="Filter memories by category">
          {MEMORY_FILTER_TABS.map((tab) => {
            const active = categoryFilter === tab.id;
            return (
              <button key={tab.id} type="button" role="tab" aria-selected={active} {...stylex.props(memorySx.tab, active && memorySx.tabActive)} onClick={() => setCategoryFilter(tab.id)}>
                {tab.label}
              </button>
            );
          })}
        </div>
        <div {...stylex.props(memorySx.searchWrap)}>
          <input type="text" {...stylex.props(memorySx.searchInput)} placeholder="Search memories…" aria-label="Search memories" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
          {searchQuery && (
            <button type="button" {...stylex.props(memorySx.clearSearch)} aria-label="Clear memory search" onClick={() => setSearchQuery("")}>×</button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div {...stylex.props(memorySx.emptyState)}>
          <div {...stylex.props(memorySx.emptyTitle)}>No saved memories yet.</div>
          <div {...stylex.props(memorySx.emptyHint)}>
            Autopilot remembers preferences, ongoing projects, and key facts you save here.
          </div>
        </div>
      ) : visibleItems.length === 0 ? (
        <div {...stylex.props(memorySx.filteredEmpty)}>
          <span>No matching memories.</span>
          <button type="button" {...stylex.props(panelSx.textBtn)} onClick={() => { setCategoryFilter("all"); setSearchQuery(""); }}>
            Clear filter
          </button>
        </div>
      ) : (
        <div {...stylex.props(panelSx.list)}>
          {visibleItems.map((item) => {
            const isDeleting = deletingIds.has(item.id);
            const isEditing = editingId === item.id;
            const updatedLabel = formatMemoryUpdatedAt(item.updatedAt);

            return (
              <div key={item.id} {...stylex.props(panelSx.row)}>
                {isEditing ? (
                  <form {...stylex.props(memorySx.editForm)} onSubmit={(e) => void handleSaveEdit(e, item)}>
                    <select {...stylex.props(panelSx.input, memorySx.select)} aria-label="Edit memory category" value={editCategory} onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}>
                      {MEMORY_CATEGORIES.map((category) => (
                        <option key={category} value={category}>{formatMemoryCategory(category)}</option>
                      ))}
                    </select>
                    <textarea {...stylex.props(panelSx.textarea)} aria-label="Edit memory content" rows={2} maxLength={MAX_MEMORY_TEXT_LENGTH} value={editText} onChange={(e) => setEditText(e.target.value)} />
                    <div {...stylex.props(panelSx.formFooter)}>
                      <span {...stylex.props(panelSx.error)} role={editError ? "alert" : undefined}>{editError ?? ""}</span>
                      <div {...stylex.props(panelSx.actions)}>
                        <button type="button" {...stylex.props(panelSx.textBtn)} onClick={() => { setEditingId(null); setEditError(null); }}>Cancel</button>
                        <button type="submit" {...stylex.props(panelSx.primaryBtn, savingEdit && panelSx.btnDisabled)} disabled={savingEdit}>{savingEdit ? "Saving…" : "Save"}</button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <>
                    <div {...stylex.props(panelSx.rowMain)}>
                      <div {...stylex.props(memorySx.text)}>{item.text}</div>
                      <div {...stylex.props(memorySx.meta)}>
                        <span>{formatMemoryCategory(item.category)}</span>
                        <span>· {formatMemoryScope(item.scope)}</span>
                        {updatedLabel && <span>· {updatedLabel}</span>}
                      </div>
                    </div>
                    <div {...stylex.props(memorySx.rowActions)}>
                      <button type="button" {...stylex.props(panelSx.textBtn)} disabled={isDeleting} onClick={() => handleStartEdit(item)}>Edit</button>
                      <button type="button" {...stylex.props(panelSx.textBtn, panelSx.textBtnDanger, isDeleting && panelSx.btnDisabled)} disabled={isDeleting} onClick={() => void handleDelete(item.id)}>
                        {isDeleting ? "Deleting…" : "Delete"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
