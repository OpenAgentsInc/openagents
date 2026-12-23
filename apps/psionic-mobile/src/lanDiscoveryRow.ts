/**
 * Self-contained `_psionic._tcp` mDNS/Bonjour Nearby Computers Discovery Row (Issue 15048).
 *
 * Surfaces nearby computers running `psi pair` on the same local network without scanning
 * a QR code or pasting an IP address, while strictly requiring the 6-character Verify code
 * (`confirmationCode`) printed by `psi pair` before previewing or redeeming the pairing offer.
 *
 * Zero hex literals, zero ALL-CAPS labels, zero rest descriptions, and `<= 3w` button copy.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeButton,
  InlinePair,
  Row,
  RowList
} from "@openagentsinc/ui"
import type { DiscoveredLanHost } from "./bridge.ts"

export const LAN_PAIR_CODE_INPUT_ID = "pm-lan-pair-code-input" as const

export function normalizeLanPairCode(rawCode: string): string | undefined {
  const compact = rawCode.replace(/[\s-]+/g, "").trim()
  if (!compact) return undefined
  if (/[\u0000-\u0020\u007F/\\?#@]/.test(compact) || compact.includes("..")) {
    return undefined
  }
  const upper = compact.toUpperCase()
  if (/^[A-Z0-9]{6}$/.test(upper)) {
    return upper
  }
  if (/^[A-Za-z0-9_-]{16,128}$/.test(compact)) {
    return compact
  }
  return undefined
}

export function buildLanDiscoveryConnectUrl(
  host: Pick<DiscoveredLanHost, "url">,
  rawCode: string
): string | undefined {
  const normalizedCode = normalizeLanPairCode(rawCode)
  if (!normalizedCode) return undefined
  const base = host.url.trim().replace(/\/+$/, "")
  if (base.length < 10 || base.length > 512) return undefined
  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    return undefined
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
  if (parsed.username || parsed.password || !parsed.hostname) return undefined
  return `${parsed.origin}/auth/connect/${encodeURIComponent(normalizedCode)}`
}

export function formatLanHostAuthority(host: Pick<DiscoveredLanHost, "host" | "port">): string {
  const cleanHost = host.host.includes(":") && !host.host.startsWith("[")
    ? `[${host.host}]`
    : host.host
  return `${cleanHost}:${host.port}`
}

export interface LanDiscoverySectionProps<Msg> {
  readonly discoveredHosts: ReadonlyArray<DiscoveredLanHost>
  readonly scanning: boolean
  readonly pairingBusy: boolean
  readonly selectedServerId?: string | undefined
  readonly onScanRequested: Msg
  readonly onSelectHost: (serverId: string) => Msg
  readonly onCancelSelect: Msg
  readonly onSubmitCode: (host: DiscoveredLanHost) => Msg
}

export function renderLanDiscoverySection<Msg>(
  h: Html.H<Msg>,
  props: LanDiscoverySectionProps<Msg>
) {
  const selectedHost = props.selectedServerId
    ? props.discoveredHosts.find((item) => item.serverId === props.selectedServerId)
    : undefined

  return h.div
    .class("pm-pair-bar")
    .attrs({ "data-testid": "lan-discovery-section" })
    .children(
      h.div.class("pm-actions-row").children(
        props.discoveredHosts.length > 0 || props.scanning
          ? InlinePair(h, {
              primary: "Nearby",
              muted:
                props.discoveredHosts.length > 0
                  ? `${props.discoveredHosts.length} online`
                  : "Scanning"
            })
          : null,
        ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          loading: props.scanning,
          disabled: props.pairingBusy,
          onClick: props.onScanRequested,
          testId: "discover-lan-btn",
          attrs: { "data-variant": "ghost" },
          text: "Scan network"
        })
      ),
      props.discoveredHosts.length > 0
        ? RowList(h, {
            label: "Nearby computers",
            dividers: true,
            testId: "lan-discovered-list",
            children: props.discoveredHosts.map((host) =>
              Row(h, {
                key: `lan-${host.serverId}`,
                size: "settings",
                selected: selectedHost?.serverId === host.serverId,
                ring: { state: "semantic", tone: "ok", size: 10 },
                pair: {
                  primary: host.hostName,
                  muted: formatLanHostAuthority(host)
                },
                onSelect: props.onSelectHost(host.serverId),
                mainTestId: `lan-host-${host.serverId}`
              })
            )
          })
        : null,
      selectedHost
        ? h.div
            .class("pm-gate-link-row")
            .attrs({ "data-testid": "lan-code-form" })
            .children(
              h.input
                .id(LAN_PAIR_CODE_INPUT_ID)
                .class("pm-pair-input")
                .attrs({
                  type: "text",
                  inputmode: "text",
                  autocomplete: "one-time-code",
                  maxlength: "64",
                  placeholder: "6-character code",
                  "aria-label": "Verify code",
                  "data-testid": "lan-pair-code-input"
                })
                .on("keydown", (ev) =>
                  ev.key === "Enter" ? props.onSubmitCode(selectedHost) : undefined
                ),
              ArcadeButton(h, {
                preset: "hud",
                size: "sm",
                loading: props.pairingBusy,
                disabled: props.pairingBusy,
                onClick: props.onSubmitCode(selectedHost),
                testId: "lan-pair-submit-btn",
                attrs: { "data-variant": "ghost" },
                text: "Pair"
              }),
              ArcadeButton(h, {
                preset: "hud",
                size: "sm",
                disabled: props.pairingBusy,
                onClick: props.onCancelSelect,
                testId: "lan-pair-cancel-btn",
                attrs: { "data-variant": "ghost" },
                text: "Cancel"
              })
            )
        : null
    )
}
