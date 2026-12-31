import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { DiffStatBadge, PillBadge } from "../ui/Badge.tsx";
import { SegmentedControl } from "../ui/Controls.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export function PullRequestCard() {
  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 18 }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <PillBadge label="PR #412" tone="ok" mono={true} />
          <PillBadge label="CHECKS PASS" tone="accent" mono={true} />
        </View>
        <DiffStatBadge additions={1195} deletions={80} />
      </View>
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15} lineHeight={21}>
        feat: native OABridge Keychain + Bonjour & Tailscale zero-code Mac connection
      </Text>
      <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
        OpenAgentsInc/openagents · feat/tailnet-bridge → main
      </Text>
    </View>
  );
}

export function IssueAndReactionsCard() {
  const [reactions, setReactions] = useState([
    { id: "r1", emoji: "👍", count: 6, active: true },
    { id: "r2", emoji: "🚀", count: 3, active: false },
    { id: "r3", emoji: "👀", count: 2, active: false },
  ]);

  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 18 }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <PillBadge label="ISSUE #15071" tone="warn" mono={true} />
        <PillBadge label="P0" tone="danger" mono={true} />
      </View>
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
        Zealot-Large distillation & mobile voice dictation cartridge
      </Text>
      <View layout={{ flexDirection: "row", gap: 8 }}>
        {reactions.map((r) => (
          <Pressable
            key={r.id}
            onPress={() =>
              setReactions((prev) =>
                prev.map((x) =>
                  x.id === r.id
                    ? { ...x, active: !x.active, count: x.active ? x.count - 1 : x.count + 1 }
                    : x,
                ),
              )
            }
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderWidth: 1,
            }}
            style={{
              background: r.active ? THEME.accentBg : THEME.surface0,
              borderColor: r.active ? THEME.accent : THEME.border,
              cornerRadius: 999,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
              {r.emoji}
            </Text>
            <Text
              color={r.active ? THEME.accent : THEME.inkSecondary}
              font={PSIONIC_FONTS.mono.medium}
              fontSize={12}
            >
              {String(r.count)}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function WorkflowTimelineCard() {
  const steps = [
    { name: "Type-check & Nitrogen codegen", duration: "4s", state: "pass" as const },
    { name: "Static Hermes AOT bundle", duration: "22s", state: "pass" as const },
    { name: "Archive & sign Release IPA", duration: "1m 48s", state: "pass" as const },
    { name: "Upload to Internal TestFlight", duration: "9s", state: "pass" as const },
  ];
  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 18 }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
          Release Pipeline · Build 1503
        </Text>
        <PillBadge label="PASSED" tone="ok" mono={true} />
      </View>
      <View layout={{ gap: 8 }}>
        {steps.map((s) => (
          <View
            key={s.name}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <Text color={THEME.ok} font={PSIONIC_FONTS.mono.bold} fontSize={12}>
                ✓
              </Text>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ flex: 1 }}
              >
                {s.name}
              </Text>
            </View>
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
              {s.duration}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function UsageChartAndLimitsCard() {
  const [tab, setTab] = useState<"Cost" | "Tokens" | "Limits">("Cost");
  const bars = [
    { day: "Mon", pct: 32, val: "$1.40" },
    { day: "Tue", pct: 54, val: "$2.80" },
    { day: "Wed", pct: 41, val: "$2.10" },
    { day: "Thu", pct: 86, val: "$4.65" },
    { day: "Fri", pct: 68, val: "$3.50" },
    { day: "Sat", pct: 25, val: "$1.10" },
    { day: "Sun", pct: 74, val: "$3.95" },
  ];

  return (
    <View
      layout={{ padding: 15, gap: 14, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 18 }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <View layout={{ gap: 2 }}>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={12}>
            OpenAgents USD Credits
          </Text>
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.bold} fontSize={22}>
            {tab === "Cost" ? "$19.50" : tab === "Tokens" ? "4.82M" : "82% left"}
          </Text>
        </View>
        <PillBadge label="PLUS $20/MO" tone="accent" mono={true} />
      </View>

      <SegmentedControl options={["Cost", "Tokens", "Limits"]} value={tab} onChange={setTab} />

      <View
        layout={{
          flexDirection: "row",
          alignItems: "flex-end",
          justifyContent: "space-between",
          height: 92,
          gap: 8,
          paddingTop: 10,
        }}
      >
        {bars.map((b) => (
          <View key={b.day} layout={{ flex: 1, alignItems: "center", gap: 6 }}>
            <View
              layout={{ width: "100%", height: Math.max(12, Math.round(b.pct * 0.68)) }}
              style={{
                background: b.pct > 75 ? THEME.accent : THEME.accentBorder,
                cornerRadius: 6,
              }}
            />
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={10}>
              {b.day}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function ModelPickerCard() {
  const models = [
    { id: "neon", name: "Gemini 4 Neon", tag: "CLOUD · DEFAULT" },
    { id: "carbon", name: "Gemini 4 Carbon", tag: "CLOUD · DEEP" },
    { id: "zeratul", name: "Psionic Zeratul", tag: "HYBRID S1+S2" },
    { id: "pq4a", name: "PQ4A Local", tag: "MAC GPU · $0" },
  ] as const;
  const [selected, setSelected] = useState<string>("neon");
  const [effort, setEffort] = useState<"Low" | "Med" | "High">("High");

  return (
    <View
      layout={{ padding: 15, gap: 12, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 18 }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
        Model & Reasoning Effort
      </Text>
      <View layout={{ gap: 6 }}>
        {models.map((m) => {
          const active = m.id === selected;
          return (
            <Pressable
              key={m.id}
              onPress={() => setSelected(m.id)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderWidth: 1,
              }}
              style={{
                background: active ? THEME.accentBg : THEME.surface0,
                borderColor: active ? THEME.accent : THEME.separator,
                cornerRadius: 12,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
                {m.name}
              </Text>
              <PillBadge label={m.tag} tone={active ? "accent" : "neutral"} mono={true} />
            </Pressable>
          );
        })}
      </View>
      <SegmentedControl options={["Low", "Med", "High"]} value={effort} onChange={setEffort} />
    </View>
  );
}

export function StoreUpdatePill() {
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
      style={{ background: THEME.accentBg, borderColor: THEME.accent, cornerRadius: 999 }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={13}>
        OpenAgents v1.0.0 (1503) ready
      </Text>
      <PillBadge label="UPDATE" tone="accent" mono={true} />
    </View>
  );
}
