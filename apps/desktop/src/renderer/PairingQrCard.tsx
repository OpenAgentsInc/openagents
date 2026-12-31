import * as stylex from "@stylexjs/stylex";
import type { LocalBridgeInfo } from "@openagentsinc/app-contracts";
import {
  noirBorder,
  noirColors,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { generateQrMatrix } from "@openagentsinc/shared/app";
import { Badge, Button } from "@openagentsinc/ui-kit/dom";
import { useMemo } from "react";

export interface PairingQrCardProps {
  readonly info: LocalBridgeInfo;
  readonly copiedPairing: boolean;
  readonly tunnelBusy: boolean;
  readonly onCopyLink: () => void;
  readonly onRotateCode: () => void;
  readonly onToggleRemoteTunnel: (nextEnabled: boolean) => void;
}

const sx = stylex.create({
  card: {
    marginTop: noirSpace.md,
    marginRight: "20px",
    marginBottom: noirSpace.xs,
    marginLeft: "20px",
    padding: noirSpace.lg,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.card,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderThin,
    display: "flex",
    gap: "18px",
    alignItems: "flex-start",
    flexWrap: "wrap",
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  qrBox: {
    width: "156px",
    height: "156px",
    borderRadius: noirRadii.md,
    backgroundColor: "#FFFFFF",
    padding: "6px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  qrUnavailable: {
    color: "#111111",
    fontSize: noirType.xs,
    textAlign: "center",
  },
  details: {
    flex: 1,
    minWidth: "260px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  topRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    flexWrap: "wrap",
  },
  titleGroup: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  title: {
    fontSize: noirType.prose,
    fontWeight: 600,
    color: noirColors.ink,
  },
  buttonRow: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
  },
  routes: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
    fontSize: noirType.md,
  },
  codeRow: {
    color: noirColors.inkSecondary,
  },
  codeValue: {
    fontFamily: noirType.mono,
    color: noirColors.accent,
    letterSpacing: "0.1em",
  },
  routeRow: {
    color: noirColors.inkMuted,
  },
  routeValue: {
    fontFamily: noirType.mono,
  },
  tunnelRow: {
    paddingTop: noirSpace.sm,
    borderTopWidth: noirBorder.thinPixel,
    borderTopStyle: "solid",
    borderTopColor: noirBorder.borderFaintThin,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    flexWrap: "wrap",
  },
  tunnelCopy: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  tunnelTitle: {
    fontSize: noirType.md,
    fontWeight: 500,
    color: noirColors.ink,
  },
  tunnelStatus: {
    fontSize: noirType.sm,
    color: noirColors.inkMuted,
  },
});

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
    <div {...stylex.props(sx.card)}>
      {/* Crisp vector QR code with white quiet zone for instant iOS Camera / Scan QR recognition */}
      <div {...stylex.props(sx.qrBox)} title={info.pairingUri}>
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
          <span {...stylex.props(sx.qrUnavailable)}>QR unavailable</span>
        )}
      </div>

      {/* Pairing controls, code, and active transport routes */}
      <div {...stylex.props(sx.details)}>
        <div {...stylex.props(sx.topRow)}>
          <div {...stylex.props(sx.titleGroup)}>
            <span {...stylex.props(sx.title)}>Pair mobile</span>
            {info.pairedDeviceCount > 0 ? (
              <Badge
                label={`${info.pairedDeviceCount} paired`}
                size="small"
                tone="neutral"
              />
            ) : null}
          </div>
          <div {...stylex.props(sx.buttonRow)}>
            <Button
              size="small"
              kind="secondary"
              label={props.copiedPairing ? "Copied" : "Copy link"}
              onPress={props.onCopyLink}
            />
            <Button
              size="small"
              kind="secondary"
              label="New code"
              onPress={props.onRotateCode}
            />
          </div>
        </div>

        <div {...stylex.props(sx.routes)}>
          <div {...stylex.props(sx.codeRow)}>
            Code:{" "}
            <strong {...stylex.props(sx.codeValue)}>{info.pairingCode}</strong>
          </div>
          {info.lanUrl ? (
            <div {...stylex.props(sx.routeRow)}>
              LAN: <span {...stylex.props(sx.routeValue)}>{info.lanUrl}</span>
            </div>
          ) : null}
          {info.tailscaleUrl ? (
            <div {...stylex.props(sx.routeRow)}>
              Tailscale:{" "}
              <span {...stylex.props(sx.routeValue)}>{info.tailscaleUrl}</span>
            </div>
          ) : null}
          {info.tunnelUrl ? (
            <div {...stylex.props(sx.routeRow)}>
              OpenTunnel:{" "}
              <span {...stylex.props(sx.routeValue)}>{info.tunnelUrl}</span>
            </div>
          ) : null}
        </div>

        {/* Opt-in blind-TLS OpenTunnel toggle (works on cellular without Tailscale) */}
        <div {...stylex.props(sx.tunnelRow)}>
          <div {...stylex.props(sx.tunnelCopy)}>
            <span {...stylex.props(sx.tunnelTitle)}>
              Remote access (OpenTunnel)
            </span>
            <span {...stylex.props(sx.tunnelStatus)}>
              {tunnelStatus === "connected"
                ? "End-to-end TLS active — works on cellular without Tailscale"
                : tunnelStatus === "provisioning"
                  ? `Provisioning blind TLS (${info.remoteTunnel.stage ?? "connecting"})...`
                  : tunnelStatus === "error"
                    ? info.remoteTunnel.error ?? "Failed to connect OpenTunnel"
                    : "Optional blind-TLS internet route alongside LAN & Tailscale"}
            </span>
          </div>
          <Button
            size="small"
            kind="secondary"
            disabled={props.tunnelBusy}
            label={
              props.tunnelBusy
                ? "Working..."
                : tunnelEnabled
                  ? "Disable"
                  : "Enable"
            }
            onPress={() => props.onToggleRemoteTunnel(!tunnelEnabled)}
          />
        </div>
      </div>
    </div>
  );
}
