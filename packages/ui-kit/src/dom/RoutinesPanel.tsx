import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi, RoutineRecord, RoutineRunRecord } from "@openagentsinc/app-contracts";
import {
  buildRoutineInputFromPreset,
  isPresetInstalled,
  ROUTINE_PRESETS,
  type RoutinePresetId,
} from "@openagentsinc/shared/app";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { RoutinesPanelProps } from "../contracts/index.ts";
import {
  type FormattedRoutineStatus,
  formatRoutineNextRun,
  formatRoutineSchedule,
  formatRoutineStatus,
  formatRunDuration,
  formatTargetLabel,
  type NewRoutineFormInput,
  type RoutineTargetKind,
  validateNewRoutineForm,
} from "../models/routinesPanelLogic.ts";
import { panelSx, routinesSx } from "./autopilotPanelStyles.ts";
import { Badge } from "./Badge.tsx";
import { Button } from "./Button.tsx";
import { Input } from "./Input.tsx";
import { SectionHeader } from "./SectionHeader.tsx";
import { Switch } from "./Switch.tsx";
import { Textarea } from "./Textarea.tsx";

export * from "../models/routinesPanelLogic.ts";
export type { RoutinesPanelProps };

const EMPTY_FORM: NewRoutineFormInput = {
  title: "",
  cronExpression: "0 9 * * 1-5",
  prompt: "",
  gateCommand: "",
  targetKind: "auto-hybrid",
};

function statusToneStyle(tone: FormattedRoutineStatus["tone"]) {
  switch (tone) {
    case "ok": return routinesSx.toneOk;
    case "active": return routinesSx.toneActive;
    case "warn": return routinesSx.toneWarn;
    case "error": return routinesSx.toneError;
    default: return routinesSx.toneMuted;
  }
}

