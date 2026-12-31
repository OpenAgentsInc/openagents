import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export function ProviderSubagentBar(props: {
  readonly agents: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly status: "running" | "done";
  }>;
}) {
  const [stopped, setStopped] = useState(false);
  return (
    <View
      layout={{ padding: 13, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.accentBorder,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <PillBadge label={stopped ? "STOPPED" : "SUBAGENTS"} tone={stopped ? "neutral" : "accent"} mono={true} />
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={13}>
            {`${props.agents.length} parallel workers`}
          </Text>
        </View>
        <Button
          label={stopped ? "Resume" : "Stop all"}
          variant={stopped ? "secondary" : "danger"}
          size="sm"
          onPress={() => setStopped((v) => !v)}
        />
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {props.agents.map((a) => (
          <View
            key={a.id}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.border,
              cornerRadius: 999,
            }}
          >
            <View
              layout={{ width: 6, height: 6 }}
              style={{
                background: stopped ? THEME.inkMuted : a.status === "done" ? THEME.ok : THEME.accent,
                cornerRadius: 999,
              }}
            />
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {a.role}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function ThreadHandoffCard(props: {
  readonly fromTarget: string;
  readonly toTarget: string;
  readonly summary: string;
}) {
  const [accepted, setAccepted] = useState(false);
  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <PillBadge label="HANDOFF" tone="accent" mono={true} />
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
          {`${props.fromTarget} → ${props.toTarget}`}
        </Text>
      </View>
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={14} lineHeight={20}>
        {props.summary}
      </Text>
      <Button
        label={accepted ? "Handed off ✓" : `Continue on ${props.toTarget}`}
        variant={accepted ? "secondary" : "primary"}
        size="sm"
        onPress={() => setAccepted((v) => !v)}
      />
    </View>
  );
}

export function ThreadLifecycleRow(props: { readonly label: string; readonly detail: string }) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 }}>
      <View layout={{ flex: 1, height: 1 }} style={{ background: THEME.separator }} />
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={11}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {`${props.label} · ${props.detail}`}
      </Text>
      <View layout={{ flex: 1, height: 1 }} style={{ background: THEME.separator }} />
    </View>
  );
}

export function WorktreeSetupCard(props: {
  readonly branch: string;
  readonly path: string;
  readonly status: string;
}) {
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
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
          Isolated Git Worktree
        </Text>
        <PillBadge label={props.status} tone="ok" mono={true} />
      </View>
      <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={12}>
        {props.branch}
      </Text>
      <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
        {props.path}
      </Text>
    </View>
  );
}

