import { useEffect, useMemo, useState } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import { PsiHighlights } from "psi-highlights";
import { PsiPlatform } from "psi-platform";
import { HostsScreen } from "./features/hosts/HostsScreen";
import {
  bootstrapWaveN2State,
  cloudSummaryAtom,
  discoveredHostsAtom,
  outboxItemsAtom,
  pairedHostsAtom,
  pushStatusAtom,
  teardownWaveN2State,
  waveN2Registry,
} from "./state/atoms";

const TABS = ["Inbox", "Thread", "Hosts", "Gym"] as const;
type TabId = (typeof TABS)[number];

const TAB_DESCRIPTIONS: Record<TabId, { title: string; subtitle: string; badge: string }> = {
  Inbox: {
    title: "Psionic Code",
    subtitle: "Zero-cloud local pairing, attention shelves & 8-harness session catalog",
    badge: "NITRO UI · WAVE N2",
  },
  Thread: {
    title: "Active Thread",
    subtitle: "Main-thread Hermes · PsiMarkdown + RaTeX · PsiReviewDiff · PsiTerminal",
    badge: "120 HZ DIRECT VIEW",
  },
  Hosts: {
    title: "Paired Hosts",
    subtitle: "_psionic._tcp LAN discovery · Tailscale · Blind TLS · OA3E v3 Cloud Mirror",
    badge: "E2EE TRANSPORT",
  },
  Gym: {
    title: "Local AI & Fenix",
    subtitle: "Zealot · Dragoon · Qwen3 · 120 Hz Duplex Voice · PMW1 WASI Cartridges",
    badge: "ON-DEVICE",
  },
};

function probeNativeModules(): {
  bundleId: string;
  version: string;
  system: string;
  tokenPairs: number;
  entropyBytes: number;
} {
  try {
    const platform = new PsiPlatform();
    const build = platform.getAppBuild();
    const entropy = platform.randomBytes(16);
    const highlights = new PsiHighlights();
    const tokens = highlights.tokenize("export const psi: number = 42;\n", 1);
    return {
      bundleId: build.bundleId,
      version: build.version,
      system: `${build.deviceName} · iOS ${build.systemVersion}`,
      tokenPairs: tokens ? Math.floor(tokens.byteLength / 8) : 0,
      entropyBytes: entropy.byteLength,
    };
  } catch (error) {
    return {
      bundleId: "com.openagents.psioniccode",
      version: "probe-error",
      system: String(error),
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

function StatusShell({
  activeTab,
  onJumpToHosts,
}: {
  activeTab: Exclude<TabId, "Hosts">;
  onJumpToHosts: () => void;
}) {
  const probe = useMemo(() => probeNativeModules(), []);
  const pairedHosts = useAtomValue(pairedHostsAtom);
  const discoveredHosts = useAtomValue(discoveredHostsAtom);
  const outboxItems = useAtomValue(outboxItemsAtom);
  const pushStatus = useAtomValue(pushStatusAtom);
  const cloudSummary = useAtomValue(cloudSummaryAtom);
  const info = TAB_DESCRIPTIONS[activeTab];

  const jumpGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onJumpToHosts();
    return [tap];
  }, [onJumpToHosts]);

  const fingerprint = pushStatus?.keyFingerprint ?? "initializing...";
  const cloudLabel = cloudSummary.configured
    ? `Mode 2 · OA3E v3 (${cloudSummary.email || cloudSummary.label || "connected"})`
    : "Mode 1 · Zero Cloud (strict isolation)";

  return (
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

      {/* Live Wave N2 Transport & Security Card */}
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
          Wave N2 Transport & E2EE Vault
        </Text>
        <Text color="#22D3EE" fontSize={13}>
          {`• App: ${probe.bundleId} (${probe.version})`}
        </Text>
        <Text color="#CBD5E1" fontSize={13}>
          {`• Hosts: ${pairedHosts.length} paired · ${discoveredHosts.length} discovered (_psionic._tcp)`}
        </Text>
        <Text color="#34D399" fontSize={13}>
          {`• Push E2EE P-256: ${fingerprint}`}
        </Text>
        <Text color="#CBD5E1" fontSize={13}>
          {`• Durable Outbox: ${outboxItems.length} queued (Documents/outbox)`}
        </Text>
        <Text color="#CBD5E1" fontSize={13}>
          {`• Cloud Mirror: ${cloudLabel}`}
        </Text>
        <Text color="#94A3B8" fontSize={12}>
          {`• ${probe.system} · CSPRNG ${probe.entropyBytes}B · Lexer ${probe.tokenPairs} tok`}
        </Text>
      </View>

      {activeTab === "Inbox" ? (
        <View
          layout={{
            alignItems: "center",
            justifyContent: "center",
            paddingVertical: 13,
            paddingHorizontal: 16,
          }}
          style={{
            background: "#142632",
            borderColor: "#22D3EE",
            cornerRadius: 12,
          }}
          gestureRecognizers={jumpGestures}
        >
          <Text color="#22D3EE" fontSize={14} fontWeight="semibold">
            Pair Computer or Scan LAN / Tailnet →
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function PsionicCodeShell() {
  const [activeTab, setActiveTab] = useState<TabId>("Hosts");

  useEffect(() => {
    bootstrapWaveN2State();
    return () => {
      teardownWaveN2State();
    };
  }, []);

  return (
    <View
      layout={{
        flexGrow: 1,
        flexDirection: "column",
        justifyContent: "space-between",
        paddingTop: 60,
        paddingBottom: 24,
        paddingHorizontal: 16,
      }}
      style={{ background: "#000000" }}
    >
      <View layout={{ flexGrow: 1, flexShrink: 1 }}>
        {activeTab === "Hosts" ? (
          <HostsScreen />
        ) : (
          <StatusShell
            activeTab={activeTab}
            onJumpToHosts={() => setActiveTab("Hosts")}
          />
        )}
      </View>

      {/* Bottom 4-Tab Bar */}
      <View
        layout={{
          flexDirection: "row",
          gap: 8,
          padding: 6,
          marginTop: 12,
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

export function PsionicCodeApp() {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <PsionicCodeShell />
    </RegistryContext.Provider>
  );
}
