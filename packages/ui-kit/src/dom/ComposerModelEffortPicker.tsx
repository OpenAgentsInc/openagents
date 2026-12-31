import * as stylex from "@stylexjs/stylex";
import type { AgyEffortLevel } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  computeEffortBars,
  EFFORT_LABELS,
} from "@openagentsinc/shared/app";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComposerModelEffortPickerProps } from "../contracts/index.ts";
import { filterModelFamilies } from "../models/composerLogic.ts";

export type { ComposerModelEffortPickerProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  anchor: {
    position: "relative",
    display: "inline-flex",
  },
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.sm,
    height: "28px",
    paddingBlock: 0,
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.md,
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  triggerOpen: {
    backgroundColor: noirColors.hover,
    color: noirColors.ink,
  },
  triggerDisabled: {
    opacity: 0.5,
    cursor: noirCursor.control,
  },
  triggerAgent: {
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
    fontWeight: 600,
  },
  triggerSep: {
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
  },
  triggerModel: {
    color: noirColors.ink,
    maxWidth: "190px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  triggerEffort: {
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
  },
  triggerEffortOpen: {
    color: noirColors.ink,
  },
  chevron: {
    opacity: 0.72,
    flexShrink: 0,
  },
  popover: {
    position: "absolute",
    bottom: "calc(100% + 10px)",
    left: 0,
    zIndex: noirZIndex.popover,
    display: "flex",
    flexDirection: "column",
    width: "470px",
    maxWidth: "calc(100vw - 64px)",
    maxHeight: "400px",
    backgroundColor: noirColors.popover,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderStrong,
    borderRadius: "14px",
    boxShadow: noirElevation.shadowHigh,
    overflow: "hidden",
  },
  providerTabs: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.xs,
    paddingBlock: noirSpace.sm,
    paddingInline: "10px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    backgroundColor: noirColors.surfaceTintFaint,
    flexShrink: 0,
    overflowX: "auto",
  },
  providerTab: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "26px",
    paddingBlock: 0,
    paddingInline: "10px",
    borderRadius: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.sm,
    fontWeight: 500,
    whiteSpace: "nowrap",
    flexShrink: 0,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  providerTabSelected: {
    backgroundColor: noirColors.surfaceActive,
    borderColor: noirColors.borderStrong,
    color: noirColors.ink,
  },
  providerTabDisabled: {
    opacity: 0.42,
    cursor: noirCursor.control,
  },
  providerTabNeedsSetup: {
    opacity: {
      default: 0.72,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": 1,
      },
    },
    cursor: noirCursor.control,
  },
  providerManageBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "26px",
    height: "26px",
    marginLeft: "auto",
    padding: 0,
    borderRadius: "7px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    flexShrink: 0,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  statusDot: {
    width: "6px",
    height: "6px",
    borderRadius: noirRadii.pill,
    flexShrink: 0,
  },
  dotReady: { backgroundColor: noirColors.success },
  dotInstalled: { backgroundColor: noirColors.warning },
  dotMissing: { backgroundColor: noirColors.inkSecondary },
  grid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 260px) minmax(0, 210px)",
    minHeight: 0,
    flex: 1,
  },
  col: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  colModels: {
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: noirColors.borderSubtle,
  },
  head: {
    paddingTop: "10px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    flexShrink: 0,
  },
  search: {
    width: "100%",
    backgroundColor: "transparent",
    borderWidth: 0,
    outline: "none",
    fontSize: noirType.md,
    color: noirColors.ink,
    paddingBlock: "2px",
    paddingInline: "4px",
  },
  effortHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    fontSize: noirType.sm,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    minHeight: "39px",
  },
  effortHeadModel: {
    color: noirColors.inkSecondary,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  list: {
    flex: 1,
    overflowY: "auto",
    padding: "6px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    height: "32px",
    paddingBlock: 0,
    paddingInline: noirSpace.sm,
    borderRadius: "7px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.ink,
    fontSize: noirType.md,
    textAlign: "left",
    cursor: noirCursor.control,
    width: "100%",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  rowSelected: {
    backgroundColor: noirColors.surfaceActive,
  },
  rowEffortLead: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  rowLabel: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  check: {
    fontSize: noirType.sm,
    color: noirColors.accent,
    flexShrink: 0,
  },
  defaultTag: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  empty: {
    paddingBlock: "12px",
    paddingInline: noirSpace.sm,
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  glyphSvg: {
    flexShrink: 0,
  },
});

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
      {...stylex.props(sx.glyphSvg)}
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
          opacity={index < filled ? 1 : 0.35}
        />
      ))}
    </svg>
  );
}

/**
 * Compact Coder Noir agent, model, and thinking-effort selector.
 * Keeps clean spacing (no dot separator) between model name and effort level.
 */
