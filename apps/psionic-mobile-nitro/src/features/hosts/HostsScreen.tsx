import { useEffect, useMemo } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  View,
} from "nitro-ui-renderer";
import type {
  CandidateRouteKind,
  DiscoveredHostRecord,
  HostDoctorReport,
  HostReachability,
  HostRuntimeState,
  PairedHostSummary,
} from "../../runtime/hostLink.ts";
import {
  activeHostId,
  bootstrapWaveN2State,
  cloudSummary,
  diagnosingHostId,
  discoveredHosts,
  doctorReports,
  flushOutboxNow,
  hostStates,
  outboxItems,
  pairedHosts,
  pairingBusy,
  pairWithTailnetUrl,
  pushStatus,
  raceAllHosts,
  racing,
  removeHost,
  runConnectionDoctor,
  selectActiveHost,
  waveN2Registry,
} from "../../state/atoms.ts";
import { PairCard } from "../pair/PairCard.tsx";

interface CompactButtonProps {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "neutral" | "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

function CompactButton({
  label,
  tone,
  disabled = false,
  onPress,
}: CompactButtonProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (!disabled) onPress();
    };
    return [tap];
  }, [disabled, onPress]);

  const palette =
    tone === "cyan"
      ? { bg: "#0E2936", border: "#22D3EE", fg: "#22D3EE" }
      : tone === "emerald"
        ? { bg: "#0A2821", border: "#34D399", fg: "#34D399" }
        : tone === "danger"
          ? { bg: "#210D11", border: "#7F1D1D", fg: "#FCA5A5" }
          : { bg: "#12161D", border: "#1E242D", fg: "#CBD5E1" };

  return (
    <View
      layout={{
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 11,
        paddingVertical: 7,
        borderWidth: 1,
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 8,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text color={palette.fg} fontSize={12} fontWeight="semibold">
        {label}
      </Text>
    </View>
  );
}

function routeKindLabel(kind: CandidateRouteKind | undefined): string {
  switch (kind) {
    case "lan":
      return "LAN";
    case "tailscale":
      return "Tailnet";
    case "blind_tunnel":
      return "Blind TLS";
    case "custom":
      return "Custom";
    default:
      return "Direct";
  }
}

function reachabilityStyle(reachability: HostReachability): {
  label: string;
  fg: string;
  bg: string;
  border: string;
} {
  switch (reachability) {
    case "connected":
      return { label: "CONNECTED", fg: "#34D399", bg: "#0A2821", border: "#10B981" };
    case "reconnecting":
      return { label: "RACING", fg: "#22D3EE", bg: "#0E2936", border: "#0891B2" };
    case "auth_expired":
      return { label: "RE-PAIR", fg: "#FBBF24", bg: "#271E08", border: "#B45309" };
    default:
      return { label: "OFFLINE", fg: "#94A3B8", bg: "#141820", border: "#1E242D" };
  }
}

function DiscoveredHostRow({
  record,
  disabled,
}: {
  readonly record: DiscoveredHostRecord;
  readonly disabled: boolean;
}) {
  const isTailnet = record.routeKind === "tailscale" || record.tailnetAdmitted;
  const badgeText = isTailnet ? "Tailnet" : "LAN";
  const badgeFg = isTailnet ? "#34D399" : "#22D3EE";
  const badgeBg = isTailnet ? "#0A2821" : "#0A1E28";
  const badgeBorder = isTailnet ? "#065F46" : "#164E63";

  const targetUrl =
    isTailnet && record.tailnetUrls.length > 0 ? record.tailnetUrls[0]! : record.url;

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        padding: 12,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: "#1E242D",
        cornerRadius: 12,
      }}
    >
      <View layout={{ flexDirection: "column", gap: 4, flexGrow: 1, flexShrink: 1 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text color="#F8FAFC" fontSize={14} fontWeight="semibold" numberOfLines={1} iosRenderer="core-text">
            {record.hostName}
          </Text>
          <View
            layout={{ paddingHorizontal: 7, paddingVertical: 2, borderWidth: 1 }}
            style={{ background: badgeBg, borderColor: badgeBorder, cornerRadius: 999 }}
          >
            <Text color={badgeFg} fontSize={10} fontWeight="bold">
              {badgeText}
            </Text>
          </View>
        </View>
        <Text color="#94A3B8" fontSize={12} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text">
          {`${targetUrl} · v${record.version}`}
        </Text>
      </View>

      <CompactButton
        label="Pair"
        tone={isTailnet ? "emerald" : "cyan"}
        disabled={disabled}
        onPress={() => {
          void pairWithTailnetUrl(targetUrl);
        }}
      />
    </View>
  );
}

