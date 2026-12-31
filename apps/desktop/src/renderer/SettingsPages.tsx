import * as stylex from "@stylexjs/stylex";
import {
  CONNECTOR_CATEGORIES,
  type ConnectorCategory,
  DEFAULT_CONNECTOR_CATALOG,
  filterConnectors,
} from "@openagentsinc/shared/app";
import type {
  AcpAgentDescriptor,
  DesktopAuthSession,
  DesktopBridgeApi,
  DesktopRuntimeInfo,
  DesktopUpdateStatus,
  LocalBridgeInfo,
  LocalServiceStatus,
  PairedDeviceSummary,
} from "@openagentsinc/app-contracts";
import { THEME } from "@openagentsinc/design-tokens";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { AuditLogPanel } from "./AuditLogPanel.tsx";
import { AutopilotSettingsPage } from "./AutopilotSettingsPage.tsx";
import { WindowTopControls } from "./DesktopSidebar.tsx";
import { HarnessesSettingsPage } from "./HarnessesSettingsPage.tsx";
import { MemoryPanel } from "./MemoryPanel.tsx";
import { noirSurfaces } from "./noirThemes.ts";
import { PairingQrCard } from "./PairingQrCard.tsx";
import { PersonasPanel } from "./PersonasPanel.tsx";
import { RoutinesPanel } from "./RoutinesPanel.tsx";

export type SettingsTab =
  | "general"
  | "harnesses"
  | "autopilot"
  | "routines"
  | "memory"
  | "personas"
  | "activity"
  | "pairing"
  | "connectors"
  | "updates";

export interface SettingsPageMeta {
  readonly id: SettingsTab;
  readonly label: string;
  readonly subtitle: string;
}

export const SETTINGS_PAGES: readonly SettingsPageMeta[] = [
  {
    id: "general",
    label: "General",
    subtitle: "Account, appearance, notifications, and workspace defaults.",
  },
  {
    id: "harnesses",
    label: "Harnesses",
    subtitle: "Local coding agent CLIs, status diagnostics, binary paths, and ACP environment configuration.",
  },
  {
    id: "autopilot",
    label: "Autopilot",
    subtitle: "Morning Brief, presence, quiet hours, and channel instructions.",
  },
  {
    id: "routines",
    label: "Routines",
    subtitle: "Scheduled tasks, run history, and one-click presets.",
  },
  {
    id: "memory",
    label: "Memory",
    subtitle: "Preferences, ongoing projects, and key facts Autopilot remembers.",
  },
  {
    id: "personas",
    label: "Personas",
    subtitle: "Custom assistant profiles and default instructions.",
  },
  {
    id: "activity",
    label: "Activity",
    subtitle: "Recent Autopilot runs, memory updates, and status events.",
  },
  {
    id: "pairing",
    label: "Mobile Pairing",
    subtitle: "Pair OpenAgents Mobile via QR code, Tailscale, or OpenTunnel and manage linked devices.",
  },
  {
    id: "connectors",
    label: "Connectors & MCP",
    subtitle: "Local service health and external app / MCP integrations.",
  },
  {
    id: "updates",
    label: "Updates",
    subtitle: "App version, runtime environment, and desktop update checks.",
  },
] as const;

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  sidebarHeader: {
    paddingTop: noirSpace.xs,
    paddingBottom: noirSpace.sm,
    paddingInline: noirSpace.sm,
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.inkMuted,
    letterSpacing: "0.02em",
  },
  navList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  navItemBtn: {
    width: "100%",
    height: "32px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.md,
    fontWeight: 450,
    display: "flex",
    alignItems: "center",
    gap: "9px",
    cursor: noirCursor.control,
    textAlign: "left",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  navItemBtnActive: {
    backgroundColor: noirColors.rowSelected,
    color: noirColors.ink,
    fontWeight: 500,
    boxShadow: `inset 0 1px 0 ${noirColors.specular}, inset 0 0 0 1px rgba(237, 237, 237, 0.06)`,
  },
  backBtn: {
    width: "100%",
    height: "32px",
    paddingInline: "8px",
    borderRadius: noirRadii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.ink,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
    },
    fontSize: noirType.md,
    fontWeight: 500,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  pageScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingTop: noirSpace.xxl,
    paddingBottom: noirSpace.xxxl,
    paddingInline: noirSpace.xxl,
  },
  pageInner: {
    maxWidth: "700px",
    width: "100%",
    marginInline: "auto",
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xl,
  },
  pageHeader: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingBottom: noirSpace.lg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  pageTitle: {
    margin: 0,
    fontSize: noirType.title,
    fontWeight: 600,
    letterSpacing: "-0.02em",
    color: noirColors.ink,
  },
  pageSubtitle: {
    margin: 0,
    fontSize: noirType.md,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
  },
  section: {
    display: "flex",
    flexDirection: "column",
  },
  sectionHeading: {
    fontSize: noirType.sm,
    fontWeight: 600,
    color: noirColors.ink,
    marginBottom: noirSpace.sm,
  },
  sectionHeadingFlush: {
    marginBottom: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.lg,
    paddingBlock: "14px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  rowLabel: {
    fontSize: noirType.base,
    fontWeight: 550,
    color: noirColors.ink,
  },
  rowDesc: {
    fontSize: noirType.sm,
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
    marginTop: "3px",
  },
  cardRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBlock: "10px",
    paddingInline: "12px",
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  searchInput: {
    width: "100%",
    height: "36px",
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.composerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus": noirColors.borderStrong,
    },
    paddingInline: "12px",
    color: noirColors.ink,
    fontSize: noirType.md,
    outline: "none",
  },
  chipRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: noirSpace.sm,
  },
  chip: {
    height: "28px",
    paddingInline: "11px",
    borderRadius: noirRadii.pill,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: {
      default: noirColors.card,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.raised,
      },
    },
    color: noirColors.inkSecondary,
    fontSize: noirType.sm,
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  chipActive: {
    backgroundColor: noirColors.accent,
    borderColor: noirColors.accent,
    color: noirColors.onAccent,
  },
});

function GeneralIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function PhoneIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
      <path d="M7 11.75h2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function ConnectorsIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function UpdatesIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <path
        d="M8 12.25v-7.5m0 0L5.25 7.5M8 4.75l2.75 2.75M3 13.25h10"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function BackArrowIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <path
        d="M9.75 3.75L5.5 8l4.25 4.25M5.75 8h6.75"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AutopilotSettingsIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.5V4.2M13.5 8H11.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function RoutinesIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 4.75V8l2.25 1.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function MemorySettingsIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <path
        d="M8 2.5 13 5.25 8 8 3 5.25 8 2.5Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M3 8.25 8 11l5-2.75M3 11l5 2.75L13 11"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PersonasIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M3.25 13.25c.75-2.2 2.5-3.25 4.75-3.25s4 1.05 4.75 3.25"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ActivityIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <path
        d="M2.25 8.25h2.5l1.5-3.5 2.5 6.5 1.75-3h3.25"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function HarnessesIcon() {
  return (
    <svg aria-hidden="true" width="14.5" height="14.5" viewBox="0 0 16 16" fill="none">
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M5 6.25L7.25 8 5 9.75M8.5 9.75h2.5"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function pageIcon(tab: SettingsTab): ReactNode {
  switch (tab) {
    case "general":
      return <GeneralIcon />;
    case "harnesses":
      return <HarnessesIcon />;
    case "autopilot":
      return <AutopilotSettingsIcon />;
    case "routines":
      return <RoutinesIcon />;
    case "memory":
      return <MemorySettingsIcon />;
    case "personas":
      return <PersonasIcon />;
    case "activity":
      return <ActivityIcon />;
    case "pairing":
      return <PhoneIcon />;
    case "connectors":
      return <ConnectorsIcon />;
    case "updates":
      return <UpdatesIcon />;
  }
}

export interface SettingsSidebarProps {
  readonly activeTab: SettingsTab;
  readonly collapsed: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly onSelectTab: (tab: SettingsTab) => void;
  readonly onBackToChat: () => void;
  readonly onToggleCollapse: () => void;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
  readonly onOpenSearch: () => void;
}

/**
 * Replaces the left chat sidebar when Settings is active.
 * Displays each Settings page in the rail and swaps the bottom footer button to `← Back to chat`.
 */
export function SettingsSidebar({
  activeTab,
  collapsed,
  canGoBack,
  canGoForward,
  onSelectTab,
  onBackToChat,
  onToggleCollapse,
  onGoBack,
  onGoForward,
  onOpenSearch,
}: SettingsSidebarProps) {
  const railSx = stylex.props(noirSurfaces.sidebarRail);

  return (
    <aside
      className={`oa-sb-rail ${railSx.className ?? ""}`}
      style={railSx.style}
      aria-label="Settings navigation"
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
    >
      <div className="oa-sb-top-strip">
        <div className="oa-traffic-light-spacer" aria-hidden="true" />
        <WindowTopControls
          collapsed={false}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onToggleCollapse={onToggleCollapse}
          onGoBack={onGoBack}
          onGoForward={onGoForward}
          onOpenSearch={onOpenSearch}
        />
        <div className="oa-drag-spacer" aria-hidden="true" />
      </div>

      <div className="oa-sb-body">
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", paddingTop: 4 }}>
            <div {...stylex.props(sx.sidebarHeader)}>Settings</div>
            <ul {...stylex.props(sx.navList)} role="tablist" aria-orientation="vertical">
              {SETTINGS_PAGES.map((page) => {
                const selected = page.id === activeTab;
                return (
                  <li key={page.id}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      {...stylex.props(sx.navItemBtn, selected && sx.navItemBtnActive)}
                      onClick={() => onSelectTab(page.id)}
                    >
                      {pageIcon(page.id)}
                      <span>{page.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="oa-sb-footer">
            <button
              type="button"
              {...stylex.props(sx.backBtn)}
              onClick={onBackToChat}
              title="Back to chat (Esc)"
            >
              <BackArrowIcon />
              <span>Back to chat</span>
            </button>
          </div>
        </div>
    </aside>
  );
}

export interface SettingsPageViewProps {
  readonly activeTab: SettingsTab;
  readonly collapsedNavControls?: ReactNode;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly acpAgents?: readonly AcpAgentDescriptor[];
  readonly focusedHarnessId?: string | null;
  readonly defaultCwd?: string;
  readonly authSession: DesktopAuthSession | null;
  readonly runtimeInfo: DesktopRuntimeInfo | null;
  readonly localBridgeInfo: LocalBridgeInfo | null;
  readonly copiedPairing: boolean;
  readonly tunnelBusy: boolean;
  readonly notificationsEnabled: boolean;
  readonly highContrast?: boolean;
  readonly onAcpAgentsUpdated?: (agents: readonly AcpAgentDescriptor[]) => void;
  readonly onSelectHarnessInChat?: (agentId: string) => void;
  readonly onToggleNotifications: (enabled: boolean) => void;
  readonly onToggleHighContrast?: (enabled: boolean) => void;
  readonly onSignOut: () => void;
  readonly onCopyPairingLink: () => void;
  readonly onRotatePairingCode: () => void;
  readonly onToggleRemoteTunnel: (enabled: boolean) => void;
  readonly onOpenImport?: () => void;
  readonly onBackToChat: () => void;
}

/**
 * Full-page Settings surface rendered inside the inset main card (`#0A0A0A`),
 * replacing the old modal overlay so every Settings tab is its own clean page.
 */
export function SettingsPageView({
  activeTab,
  collapsedNavControls,
  desktopApi,
  acpAgents = [],
  focusedHarnessId = null,
  defaultCwd,
  authSession,
  runtimeInfo,
  localBridgeInfo,
  copiedPairing,
  tunnelBusy,
  notificationsEnabled,
  highContrast = false,
  onAcpAgentsUpdated,
  onSelectHarnessInChat,
  onToggleNotifications,
  onToggleHighContrast,
  onSignOut,
  onCopyPairingLink,
  onRotatePairingCode,
  onToggleRemoteTunnel,
  onOpenImport,
  onBackToChat,
}: SettingsPageViewProps) {
  const [devices, setDevices] = useState<readonly PairedDeviceSummary[]>([]);
  const [services, setServices] = useState<readonly LocalServiceStatus[]>([]);
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(null);
  const [connectorCategory, setConnectorCategory] = useState<ConnectorCategory>("All");
  const [connectorQuery, setConnectorQuery] = useState("");

  const refreshDevices = useCallback(async () => {
    if (!desktopApi) return;
    setDevices(await desktopApi.listPairedDevices());
  }, [desktopApi]);

  const refreshServices = useCallback(async () => {
    if (!desktopApi) return;
    setServices(await desktopApi.probeLocalServices());
  }, [desktopApi]);

  const runUpdateCheck = useCallback(async () => {
    if (!desktopApi) return;
    setUpdateStatus({
      state: "checking",
      currentVersion: runtimeInfo?.appVersion ?? "1.0.0",
    });
    const res = await desktopApi.checkForUpdates();
    setUpdateStatus(res);
  }, [desktopApi, runtimeInfo?.appVersion]);

  useEffect(() => {
    if (activeTab === "pairing") void refreshDevices();
    if (activeTab === "connectors") void refreshServices();
    if (activeTab === "updates" && !updateStatus) void runUpdateCheck();
  }, [activeTab, refreshDevices, refreshServices, runUpdateCheck, updateStatus]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      e.preventDefault();
      onBackToChat();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBackToChat]);

  const filteredConnectors = useMemo(
    () =>
      filterConnectors(DEFAULT_CONNECTOR_CATALOG, {
        category: connectorCategory,
        query: connectorQuery,
      }),
    [connectorCategory, connectorQuery],
  );

  const meta = SETTINGS_PAGES.find((p) => p.id === activeTab) ?? SETTINGS_PAGES[0]!;
  const mainCardSx = stylex.props(noirSurfaces.mainCard);

  return (
    <>
      <header className="oa-top-header">
        {collapsedNavControls && (
          <div className="oa-collapsed-controls-slot">
            <div className="oa-traffic-light-spacer" aria-hidden="true" />
            {collapsedNavControls}
          </div>
        )}
        <div className="oa-header-breadcrumb">
          <span className="oa-header-project">Settings</span>
          <span className="oa-header-slash">/</span>
          <span className="oa-header-thread-title">{meta.label}</span>
        </div>

        <div className="oa-drag-spacer" aria-hidden="true" />

        <div className="oa-header-tools">
          <button type="button" className="oa-header-tool-btn" onClick={onBackToChat}>
            Back to chat
          </button>
        </div>
      </header>

      <div className="oa-cards-stage">
        <div
          className={`oa-main-card ${mainCardSx.className ?? ""}`}
          style={mainCardSx.style}
          data-main-content-body="true"
        >
          <div {...stylex.props(sx.pageScroll)}>
            <div {...stylex.props(sx.pageInner)}>
              <div {...stylex.props(sx.pageHeader)}>
                <h1 {...stylex.props(sx.pageTitle)}>{meta.label}</h1>
                <p {...stylex.props(sx.pageSubtitle)}>{meta.subtitle}</p>
              </div>

              {activeTab === "general" && (
                <div {...stylex.props(sx.section)}>
                  {authSession && (
                    <div {...stylex.props(sx.row)}>
                      <div>
                        <div {...stylex.props(sx.rowLabel)}>{authSession.displayName}</div>
                        <div className={`mono ${stylex.props(sx.rowDesc).className ?? ""}`}>
                          {authSession.email || authSession.accountId}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="oa-cta-secondary"
                        onClick={() => {
                          onBackToChat();
                          onSignOut();
                        }}
                      >
                        Log out
                      </button>
                    </div>
                  )}

                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>High contrast</div>
                      <div {...stylex.props(sx.rowDesc)}>
                        Increase inset-card borders, row dividers, and secondary ink contrast.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={highContrast}
                      aria-label="Toggle high contrast"
                      className="oa-switch"
                      data-checked={highContrast ? "true" : undefined}
                      onClick={() => onToggleHighContrast?.(!highContrast)}
                    >
                      <span className="oa-switch-thumb" />
                    </button>
                  </div>

                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>Background turn notifications</div>
                      <div {...stylex.props(sx.rowDesc)}>
                        Send a macOS notification and bounce the Dock icon when a turn finishes while unfocused.
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notificationsEnabled}
                      aria-label="Toggle background turn notifications"
                      className="oa-switch"
                      data-checked={notificationsEnabled ? "true" : undefined}
                      onClick={() => onToggleNotifications(!notificationsEnabled)}
                    >
                      <span className="oa-switch-thumb" />
                    </button>
                  </div>

                  {onOpenImport && (
                    <div {...stylex.props(sx.row)}>
                      <div>
                        <div {...stylex.props(sx.rowLabel)}>Import conversations</div>
                        <div {...stylex.props(sx.rowDesc)}>
                          Import existing local Antigravity conversations from disk into OpenAgents.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="oa-cta-secondary"
                        onClick={onOpenImport}
                      >
                        Import…
                      </button>
                    </div>
                  )}

                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>Permission mode</div>
                      <div {...stylex.props(sx.rowDesc)}>
                        OpenAgents runs in allow-all (bypassPermissions) mode by default across Desktop and Mobile.
                      </div>
                    </div>
                    <span className="mono" style={{ fontSize: 12, color: THEME.inkSecondary }}>
                      allow-all
                    </span>
                  </div>

                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>Storage engine</div>
                      <div {...stylex.props(sx.rowDesc)}>
                        Threads, projects, and mobile bridge sessions are unified in local WAL SQLite.
                      </div>
                    </div>
                    <span className="mono" style={{ fontSize: 12, color: THEME.inkSecondary }}>
                      node:sqlite (WAL)
                    </span>
                  </div>

                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>Keyboard shortcuts</div>
                      <div {...stylex.props(sx.rowDesc)}>
                        ⌘K Search · ⌘N New Chat · ⌘W Close · ⌘\ Sidebar · ⌘[ / ⌘] Back/Forward · ⌘⇧D Changes · ⌘F Find · ⌘, Settings
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "harnesses" && (
                <HarnessesSettingsPage
                  agents={acpAgents}
                  focusedHarnessId={focusedHarnessId}
                  defaultCwd={defaultCwd}
                  desktopApi={desktopApi}
                  onAgentsUpdated={(next) => onAcpAgentsUpdated?.(next)}
                  onSelectHarnessInChat={onSelectHarnessInChat}
                />
              )}

              {activeTab === "autopilot" && (
                <AutopilotSettingsPage desktopApi={desktopApi} onBackToChat={onBackToChat} />
              )}

              {activeTab === "routines" && <RoutinesPanel desktopApi={desktopApi} />}

              {activeTab === "memory" && <MemoryPanel desktopApi={desktopApi} />}

              {activeTab === "personas" && <PersonasPanel desktopApi={desktopApi} />}

              {activeTab === "activity" && <AuditLogPanel desktopApi={desktopApi} />}

              {activeTab === "pairing" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                  {localBridgeInfo?.running ? (
                    <PairingQrCard
                      info={localBridgeInfo}
                      copiedPairing={copiedPairing}
                      tunnelBusy={tunnelBusy}
                      onCopyLink={onCopyPairingLink}
                      onRotateCode={onRotatePairingCode}
                      onToggleRemoteTunnel={onToggleRemoteTunnel}
                    />
                  ) : (
                    <div style={{ color: THEME.inkMuted, fontSize: 13 }}>
                      Local bridge is starting…
                    </div>
                  )}

                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 10,
                      }}
                    >
                      <span {...stylex.props(sx.sectionHeading, sx.sectionHeadingFlush)}>
                        Paired mobile devices
                      </span>
                      <button
                        type="button"
                        className="oa-msg-action-btn"
                        onClick={() => void refreshDevices()}
                      >
                        Refresh
                      </button>
                    </div>
                    {devices.length === 0 ? (
                      <div style={{ fontSize: 13, color: THEME.inkMuted }}>
                        No paired mobile devices yet. Scan the QR code above from OpenAgents Mobile.
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {devices.map((dev) => (
                          <div key={dev.deviceId} {...stylex.props(sx.cardRow)}>
                            <div>
                              <div style={{ fontSize: 13.5, fontWeight: 500 }}>{dev.deviceName}</div>
                              <div className="mono" style={{ fontSize: 11.5, color: THEME.inkMuted }}>
                                {dev.deviceId} · expires {new Date(dev.expiresAtMs).toLocaleDateString()}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="oa-cta-secondary"
                              onClick={() => {
                                if (!desktopApi) return;
                                void desktopApi.revokePairedDevice(dev.deviceId).then(() => refreshDevices());
                              }}
                            >
                              Revoke
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === "connectors" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                  <div>
                    <div {...stylex.props(sx.sectionHeading)}>Local services</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {services.map((svc) => (
                        <div key={svc.id} {...stylex.props(sx.cardRow)}>
                          <div>
                            <div style={{ fontSize: 13.5, fontWeight: 500 }}>{svc.label}</div>
                            <div className="mono" style={{ fontSize: 11.5, color: THEME.inkMuted }}>
                              {svc.url}
                            </div>
                          </div>
                          <span
                            className="mono"
                            style={{
                              fontSize: 12,
                              color: svc.reachable ? THEME.ok : THEME.inkMuted,
                            }}
                          >
                            {svc.reachable
                              ? `${svc.detail ?? "Online"}${svc.latencyMs !== null ? ` · ${svc.latencyMs}ms` : ""}`
                              : "Offline"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div {...stylex.props(sx.sectionHeading, sx.sectionHeadingFlush)}>
                      Apps & MCP catalog
                    </div>
                    <div {...stylex.props(sx.chipRow)}>
                      {CONNECTOR_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          {...stylex.props(sx.chip, connectorCategory === cat && sx.chipActive)}
                          onClick={() => setConnectorCategory(cat)}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={connectorQuery}
                      onChange={(e) => setConnectorQuery(e.target.value)}
                      placeholder="Search connectors & MCP apps…"
                      {...stylex.props(sx.searchInput)}
                    />
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {filteredConnectors.map((item) => (
                        <div key={item.id} {...stylex.props(sx.cardRow)}>
                          <div>
                            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{item.name}</div>
                            <div style={{ fontSize: 12.5, color: THEME.inkSecondary }}>
                              {item.description}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="oa-cta-secondary"
                            onClick={() =>
                              desktopApi?.bridge.openUrl(
                                `https://openagents.com/connectors/${encodeURIComponent(item.provider)}`,
                              )
                            }
                          >
                            Connect
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "updates" && (
                <div {...stylex.props(sx.section)}>
                  <div {...stylex.props(sx.row)}>
                    <div>
                      <div {...stylex.props(sx.rowLabel)}>OpenAgents Desktop</div>
                      <div className={`mono ${stylex.props(sx.rowDesc).className ?? ""}`}>
                        v{runtimeInfo?.appVersion ?? "1.0.0"} · Electron {runtimeInfo?.electronVersion ?? "?"} · Node {runtimeInfo?.nodeVersion ?? "?"} · {runtimeInfo?.platform ?? "darwin"}/{runtimeInfo?.arch ?? "arm64"}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="oa-cta-secondary"
                      disabled={updateStatus?.state === "checking"}
                      onClick={() => void runUpdateCheck()}
                    >
                      {updateStatus?.state === "checking" ? "Checking…" : "Check for updates"}
                    </button>
                  </div>
                  {updateStatus && updateStatus.state !== "checking" && (
                    <div style={{ paddingTop: 14, fontSize: 13, color: THEME.inkSecondary }}>
                      {updateStatus.state === "available" ? (
                        <span>
                          Update available: <strong>v{updateStatus.latestVersion}</strong> —{" "}
                          {updateStatus.detail}
                        </span>
                      ) : (
                        <span>{updateStatus.detail || "Up to date."}</span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