export function ComposerModelEffortPicker({
  agents,
  selectedAgentId,
  agentLocked,
  families,
  selectedFamilyId,
  selectedEffort,
  supportsEffort,
  disabled,
  defaultOpen = false,
  onSelectAgent,
  onConfigureAgent,
  onSelectModel,
  onSelectEffort,
}: ComposerModelEffortPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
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

  const filteredFamilies = useMemo(
    () => filterModelFamilies(families, search),
    [families, search],
  );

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
    <div ref={containerRef} {...stylex.props(sx.anchor)}>
      <button
        type="button"
        disabled={disabled}
        data-popover-open={open ? "true" : undefined}
        data-menu-open={open ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
        {...stylex.props(
          sx.trigger,
          open && sx.triggerOpen,
          disabled && sx.triggerDisabled,
        )}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${agentName} · ${activeFamily.label}${supportsEffort ? ` ${EFFORT_LABELS[activeEffort]}` : ""}`}
      >
        <span {...stylex.props(sx.triggerAgent)}>{agentName}</span>
        <span {...stylex.props(sx.triggerSep)} aria-hidden="true">·</span>
        <span {...stylex.props(sx.triggerModel)}>{activeFamily.label}</span>
        {supportsEffort && (
          <span {...stylex.props(sx.triggerEffort, open && sx.triggerEffortOpen)}>
            {EFFORT_LABELS[activeEffort]}
          </span>
        )}
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          {...stylex.props(sx.chevron)}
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
        <div
          {...stylex.props(sx.popover)}
          role="dialog"
          aria-label="Agent, model, and thinking level"
        >
          {agents.length > 0 && (
            <div {...stylex.props(sx.providerTabs)} role="tablist" aria-label="Agent">
              {agents.map((agent) => {
                const selected = agent.id === selectedAgentId;
                const lockedOut = Boolean(agentLocked && !selected);
                const unavailable = !agent.ready;
                const canConfigureUnavailable = unavailable && Boolean(onConfigureAgent);
                const isDisabled = canConfigureUnavailable ? false : lockedOut || unavailable;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-selected={selected ? "true" : undefined}
                    data-active={selected ? "true" : undefined}
                    data-disabled={isDisabled ? "true" : undefined}
                    data-needs-setup={canConfigureUnavailable ? "true" : undefined}
                    disabled={isDisabled}
                    title={
                      canConfigureUnavailable
                        ? `${agent.name}: ${agent.statusDetail} — Click to configure`
                        : lockedOut
                          ? "Start a new thread to switch agent"
                          : `${agent.name}: ${agent.statusDetail}`
                    }
                    {...stylex.props(
                      sx.providerTab,
                      selected && sx.providerTabSelected,
                      isDisabled && sx.providerTabDisabled,
                      canConfigureUnavailable && sx.providerTabNeedsSetup,
                    )}
                    onClick={() => {
                      if (unavailable) {
                        if (onConfigureAgent) {
                          setOpen(false);
                          onConfigureAgent(agent.id);
                        }
                        return;
                      }
                      if (!selected && !lockedOut) {
                        onSelectAgent(agent.id);
                      }
                    }}
                  >
                    <span
                      {...stylex.props(
                        sx.statusDot,
                        agent.ready
                          ? sx.dotReady
                          : agent.installed
                            ? sx.dotInstalled
                            : sx.dotMissing,
                      )}
                      aria-hidden="true"
                    />
                    <span>{agent.name}</span>
                  </button>
                );
              })}
              {onConfigureAgent && (
                <button
                  type="button"
                  aria-label="Configure harnesses"
                  title="Configure harnesses"
                  {...stylex.props(sx.providerManageBtn)}
                  onClick={() => {
                    setOpen(false);
                    onConfigureAgent(selectedAgentId);
                  }}
                >
                  <svg aria-hidden="true" width="13.5" height="13.5" viewBox="0 0 16 16" fill="none">
                    <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
                    <path
                      d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          )}

          <div {...stylex.props(sx.grid)}>
            <div {...stylex.props(sx.col, sx.colModels)}>
              <div {...stylex.props(sx.head)}>
                <input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  aria-label={`Search ${agentName} models`}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${agentName} models…`}
                  {...stylex.props(sx.search)}
                />
              </div>
              <div {...stylex.props(sx.list)} role="listbox" aria-label="Models">
                {filteredFamilies.map((family) => {
                  const selected = family.familyId === activeFamily.familyId;
                  return (
                    <button
                      key={family.familyId || "__default__"}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-list-row="true"
                      data-selected={selected ? "true" : undefined}
                      data-active={selected ? "true" : undefined}
                      {...stylex.props(sx.row, selected && sx.rowSelected)}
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
                      <span {...stylex.props(sx.rowLabel)}>{family.label}</span>
                      {selected && <span {...stylex.props(sx.check)}>✓</span>}
                    </button>
                  );
                })}
                {filteredFamilies.length === 0 && (
                  <div {...stylex.props(sx.empty)}>No matching models</div>
                )}
              </div>
            </div>

            <div {...stylex.props(sx.col)}>
              <div {...stylex.props(sx.head, sx.effortHead)}>
                <span>Thinking</span>
                <span {...stylex.props(sx.effortHeadModel)}>{activeFamily.label}</span>
              </div>
              <div {...stylex.props(sx.list)} role="radiogroup" aria-label="Thinking level">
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
                        data-list-row="true"
                        data-selected={selected ? "true" : undefined}
                        data-active={selected ? "true" : undefined}
                        {...stylex.props(sx.row, selected && sx.rowSelected)}
                        onClick={() => {
                          onSelectEffort(level);
                          setOpen(false);
                        }}
                      >
                        <span {...stylex.props(sx.rowEffortLead)}>
                          <EffortGlyph count={levelBars.count} filled={levelBars.filled} />
                          <span {...stylex.props(sx.rowLabel)}>{EFFORT_LABELS[level]}</span>
                        </span>
                        {selected ? (
                          <span {...stylex.props(sx.check)}>✓</span>
                        ) : level === activeFamily.defaultEffort ? (
                          <span {...stylex.props(sx.defaultTag)}>Default</span>
                        ) : null}
                      </button>
                    );
                  })
                ) : (
                  <div {...stylex.props(sx.empty)}>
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