function DoctorReportPanel({ report }: { readonly report: HostDoctorReport }) {
  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 6,
        padding: 10,
        marginTop: 4,
        borderWidth: 1,
      }}
      style={{
        background: "#05070A",
        borderColor: "#1E242D",
        cornerRadius: 10,
      }}
    >
      <View layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text color="#22D3EE" fontSize={11} fontWeight="bold">
          CONNECTION DOCTOR
        </Text>
        <Text color="#94A3B8" fontSize={11}>
          {`Net: ${report.networkType} · VPN ${report.vpnActive ? "ON" : "OFF"}`}
        </Text>
      </View>

      {report.stage1Issues.map((issue, idx) => (
        <Text key={`issue-${idx}`} color="#FBBF24" fontSize={11}>
          {`! ${issue}`}
        </Text>
      ))}

      {report.probes.map((probe, idx) => {
        const probeColor =
          probe.status === "ok"
            ? "#34D399"
            : probe.status === "auth_failed"
              ? "#FBBF24"
              : "#94A3B8";
        const rttText = probe.rttMs !== undefined ? `${probe.rttMs} ms` : probe.status;
        return (
          <View
            key={`${probe.url}-${idx}`}
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text color="#CBD5E1" fontSize={11} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text" layout={{ flexShrink: 1 }}>
              {`[${routeKindLabel(probe.kind)}] ${probe.url}`}
            </Text>
            <Text color={probeColor} fontSize={11} fontWeight="semibold">
              {rttText}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function PairedHostCard({
  host,
  runtimeState,
  isActive,
  doctorReport,
  isRacing,
  isDiagnosing,
}: {
  readonly host: PairedHostSummary;
  readonly runtimeState: HostRuntimeState | undefined;
  readonly isActive: boolean;
  readonly doctorReport: HostDoctorReport | undefined;
  readonly isRacing: boolean;
  readonly isDiagnosing: boolean;
}) {
  const reachability = runtimeState?.reachability ?? host.reachability;
  const activeRouteKind = runtimeState?.activeRouteKind ?? host.activeRouteKind;
  const activeUrl = runtimeState?.activeUrl ?? host.activeUrl;
  const rttMs = runtimeState?.rttMs ?? host.rttMs;
  const lastError = runtimeState?.lastError ?? host.lastError;
  const badge = reachabilityStyle(reachability);

  const selectGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      void selectActiveHost(host.hostId);
    };
    return [tap];
  }, [host.hostId]);

  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 10,
        padding: 14,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: isActive ? "#22D3EE" : "#1E242D",
        cornerRadius: 14,
      }}
    >
      {/* Host Header (Tap to Select Active) */}
      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}
        gestureRecognizers={selectGestures}
      >
        <View layout={{ flexDirection: "column", gap: 3, flexShrink: 1 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text color="#F8FAFC" fontSize={15} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
              {host.displayName}
            </Text>
            {isActive ? (
              <View
                layout={{ paddingHorizontal: 6, paddingVertical: 2 }}
                style={{ background: "#0E2936", cornerRadius: 999 }}
              >
                <Text color="#22D3EE" fontSize={9} fontWeight="bold">
                  ACTIVE
                </Text>
              </View>
            ) : null}
          </View>
          <Text color="#94A3B8" fontSize={12} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text">
            {`${host.platform} · v${host.version} · ${host.authority}`}
          </Text>
        </View>

        <View
          layout={{ paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 }}
          style={{ background: badge.bg, borderColor: badge.border, cornerRadius: 999 }}
        >
          <Text color={badge.fg} fontSize={10} fontWeight="bold">
            {badge.label}
          </Text>
        </View>
      </View>

      {/* Winning Route + RTT Badge */}
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View
          layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
          style={{ background: "#09131C", borderColor: "#1E242D", cornerRadius: 8 }}
        >
          <Text color="#22D3EE" fontSize={11} fontWeight="semibold">
            {`${routeKindLabel(activeRouteKind)}${rttMs !== undefined ? ` · ${rttMs} ms` : ""}`}
          </Text>
        </View>
        {activeUrl ? (
          <Text color="#94A3B8" fontSize={11} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text" layout={{ flexShrink: 1 }}>
            {activeUrl}
          </Text>
        ) : null}
      </View>

      {lastError ? (
        <Text color="#FCA5A5" fontSize={11} numberOfLines={2}>
          {lastError}
        </Text>
      ) : null}

      {/* Actions: Race, Doctor, Remove */}
      <View layout={{ flexDirection: "row", gap: 8 }}>
        <CompactButton
          label={isRacing ? "Racing…" : "Race"}
          tone="cyan"
          disabled={isRacing}
          onPress={() => {
            void raceAllHosts(host.hostId);
          }}
        />
        <CompactButton
          label={isDiagnosing ? "Diagnosing…" : "Doctor"}
          tone="emerald"
          disabled={isDiagnosing}
          onPress={() => {
            void runConnectionDoctor(host.hostId);
          }}
        />
        <CompactButton
          label="Remove"
          tone="danger"
          onPress={() => {
            removeHost(host.hostId);
          }}
        />
      </View>

      {doctorReport ? <DoctorReportPanel report={doctorReport} /> : null}
    </View>
  );
}

