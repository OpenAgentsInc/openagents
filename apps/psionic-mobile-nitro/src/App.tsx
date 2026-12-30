import { useMemo, useState } from "react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import { PsiHighlights } from "psi-highlights";
import { PsiPlatform } from "psi-platform";

const TABS = ["Inbox", "Thread", "Hosts", "Gym"] as const;
type TabId = (typeof TABS)[number];

const TAB_DESCRIPTIONS: Record<TabId, { title: string; subtitle: string; badge: string }> = {
  Inbox: {
    title: "Psionic Code",
    subtitle: "Zero-cloud local pairing, attention shelves & 8-harness session catalog",
    badge: "NITRO UI · WAVE N1",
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

const WAVE_N1_MODULES = [
  "PsiPlatform",
  "PsiUIKit",
  "PsiMarkdown",
  "PsiReviewDiff",
  "PsiTerminal",
  "PsiHighlights",
  "PsiVoice",
] as const;

function probeNativeModules(): {
  bundleId: string;
  version: string;
  system: string;
  network: string;
  tokenPairs: number;
  entropyBytes: number;
} {
  try {
    const platform = new PsiPlatform();
    const build = platform.getAppBuild();
    const net = platform.getNetworkPath();
    const entropy = platform.randomBytes(16);
    const highlights = new PsiHighlights();
    const tokens = highlights.tokenize("export const psi: number = 42;\n", 1);
    return {
      bundleId: build.bundleId,
      version: build.version,
      system: `${build.deviceName} · iOS ${build.systemVersion}`,
      network: `${net.status} (${net.kind})`,
      tokenPairs: tokens ? Math.floor(tokens.byteLength / 8) : 0,
      entropyBytes: entropy.byteLength,
    };
  } catch (error) {
    return {
      bundleId: "com.openagents.psioniccode",
      version: "probe-error",
      system: String(error),
      network: "unknown",
      tokenPairs: 0,
      entropyBytes: 0,
    };
  }
}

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
  const probe = useMemo(() => probeNativeModules(), []);
  const info = TAB_DESCRIPTIONS[activeTab];

  return (
    <View
      layout={{
        flexGrow: 1,
        flexDirection: "column",
        justifyContent: "space-between",
        paddingTop: 64,
        paddingBottom: 28,
        paddingHorizontal: 20,
      }}
      style={{ background: "#000000" }}
    >
      {/* Header + Native Probe */}
      <View layout={{ flexDirection: "column", gap: 16 }}>
        <View
          layout={{
            alignSelf: "flex-start",
            paddingHorizontal: 10,
            paddingVertical: 5,
          }}
          style={{
            background: "#0E1A24",
            borderColor: "#1F3B4D",
            cornerRadius: 999,
          }}
        >
          <Text color="#22D3EE" fontSize={11} fontWeight="bold">
            {info.badge}
          </Text>
        </View>

        <Text color="#F8FAFC" fontSize={30} fontWeight="bold">
          {info.title}
        </Text>

        <Text color="#94A3B8" fontSize={15}>
          {info.subtitle}
        </Text>

        {/* Live Native Module Status Card */}
        <View
          layout={{
            flexDirection: "column",
            gap: 10,
            padding: 16,
            marginTop: 4,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
            Wave N1 Native Probe
          </Text>
          <Text color="#22D3EE" fontSize={13}>
            {`• App: ${probe.bundleId} (${probe.version})`}
          </Text>
          <Text color="#CBD5E1" fontSize={13}>
            {`• Host: ${probe.system}`}
          </Text>
          <Text color="#CBD5E1" fontSize={13}>
            {`• Network: ${probe.network} · CSPRNG ${probe.entropyBytes}B`}
          </Text>
          <Text color="#34D399" fontSize={13}>
            {`• PsiHighlights C/wasm2c lexer: ${probe.tokenPairs} token pairs`}
          </Text>
          <Text color="#94A3B8" fontSize={12}>
            {`• Linked (${WAVE_N1_MODULES.length}): ${WAVE_N1_MODULES.join(" · ")}`}
          </Text>
        </View>
      </View>

      {/* Bottom 4-Tab Bar */}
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
