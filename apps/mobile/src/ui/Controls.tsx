import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { PillBadge } from "./Badge.tsx";
import { Button } from "./Button.tsx";
import { PSIONIC_FONTS } from "./fonts.ts";
import { Pressable } from "./Pressable.tsx";
import { THEME } from "./theme.ts";

export function SegmentedControl<T extends string>(props: {
  readonly options: ReadonlyArray<T>;
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        padding: 4,
        gap: 4,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: 12,
      }}
    >
      {props.options.map((opt) => {
        const active = opt === props.value;
        return (
          <Pressable
            key={opt}
            onPress={() => props.onChange(opt)}
            layout={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingVertical: 7,
              paddingHorizontal: 8,
            }}
            style={{
              background: active ? THEME.surface2 : "#00000000",
              cornerRadius: 9,
            }}
          >
            <Text
              color={active ? THEME.inkPrimary : THEME.inkMuted}
              font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
              fontSize={13}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {opt}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function MenuChipRow(props: {
  readonly items: ReadonlyArray<{ readonly id: string; readonly label: string; readonly count?: number }>;
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <ScrollView
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      layout={{ flex: 0, height: 34 }}
    >
      <ScrollViewContent layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        {props.items.map((item) => {
          const active = item.id === props.selectedId;
          return (
            <Pressable
              key={item.id}
              onPress={() => props.onSelect(item.id)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderWidth: 1,
              }}
              style={{
                background: active ? THEME.accentBg : THEME.surface1,
                borderColor: active ? THEME.accent : THEME.border,
                cornerRadius: 999,
              }}
            >
              <Text
                color={active ? THEME.accent : THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.medium}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {item.label}
              </Text>
              {item.count !== undefined ? (
                <Text
                  color={active ? THEME.accent : THEME.inkMuted}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {String(item.count)}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollViewContent>
    </ScrollView>
  );
}

export interface TreeNodeItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "folder" | "file";
  readonly depth: number;
  readonly badge?: string;
}

export function FileTreeCard(props: { readonly nodes: ReadonlyArray<TreeNodeItem> }) {
  const [selectedId, setSelectedId] = useState(props.nodes[1]?.id ?? "");
  return (
    <View
      layout={{ paddingVertical: 6, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      {props.nodes.map((node) => {
        const selected = node.id === selectedId;
        return (
          <Pressable
            key={node.id}
            onPress={() => setSelectedId(node.id)}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingVertical: 8,
              paddingRight: 14,
              paddingLeft: 14 + node.depth * 16,
            }}
            style={{
              background: selected ? THEME.accentBg : "#00000000",
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <Text
                color={node.kind === "folder" ? THEME.accent : THEME.inkMuted}
                font={PSIONIC_FONTS.mono.bold}
                fontSize={11}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {node.kind === "folder" ? "▾" : "·"}
              </Text>
              <Text
                color={selected ? THEME.inkPrimary : THEME.inkSecondary}
                font={PSIONIC_FONTS.mono.regular}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ flex: 1 }}
              >
                {node.name}
              </Text>
            </View>
            {node.badge ? <PillBadge label={node.badge} tone="ok" mono={true} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function ColorSwatchRow(props: {
  readonly label: string;
  readonly colors: ReadonlyArray<{ readonly name: string; readonly hex: string }>;
}) {
  const [selected, setSelected] = useState(props.colors[0]?.hex ?? THEME.accent);
  const current = props.colors.find((c) => c.hex === selected);
  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
          {props.label}
        </Text>
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {current ? `${current.name} · ${current.hex}` : selected}
        </Text>
      </View>
      <View layout={{ flexDirection: "row", gap: 10 }}>
        {props.colors.map((c) => {
          const active = c.hex === selected;
          return (
            <Pressable
              key={c.hex}
              onPress={() => setSelected(c.hex)}
              layout={{
                width: 30,
                height: 30,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: active ? 2 : 1,
              }}
              style={{
                background: c.hex,
                borderColor: active ? "#FFFFFF" : THEME.borderStrong,
                cornerRadius: 999,
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

export function SecureSecretField(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly initialValue?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const [raw, setRaw] = useState(props.initialValue ?? "oa_live_9f83c2a4d7e1");
  return (
    <View
      layout={{ padding: 14, gap: 8, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
          {props.label}
        </Text>
        <Pressable onPress={() => setRevealed((v) => !v)}>
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {revealed ? "Hide" : "Reveal"}
          </Text>
        </Pressable>
      </View>
      {revealed ? (
        <TextInput
          verbatim={true}
          placeholder={props.placeholder}
          defaultValue={raw}
          onTextChanged={(ev) => setRaw(ev.text)}
          layout={{ minHeight: 38, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.borderStrong,
            cornerRadius: 10,
          }}
        />
      ) : (
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 10, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.separator,
            cornerRadius: 10,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {"•".repeat(Math.max(12, Math.min(24, raw.length)))}
          </Text>
        </View>
      )}
    </View>
  );
}

export function ShimmerSkeletonCard() {
  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 16,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View
          layout={{ width: 28, height: 28 }}
          style={{ background: THEME.surface2, cornerRadius: 999 }}
        />
        <View layout={{ flex: 1, gap: 6 }}>
          <View
            layout={{ height: 12, width: "68%" }}
            style={{ background: THEME.surface2, cornerRadius: 6 }}
          />
          <View
            layout={{ height: 10, width: "42%" }}
            style={{ background: THEME.surface0, cornerRadius: 6 }}
          />
        </View>
      </View>
      <View
        layout={{ height: 10, width: "92%" }}
        style={{ background: THEME.surface2, cornerRadius: 6 }}
      />
      <View
        layout={{ height: 10, width: "76%" }}
        style={{ background: THEME.surface0, cornerRadius: 6 }}
      />
    </View>
  );
}

export function EnvironmentConnectionNotice(props: {
  readonly hostName: string;
  readonly state: "reconnecting" | "offline" | "connected";
}) {
  const [status, setStatus] = useState(props.state);
  const tone = status === "connected" ? "ok" : status === "reconnecting" ? "warn" : "danger";
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderWidth: 1,
      }}
      style={{
        background:
          status === "connected"
            ? THEME.okBg
            : status === "reconnecting"
              ? THEME.warnBg
              : THEME.dangerBg,
        borderColor:
          status === "connected"
            ? THEME.okBorder
            : status === "reconnecting"
              ? THEME.warnBorder
              : THEME.dangerBorder,
        cornerRadius: 14,
      }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {status === "connected"
            ? `${props.hostName} connected`
            : status === "reconnecting"
              ? `Reconnecting to ${props.hostName}...`
              : `${props.hostName} unreachable`}
        </Text>
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
          {status === "connected" ? "Tailscale · 3ms" : "Racing LAN + Tailscale routes"}
        </Text>
      </View>
      <Button
        label={status === "connected" ? "Test drop" : "Reconnect"}
        variant={status === "connected" ? "secondary" : "primary"}
        size="sm"
        onPress={() => setStatus(status === "connected" ? "reconnecting" : "connected")}
      />
      <PillBadge label={status.toUpperCase()} tone={tone} mono={true} />
    </View>
  );
}

export function SwipeActionDemoRow(props: {
  readonly title: string;
  readonly subtitle: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const [lastAction, setLastAction] = useState<string | null>(null);
  return (
    <View layout={{ gap: 6 }}>
      <View
        layout={{ flexDirection: "row", alignItems: "stretch", overflow: "hidden", borderWidth: 1 }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 16,
        }}
      >
        <Pressable
          onPress={() => setRevealed((v) => !v)}
          layout={{ flex: 1, padding: 14, gap: 3 }}
        >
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
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {lastAction ? `Action: ${lastAction} (tap row to toggle)` : props.subtitle}
          </Text>
        </Pressable>
        {revealed ? (
          <View layout={{ flexDirection: "row" }}>
            <Pressable
              onPress={() => {
                setLastAction("Pinned");
                setRevealed(false);
              }}
              layout={{ paddingHorizontal: 14, justifyContent: "center" }}
              style={{ background: THEME.accentBg }}
            >
              <Text color={THEME.accent} font={PSIONIC_FONTS.sans.semibold} fontSize={12}>
                Pin
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setLastAction("Archived");
                setRevealed(false);
              }}
              layout={{ paddingHorizontal: 14, justifyContent: "center" }}
              style={{ background: THEME.dangerBg }}
            >
              <Text color={THEME.danger} font={PSIONIC_FONTS.sans.semibold} fontSize={12}>
                Archive
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function ContextMenuDemo() {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState("Tap to open context menu");
  const actions = ["Copy link", "Fork thread", "Hand off to Cloud Agent", "Archive thread"];
  return (
    <View layout={{ gap: 8 }}>
      <Button
        label={open ? "Close Context Menu" : "Open Context Menu ⋯"}
        variant="secondary"
        size="sm"
        onPress={() => setOpen((v) => !v)}
      />
      {open ? (
        <View
          layout={{ overflow: "hidden", borderWidth: 1 }}
          style={{
            background: THEME.surface2,
            borderColor: THEME.borderStrong,
            cornerRadius: 16,
          }}
        >
          {actions.map((act, idx) => (
            <View key={act}>
              {idx > 0 ? <View layout={{ height: 1 }} style={{ background: THEME.separator }} /> : null}
              <Pressable
                onPress={() => {
                  setPicked(`Picked: ${act}`);
                  setOpen(false);
                }}
                layout={{ paddingHorizontal: 14, paddingVertical: 11 }}
              >
                <Text
                  color={act.startsWith("Archive") ? THEME.danger : THEME.inkPrimary}
                  font={PSIONIC_FONTS.sans.medium}
                  fontSize={14}
                >
                  {act}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
        {picked}
      </Text>
    </View>
  );
}
