import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export function PendingReviewCommentsCard() {
  const [sent, setSent] = useState(false);
  return (
    <View
      layout={{ padding: 14, gap: 10, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.accentBorder,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
          Pending Review Comments
        </Text>
        <PillBadge label={sent ? "SENT" : "2 READY"} tone={sent ? "ok" : "accent"} mono={true} />
      </View>
      <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.mono.regular} fontSize={11} lineHeight={17}>
        {"src/ui/fonts.ts:14 · Keep Psionic Sans Bold on headings\nsrc/host/hostClient.ts:342 · Cap session slice to 8"}
      </Text>
      <Button
        label={sent ? "Sent to Agent ✓" : "Send 2 Comments to Agent"}
        variant={sent ? "secondary" : "primary"}
        size="sm"
        onPress={() => setSent((v) => !v)}
      />
    </View>
  );
}

const VT_KEYS = ["Esc", "Tab", "Ctrl", "^C", "↑", "↓"] as const;

export function TerminalSurfaceCard() {
  const [lines, setLines] = useState<ReadonlyArray<string>>([
    "chris@macbook-pro-m5 ~/work/openagents $ pnpm run check",
    "$ tsc --noEmit -p tsconfig.json",
    "✓ 0 errors · Psionic Sans & Mono verified",
    "chris@macbook-pro-m5 ~/work/openagents $ ",
  ]);

  const sendKey = (key: string) => {
    setLines((prev) => [...prev.slice(-5), `[key] ${key} sent to remote PTY`]);
  };

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.borderStrong,
        cornerRadius: 16,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
        style={{ background: THEME.surface2 }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={12}>
          zsh · MacBook Pro (PTY #1)
        </Text>
        <PillBadge label="LIVE VT" tone="ok" mono={true} />
      </View>

      <View layout={{ padding: 12, gap: 4 }}>
        {lines.map((line, i) => (
          <Text
            key={i}
            color={line.startsWith("✓") ? THEME.ok : line.startsWith("[key]") ? THEME.accent : THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            lineHeight={16}
          >
            {line}
          </Text>
        ))}
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      <View
        layout={{
          flexDirection: "row",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          flexWrap: "wrap",
        }}
        style={{ background: THEME.surface1 }}
      >
        {VT_KEYS.map((k) => (
          <Pressable
            key={k}
            onPress={() => sendKey(k)}
            layout={{ paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
            style={{
              background: THEME.surface2,
              borderColor: THEME.borderStrong,
              cornerRadius: 8,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
              {k}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function SourceCodeCard() {
  const codeLines = [
    "export function installPsionicFonts(): void {",
    "  setDefaultTextFonts({",
    "    regular: PSIONIC_FONTS.sans.regular,",
    "    medium: PSIONIC_FONTS.sans.medium,",
    "    bold: PSIONIC_FONTS.sans.bold,",
    "  });",
    "}",
  ];
  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{ background: THEME.surface0, borderColor: THEME.border, cornerRadius: 16 }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 8,
        }}
        style={{ background: THEME.surface1 }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={12}>
          src/ui/fonts.ts
        </Text>
        <PillBadge label="L30–L36" tone="neutral" mono={true} />
      </View>
      <View layout={{ padding: 10, gap: 3 }}>
        {codeLines.map((line, i) => (
          <View key={i} layout={{ flexDirection: "row", gap: 10 }}>
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              layout={{ width: 20 }}
            >
              {String(30 + i)}
            </Text>
            <Text
              color={line.includes("PSIONIC_FONTS") ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              layout={{ flex: 1 }}
            >
              {line}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function BrowserPreviewChromeCard() {
  const [urlIdx, setUrlIdx] = useState(0);
  const urls = ["http://localhost:5179", "https://openagents.com/explorer"];
  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{ background: THEME.surface1, borderColor: THEME.border, cornerRadius: 16 }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
        }}
        style={{ background: THEME.surface2 }}
      >
        <Pressable onPress={() => setUrlIdx((i) => (i + 1) % urls.length)}>
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.mono.bold} fontSize={13}>
            ↻
          </Text>
        </Pressable>
        <View
          layout={{ flex: 1, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
          style={{ background: THEME.surface0, borderColor: THEME.border, cornerRadius: 999 }}
        >
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {urls[urlIdx]!}
          </Text>
        </View>
        <PillBadge label="390×844" tone="neutral" mono={true} />
      </View>
      <View layout={{ padding: 14, gap: 4 }}>
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
          Live Preview Tunnel
        </Text>
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
          Authenticated preview stream bound strictly to allowlisted dev ports.
        </Text>
      </View>
    </View>
  );
}