export function HomeWidgetCard() {
  const [items, setItems] = useState([
    { id: "1", text: "Ship build 1503 to TestFlight", done: true },
    { id: "2", text: "Verify Tailscale auto-pair on iPhone", done: true },
    { id: "3", text: "Connect GitHub & Gmail OAuth", done: false },
  ]);
  const [rev, setRev] = useState(4);

  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.borderStrong,
        cornerRadius: 20,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={15}>
          Launch Checklist Widget
        </Text>
        <PillBadge label={`rev ${rev}`} tone="accent" mono={true} />
      </View>
      <View layout={{ gap: 6 }}>
        {items.map((item) => (
          <Pressable
            key={item.id}
            onPress={() => {
              setItems((prev) =>
                prev.map((row) => (row.id === item.id ? { ...row, done: !row.done } : row)),
              );
              setRev((r) => r + 1);
            }}
            layout={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 }}
          >
            <View
              layout={{
                width: 20,
                height: 20,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
              }}
              style={{
                background: item.done ? THEME.okBg : THEME.surface0,
                borderColor: item.done ? THEME.ok : THEME.borderStrong,
                cornerRadius: 6,
              }}
            >
              <Text color={THEME.ok} font={PSIONIC_FONTS.mono.bold} fontSize={11}>
                {item.done ? "✓" : ""}
              </Text>
            </View>
            <Text
              color={item.done ? THEME.inkMuted : THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={14}
              layout={{ flex: 1 }}
            >
              {item.text}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function UsageLimitRecoveryCard() {
  const [switched, setSwitched] = useState(false);
  return (
    <View
      layout={{ padding: 15, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.warnBg,
        borderColor: THEME.warnBorder,
        cornerRadius: 18,
      }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
        Cloud Burst Limit Reached
      </Text>
      <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>
        Switch to local paired MacBook Pro GPU (free) or add $20.00 in OpenAgents USD credits to continue.
      </Text>
      <View layout={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          label={switched ? "Routed to Mac GPU ✓" : "Use Mac GPU"}
          variant="primary"
          size="sm"
          onPress={() => setSwitched(true)}
        />
        <Button label="Add $20.00 Credits" variant="secondary" size="sm" onPress={() => {}} />
      </View>
    </View>
  );
}

export function AttachmentAndVoiceStrip() {
  const [playing, setPlaying] = useState(false);
  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, gap: 2 }}
          style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 12 }}
        >
          <Text color={THEME.accent} font={PSIONIC_FONTS.mono.bold} fontSize={10}>
            PNG · 1.4 MB
          </Text>
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
            simulator-home.png
          </Text>
        </View>
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, gap: 2 }}
          style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 12 }}
        >
          <Text color={THEME.ok} font={PSIONIC_FONTS.mono.bold} fontSize={10}>
            PDF · 12 pages
          </Text>
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
            mvp-spec.pdf
          </Text>
        </View>
      </View>

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderWidth: 1,
        }}
        style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 16 }}
      >
        <Pressable
          onPress={() => setPlaying((v) => !v)}
          layout={{
            width: 34,
            height: 34,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{ background: THEME.accentBg, cornerRadius: 999 }}
        >
          <Text color={THEME.accent} font={PSIONIC_FONTS.mono.bold} fontSize={13}>
            {playing ? "❚❚" : "▶"}
          </Text>
        </Pressable>
        <View layout={{ flex: 1, gap: 3 }}>
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={13}>
            Voice note · Dictated prompt
          </Text>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
            {playing ? "0:06 / 0:18 · Playing waveform" : "0:18 · Tap to play"}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function QueueFollowUpCard() {
  const [items, setItems] = useState([
    { id: "q1", kind: "STEER", text: "Keep Psionic Mono on all numeric badges." },
    { id: "q2", kind: "NEXT", text: "Run tsc --noEmit and upload build 1503." },
  ]);
  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 16 }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
          Queued Messages
        </Text>
        <PillBadge label={`${items.length} queued`} tone="accent" mono={true} />
      </View>
      {items.length === 0 ? (
        <Button
          label="Restore sample queue"
          variant="secondary"
          size="sm"
          onPress={() =>
            setItems([
              { id: "q1", kind: "STEER", text: "Keep Psionic Mono on all numeric badges." },
              { id: "q2", kind: "NEXT", text: "Run tsc --noEmit and upload build 1503." },
            ])
          }
        />
      ) : (
        items.map((q) => (
          <View
            key={q.id}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: 10,
              borderWidth: 1,
            }}
            style={{ background: THEME.surface0, borderColor: THEME.separator, cornerRadius: 12 }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <PillBadge label={q.kind} tone={q.kind === "STEER" ? "warn" : "neutral"} mono={true} />
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ flex: 1 }}
              >
                {q.text}
              </Text>
            </View>
            <Pressable onPress={() => setItems((prev) => prev.filter((x) => x.id !== q.id))}>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.bold} fontSize={14}>
                ×
              </Text>
            </Pressable>
          </View>
        ))
      )}
    </View>
  );
}

export function ReadOnlyGuestBar() {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderWidth: 1,
      }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 999 }}
    >
      <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={13}>
        Shared read-only thread
      </Text>
      <PillBadge label="FORK TO REPLY" tone="accent" mono={true} />
    </View>
  );
}
