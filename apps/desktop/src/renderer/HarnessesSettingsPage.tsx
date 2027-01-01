import * as stylex from "@stylexjs/stylex";
import type {
  AcpAgentDescriptor,
  AcpHarnessInstallProgress,
  AntigravityAccountAuthMode,
  AntigravityAccountProfile,
  DesktopBridgeApi,
} from "@openagentsinc/app-contracts";
import { isAntigravityAgentId } from "@openagentsinc/shared/agyModels";
import { THEME } from "@openagentsinc/design-tokens";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatHarnessCommand,
  getHarnessCatalogEntry,
  getHarnessStatusKind,
  getHarnessStatusLabel,
  summarizeHarnesses,
} from "./harnessCatalog.ts";
import { PsionicLocalModelsSection } from "./PsionicLocalModelsSection.tsx";

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
  },
  summaryBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: noirSpace.md,
    paddingBlock: "10px",
    paddingInline: "14px",
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  summaryStats: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: noirSpace.md,
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
  },
  statItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
  },
  dot: {
    width: "7px",
    height: "7px",
    borderRadius: noirRadii.pill,
    flexShrink: 0,
  },
  dotReady: { backgroundColor: noirColors.success },
  dotNeedsSetup: { backgroundColor: noirColors.warning },
  dotMissing: { backgroundColor: noirColors.inkMuted },
  summaryActions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: noirSpace.sm,
  },
  profileFormCard: {
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderStrong,
    paddingBlock: "14px",
    paddingInline: "14px",
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
  profileFormHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
  },
  profileModeRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: noirSpace.sm,
  },
  profileModeBtn: {
    height: "30px",
    paddingInline: "11px",
    borderRadius: noirRadii.sm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.surfaceTintFaint,
    color: noirColors.inkSecondary,
    fontSize: noirType.xs,
    fontWeight: 550,
    cursor: noirCursor.control,
  },
  profileModeBtnActive: {
    borderColor: noirColors.borderStrong,
    backgroundColor: noirColors.rowSelected,
    color: noirColors.ink,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
  card: {
    borderRadius: noirRadii.md,
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    overflow: "hidden",
    transitionProperty: "border-color",
    transitionDuration: noirMotion.hoverOut,
    transitionTimingFunction: noirMotion.fastOut,
  },
  cardFocused: {
    borderColor: noirColors.borderStrong,
  },
  cardHeaderBtn: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.md,
    paddingBlock: "13px",
    paddingInline: "14px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
    color: noirColors.ink,
    textAlign: "left",
    cursor: noirCursor.control,
  },
  cardHeaderLeft: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    minWidth: 0,
    flex: 1,
  },
  cardTitleBlock: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  cardTitleRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "8px",
  },
  cardName: {
    fontSize: noirType.base,
    fontWeight: 600,
    color: noirColors.ink,
  },
  metaTag: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    paddingBlock: "1px",
    paddingInline: "6px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  cardSubtitle: {
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  cardHeaderRight: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexShrink: 0,
  },
  statusBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "22px",
    paddingInline: "8px",
    borderRadius: noirRadii.pill,
    fontSize: noirType.xs,
    fontWeight: 550,
    borderWidth: "1px",
    borderStyle: "solid",
  },
  badgeReady: {
    color: noirColors.success,
    borderColor: "rgba(74, 222, 128, 0.25)",
    backgroundColor: "rgba(74, 222, 128, 0.08)",
  },
  badgeNeedsSetup: {
    color: noirColors.warning,
    borderColor: "rgba(250, 204, 21, 0.28)",
    backgroundColor: "rgba(250, 204, 21, 0.08)",
  },
  badgeMissing: {
    color: noirColors.inkSecondary,
    borderColor: noirColors.borderSubtle,
    backgroundColor: noirColors.surfaceTintFaint,
  },
  cardBody: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.lg,
    paddingTop: noirSpace.md,
    paddingBottom: noirSpace.lg,
    paddingInline: "14px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: noirColors.borderSubtle,
  },
  summaryText: {
    margin: 0,
    fontSize: noirType.sm,
    lineHeight: 1.5,
    color: noirColors.inkSecondary,
  },
  diagnosticBox: {
    paddingBlock: "10px",
    paddingInline: "12px",
    borderRadius: noirRadii.sm,
    backgroundColor: "rgba(250, 204, 21, 0.06)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "rgba(250, 204, 21, 0.24)",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  diagnosticTitle: {
    fontSize: noirType.xs,
    fontWeight: 600,
    color: noirColors.warning,
  },
  diagnosticMessage: {
    fontSize: noirType.xs,
    lineHeight: 1.45,
    color: noirColors.ink,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  actionsRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: noirSpace.sm,
  },
  detailsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: "10px 16px",
    paddingBlock: "10px",
    paddingInline: "12px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  detailItem: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  detailLabel: {
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
  detailValue: {
    fontSize: noirType.xs,
    color: noirColors.ink,
    wordBreak: "break-all",
  },
  subsection: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  subsectionTitle: {
    fontSize: noirType.sm,
    fontWeight: 600,
    color: noirColors.ink,
  },
  subsectionHint: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    lineHeight: 1.45,
  },
  modelPills: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  modelPill: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    paddingBlock: "3px",
    paddingInline: "8px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  cmdRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingBlock: "7px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.composerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  cmdCode: {
    fontSize: noirType.xs,
    color: noirColors.ink,
    overflowX: "auto",
    whiteSpace: "nowrap",
  },
  formRow: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    flexWrap: "wrap",
  },
  textInput: {
    flex: 1,
    minWidth: "180px",
    height: "34px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.composerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus": noirColors.borderStrong,
    },
    paddingInline: "10px",
    color: noirColors.ink,
    fontSize: noirType.sm,
    outline: "none",
  },
  envChipList: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  envChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    height: "26px",
    paddingInline: "8px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    fontSize: noirType.xs,
    color: noirColors.ink,
  },
  envRemoveBtn: {
    borderWidth: 0,
    backgroundColor: "transparent",
    color: noirColors.inkSecondary,
    cursor: noirCursor.control,
    padding: 0,
    fontSize: noirType.sm,
    lineHeight: 1,
  },
  quickKeyBtn: {
    height: "24px",
    paddingInline: "8px",
    borderRadius: noirRadii.pill,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.inkSecondary,
    fontSize: noirType.xs,
    cursor: noirCursor.control,
  },
  feedbackText: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  installProgressBox: {
    paddingBlock: "10px",
    paddingInline: "12px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  installProgressBoxError: {
    borderColor: "rgba(248, 113, 113, 0.35)",
    backgroundColor: "rgba(248, 113, 113, 0.06)",
  },
  installProgressHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    fontSize: noirType.xs,
    color: noirColors.ink,
  },
  installProgressTrack: {
    width: "100%",
    height: "4px",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.borderSubtle,
    overflow: "hidden",
  },
  installProgressFill: {
    height: "100%",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.ink,
    transitionProperty: "width",
    transitionDuration: "160ms",
    transitionTimingFunction: "ease-out",
  },
  installLogPre: {
    margin: 0,
    paddingBlock: "6px",
    paddingInline: "8px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.composerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    fontSize: "11px",
    lineHeight: 1.45,
    color: noirColors.inkSecondary,
    maxHeight: "128px",
    overflowY: "auto",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
});

