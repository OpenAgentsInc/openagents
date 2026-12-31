import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { DiffStatBadge, PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface ThreadRowModel {
  readonly id: string;
  readonly project: string;
  readonly title: string;
  readonly branch: string;
  readonly additions: number;
  readonly deletions: number;
  readonly status: "running" | "approval" | "settled";
  readonly updatedAgo: string;
  readonly unread?: boolean;
}

export function ThreadListRow(props: {
  readonly item: ThreadRowModel;
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  const dotColor =
    props.item.status === "running"
      ? THEME.accent
      : props.item.status === "approval"
        ? THEME.warn
        : THEME.ok;

  return (
    <Pressable
      onPress={props.onPress}
      layout={{ padding: 14, gap: 8, borderWidth: 1 }}
      style={{
        background: props.selected ? THEME.accentBg : THEME.surface1,
        borderColor: props.selected ? THEME.accent : THEME.border,
        cornerRadius: 18,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: dotColor, cornerRadius: 999 }}
          />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {props.item.title}
          </Text>
        </View>
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.item.updatedAgo}
        </Text>
      </View>

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <PillBadge label={props.item.project} tone="neutral" mono={true} />
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {props.item.branch}
          </Text>
        </View>
        <DiffStatBadge additions={props.item.additions} deletions={props.item.deletions} />
      </View>
    </Pressable>
  );
}

export function ThreadListSelectionBar(props: {
  readonly count: number;
  readonly onArchive: () => void;
  readonly onClear: () => void;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface2,
        borderColor: THEME.accentBorder,
        cornerRadius: 16,
      }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={13}>
        {`${props.count} selected`}
      </Text>
      <View layout={{ flexDirection: "row", gap: 8 }}>
        <Button label="Archive" variant="danger" size="sm" onPress={props.onArchive} />
        <Button label="Done" variant="secondary" size="sm" onPress={props.onClear} />
      </View>
    </View>
  );
}

export function HostPressurePill(props: {
  readonly hostName: string;
  readonly memoryGb: string;
  readonly level: "warn" | "critical";
}) {
  const isCrit = props.level === "critical";
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderWidth: 1,
      }}
      style={{
        background: isCrit ? THEME.dangerBg : THEME.warnBg,
        borderColor: isCrit ? THEME.dangerBorder : THEME.warnBorder,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
        <PillBadge label={isCrit ? "MEM HIGH" : "PRESSURE"} tone={isCrit ? "danger" : "warn"} mono={true} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          {`${props.hostName} · Agent RAM ${props.memoryGb}`}
        </Text>
      </View>
    </View>
  );
}

export function PendingTaskRow(props: {
  readonly title: string;
  readonly schedule: string;
  readonly nextRun: string;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        padding: 14,
        gap: 10,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      <View layout={{ flex: 1, gap: 3 }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={14}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.title}
        </Text>
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.schedule}
        </Text>
      </View>
      <PillBadge label={props.nextRun} tone="accent" mono={true} />
    </View>
  );
}

const COMMANDS = [
  { id: "new", label: "New agent thread", shortcut: "⌘N" },
  { id: "pair", label: "Pair workstation over Tailscale", shortcut: "⌘P" },
  { id: "diff", label: "Jump to changed files diff", shortcut: "⌘D" },
  { id: "term", label: "Toggle remote VT terminal", shortcut: "⌘J" },
] as const;

export function CommandPaletteCard() {
  const [query, setQuery] = useState("");
  const [ran, setRan] = useState<string | null>(null);
  const filtered = COMMANDS.filter((c) =>
    c.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.borderStrong,
        cornerRadius: 18,
      }}
    >
      <View layout={{ padding: 12 }}>
        <TextInput
          placeholder="Type a command or jump to thread..."
          defaultValue=""
          onTextChanged={(ev) => setQuery(ev.text)}
          layout={{ minHeight: 36, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.border,
            cornerRadius: 10,
          }}
        />
      </View>
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      {filtered.map((cmd, idx) => (
        <View key={cmd.id}>
          {idx > 0 ? <View layout={{ height: 1 }} style={{ background: THEME.separator }} /> : null}
          <Pressable
            onPress={() => setRan(cmd.label)}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 11,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
              {cmd.label}
            </Text>
            <PillBadge label={cmd.shortcut} tone="neutral" mono={true} />
          </Pressable>
        </View>
      ))}
      {ran ? (
        <View layout={{ paddingHorizontal: 14, paddingBottom: 10 }}>
          <Text color={THEME.accent} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
            {`Triggered: ${ran}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
