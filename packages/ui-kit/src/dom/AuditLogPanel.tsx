import * as stylex from "@stylexjs/stylex";
import type {
  AutopilotAuditEntry,
  DesktopBridgeApi,
} from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useCallback, useEffect, useState } from "react";
import type { AuditLogPanelProps } from "../contracts/index.ts";
import {
  DEFAULT_AUDIT_LIMIT,
  filterAuditEntries,
  formatAuditActionLabel,
  formatAuditTimestamp,
} from "../models/auditLogPanelLogic.ts";
import { panelSx } from "./autopilotPanelStyles.ts";
import { SectionHeader } from "./SectionHeader.tsx";

export * from "../models/auditLogPanelLogic.ts";
export type { AuditLogPanelProps };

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
    color: noirColors.inkSecondary,
    flexShrink: 0,
  },
  summary: {
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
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
      <SectionHeader
        title="Activity"
        actionLabel={refreshing ? "Refreshing…" : "Refresh"}
        actionVariant="text"
        actionDisabled={refreshing}
        onAction={() => void loadEntries()}
      />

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
