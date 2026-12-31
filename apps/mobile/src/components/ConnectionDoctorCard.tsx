import { Text, View } from "nitro-ui-renderer";
import type { RouteKind } from "../host/hostClient.ts";
import type {
  ConnectionDoctorReport,
  ConnectionDoctorRouteResult,
  ProofStatus,
} from "../host/hostSecurity.ts";
import { type BadgeTone, PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Icon } from "../ui/Icon.tsx";
import { THEME } from "../ui/theme.ts";

function formatRouteKindLabel(kind: RouteKind): string {
  switch (kind) {
    case "lan":
      return "LAN";
    case "tailscale":
      return "Tailscale";
    case "loopback":
      return "Loopback";
    case "public":
      return "Public";
  }
}

function getProofBadge(route: ConnectionDoctorRouteResult): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  if (!route.policyAllowed) {
    return { label: "Blocked", tone: "danger" };
  }
  switch (route.proofStatus) {
    case "verified":
      return { label: "Ed25519 verified", tone: "ok" };
    case "unpinned":
      return { label: "Unpinned", tone: "warn" };
    case "mismatch":
      return { label: "Key mismatch", tone: "danger" };
    case "error":
      return { label: route.reachable ? "No proof" : "Offline", tone: "neutral" };
  }
}

function getRttTone(rttMs: number): BadgeTone {
  if (rttMs <= 45) return "ok";
  if (rttMs <= 160) return "accent";
  return "warn";
}

function ProofIcon(props: {
  readonly proofStatus: ProofStatus;
  readonly policyAllowed: boolean;
  readonly reachable: boolean;
}) {
  if (!props.policyAllowed || props.proofStatus === "mismatch") {
    return <Icon name="exclamationmark.triangle.fill" size={14} color={THEME.danger} />;
  }
  if (props.proofStatus === "verified") {
    return <Icon name="checkmark.circle.fill" size={14} color={THEME.ok} />;
  }
  if (props.proofStatus === "unpinned" && props.reachable) {
    return <Icon name="checkmark.shield" size={14} color={THEME.warn} />;
  }
  return <Icon name="exclamationmark.circle" size={14} color={THEME.inkMuted} />;
}

export interface ConnectionDoctorCardProps {
  readonly report: ConnectionDoctorReport | null;
  readonly loading?: boolean;
  readonly onRunDoctor?: () => void;
  readonly onRepinHost?: (serverId: string) => void;
}

/**
 * Darklit v2 Connection Doctor surface showing per-route diagnostics
 * (LAN / Tailscale / Loopback / Public), RTT ms pills, TLS status badges,
 * Ed25519 host-proof verification checkmarks, and a high-visibility MITM warning banner.
 */