function HostsScreenContent() {
  const hosts = useAtomValue(pairedHosts);
  const discovered = useAtomValue(discoveredHosts);
  const selectedHostId = useAtomValue(activeHostId);
  const states = useAtomValue(hostStates);
  const reports = useAtomValue(doctorReports);
  const queuedOutbox = useAtomValue(outboxItems);
  const push = useAtomValue(pushStatus);
  const cloud = useAtomValue(cloudSummary);
  const isRacing = useAtomValue(racing);
  const isPairing = useAtomValue(pairingBusy);
  const activeDoctorId = useAtomValue(diagnosingHostId);

  useEffect(() => {
    bootstrapWaveN2State();
  }, []);

  const outboxBreakdown = useMemo(() => {
    if (queuedOutbox.length === 0) return "0 queued · Documents/outbox/queue.json";
    let newThreads = 0;
    let followups = 0;
    let steers = 0;
    let approvals = 0;
    for (const item of queuedOutbox) {
      if (item.kind === "new_thread") newThreads += 1;
      else if (item.kind === "followup") followups += 1;
      else if (item.kind === "steer") steers += 1;
      else if (item.kind === "approval") approvals += 1;
    }
    const parts: string[] = [];
    if (newThreads > 0) parts.push(`${newThreads} new`);
    if (followups > 0) parts.push(`${followups} follow-up`);
    if (steers > 0) parts.push(`${steers} steer`);
    if (approvals > 0) parts.push(`${approvals} approval`);
    return `${queuedOutbox.length} queued (${parts.join(", ")}) · Documents/outbox/queue.json`;
  }, [queuedOutbox]);

  return (
    <ScrollView
      showsVerticalScrollIndicator={true}
      contentInsetAdjustmentBehavior="never"
      layout={{ flexGrow: 1 }}
      style={{ background: "#000000" }}
    >
      <ScrollViewContent
        layout={{
          flexDirection: "column",
          gap: 16,
          paddingHorizontal: 4,
          paddingTop: 4,
          paddingBottom: 24,
        }}
        style={{ background: "#000000" }}
      >
        {/* Screen Header */}
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <View layout={{ flexDirection: "column", gap: 2 }}>
            <Text color="#F8FAFC" fontSize={24} fontWeight="bold">
              Hosts &amp; Pairing
            </Text>
            <Text color="#94A3B8" fontSize={12}>
              {`${hosts.length} paired · ${discovered.length} discovered · 150 ms wake race`}
            </Text>
          </View>

          {hosts.length > 0 ? (
            <CompactButton
              label={isRacing ? "Racing…" : "Race All"}
              tone="cyan"
              disabled={isRacing}
              onPress={() => {
                void raceAllHosts();
              }}
            />
          ) : null}
        </View>

        {/* 1-Screen Zero-Cloud Pair Card */}
        <PairCard />

        {/* Discovered Local & Tailnet Hosts */}
        <View layout={{ flexDirection: "column", gap: 10 }}>
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
              Discovered Local &amp; Tailnet Hosts
            </Text>
            <Text color="#64748B" fontSize={11}>
              _psionic._tcp
            </Text>
          </View>

          {discovered.length === 0 ? (
            <View
              layout={{ padding: 14, borderWidth: 1 }}
              style={{
                background: "#0B0D10",
                borderColor: "#1E242D",
                cornerRadius: 12,
              }}
            >
              <Text color="#94A3B8" fontSize={12}>
                Tap Scan above to discover Psionic Code daemons on your Wi-Fi LAN or Tailscale
                tailnet.
              </Text>
            </View>
          ) : (
            discovered.map((record) => (
              <DiscoveredHostRow
                key={record.serverId}
                record={record}
                disabled={isPairing}
              />
            ))
          )}
        </View>

        {/* Paired Computers */}
        <View layout={{ flexDirection: "column", gap: 10 }}>
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
              Paired Computers
            </Text>
            <Text color="#64748B" fontSize={11}>
              Keychain / KeyStore Vault
            </Text>
          </View>

          {hosts.length === 0 ? (
            <View
              layout={{ padding: 14, borderWidth: 1 }}
              style={{
                background: "#0B0D10",
                borderColor: "#1E242D",
                cornerRadius: 12,
              }}
            >
              <Text color="#94A3B8" fontSize={12}>
                No paired computers yet. Pair directly over LAN, Tailscale, or Blind TLS without
                creating an account.
              </Text>
            </View>
          ) : (
            hosts.map((host) => (
              <PairedHostCard
                key={host.hostId}
                host={host}
                runtimeState={states[host.hostId]}
                isActive={selectedHostId === host.hostId}
                doctorReport={reports[host.hostId]}
                isRacing={isRacing}
                isDiagnosing={activeDoctorId === host.hostId}
              />
            ))
          )}
        </View>

        {/* Security & Sync Status Card */}
        <View
          layout={{
            flexDirection: "column",
            gap: 10,
            padding: 16,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text color="#F8FAFC" fontSize={15} fontWeight="bold">
              Security &amp; Sync Status
            </Text>
            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
              style={{
                background: cloud.configured ? "#0E2936" : "#0A2821",
                borderColor: cloud.configured ? "#22D3EE" : "#34D399",
                cornerRadius: 999,
              }}
            >
              <Text
                color={cloud.configured ? "#22D3EE" : "#34D399"}
                fontSize={10}
                fontWeight="bold"
              >
                {cloud.configured ? "MODE 2 · OA3E v3" : "MODE 1 · ZERO CLOUD"}
              </Text>
            </View>
          </View>

          {/* E2EE Push P-256 Fingerprint */}
          <View layout={{ flexDirection: "column", gap: 3 }}>
            <Text color="#94A3B8" fontSize={11} fontWeight="semibold">
              E2EE Push P-256 Key Fingerprint
            </Text>
            <Text color="#22D3EE" fontSize={12} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text">
              {push && push.keyFingerprint.length > 0
                ? push.keyFingerprint
                : "Pending hardware key initialization"}
            </Text>
            <Text color="#64748B" fontSize={11}>
              {push?.optInRelayOrigin
                ? `Opt-in relay: ${push.optInRelayOrigin}`
                : "Push relay opt-in: Disabled (local-only mode)"}
            </Text>
          </View>

          {/* Durable Outbox */}
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
            }}
          >
            <View layout={{ flexDirection: "column", gap: 3, flexShrink: 1 }}>
              <Text color="#94A3B8" fontSize={11} fontWeight="semibold">
                Durable Outbox
              </Text>
              <Text color="#CBD5E1" fontSize={12}>
                {outboxBreakdown}
              </Text>
            </View>
            {queuedOutbox.length > 0 ? (
              <CompactButton
                label="Flush"
                tone="cyan"
                onPress={flushOutboxNow}
              />
            ) : null}
          </View>

          {/* Mode-2 OA3E v3 Cloud Mirror */}
          <View layout={{ flexDirection: "column", gap: 3 }}>
            <Text color="#94A3B8" fontSize={11} fontWeight="semibold">
              Cloud Mirror (OA3E v3)
            </Text>
            <Text color={cloud.configured ? "#22D3EE" : "#34D399"} fontSize={12} fontWeight="semibold">
              {cloud.configured
                ? `${cloud.email ?? cloud.accountId ?? "Connected"} · Epoch ${cloud.keyEpoch ?? 1} · ${cloud.balanceUsdFormatted}`
                : "Mode 1 — Zero Cloud (strict local isolation, 0 cloud requests)"}
            </Text>
          </View>
        </View>
      </ScrollViewContent>
    </ScrollView>
  );
}

/**
 * Native Nitro UI Hosts & Pairing screen bound to the shared Wave N2 Effect 4.2 `AtomRegistry`.
 */
export function HostsScreen() {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <HostsScreenContent />
    </RegistryContext.Provider>
  );
}
