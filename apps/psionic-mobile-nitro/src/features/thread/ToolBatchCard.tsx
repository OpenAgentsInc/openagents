import { useMemo, useState } from "react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import type { DaemonLogItem } from "../../runtime/daemonApi.ts";

export interface ToolBatchCardProps {
  readonly items: ReadonlyArray<DaemonLogItem>;
  readonly defaultExpanded?: boolean;
}

type ToolAggregateStatus = "done" | "running" | "error";

function resolveBatchStatus(items: ReadonlyArray<DaemonLogItem>): ToolAggregateStatus {
  let hasRunning = false;
  for (const item of items) {
    if (item.toolStatus === "error") return "error";
    if (item.toolStatus === "running") hasRunning = true;
  }
  return hasRunning ? "running" : "done";
}

function statusDotColor(status: ToolAggregateStatus | undefined): string {
  switch (status) {
    case "error":
      return "#F87171";
    case "running":
      return "#22D3EE";
    default:
      return "#34D399";
  }
}

function statusLabel(status: ToolAggregateStatus | undefined): string {
  switch (status) {
    case "error":
      return "ERR";
    case "running":
      return "RUN";
    default:
      return "OK";
  }
}

function buildSummaryLine(items: ReadonlyArray<DaemonLogItem>): string {
  const count = items.length;
  const prefix = `${count} tool ${count === 1 ? "call" : "calls"}`;
  const names: string[] = [];
  for (const item of items) {
    const name = item.toolName?.trim() || "Tool";
    names.push(name);
  }
  if (names.length === 0) return prefix;
  const visible = names.slice(0, 4);
  const overflow = names.length - visible.length;
  const suffix = overflow > 0 ? `${visible.join(" · ")} · +${overflow}` : visible.join(" · ");
  return `${prefix} · ${suffix}`;
}

function ToolDetailRow({
  item,
  isLast,
}: {
  readonly item: DaemonLogItem;
  readonly isLast: boolean;
}) {
  const status = item.toolStatus ?? "done";
  const dotColor = statusDotColor(status);
  const name = item.toolName?.trim() || "Tool";
  const hasInput = Boolean(item.toolInputPreview && item.toolInputPreview.trim().length > 0);
  const hasOutput = Boolean(item.toolOutputPreview && item.toolOutputPreview.trim().length > 0);
  const hasSummary = Boolean(item.text && item.text.trim().length > 0);

  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 6,
        paddingTop: 8,
        paddingBottom: isLast ? 2 : 8,
        borderWidth: 0,
      }}
      style={{
        background: "#0B0D10",
      }}
    >
      {/* Divider above row */}
      <View
        layout={{ height: 1, marginBottom: 4 }}
        style={{ background: "#1E242D" }}
      />

      {/* Tool Name + Status */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            flexShrink: 1,
          }}
        >
          <View
            layout={{ width: 7, height: 7 }}
            style={{ background: dotColor, cornerRadius: 4 }}
          />
          <Text
            color="#E2E8F0"
            fontSize={12}
            fontWeight="semibold"
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
          >
            {name}
          </Text>
        </View>

        <Text
          color={dotColor}
          fontSize={10}
          fontWeight="bold"
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {statusLabel(status)}
        </Text>
      </View>

      {hasSummary ? (
        <Text color="#94A3B8" fontSize={12} numberOfLines={2}>
          {item.text}
        </Text>
      ) : null}

      {hasInput ? (
        <View
          layout={{
            flexDirection: "column",
            gap: 3,
            paddingHorizontal: 9,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: "#05070A",
            borderColor: "#1E242D",
            cornerRadius: 8,
          }}
        >
          <Text
            color="#64748B"
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            INPUT
          </Text>
          <Text color="#CBD5E1" fontSize={11} numberOfLines={3}>
            {item.toolInputPreview!}
          </Text>
        </View>
      ) : null}

      {hasOutput ? (
        <View
          layout={{
            flexDirection: "column",
            gap: 3,
            paddingHorizontal: 9,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: "#05070A",
            borderColor: status === "error" ? "#7F1D1D" : "#1E242D",
            cornerRadius: 8,
          }}
        >
          <Text
            color={status === "error" ? "#F87171" : "#64748B"}
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            OUTPUT
          </Text>
          <Text
            color={status === "error" ? "#FCA5A5" : "#94A3B8"}
            fontSize={11}
            numberOfLines={4}
          >
            {item.toolOutputPreview!}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Calm darklit work-log card that folds consecutive `role === "tool"` entries
 * into a single tap-to-expand row with aggregate status indicator and per-tool
 * input/output previews.
 */
export function ToolBatchCard({
  items,
  defaultExpanded = false,
}: ToolBatchCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const batchStatus = useMemo(() => resolveBatchStatus(items), [items]);
  const summaryLine = useMemo(() => buildSummaryLine(items), [items]);
  const dotColor = statusDotColor(batchStatus);

  const toggleGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      setExpanded((prev) => !prev);
    };
    return [tap];
  }, []);

  if (items.length === 0) return null;

  return (
    <View
      layout={{
        flexDirection: "column",
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: batchStatus === "error" ? "#7F1D1D" : "#1E242D",
        cornerRadius: 12,
      }}
    >
      {/* Tap-to-Expand Summary Row */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
        gestureRecognizers={toggleGestures}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            flexGrow: 1,
            flexShrink: 1,
          }}
        >
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: dotColor, cornerRadius: 4 }}
          />
          <Text
            color="#CBD5E1"
            fontSize={12}
            fontWeight="semibold"
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
            layout={{ flexShrink: 1 }}
          >
            {summaryLine}
          </Text>
        </View>

        <Text
          color="#64748B"
          fontSize={12}
          fontWeight="bold"
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {expanded ? "▾" : "▸"}
        </Text>
      </View>

      {/* Expanded Per-Tool Breakdown */}
      {expanded ? (
        <View layout={{ flexDirection: "column", marginTop: 4 }}>
          {items.map((item, idx) => (
            <ToolDetailRow
              key={item.id}
              item={item}
              isLast={idx === items.length - 1}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