export function RoutinesPanel({
  desktopApi,
  initialRoutines,
  initialRunsByRoutine,
  initialExpandedId = null,
}: RoutinesPanelProps) {
  const api =
    desktopApi ??
    (typeof window !== "undefined"
      ? (window as { openAgentsDesktop?: DesktopBridgeApi }).openAgentsDesktop
      : undefined);

  const [routines, setRoutines] = useState<readonly RoutineRecord[]>(() =>
    initialRoutines ? initialRoutines.slice() : [],
  );
  const [runsByRoutine, setRunsByRoutine] = useState<
    Readonly<Record<string, readonly RoutineRunRecord[]>>
  >(() => (initialRunsByRoutine ? { ...initialRunsByRoutine } : {}));
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId);
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(() => new Set());
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<NewRoutineFormInput>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [installingPresetId, setInstallingPresetId] = useState<RoutinePresetId | null>(null);

  const loadRuns = useCallback(async (routineId: string) => {
    if (!api) return;
    try {
      const runs = await api.listRoutineRuns(routineId, 8);
      setRunsByRoutine((prev) => ({ ...prev, [routineId]: runs }));
    } catch {
      // Ignore run-history read errors.
    }
  }, [api]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    void api.listRoutines().then((list) => { if (!cancelled) setRoutines(list); }).catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  useEffect(() => {
    if (!api) return;
    return api.onRoutineRunRecorded(({ run, routine }) => {
      setRoutines((prev) =>
        prev.some((r) => r.id === routine.id)
          ? prev.map((r) => (r.id === routine.id ? routine : r))
          : [routine, ...prev],
      );
      setRunsByRoutine((prev) => {
        const next = [run, ...(prev[routine.id] ?? []).filter((item) => item.id !== run.id)];
        return { ...prev, [routine.id]: next.slice(0, 8) };
      });
      setRunningIds((prev) => {
        if (!prev.has(routine.id)) return prev;
        const next = new Set(prev);
        next.delete(routine.id);
        return next;
      });
    });
  }, [api]);

  const handleToggleExpand = useCallback((routineId: string) => {
    setExpandedId((prev) => {
      const next = prev === routineId ? null : routineId;
      if (next) void loadRuns(next);
      return next;
    });
  }, [loadRuns]);

  const handleToggleEnabled = useCallback(async (routine: RoutineRecord) => {
    if (!api) return;
    const updated = await api.upsertRoutine({ ...routine, enabled: !routine.enabled, updatedAt: Date.now() });
    if (updated) setRoutines((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  }, [api]);

  const handleRunNow = useCallback(async (routineId: string) => {
    if (!api) return;
    setRunningIds((prev) => new Set(prev).add(routineId));
    setExpandedId(routineId);
    try {
      await api.runRoutineNow(routineId);
      await loadRuns(routineId);
    } finally {
      setRunningIds((prev) => {
        const next = new Set(prev);
        next.delete(routineId);
        return next;
      });
    }
  }, [api, loadRuns]);

  const handleDelete = useCallback(async (routineId: string) => {
    if (!api || !(await api.deleteRoutine(routineId))) return;
    setRoutines((prev) => prev.filter((r) => r.id !== routineId));
    if (expandedId === routineId) setExpandedId(null);
  }, [api, expandedId]);

  const handleCreate = useCallback(async (e: FormEvent) => {
    e.preventDefault();
    if (!api || saving) return;
    const validated = validateNewRoutineForm(form);
    if (!validated.ok) { setFormError(validated.error); return; }
    setSaving(true);
    setFormError(null);
    try {
      const saved = await api.upsertRoutine({
        id: `routine-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: validated.value.title,
        cronExpression: validated.value.cronExpression,
        prompt: validated.value.prompt,
        ...(validated.value.gateCommand !== undefined
          ? { gateCommand: validated.value.gateCommand }
          : {}),
        target: validated.value.target,
        timezone: validated.value.timezone,
        enabled: true,
        approvalPolicy: "auto",
        updatedAt: Date.now(),
      });
      if (!saved) { setFormError("Could not save routine. Check schedule syntax."); return; }
      setRoutines((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      setForm(EMPTY_FORM);
      setShowForm(false);
    } finally {
      setSaving(false);
    }
  }, [api, form, saving]);

  const handleInstallPreset = useCallback(async (presetId: RoutinePresetId) => {
    if (!api || installingPresetId) return;
    setInstallingPresetId(presetId);
    try {
      const saved = await api.upsertRoutine(buildRoutineInputFromPreset(presetId));
      if (saved) setRoutines((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
    } finally {
      setInstallingPresetId(null);
    }
  }, [api, installingPresetId]);

  return (
    <section {...stylex.props(panelSx.panel)} aria-label="Scheduled routines">
      <SectionHeader
        title="Routines"
        actionLabel="New routine"
        showAction={!showForm}
        onAction={() => { setFormError(null); setShowForm(true); }}
      />

      {showForm && (
        <form {...stylex.props(panelSx.form)} onSubmit={(e) => void handleCreate(e)}>
          <div {...stylex.props(panelSx.formGrid)}>
            <Input
              type="text"
              size="normal"
              placeholder="Routine name"
              ariaLabel="Routine name"
              value={form.title}
              onChangeValue={(title) => setForm((p) => ({ ...p, title }))}
            />
            <Input
              type="text"
              size="normal"
              monospace
              placeholder="0 9 * * 1-5"
              ariaLabel="Cron expression"
              value={form.cronExpression}
              onChangeValue={(cronExpression) => setForm((p) => ({ ...p, cronExpression }))}
            />
            <select
              {...stylex.props(panelSx.input)}
              aria-label="Execution target"
              value={form.targetKind}
              onChange={(e) => setForm((p) => ({ ...p, targetKind: e.target.value as RoutineTargetKind }))}
            >
              <option value="auto-hybrid">Auto (local + cloud)</option>
              <option value="paired-desktop">Local Mac</option>
              <option value="cloud-eve">Cloud</option>
            </select>
            <Input
              type="text"
              size="normal"
              monospace
              placeholder="Optional local check command"
              ariaLabel="Local check command"
              value={form.gateCommand ?? ""}
              onChangeValue={(gateCommand) => setForm((p) => ({ ...p, gateCommand }))}
            />
          </div>
          <Textarea
            placeholder="Prompt to run when scheduled…"
            ariaLabel="Routine prompt"
            rows={2}
            value={form.prompt}
            onChangeValue={(prompt) => setForm((p) => ({ ...p, prompt }))}
          />
          <div {...stylex.props(panelSx.formFooter)}>
            <span {...stylex.props(panelSx.error)} role={formError ? "alert" : undefined}>{formError ?? ""}</span>
            <div {...stylex.props(panelSx.actions)}>
              <Button
                type="button"
                kind="borderless"
                size="normal"
                onClick={() => { setShowForm(false); setFormError(null); }}
              >
                Cancel
              </Button>
              <Button type="submit" kind="primary" size="normal" disabled={saving}>
                {saving ? "Saving…" : "Create routine"}
              </Button>
            </div>
          </div>
        </form>
      )}

      {routines.length === 0 ? (
        <div {...stylex.props(panelSx.empty)}>No scheduled routines yet.</div>
      ) : (
        <div {...stylex.props(panelSx.list)}>
          {routines.map((routine) => {
            const isRunning = runningIds.has(routine.id);
            const isExpanded = expandedId === routine.id;
            const status = formatRoutineStatus(isRunning ? "running" : routine.lastRunStatus);
            const runs = runsByRoutine[routine.id] ?? [];

            return (
              <div key={routine.id} {...stylex.props(routinesSx.item)}>
                <div {...stylex.props(routinesSx.row)}>
                  <button
                    type="button"
                    {...stylex.props(routinesSx.mainBtn)}
                    aria-expanded={isExpanded}
                    onClick={() => handleToggleExpand(routine.id)}
                  >
                    <div {...stylex.props(routinesSx.titleLine)}>
                      <span {...stylex.props(routinesSx.title)}>{routine.title}</span>
                      <span {...stylex.props(routinesSx.status, statusToneStyle(status.tone))}>
                        {status.label}
                      </span>
                    </div>
                    <div {...stylex.props(routinesSx.meta)}>
                      <span {...stylex.props(routinesSx.mono)}>
                        {formatRoutineSchedule(routine.cronExpression, routine.timezone)}
                      </span>
                      <span>· {formatRoutineNextRun(routine.nextRunAt, routine.enabled)}</span>
                      <span>· {formatTargetLabel(routine.target)}</span>
                      {routine.gateCommand && <span title={routine.gateCommand}>· Local check</span>}
                    </div>
                  </button>
                  <div {...stylex.props(routinesSx.controls)}>
                    <Button
                      type="button"
                      kind="borderless"
                      size="small"
                      ariaLabel={`Run ${routine.title} now`}
                      disabled={isRunning}
                      onClick={() => void handleRunNow(routine.id)}
                    >
                      Run now
                    </Button>
                    <Button
                      type="button"
                      kind="danger-borderless"
                      size="small"
                      ariaLabel={`Delete ${routine.title}`}
                      onClick={() => void handleDelete(routine.id)}
                    >
                      Delete
                    </Button>
                    <Switch
                      checked={routine.enabled}
                      ariaLabel={`Toggle ${routine.title}`}
                      onCheckedChange={() => void handleToggleEnabled(routine)}
                    />
                  </div>
                </div>

                {isExpanded && (
                  <div {...stylex.props(routinesSx.runs)}>
                    {isRunning && (
                      <div {...stylex.props(routinesSx.runRow)}>
                        <span {...stylex.props(routinesSx.status, routinesSx.toneActive)}>Running…</span>
                        <span {...stylex.props(routinesSx.runTime)}>now</span>
                      </div>
                    )}
                    {runs.length === 0 && !isRunning ? (
                      <div {...stylex.props(routinesSx.runEmpty)}>No runs recorded yet.</div>
                    ) : (
                      runs.map((run) => {
                        const runStatus = formatRoutineStatus(run.status);
                        return (
                          <div key={run.id} {...stylex.props(routinesSx.runRow)}>
                            <div {...stylex.props(routinesSx.runHead)}>
                              <span {...stylex.props(routinesSx.status, statusToneStyle(runStatus.tone))}>
                                {runStatus.label}
                              </span>
                              <span {...stylex.props(routinesSx.runTime)}>
                                {new Date(run.startedAt).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}{" "}
                                · {formatRunDuration(run.startedAt, run.finishedAt)}
                              </span>
                            </div>
                            {run.summary && (
                              <div {...stylex.props(routinesSx.runSummary)}>{run.summary}</div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <section {...stylex.props(routinesSx.presets)} aria-label="Routine presets">
        <h3 {...stylex.props(routinesSx.subheading)}>Presets</h3>
        <div {...stylex.props(panelSx.list)}>
          {ROUTINE_PRESETS.map((preset) => {
            const installed = isPresetInstalled(preset, routines);
            const installing = installingPresetId === preset.id;
            return (
              <div key={preset.id} {...stylex.props(routinesSx.item, routinesSx.row)}>
                <div {...stylex.props(routinesSx.mainStatic)}>
                  <div {...stylex.props(routinesSx.titleLine)}>
                    <span {...stylex.props(routinesSx.title)}>{preset.title}</span>
                    {preset.gateCommand && (
                      <Badge
                        size="small"
                        tone="neutral"
                        title={preset.gateCommand}
                        label="Local check"
                      />
                    )}
                  </div>
                  <div {...stylex.props(routinesSx.meta)}>
                    <span {...stylex.props(routinesSx.mono)}>{preset.cronExpression}</span>
                    <span>· {preset.description}</span>
                  </div>
                </div>
                <div {...stylex.props(routinesSx.controls)}>
                  {installed ? (
                    <Badge size="small" tone="neutral" label="Added" />
                  ) : (
                    <Button
                      type="button"
                      kind="borderless"
                      size="small"
                      ariaLabel={`Add ${preset.title} routine`}
                      disabled={installingPresetId !== null}
                      onClick={() => void handleInstallPreset(preset.id)}
                    >
                      {installing ? "Adding…" : "Add"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </section>
  );
}
