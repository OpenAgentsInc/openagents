import * as stylex from "@stylexjs/stylex";
import type {
  AutopilotAuditAction,
  AutopilotAuditEntry,
  AutopilotAuditStatus,
  DesktopBridgeApi,
} from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useCallback, useEffect, useState } from "react";
import { panelSx } from "./autopilotPanelStyles.ts";

const DEFAULT_AUDIT_LIMIT = 30;

export type AuditStatusFilter = "all" | AutopilotAuditStatus;

export function formatAuditActionLabel(action: AutopilotAuditAction): string {
  switch (action) {
    case "routine.run":
      return "Routine run";
    case "routine.skipped_gate":
      return "Gate skipped";
    case "routine.failed":
      return "Routine failed";
    case "morning_brief.dispatched":
      return "Morning Brief";
    case "memory.upsert":
      return "Memory saved";
    case "memory.delete":
      return "Memory deleted";
    case "persona.upsert":
      return "Persona updated";
    case "persona.delete":
      return "Persona deleted";
    case "secret.saved":
      return "Secret saved";
    case "config.updated":
      return "Config updated";
    case "storage.recovered":
      return "Storage recovered";
  }
}

export function formatAuditTimestamp(
  timestamp: string,
  nowMs: number = Date.now(),
): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "";
  const deltaMs = Math.max(0, nowMs - ms);
  const mins = Math.floor(deltaMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function filterAuditEntries(
  entries: readonly AutopilotAuditEntry[],
  status: AuditStatusFilter = "all",
  limit?: number,
): readonly AutopilotAuditEntry[] {
  const filtered =
    status === "all"
      ? entries.slice()
      : entries.filter((entry) => entry.status === status);
  filtered.sort((a, b) => {
    const aMs = Date.parse(a.timestamp);
    const bMs = Date.parse(b.timestamp);
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });
  return limit !== undefined && limit >= 0 ? filtered.slice(0, limit) : filtered;
}

export interface AuditLogPanelProps {
  readonly desktopApi?: DesktopBridgeApi;
  readonly initialEntries?: readonly AutopilotAuditEntry[];
  readonly statusFilter?: AuditStatusFilter;
  readonly limit?: number;
}

const sx = stylex.create({
  titleLine: {
    display: "flex",
    alignItems: "baseline",
    gap: noirSpace.sm,
    minWidth: 0,
  },
  action: {
    fontSize: noirType.base,
    fontWeight: 550,
    color: noirColors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  status: {
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  statusError: {
    color: noirColors.ink,
  },
  time: {
    marginLeft: "auto",
    fontSize: noirType.sm,
    color: noirColors.inkMuted,
    flexShrink: 0,
  },
  summary: {
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkMuted,
    wordBreak: "break-word",
  },
});

export function AuditLogPanel({
  desktopApi,
  initialEntries,
  statusFilter = "all",
  limit = DEFAULT_AUDIT_LIMIT,
}: AuditLogPanelProps) {
  const api =
    desktopApi ??
    (typeof window !== "undefined"
      ? (window as { openAgentsDesktop?: DesktopBridgeApi }).openAgentsDesktop
      : undefined);

  const [entries, setEntries] = useState<readonly AutopilotAuditEntry[]>(() =>
    initialEntries ? filterAuditEntries(initialEntries, "all") : [],
  );
  const [refreshing, setRefreshing] = useState(false);

  const loadEntries = useCallback(async () => {
    if (!api?.getAutopilotAuditLog) return;
    setRefreshing(true);
    try {
      const list = await api.getAutopilotAuditLog(limit);
      setEntries(filterAuditEntries(list, "all"));
    } catch {
      // Ignore transient IPC errors.
    } finally {
      setRefreshing(false);
    }
  }, [api, limit]);

  useEffect(() => {
    if (!api?.getAutopilotAuditLog) return;
    let cancelled = false;
    void api
      .getAutopilotAuditLog(limit)
      .then((list) => {
        if (!cancelled) setEntries(filterAuditEntries(list, "all"));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, limit]);

  const visibleEntries = filterAuditEntries(entries, statusFilter, limit);

  return (
    <section {...stylex.props(panelSx.panel)} aria-label="Autopilot activity log">
      <div {...stylex.props(panelSx.header)}>
        <span {...stylex.props(panelSx.heading)}>Activity</span>
        <button
          type="button"
          {...stylex.props(panelSx.textBtn, refreshing && panelSx.btnDisabled)}
          disabled={refreshing}
          onClick={() => void loadEntries()}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {visibleEntries.length === 0 ? (
        <div {...stylex.props(panelSx.empty)}>No recent Autopilot activity yet.</div>
      ) : (
        <div {...stylex.props(panelSx.list)}>
          {visibleEntries.map((entry) => {
            const timeLabel = formatAuditTimestamp(entry.timestamp);
            return (
              <div key={entry.id} {...stylex.props(panelSx.row)}>
                <div {...stylex.props(panelSx.rowMain)}>
                  <div {...stylex.props(sx.titleLine)}>
                    <span {...stylex.props(sx.action)}>
                      {formatAuditActionLabel(entry.action)}
                    </span>
                    <span
                      {...stylex.props(
                        sx.status,
                        entry.status === "error" && sx.statusError,
                      )}
                      data-status={entry.status}
                    >
                      {entry.status}
                    </span>
                    {timeLabel && <span {...stylex.props(sx.time)}>{timeLabel}</span>}
                  </div>
                  <div {...stylex.props(sx.summary)}>{entry.summary}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
