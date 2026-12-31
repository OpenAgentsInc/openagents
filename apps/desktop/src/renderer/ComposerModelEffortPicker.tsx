import type { AcpAgentDescriptor, AgyEffortLevel } from "@openagentsinc/app-contracts";
import {
  type AgyModelFamily,
  computeEffortBars,
  EFFORT_LABELS,
} from "@openagentsinc/shared/app";
import { useEffect, useMemo, useRef, useState } from "react";

function effortBarHeights(count: number, maxBar: number): number[] {
  const step = Math.max(1, Math.round(maxBar / 2 / Math.max(count - 1, 1)));
  return Array.from({ length: count }, (_, index) => maxBar - (count - 1 - index) * step);
}

/**
 * Rising signal bars on whole pixels for reasoning effort levels.
 */
export function EffortGlyph({
  count,
  filled,
}: {
  readonly count: number;
  readonly filled: number;
}) {
  const height = 14;
  const baselineInset = 2;
  const step = 4;
  const width = step * count - 2;
  const maxBar = height - baselineInset;
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ width, height, flexShrink: 0 }}
    >
      {effortBarHeights(count, maxBar).map((barHeight, index) => (
        <rect
          key={index}
          x={index * step}
          y={maxBar - barHeight}
          width={2}
          height={barHeight}
          rx={0.5}
          fill="currentColor"
          opacity={index < filled ? 1 : 0.32}
        />
      ))}
    </svg>
  );
}

export function ComposerModelEffortPicker({
  agents,
  selectedAgentId,
  agentLocked,
  families,
  selectedFamilyId,
  selectedEffort,
  supportsEffort,
  disabled,
  onSelectAgent,
  onSelectModel,
  onSelectEffort,
}: {
  readonly agents: readonly AcpAgentDescriptor[];
  readonly selectedAgentId: string;
  readonly agentLocked?: boolean;
  readonly families: readonly AgyModelFamily[];
  readonly selectedFamilyId: string;
  readonly selectedEffort: AgyEffortLevel;
  readonly supportsEffort: boolean;
  readonly disabled?: boolean;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onSelectModel: (familyId: string, nextEffort: AgyEffortLevel) => void;
  readonly onSelectEffort: (effort: AgyEffortLevel) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null,
    [agents, selectedAgentId],
  );

  const activeFamily = useMemo(
    () => families.find((f) => f.familyId === selectedFamilyId) ?? families[0]!,
    [families, selectedFamilyId],
  );

  const activeEffort: AgyEffortLevel = activeFamily.efforts.includes(selectedEffort)
    ? selectedEffort
    : activeFamily.defaultEffort;

  const filteredFamilies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return families;
    return families.filter(
      (f) => f.label.toLowerCase().includes(q) || f.familyId.toLowerCase().includes(q),
    );
  }, [families, search]);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setTimeout(() => searchInputRef.current?.focus(), 10);

    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const agentName = activeAgent?.name ?? "Antigravity";

  return (
    <div ref={containerRef} className="oa-model-picker-anchor">
      <button
        type="button"
        disabled={disabled}
        className={`oa-composer-trigger ${open ? "open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${agentName} · ${activeFamily.label}${supportsEffort ? ` ${EFFORT_LABELS[activeEffort]}` : ""}`}
      >
        <span className="oa-composer-trigger-agent">{agentName}</span>
        <span className="oa-composer-trigger-sep">·</span>
        <span className="oa-composer-trigger-model">{activeFamily.label}</span>
        {supportsEffort && (
          <span className="oa-composer-trigger-effort">
            {EFFORT_LABELS[activeEffort]}
          </span>
        )}
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          style={{ opacity: 0.65, flexShrink: 0 }}
        >
          <path
            d="M4.5 6.5L8 10L11.5 6.5"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {open && (
        <div className="oa-model-popover oa-model-popover-with-providers" role="dialog" aria-label="Agent, model, and thinking level">
          {/* Top provider bar */}
          {agents.length > 0 && (
            <div className="oa-provider-tabs" role="tablist" aria-label="ACP Agent">
              {agents.map((agent) => {
                const selected = agent.id === selectedAgentId;
                const lockedOut = Boolean(agentLocked && !selected);
                const unavailable = !agent.ready;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    disabled={lockedOut || unavailable}
                    title={
                      lockedOut
                        ? "Start a new thread to switch ACP agent"
                        : `${agent.name}: ${agent.statusDetail}`
                    }
                    className={`oa-provider-tab ${selected ? "selected" : ""}`}
                    onClick={() => {
                      if (!selected && !lockedOut && !unavailable) {
                        onSelectAgent(agent.id);
                      }
                    }}
                  >
                    <span
                      className="oa-dot"
                      style={{
                        width: 6,
                        height: 6,
                        background: agent.ready
                          ? "#22c55e"
                          : agent.installed
                            ? "#f59e0b"
                            : "#64748b",
                      }}
                    />
                    <span>{agent.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="oa-model-popover-grid">
            {/* Left column: Model list */}
            <div className="oa-model-popover-col oa-model-popover-models">
              <div className="oa-model-popover-head">
                <input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${agentName} models…`}
                  className="oa-model-search"
                />
              </div>
              <div className="oa-model-popover-list" role="listbox" aria-label="Models">
                {filteredFamilies.map((family) => {
                  const selected = family.familyId === activeFamily.familyId;
                  return (
                    <button
                      key={family.familyId || "__default__"}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`oa-model-row ${selected ? "selected" : ""}`}
                      onClick={() => {
                        const nextEffort = family.efforts.includes(activeEffort)
                          ? activeEffort
                          : family.defaultEffort;
                        onSelectModel(family.familyId, nextEffort);
                        if (!supportsEffort) {
                          setOpen(false);
                        }
                      }}
                    >
                      <span className="oa-model-row-label">{family.label}</span>
                      {selected && <span className="oa-model-check">✓</span>}
                    </button>
                  );
                })}
                {filteredFamilies.length === 0 && (
                  <div className="oa-model-empty">No matching models</div>
                )}
              </div>
            </div>

            {/* Right column: Thinking / Effort level */}
            <div className="oa-model-popover-col oa-model-popover-effort">
              <div className="oa-model-popover-head oa-effort-head">
                <span>Thinking</span>
                <span className="oa-effort-head-model">{activeFamily.label}</span>
              </div>
              <div className="oa-model-popover-list" role="radiogroup" aria-label="Thinking level">
                {supportsEffort ? (
                  activeFamily.efforts.map((level) => {
                    const selected = level === activeEffort;
                    const levelBars = computeEffortBars(activeFamily.efforts, level);
                    return (
                      <button
                        key={level}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`oa-model-row ${selected ? "selected" : ""}`}
                        onClick={() => {
                          onSelectEffort(level);
                          setOpen(false);
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 8,
                            minWidth: 0,
                          }}
                        >
                          <EffortGlyph count={levelBars.count} filled={levelBars.filled} />
                          <span className="oa-model-row-label">{EFFORT_LABELS[level]}</span>
                        </span>
                        {selected ? (
                          <span className="oa-model-check">✓</span>
                        ) : level === activeFamily.defaultEffort ? (
                          <span className="oa-model-default-tag">Default</span>
                        ) : null}
                      </button>
                    );
                  })
                ) : (
                  <div className="oa-model-empty">
                    {agentName} manages thinking automatically per model.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