export interface HarnessesSettingsPageProps {
  readonly agents: readonly AcpAgentDescriptor[];
  readonly focusedHarnessId?: string | null | undefined;
  readonly defaultCwd?: string | undefined;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onAgentsUpdated: (agents: readonly AcpAgentDescriptor[]) => void;
  readonly onSelectHarnessInChat?: ((agentId: string) => void) | undefined;
}

export function HarnessesSettingsPage({
  agents,
  focusedHarnessId,
  defaultCwd,
  desktopApi,
  onAgentsUpdated,
  onSelectHarnessInChat,
}: HarnessesSettingsPageProps) {
  const [expandedIds, setExpandedIds] = useState<Readonly<Record<string, boolean>>>(() => {
    if (focusedHarnessId) {
      return { [focusedHarnessId]: true };
    }
    const initial: Record<string, boolean> = {};
    for (const agent of agents) {
      if (!agent.ready && agent.installed) {
        initial[agent.id] = true;
      }
    }
    if (Object.keys(initial).length === 0 && agents[0]) {
      initial[agents[0].id] = true;
    }
    return initial;
  });

  const [refreshingAll, setRefreshingAll] = useState(false);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [installingAgentId, setInstallingAgentId] = useState<string | null>(null);
  const [installProgressByAgent, setInstallProgressByAgent] = useState<
    Readonly<Record<string, AcpHarnessInstallProgress>>
  >({});
  const [installLogsByAgent, setInstallLogsByAgent] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedbackByAgent, setFeedbackByAgent] = useState<Readonly<Record<string, string>>>({});
  const [binaryDrafts, setBinaryDrafts] = useState<Readonly<Record<string, string>>>({});
  const [envKeyDrafts, setEnvKeyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [envValDrafts, setEnvValDrafts] = useState<Readonly<Record<string, string>>>({});
  const [profileFormOpen, setProfileFormOpen] = useState(false);
  const [profileEditingId, setProfileEditingId] = useState<string | null>(null);
  const [profileLabel, setProfileLabel] = useState("");
  const [profileAuthMode, setProfileAuthMode] = useState<AntigravityAccountAuthMode>("adc");
  const [profileGcpProject, setProfileGcpProject] = useState("");
  const [profileGcpLocation, setProfileGcpLocation] = useState("global");
  const [profileAdcPath, setProfileAdcPath] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    const subscribe = desktopApi?.onAcpHarnessInstallProgress;
    if (!subscribe) return;
    return subscribe((progress) => {
      setInstallProgressByAgent((prev) => ({
        ...prev,
        [progress.agentId]: progress,
      }));
      if (progress.logLine) {
        setInstallLogsByAgent((prev) => {
          const existing = prev[progress.agentId] ?? [];
          const next = [...existing, progress.logLine!].slice(-25);
          return { ...prev, [progress.agentId]: next };
        });
      }
    });
  }, [desktopApi]);

  useEffect(() => {
    if (!focusedHarnessId) return;
    setExpandedIds((prev) => ({ ...prev, [focusedHarnessId]: true }));
    const el = cardRefs.current[focusedHarnessId];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [focusedHarnessId]);

  useEffect(() => {
    setBinaryDrafts((prev) => {
      const next = { ...prev };
      for (const agent of agents) {
        if (!(agent.id in next)) {
          next[agent.id] = agent.customBinaryPath ?? "";
        }
      }
      return next;
    });
  }, [agents]);

  const summary = useMemo(() => summarizeHarnesses(agents), [agents]);

  const copyCommand = useCallback(
    (key: string, text: string) => {
      desktopApi?.bridge.copyToClipboard(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    },
    [desktopApi],
  );

  const handleRefreshAll = useCallback(async () => {
    if (!desktopApi || refreshingAll) return;
    setRefreshingAll(true);
    try {
      const next = await desktopApi.listAcpAgents(true);
      onAgentsUpdated(next);
    } finally {
      setRefreshingAll(false);
    }
  }, [desktopApi, onAgentsUpdated, refreshingAll]);

  const handleInstallHarness = useCallback(
    async (agentId: string, agentName: string) => {
      if (!desktopApi?.installAcpHarness || installingAgentId) return;
      setInstallingAgentId(agentId);
      setExpandedIds((prev) => ({ ...prev, [agentId]: true }));
      setInstallLogsByAgent((prev) => ({ ...prev, [agentId]: [] }));
      setInstallProgressByAgent((prev) => ({
        ...prev,
        [agentId]: {
          agentId,
          stage: "starting",
          percent: 4,
          message: `Starting ${agentName} installation…`,
        },
      }));
      setFeedbackByAgent((prev) => ({ ...prev, [agentId]: "" }));
      try {
        const res = await desktopApi.installAcpHarness(agentId);
        if (res.agents.length > 0) {
          onAgentsUpdated(res.agents);
        }
        if (res.logTail) {
          setInstallLogsByAgent((prev) => ({
            ...prev,
            [agentId]: res.logTail!.split("\n").filter(Boolean),
          }));
        }
        setInstallProgressByAgent((prev) => ({
          ...prev,
          [agentId]: {
            agentId,
            stage: res.ok ? "done" : "error",
            percent: res.ok ? 100 : undefined,
            message: res.ok ? res.message : (res.error ?? res.message),
          },
        }));
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: res.ok ? res.message : (res.error ?? res.message),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Failed to install ${agentName}.`;
        setInstallProgressByAgent((prev) => ({
          ...prev,
          [agentId]: { agentId, stage: "error", message: msg },
        }));
        setFeedbackByAgent((prev) => ({ ...prev, [agentId]: msg }));
      } finally {
        setInstallingAgentId(null);
      }
    },
    [desktopApi, installingAgentId, onAgentsUpdated],
  );

  const handleSaveBinaryPath = useCallback(
    async (agentId: string, nextPath: string | null) => {
      if (!desktopApi?.saveAcpHarnessConfig) return;
      setBusyAgentId(agentId);
      setFeedbackByAgent((prev) => ({ ...prev, [agentId]: "Testing harness…" }));
      try {
        const updated = await desktopApi.saveAcpHarnessConfig({
          agentId,
          binaryPath: nextPath,
        });
        onAgentsUpdated(updated);
        const match = updated.find((a) => a.id === agentId);
        setBinaryDrafts((prev) => ({ ...prev, [agentId]: match?.customBinaryPath ?? "" }));
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: match?.ready
            ? "Connected and ready."
            : match?.statusDetail || "Updated configuration.",
        }));
      } catch (err) {
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: err instanceof Error ? err.message : "Could not save path.",
        }));
      } finally {
        setBusyAgentId(null);
      }
    },
    [desktopApi, onAgentsUpdated],
  );

  const handleSaveEnvVar = useCallback(
    async (agentId: string) => {
      if (!desktopApi?.saveAcpHarnessConfig) return;
      const key = (envKeyDrafts[agentId] ?? "").trim();
      const val = envValDrafts[agentId] ?? "";
      if (!key || !val) {
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: "Enter both an environment variable name and value.",
        }));
        return;
      }
      setBusyAgentId(agentId);
      setFeedbackByAgent((prev) => ({ ...prev, [agentId]: `Saving ${key} and testing…` }));
      try {
        const updated = await desktopApi.saveAcpHarnessConfig({
          agentId,
          env: { [key]: val },
        });
        onAgentsUpdated(updated);
        setEnvKeyDrafts((prev) => ({ ...prev, [agentId]: "" }));
        setEnvValDrafts((prev) => ({ ...prev, [agentId]: "" }));
        const match = updated.find((a) => a.id === agentId);
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: match?.ready
            ? `Saved ${key} — harness is ready.`
            : `Saved ${key} — ${match?.statusDetail ?? "re-probed."}`,
        }));
      } catch (err) {
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: err instanceof Error ? err.message : "Failed to save environment variable.",
        }));
      } finally {
        setBusyAgentId(null);
      }
    },
    [desktopApi, envKeyDrafts, envValDrafts, onAgentsUpdated],
  );

  const handleRemoveEnvVar = useCallback(
    async (agentId: string, key: string) => {
      if (!desktopApi?.saveAcpHarnessConfig) return;
      setBusyAgentId(agentId);
      setFeedbackByAgent((prev) => ({ ...prev, [agentId]: `Removing ${key}…` }));
      try {
        const updated = await desktopApi.saveAcpHarnessConfig({
          agentId,
          env: { [key]: null },
        });
        onAgentsUpdated(updated);
        setFeedbackByAgent((prev) => ({ ...prev, [agentId]: `Removed ${key}.` }));
      } catch (err) {
        setFeedbackByAgent((prev) => ({
          ...prev,
          [agentId]: err instanceof Error ? err.message : "Failed to remove environment variable.",
        }));
      } finally {
        setBusyAgentId(null);
      }
    },
    [desktopApi, onAgentsUpdated],
  );

  const openNewProfileForm = useCallback(() => {
    setProfileEditingId(null);
    setProfileLabel("");
    setProfileAuthMode("adc");
    setProfileGcpProject("");
    setProfileGcpLocation("global");
    setProfileAdcPath("");
    setProfileFeedback(null);
    setProfileFormOpen(true);
  }, []);

  const openEditProfileForm = useCallback(
    (agentId: string, existing?: AntigravityAccountProfile) => {
      setProfileEditingId(agentId);
      setProfileLabel(existing?.label ?? (agentId === "antigravity" ? "Default" : ""));
      setProfileAuthMode(existing?.authMode ?? "oauth");
      setProfileGcpProject(existing?.gcpProject ?? "");
      setProfileGcpLocation(existing?.gcpLocation ?? "global");
      setProfileAdcPath(existing?.adcCredentialsPath ?? "");
      setProfileFeedback(null);
      setProfileFormOpen(true);
    },
    [],
  );

  const handleSaveAntigravityProfile = useCallback(async () => {
    if (!desktopApi?.saveAntigravityProfile || profileSaving) return;
    const label = profileLabel.trim();
    if (!label) {
      setProfileFeedback("Enter an account label (for example OpenAgents or CD2028).");
      return;
    }
    setProfileSaving(true);
    setProfileFeedback("Saving account and testing connection…");
    try {
      const updated = await desktopApi.saveAntigravityProfile({
        ...(profileEditingId ? { id: profileEditingId } : {}),
        label,
        authMode: profileAuthMode,
        ...(profileAuthMode === "adc"
          ? {
              gcpProject: profileGcpProject.trim() || null,
              gcpLocation: profileGcpLocation.trim() || "global",
              adcCredentialsPath: profileAdcPath.trim() || null,
            }
          : {
              gcpProject: null,
              gcpLocation: null,
              adcCredentialsPath: null,
            }),
      });
      onAgentsUpdated(updated);
      setProfileFormOpen(false);
      setProfileEditingId(null);
      setProfileFeedback(null);
      const savedAgent =
        (profileEditingId ? updated.find((a) => a.id === profileEditingId) : null) ??
        updated.find((a) => a.antigravityProfile?.label === label);
      if (savedAgent) {
        setExpandedIds((prev) => ({ ...prev, [savedAgent.id]: true }));
        setFeedbackByAgent((prev) => ({
          ...prev,
          [savedAgent.id]: savedAgent.ready
            ? `Connected (${savedAgent.accountEmail ?? savedAgent.statusDetail}).`
            : savedAgent.statusDetail || "Account saved.",
        }));
      }
    } catch (err) {
      setProfileFeedback(err instanceof Error ? err.message : "Could not save account.");
    } finally {
      setProfileSaving(false);
    }
  }, [
    desktopApi,
    onAgentsUpdated,
    profileAdcPath,
    profileAuthMode,
    profileEditingId,
    profileGcpLocation,
    profileGcpProject,
    profileLabel,
    profileSaving,
  ]);

  const handleDeleteAntigravityProfile = useCallback(
    async (profileId: string) => {
      if (!desktopApi?.deleteAntigravityProfile) return;
      setBusyAgentId(profileId);
      try {
        const updated = await desktopApi.deleteAntigravityProfile(profileId);
        onAgentsUpdated(updated);
        if (profileEditingId === profileId) {
          setProfileFormOpen(false);
          setProfileEditingId(null);
        }
      } catch (err) {
        setFeedbackByAgent((prev) => ({
          ...prev,
          [profileId]: err instanceof Error ? err.message : "Could not remove account.",
        }));
      } finally {
        setBusyAgentId(null);
      }
    },
    [desktopApi, onAgentsUpdated, profileEditingId],
  );

  return (
    <div {...stylex.props(sx.root)}>
      <div {...stylex.props(sx.summaryBar)}>
        <div {...stylex.props(sx.summaryStats)}>
          <span {...stylex.props(sx.statItem)}>
            <span {...stylex.props(sx.dot, sx.dotReady)} aria-hidden="true" />
            <span>{summary.ready} ready</span>
          </span>
          <span {...stylex.props(sx.statItem)}>
            <span {...stylex.props(sx.dot, sx.dotNeedsSetup)} aria-hidden="true" />
            <span>{summary.needsSetup} needs setup</span>
          </span>
          <span {...stylex.props(sx.statItem)}>
            <span {...stylex.props(sx.dot, sx.dotMissing)} aria-hidden="true" />
            <span>{summary.notInstalled} not installed</span>
          </span>
        </div>

        <div {...stylex.props(sx.summaryActions)}>
          {desktopApi?.saveAntigravityProfile && (
            <button
              type="button"
              className="oa-cta-secondary"
              disabled={refreshingAll || profileSaving}
              onClick={() => (profileFormOpen ? setProfileFormOpen(false) : openNewProfileForm())}
            >
              {profileFormOpen ? "Cancel" : "+ Add Antigravity account"}
            </button>
          )}
          <button
            type="button"
            className="oa-cta-secondary"
            disabled={refreshingAll || !desktopApi}
            onClick={() => void handleRefreshAll()}
          >
            {refreshingAll ? "Refreshing…" : "Refresh all"}
          </button>
        </div>
      </div>

      {profileFormOpen && desktopApi?.saveAntigravityProfile && (
        <div data-antigravity-profile-form="true" {...stylex.props(sx.profileFormCard)}>
          <div {...stylex.props(sx.profileFormHeader)}>
            <div {...stylex.props(sx.subsectionTitle)}>
              {profileEditingId ? "Edit Antigravity account" : "Add Antigravity account"}
            </div>
            <span {...stylex.props(sx.subsectionHint)}>
              Pair Google sign-in (Team / Personal) alongside a GCP Enterprise ADC account for instant switching.
            </span>
          </div>

          <div {...stylex.props(sx.profileModeRow)}>
            <button
              type="button"
              {...stylex.props(
                sx.profileModeBtn,
                profileAuthMode === "oauth" && sx.profileModeBtnActive,
              )}
              onClick={() => setProfileAuthMode("oauth")}
            >
              Google sign-in (OAuth)
            </button>
            <button
              type="button"
              {...stylex.props(
                sx.profileModeBtn,
                profileAuthMode === "adc" && sx.profileModeBtnActive,
              )}
              onClick={() => setProfileAuthMode("adc")}
            >
              Google Cloud / Enterprise (ADC)
            </button>
          </div>

          <div {...stylex.props(sx.formRow)}>
            <input
              type="text"
              value={profileLabel}
              aria-label="Antigravity account label"
              placeholder="Account label (e.g. OpenAgents or CD2028)"
              onChange={(e) => setProfileLabel(e.target.value)}
              {...stylex.props(sx.textInput)}
            />
          </div>

          {profileAuthMode === "adc" && (
            <div {...stylex.props(sx.formRow)}>
              <input
                type="text"
                value={profileGcpProject}
                aria-label="Google Cloud project ID"
                placeholder="GCP project ID (e.g. openagentsgemini)"
                onChange={(e) => setProfileGcpProject(e.target.value)}
                {...stylex.props(sx.textInput)}
              />
              <input
                type="text"
                value={profileGcpLocation}
                aria-label="Google Cloud location"
                placeholder="Location (global, us, eu)"
                onChange={(e) => setProfileGcpLocation(e.target.value)}
                {...stylex.props(sx.textInput)}
              />
              <input
                type="text"
                value={profileAdcPath}
                aria-label="ADC credentials JSON path"
                placeholder="Credentials file (optional, defaults to gcloud ADC)"
                onChange={(e) => setProfileAdcPath(e.target.value)}
                {...stylex.props(sx.textInput)}
              />
            </div>
          )}

          <div {...stylex.props(sx.actionsRow)}>
            <button
              type="button"
              className="oa-cta-primary"
              disabled={profileSaving || !profileLabel.trim()}
              onClick={() => void handleSaveAntigravityProfile()}
            >
              {profileSaving ? "Saving & testing…" : "Save & test"}
            </button>
            <button
              type="button"
              className="oa-cta-secondary"
              disabled={profileSaving}
              onClick={() => {
                setProfileFormOpen(false);
                setProfileEditingId(null);
              }}
            >
              Cancel
            </button>
            {profileFeedback && <span {...stylex.props(sx.feedbackText)}>{profileFeedback}</span>}
          </div>
        </div>
      )}

      {agents.length === 0 ? (
        <div style={{ fontSize: 13, color: THEME.inkMuted }}>
          Checking coding agents…
        </div>
      ) : (
        <div {...stylex.props(sx.list)}>
          {agents.map((agent) => {
            const statusKind = getHarnessStatusKind(agent);
            const statusLabel = getHarnessStatusLabel(statusKind);
            const catalog = getHarnessCatalogEntry(agent);
            const expanded = Boolean(expandedIds[agent.id]);
            const focused = focusedHarnessId === agent.id;
            const installing = installingAgentId === agent.id;
            const busy = busyAgentId === agent.id || refreshingAll || installing;
            const canInstall =
              Boolean(catalog.canInstallInApp && desktopApi?.installAcpHarness) &&
              agent.transportKind !== "utility-process";
            const installProgress = installProgressByAgent[agent.id];
            const installLogs = installLogsByAgent[agent.id] ?? [];
            const commandStr = formatHarnessCommand(agent) || catalog.defaultCommand;
            const configuredKeys = agent.configuredEnvKeys ?? [];
            const binaryDraft = binaryDrafts[agent.id] ?? agent.customBinaryPath ?? "";
            const envKeyDraft = envKeyDrafts[agent.id] ?? "";
            const envValDraft = envValDrafts[agent.id] ?? "";
            const feedback = feedbackByAgent[agent.id];

            return (
              <div
                key={agent.id}
                ref={(node) => {
                  cardRefs.current[agent.id] = node;
                }}
                data-harness-card={agent.id}
                data-harness-status={statusKind}
                {...stylex.props(sx.card, focused && sx.cardFocused)}
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  {...stylex.props(sx.cardHeaderBtn)}
                  onClick={() =>
                    setExpandedIds((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))
                  }
                >
                  <div {...stylex.props(sx.cardHeaderLeft)}>
                    <span
                      {...stylex.props(
                        sx.dot,
                        statusKind === "ready"
                          ? sx.dotReady
                          : statusKind === "needs_setup"
                            ? sx.dotNeedsSetup
                            : sx.dotMissing,
                      )}
                      aria-hidden="true"
                    />
                    <div {...stylex.props(sx.cardTitleBlock)}>
                      <div {...stylex.props(sx.cardTitleRow)}>
                        <span {...stylex.props(sx.cardName)}>{agent.name}</span>
                        {agent.antigravityProfile && (
                          <span {...stylex.props(sx.metaTag)}>
                            {agent.antigravityProfile.authMode === "adc" ? "GCP ADC" : "OAuth"}
                          </span>
                        )}
                        {agent.accountEmail && (
                          <span className={`mono ${stylex.props(sx.metaTag).className ?? ""}`}>
                            {agent.accountEmail}
                          </span>
                        )}
                        {agent.version && (
                          <span className={`mono ${stylex.props(sx.metaTag).className ?? ""}`}>
                            v{agent.version}
                          </span>
                        )}
                        {agent.id === "psionic" && (
                      <PsionicLocalModelsSection
                        desktopApi={desktopApi}
                        onAgentsUpdated={onAgentsUpdated}
                      />
                    )}

                    {agent.models.length > 0 && (
                          <span {...stylex.props(sx.metaTag)}>
                            {agent.models.length} {agent.models.length === 1 ? "model" : "models"}
                          </span>
                        )}
                      </div>
                      <span {...stylex.props(sx.cardSubtitle)}>{agent.statusDetail}</span>
                    </div>
                  </div>

                  <div {...stylex.props(sx.cardHeaderRight)}>
                    <span
                      {...stylex.props(
                        sx.statusBadge,
                        statusKind === "ready"
                          ? sx.badgeReady
                          : statusKind === "needs_setup"
                            ? sx.badgeNeedsSetup
                            : sx.badgeMissing,
                      )}
                    >
                      {statusLabel}
                    </span>
                    <svg
                      aria-hidden="true"
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      style={{
                        color: THEME.inkSecondary,
                        transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
                        transition: "transform 140ms ease",
                      }}
                    >
                      <path
                        d="M4.5 6.5L8 10L11.5 6.5"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                </button>

                {expanded && (
                  <div {...stylex.props(sx.cardBody)}>
                    <p {...stylex.props(sx.summaryText)}>{catalog.summary}</p>

                    {statusKind !== "ready" && (agent.diagnosticError || agent.statusDetail) && (
                      <div {...stylex.props(sx.diagnosticBox)}>
                        <div {...stylex.props(sx.diagnosticTitle)}>
                          {statusKind === "needs_setup"
                            ? "Probe diagnostic"
                            : "Not detected on PATH"}
                        </div>
                        <div className={`mono ${stylex.props(sx.diagnosticMessage).className ?? ""}`}>
                          {agent.diagnosticError || agent.statusDetail}
                        </div>
                      </div>
                    )}

                    <div {...stylex.props(sx.actionsRow)}>
                      {canInstall && !agent.installed && (
                        <button
                          type="button"
                          className="oa-cta-primary"
                          disabled={busy || Boolean(installingAgentId)}
                          title={catalog.installDescription}
                          onClick={() => void handleInstallHarness(agent.id, agent.name)}
                        >
                          {installing ? `Installing ${agent.name}…` : `Install ${agent.name}`}
                        </button>
                      )}

                      <button
                        type="button"
                        className="oa-cta-secondary"
                        disabled={busy || !desktopApi}
                        onClick={() => void handleRefreshAll()}
                      >
                        {busy && !installing ? "Testing…" : "Test & refresh"}
                      </button>

                      {canInstall && agent.installed && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          disabled={busy || Boolean(installingAgentId)}
                          title={catalog.installDescription}
                          onClick={() => void handleInstallHarness(agent.id, agent.name)}
                        >
                          {installing ? "Updating…" : "Update"}
                        </button>
                      )}

                      {agent.ready && onSelectHarnessInChat && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          onClick={() => onSelectHarnessInChat(agent.id)}
                        >
                          Use in chat
                        </button>
                      )}

                      {isAntigravityAgentId(agent.id) && desktopApi?.saveAntigravityProfile && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          disabled={busy || profileSaving}
                          onClick={() =>
                            openEditProfileForm(agent.id, agent.antigravityProfile)
                          }
                        >
                          {agent.antigravityProfile ? "Edit account" : "Configure account"}
                        </button>
                      )}

                      {isAntigravityAgentId(agent.id) &&
                        agent.antigravityProfile &&
                        desktopApi?.deleteAntigravityProfile && (
                          <button
                            type="button"
                            className="oa-cta-secondary"
                            disabled={busy || profileSaving}
                            onClick={() => void handleDeleteAntigravityProfile(agent.id)}
                          >
                            {agent.id === "antigravity" ? "Reset label" : "Remove account"}
                          </button>
                        )}

                      {desktopApi && defaultCwd && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          onClick={() => void desktopApi.openPathInTerminal(defaultCwd)}
                        >
                          Open terminal
                        </button>
                      )}

                      {desktopApi && agent.binaryPath && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          onClick={() => void desktopApi.revealPathInFileManager(agent.binaryPath!)}
                        >
                          Show in Finder
                        </button>
                      )}

                      {desktopApi && catalog.docsUrl && (
                        <button
                          type="button"
                          className="oa-cta-secondary"
                          onClick={() => desktopApi.bridge.openUrl(catalog.docsUrl!)}
                        >
                          Docs
                        </button>
                      )}
                    </div>

                    {installProgress && (
                      <div
                        data-harness-install-progress={agent.id}
                        {...stylex.props(
                          sx.installProgressBox,
                          installProgress.stage === "error" && sx.installProgressBoxError,
                        )}
                      >
                        <div {...stylex.props(sx.installProgressHeader)}>
                          <span>{installProgress.message}</span>
                          {typeof installProgress.percent === "number" && (
                            <span className="mono">{installProgress.percent}%</span>
                          )}
                        </div>
                        {typeof installProgress.percent === "number" &&
                          installProgress.stage !== "error" && (() => {
                            const fillSx = stylex.props(sx.installProgressFill);
                            return (
                              <div {...stylex.props(sx.installProgressTrack)}>
                                <div
                                  className={fillSx.className}
                                  style={{
                                    ...fillSx.style,
                                    width: `${Math.max(4, Math.min(100, installProgress.percent))}%`,
                                  }}
                                />
                              </div>
                            );
                          })()}
                        {installLogs.length > 0 && (
                          <pre className={`mono ${stylex.props(sx.installLogPre).className ?? ""}`}>
                            {installLogs.slice(-8).join("\n")}
                          </pre>
                        )}
                      </div>
                    )}

                    <div {...stylex.props(sx.detailsGrid)}>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>ID</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {agent.id}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Command</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {commandStr}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Location</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {agent.binaryPath ?? "Not detected"}
                          {agent.customBinaryPath ? " (custom)" : ""}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Runtime</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {agent.transportKind === "utility-process"
                            ? "Built-in runtime"
                            : "Local CLI"}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Thinking / effort</span>
                        <span {...stylex.props(sx.detailValue)}>
                          {agent.supportsEffort ? "Supported" : "Managed automatically"}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Default model</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {agent.defaultModel ?? "Auto"}
                        </span>
                      </div>
                      <div {...stylex.props(sx.detailItem)}>
                        <span {...stylex.props(sx.detailLabel)}>Preferred mode</span>
                        <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                          {agent.preferredMode ?? "Default"}
                        </span>
                      </div>
                      {(agent.accountEmail || agent.accountPlan) && (
                        <div {...stylex.props(sx.detailItem)}>
                          <span {...stylex.props(sx.detailLabel)}>Signed-in account</span>
                          <span className={`mono ${stylex.props(sx.detailValue).className ?? ""}`}>
                            {agent.accountEmail ?? "Unknown"}
                            {agent.accountPlan ? ` (${agent.accountPlan})` : ""}
                          </span>
                        </div>
                      )}
                    </div>

                    {agent.id === "psionic" && (
                      <PsionicLocalModelsSection
                        desktopApi={desktopApi}
                        onAgentsUpdated={onAgentsUpdated}
                      />
                    )}

                    {agent.models.length > 0 && (
                      <div {...stylex.props(sx.subsection)}>
                        <div {...stylex.props(sx.subsectionTitle)}>
                          Available models ({agent.models.length})
                        </div>
                        <div {...stylex.props(sx.modelPills)}>
                          {agent.models.map((m) => (
                            <span key={m.id} title={m.id} {...stylex.props(sx.modelPill)}>
                              {m.label}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {(catalog.installCommand || catalog.authCommand) && (
                      <div {...stylex.props(sx.subsection)}>
                        <div {...stylex.props(sx.subsectionTitle)}>Setup & login commands</div>
                        {catalog.installCommand && (
                          <div {...stylex.props(sx.cmdRow)}>
                            <code className={`mono ${stylex.props(sx.cmdCode).className ?? ""}`}>
                              {catalog.installCommand}
                            </code>
                            <button
                              type="button"
                              className="oa-msg-action-btn"
                              onClick={() =>
                                copyCommand(`${agent.id}:install`, catalog.installCommand!)
                              }
                            >
                              {copiedKey === `${agent.id}:install` ? "Copied" : "Copy install"}
                            </button>
                          </div>
                        )}
                        {catalog.authCommand && (
                          <div {...stylex.props(sx.cmdRow)}>
                            <code className={`mono ${stylex.props(sx.cmdCode).className ?? ""}`}>
                              {catalog.authCommand}
                            </code>
                            <button
                              type="button"
                              className="oa-msg-action-btn"
                              onClick={() => copyCommand(`${agent.id}:auth`, catalog.authCommand!)}
                            >
                              {copiedKey === `${agent.id}:auth` ? "Copied" : "Copy login"}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {desktopApi?.saveAcpHarnessConfig && (
                      <>
                        <div {...stylex.props(sx.subsection)}>
                          <div {...stylex.props(sx.subsectionTitle)}>Custom executable path</div>
                          <div {...stylex.props(sx.subsectionHint)}>
                            Set a custom path if {agent.name} is installed outside your default PATH.
                          </div>
                          <div {...stylex.props(sx.formRow)}>
                            <input
                              type="text"
                              value={binaryDraft}
                              aria-label={`${agent.name} custom executable path`}
                              placeholder={agent.binaryPath ?? `/usr/local/bin/${agent.command ?? agent.id}`}
                              onChange={(e) =>
                                setBinaryDrafts((prev) => ({
                                  ...prev,
                                  [agent.id]: e.target.value,
                                }))
                              }
                              {...stylex.props(sx.textInput)}
                            />
                            <button
                              type="button"
                              className="oa-cta-secondary"
                              disabled={busy}
                              onClick={() =>
                                void handleSaveBinaryPath(
                                  agent.id,
                                  binaryDraft.trim() ? binaryDraft.trim() : null,
                                )
                              }
                            >
                              Save & test
                            </button>
                            {agent.customBinaryPath && (
                              <button
                                type="button"
                                className="oa-msg-action-btn"
                                disabled={busy}
                                onClick={() => void handleSaveBinaryPath(agent.id, null)}
                              >
                                Reset
                              </button>
                            )}
                          </div>
                        </div>

                        <div {...stylex.props(sx.subsection)}>
                          <div {...stylex.props(sx.subsectionTitle)}>
                            Environment variables & API keys
                          </div>
                          <div {...stylex.props(sx.subsectionHint)}>
                            Stored encrypted at rest and injected when probing or launching {agent.name}.
                          </div>

                          {configuredKeys.length > 0 && (
                            <div {...stylex.props(sx.envChipList)}>
                              {configuredKeys.map((key) => (
                                <span key={key} {...stylex.props(sx.envChip)}>
                                  <span className="mono">{key}</span>
                                  <span style={{ color: THEME.inkMuted }}>••••••••</span>
                                  <button
                                    type="button"
                                    aria-label={`Remove ${key}`}
                                    title={`Remove ${key}`}
                                    disabled={busy}
                                    {...stylex.props(sx.envRemoveBtn)}
                                    onClick={() => void handleRemoveEnvVar(agent.id, key)}
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          {catalog.recommendedEnvKeys.length > 0 && (
                            <div {...stylex.props(sx.envChipList)}>
                              {catalog.recommendedEnvKeys.map((recKey) => (
                                <button
                                  key={recKey}
                                  type="button"
                                  {...stylex.props(sx.quickKeyBtn)}
                                  onClick={() =>
                                    setEnvKeyDrafts((prev) => ({ ...prev, [agent.id]: recKey }))
                                  }
                                >
                                  + {recKey}
                                </button>
                              ))}
                            </div>
                          )}

                          <div {...stylex.props(sx.formRow)}>
                            <input
                              type="text"
                              value={envKeyDraft}
                              aria-label={`${agent.name} environment variable name`}
                              placeholder={catalog.recommendedEnvKeys[0] ?? "ENV_VAR_NAME"}
                              onChange={(e) =>
                                setEnvKeyDrafts((prev) => ({
                                  ...prev,
                                  [agent.id]: e.target.value,
                                }))
                              }
                              {...stylex.props(sx.textInput)}
                            />
                            <input
                              type="password"
                              value={envValDraft}
                              aria-label={`${agent.name} environment variable value`}
                              placeholder="Secret value or token"
                              onChange={(e) =>
                                setEnvValDrafts((prev) => ({
                                  ...prev,
                                  [agent.id]: e.target.value,
                                }))
                              }
                              {...stylex.props(sx.textInput)}
                            />
                            <button
                              type="button"
                              className="oa-cta-secondary"
                              disabled={busy || !envKeyDraft.trim() || !envValDraft}
                              onClick={() => void handleSaveEnvVar(agent.id)}
                            >
                              Save & test
                            </button>
                          </div>
                        </div>
                      </>
                    )}

                    {feedback && <div {...stylex.props(sx.feedbackText)}>{feedback}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