export function ConnectionDoctorCard(props: ConnectionDoctorCardProps) {
  const { report, loading = false, onRunDoctor, onRepinHost } = props;
  const mismatchedRoute = report?.routes.find((r) => r.proofStatus === "mismatch") ?? null;
  const hasMismatch = Boolean(report?.hasMismatch || mismatchedRoute);

  return (
    <View
      layout={{ padding: 15, gap: 12, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: hasMismatch ? THEME.danger : THEME.border,
        cornerRadius: 18,
      }}
    >
      {/* Header */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon
              name={hasMismatch ? "exclamationmark.triangle.fill" : "checkmark.shield"}
              size={15}
              color={hasMismatch ? THEME.danger : THEME.accent}
            />
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
              Connection Doctor
            </Text>
          </View>
          {report ? (
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {report.pinnedFingerprint
                ? `${report.hostName} · ${report.pinnedFingerprint}`
                : `${report.hostName} · unpinned`}
            </Text>
          ) : null}
        </View>

        {onRunDoctor ? (
          <Button
            label={loading ? "Checking…" : "Run check"}
            variant="secondary"
            size="sm"
            disabled={loading}
            onPress={onRunDoctor}
          />
        ) : report ? (
          <PillBadge
            label={
              hasMismatch
                ? "Mismatch"
                : report.healthyRouteCount > 0
                  ? `${report.healthyRouteCount} healthy`
                  : "Offline"
            }
            tone={hasMismatch ? "danger" : report.healthyRouteCount > 0 ? "ok" : "neutral"}
          />
        ) : null}
      </View>

      {/* Loud red MITM / Ed25519 key mismatch warning banner */}
      {hasMismatch && report ? (
        <View
          layout={{ padding: 12, gap: 8, borderWidth: 1 }}
          style={{
            background: THEME.dangerBg,
            borderColor: THEME.danger,
            cornerRadius: 14,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="exclamationmark.triangle.fill" size={16} color={THEME.danger} />
            <Text color={THEME.danger} font={PSIONIC_FONTS.sans.bold} fontSize={14}>
              Host identity mismatch detected
            </Text>
          </View>
          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={18}>
            The server failed Ed25519 host-proof verification against its pinned key. Your session
            token was withheld to protect against MITM spoofing.
          </Text>
          {mismatchedRoute?.expectedFingerprint || mismatchedRoute?.presentedFingerprint ? (
            <View layout={{ gap: 2 }}>
              {mismatchedRoute.expectedFingerprint ? (
                <Text
                  color={THEME.inkSecondary}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`Pinned:    ${mismatchedRoute.expectedFingerprint}`}
                </Text>
              ) : null}
              {mismatchedRoute.presentedFingerprint ? (
                <Text
                  color={THEME.danger}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`Presented: ${mismatchedRoute.presentedFingerprint}`}
                </Text>
              ) : null}
            </View>
          ) : null}
          {onRepinHost ? (
            <View layout={{ paddingTop: 2 }}>
              <Button
                label="Re-trust host key"
                variant="danger"
                size="sm"
                onPress={() => onRepinHost(report.serverId)}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Per-route diagnostic rows */}
      {!report || report.routes.length === 0 ? (
        <View
          layout={{ paddingHorizontal: 12, paddingVertical: 14, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.separator,
            cornerRadius: 12,
          }}
        >
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
            {loading
              ? "Probing LAN, Tailscale, loopback, and relay routes…"
              : "No candidate routes probed yet."}
          </Text>
        </View>
      ) : (
        <View layout={{ gap: 8 }}>
          {report.routes.map((route) => {
            const proofBadge = getProofBadge(route);
            const isDangerRow = !route.policyAllowed || route.proofStatus === "mismatch";
            return (
              <View
                key={`${route.kind}:${route.url}`}
                layout={{
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  gap: 6,
                  borderWidth: 1,
                }}
                style={{
                  background: isDangerRow ? THEME.dangerBg : THEME.surface0,
                  borderColor: isDangerRow ? THEME.dangerBorder : THEME.separator,
                  cornerRadius: 12,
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
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                    <ProofIcon
                      proofStatus={route.proofStatus}
                      policyAllowed={route.policyAllowed}
                      reachable={route.reachable}
                    />
                    <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={13}>
                      {formatRouteKindLabel(route.kind)}
                    </Text>
                    <PillBadge label={proofBadge.label} tone={proofBadge.tone} />
                  </View>

                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <PillBadge
                      label={route.tls ? "TLS" : "HTTP"}
                      tone={route.tls ? "ok" : route.policyAllowed ? "neutral" : "danger"}
                    />
                    {route.rttMs !== null ? (
                      <PillBadge
                        label={`${route.rttMs} ms`}
                        tone={getRttTone(route.rttMs)}
                        mono={true}
                      />
                    ) : null}
                  </View>
                </View>

                <Text
                  color={THEME.inkSecondary}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {route.url}
                </Text>

                {route.policyReason || (route.detail && (isDangerRow || !route.reachable)) ? (
                  <Text
                    color={isDangerRow ? THEME.danger : THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={12}
                    lineHeight={16}
                  >
                    {route.policyReason ?? route.detail}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
