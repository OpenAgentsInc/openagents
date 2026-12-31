import type { LocalBridgeInfo } from "@openagentsinc/app-contracts";
import { THEME } from "@openagentsinc/design-tokens";
import { generateQrMatrix } from "@openagentsinc/shared/app";
import { useMemo } from "react";

export interface PairingQrCardProps {
  readonly info: LocalBridgeInfo;
  readonly copiedPairing: boolean;
  readonly tunnelBusy: boolean;
  readonly onCopyLink: () => void;
  readonly onRotateCode: () => void;
  readonly onToggleRemoteTunnel: (nextEnabled: boolean) => void;
}

/**
 * Renders a scannable ISO/IEC 18004 SVG QR code for OpenAgents Mobile pairing,
 * displaying LAN, Tailscale MagicDNS, and opt-in blind-TLS OpenTunnel routes.
 */
export function PairingQrCard(props: PairingQrCardProps) {
  const { info } = props;
  const qr = useMemo(() => generateQrMatrix(info.pairingUri), [info.pairingUri]);

  const quietZone = 4;
  const viewSize = qr ? qr.size + quietZone * 2 : 29;

  const rects = useMemo(() => {
    if (!qr) return "";
    let d = "";
    for (let y = 0; y < qr.size; y++) {
      const row = qr.modules[y]!;
      for (let x = 0; x < qr.size; x++) {
        if (row[x]) {
          d += `M${x + quietZone},${y + quietZone}h1v1h-1z`;
        }
      }
    }
    return d;
  }, [qr]);

  const tunnelEnabled = info.remoteTunnel.enabled;
  const tunnelStatus = info.remoteTunnel.status;

  return (
    <div
      style={{
        margin: "12px 20px 4px",
        padding: "16px",
        borderRadius: 12,
        background: THEME.surface1,
        border: `1px solid ${THEME.border}`,
        display: "flex",
        gap: 18,
        alignItems: "flex-start",
        flexWrap: "wrap",
      }}
    >
      {/* Crisp vector QR code with white quiet zone for instant iOS Camera / Scan QR recognition */}
      <div
        style={{
          width: 156,
          height: 156,
          borderRadius: 10,
          background: "#FFFFFF",
          padding: 6,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
        title={info.pairingUri}
      >
        {qr ? (
          <svg
            width={144}
            height={144}
            viewBox={`0 0 ${viewSize} ${viewSize}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label="Pair OpenAgents Mobile QR code"
          >
            <rect width={viewSize} height={viewSize} fill="#FFFFFF" />
            <path d={rects} fill="#000000" />
          </svg>
        ) : (
          <span style={{ color: "#111", fontSize: 11, textAlign: "center" }}>
            QR unavailable
          </span>
        )}
      </div>

      {/* Pairing controls, code, and active transport routes */}
      <div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 10 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 15, fontWeight: 600 }}>Pair mobile</span>
            {info.pairedDeviceCount > 0 ? (
              <span style={{ fontSize: 12, color: THEME.inkMuted }}>
                {info.pairedDeviceCount} paired
              </span>
            ) : null}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="oa-cta-secondary" onClick={props.onCopyLink}>
              {props.copiedPairing ? "Copied" : "Copy link"}
            </button>
            <button type="button" className="oa-cta-secondary" onClick={props.onRotateCode}>
              New code
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
          <div style={{ color: THEME.inkSecondary }}>
            Code:{" "}
            <strong className="mono" style={{ color: THEME.accent, letterSpacing: "0.1em" }}>
              {info.pairingCode}
            </strong>
          </div>
          {info.lanUrl ? (
            <div style={{ color: THEME.inkMuted }}>
              LAN: <span className="mono">{info.lanUrl}</span>
            </div>
          ) : null}
          {info.tailscaleUrl ? (
            <div style={{ color: THEME.inkMuted }}>
              Tailscale: <span className="mono">{info.tailscaleUrl}</span>
            </div>
          ) : null}
          {info.tunnelUrl ? (
            <div style={{ color: THEME.inkMuted }}>
              OpenTunnel: <span className="mono">{info.tunnelUrl}</span>
            </div>
          ) : null}
        </div>

        {/* Opt-in blind-TLS OpenTunnel toggle (works on cellular without Tailscale) */}
        <div
          style={{
            paddingTop: 8,
            borderTop: `1px solid ${THEME.separator}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: THEME.inkPrimary }}>
              Remote access (OpenTunnel)
            </span>
            <span style={{ fontSize: 12, color: THEME.inkMuted }}>
              {tunnelStatus === "connected"
                ? "End-to-end TLS active — works on cellular without Tailscale"
                : tunnelStatus === "provisioning"
                  ? `Provisioning blind TLS (${info.remoteTunnel.stage ?? "connecting"})...`
                  : tunnelStatus === "error"
                    ? info.remoteTunnel.error ?? "Failed to connect OpenTunnel"
                    : "Optional blind-TLS internet route alongside LAN & Tailscale"}
            </span>
          </div>
          <button
            type="button"
            className="oa-cta-secondary"
            disabled={props.tunnelBusy}
            onClick={() => props.onToggleRemoteTunnel(!tunnelEnabled)}
          >
            {props.tunnelBusy
              ? "Working..."
              : tunnelEnabled
                ? "Disable"
                : "Enable"}
          </button>
        </div>
      </div>
    </div>
  );
}
