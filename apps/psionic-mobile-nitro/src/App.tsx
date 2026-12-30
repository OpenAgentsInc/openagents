import { useMemo, useState } from "react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";

const TABS = ["Inbox", "Thread", "Hosts", "Gym"] as const;
type TabId = (typeof TABS)[number];

const TAB_DESCRIPTIONS: Record<TabId, { title: string; subtitle: string; badge: string }> = {
  Inbox: {
    title: "Psionic Code",
    subtitle: "Zero-cloud local pairing, attention shelves & 8-harness session catalog",
    badge: "NITRO UI · WAVE N0",
  },
  Thread: {
    title: "Active Thread",
    subtitle: "Main-thread Hermes · PsiMarkdown + RaTeX · PsiReviewDiff · PsiTerminal",
    badge: "120 HZ DIRECT VIEW",
  },
  Hosts: {
    title: "Paired Hosts",
    subtitle: "_psionic._tcp LAN discovery · Tailscale · Blind TLS · OA3E v3 Cloud Mirror",
    badge: "E2EE ONLY",
  },
  Gym: {
    title: "Local AI & Fenix",
    subtitle: "Zealot · Dragoon · Qwen3 · 120 Hz Duplex Voice · PMW1 WASI Cartridges",
    badge: "ON-DEVICE",
  },
};

function TabButton({
  label,
  selected,
  onSelect,
}: {
  label: TabId;
  selected: boolean;
  onSelect: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onSelect();
    return [tap];
  }, [onSelect]);

  return (
    <View
      layout={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 12,
      }}
      style={{
        background: selected ? "#142632" : "#0B0D10",
        cornerRadius: 12,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={selected ? "#22D3EE" : "#94A3B8"}
        fontSize={13}
        fontWeight={selected ? "semibold" : "regular"}
      >
        {label}
      </Text>
    </View>
  );
}

export function PsionicCodeApp() {
  const [activeTab, setActiveTab] = useState<TabId>("Inbox");
  const info = TAB_DESCRIPTIONS[activeTab];

  return (
    <View
      layout={{
        flexGrow: 1,
        justifyContent: "space-between",
        paddingTop: 64,
        paddingBottom: 32,
        paddingHorizontal: 20,
      }}
      style={{
        background: "#000000",
      }}
    >
      <View layout={{ gap: 16 }}>
        <View
          layout={{
            alignSelf: "flex-start",
            paddingHorizontal: 10,
            paddingVertical: 4,
          }}
          style={{
            background: "#0E1720",
            borderColor: "#1E3A4C",
            cornerRadius: 999,
          }}
        >
          <Text color="#22D3EE" fontSize={11} fontWeight="semibold">
            {info.badge}
          </Text>
        </View>

        <Text color="#F4F6F8" fontSize={30} fontWeight="bold">
          {info.title}
        </Text>

        <Text color="#94A3B8" fontSize={15} lineHeight={22}>
          {info.subtitle}
        </Text>

        <View
          layout={{
            marginTop: 12,
            padding: 16,
            gap: 10,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
            Runtime Status
          </Text>
          <Text color="#22D3EE" fontSize={13}>
            • Bundle ID: com.openagents.psioniccode
          </Text>
          <Text color="#94A3B8" fontSize={13}>
            • Engine: Margelo Nitro UI 0.6.1 (Zero React Native)
          </Text>
          <Text color="#94A3B8" fontSize={13}>
            • Native VT: libghostty-vt preloaded
          </Text>
          <Text color="#94A3B8" fontSize={13}>
            • Transport: Strict TLS (loopback-only dev cleartext)
          </Text>
        </View>
      </View>

      <View
        layout={{
          flexDirection: "row",
          gap: 8,
          padding: 6,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 16,
        }}
      >
        {TABS.map((tab) => (
          <TabButton
            key={tab}
            label={tab}
            selected={tab === activeTab}
            onSelect={() => setActiveTab(tab)}
          />
        ))}
      </View>
    </View>
  );
}
