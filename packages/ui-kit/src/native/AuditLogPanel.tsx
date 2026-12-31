import { SPACING } from "@openagentsinc/design-tokens";
import type { AutopilotAuditEntry } from "@openagentsinc/app-contracts";
import { useState } from "react";
import { View } from "nitro-ui-renderer";
import type { AuditLogPanelProps } from "../contracts/index.ts";
import {
  DEFAULT_AUDIT_LIMIT,
  filterAuditEntries,
  formatAuditActionLabel,
  formatAuditTimestamp,
} from "../models/auditLogPanelLogic.ts";
import { EmptyState } from "./EmptyState.tsx";
import { HairlineRow } from "./HairlineRow.tsx";
import { SectionHeader } from "./SectionHeader.tsx";

export * from "../models/auditLogPanelLogic.ts";
export type { AuditLogPanelProps };

export function AuditLogPanel({
  desktopApi,
  initialEntries,
  statusFilter = "all",
  limit = DEFAULT_AUDIT_LIMIT,
}: AuditLogPanelProps) {
  const [entries, setEntries] = useState<readonly AutopilotAuditEntry[]>(() =>
    initialEntries ? filterAuditEntries(initialEntries, "all") : [],
  );
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (!desktopApi?.getAutopilotAuditLog || refreshing) return;
    setRefreshing(true);
    try {
      const list = await desktopApi.getAutopilotAuditLog(limit);
      setEntries(filterAuditEntries(list, "all"));
    } catch {
      // Ignore transient bridge errors.
    } finally {
      setRefreshing(false);
    }
  };

  const visibleEntries = filterAuditEntries(entries, statusFilter, limit);

  return (
    <View layout={{ gap: SPACING.md }}>
      <SectionHeader
        title="Activity"
        count={visibleEntries.length}
        actionLabel={refreshing ? "Refreshing…" : "Refresh"}
        actionVariant="text"
        actionDisabled={refreshing}
        showAction={Boolean(desktopApi?.getAutopilotAuditLog)}
        onAction={() => void handleRefresh()}
      />

      {visibleEntries.length === 0 ? (
        <EmptyState title="No recent Autopilot activity yet." />
      ) : (
        <View>
          {visibleEntries.map((entry) => {
            const timeLabel = formatAuditTimestamp(entry.timestamp);
            return (
              <HairlineRow
                key={entry.id}
                title={formatAuditActionLabel(entry.action)}
                badge={entry.status}
                subtitle={entry.summary}
                meta={timeLabel || undefined}
              />
            );
          })}
        </View>
      )}
    </View>
  );
}
