import * as stylex from "@stylexjs/stylex";
import type {
  AcpAgentDescriptor,
  DesktopBridgeApi,
  PsionicLocalModelEntry,
  PsionicLocalModelId,
  PsionicLocalModelsSnapshot,
  PsionicModelDownloadSnapshot,
} from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useCallback, useEffect, useState } from "react";

const sx = stylex.create({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  headerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: noirSpace.sm,
  },
  titleBlock: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  title: {
    fontSize: noirType.sm,
    fontWeight: 600,
    color: noirColors.ink,
  },
  hwLine: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  modelList: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  modelCard: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingBlock: "10px",
    paddingInline: "12px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.surfaceTintFaint,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  modelTopRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: noirSpace.sm,
  },
  modelInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  modelNameRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
  },
  modelName: {
    fontSize: noirType.sm,
    fontWeight: 600,
    color: noirColors.ink,
  },
  modelArch: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  stateBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    height: "20px",
    paddingInline: "7px",
    borderRadius: noirRadii.pill,
    fontSize: noirType.xs,
    fontWeight: 550,
    borderWidth: "1px",
    borderStyle: "solid",
    flexShrink: 0,
  },
  stateLoaded: {
    color: noirColors.success,
    borderColor: "rgba(74, 222, 128, 0.25)",
    backgroundColor: "rgba(74, 222, 128, 0.08)",
  },
  stateInstalled: {
    color: noirColors.ink,
    borderColor: noirColors.border,
    backgroundColor: noirColors.card,
  },
  statePartial: {
    color: noirColors.warning,
    borderColor: "rgba(250, 204, 21, 0.28)",
    backgroundColor: "rgba(250, 204, 21, 0.08)",
  },
  stateNotInstalled: {
    color: noirColors.inkSecondary,
    borderColor: noirColors.borderSubtle,
    backgroundColor: "transparent",
  },
  metaRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 14px",
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
  progressBox: {
    display: "flex",
    flexDirection: "column",
    gap: "5px",
    paddingBlock: "8px",
    paddingInline: "10px",
    borderRadius: noirRadii.sm,
    backgroundColor: noirColors.composerBg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
  },
  progressBoxError: {
    borderColor: "rgba(248, 113, 113, 0.35)",
  },
  progressHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    fontSize: noirType.xs,
    color: noirColors.ink,
  },
  progressBar: {
    width: "100%",
    height: "6px",
    borderRadius: noirRadii.pill,
    accentColor: noirColors.ink,
  },
  progressSub: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  actionsRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
  },
  feedbackLine: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
  errorLine: {
    fontSize: noirType.xs,
    color: noirColors.danger,
  },
});

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${Math.floor(bytes)} B`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatStateLabel(state: PsionicLocalModelEntry["state"]): string {
  switch (state) {
    case "loaded":
      return "Loaded";
    case "installed":
      return "Installed";
    case "partial":
      return "Paused";
    case "downloading":
      return "Downloading";
    case "not-installed":
      return "Not downloaded";
  }
}

function formatFriendlyModelSummary(modelId: PsionicLocalModelId, fallback: string): string {
  switch (modelId) {
    case "local/pq4a":
      return "Fast default local coding model optimized for Apple Silicon.";
    case "local/muse-glimmer-1.5":
      return "Compact local coding model for lighter memory usage.";
    case "local/mistral-5-nano":
      return "Large high-capacity local model for 128 GB+ machines.";
    default:
      return fallback;
  }
}

export interface PsionicLocalModelsSectionProps {
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onAgentsUpdated: (agents: readonly AcpAgentDescriptor[]) => void;
}

export function PsionicLocalModelsSection({
  desktopApi,
  onAgentsUpdated,
}: PsionicLocalModelsSectionProps) {
  const [snapshot, setSnapshot] = useState<PsionicLocalModelsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [progressById, setProgressById] = useState<
    Record<string, PsionicModelDownloadSnapshot | undefined>
  >({});
  const [feedback, setFeedback] = useState<string>("");
  const [errorText, setErrorText] = useState<string>("");

  const refreshModels = useCallback(async () => {
    if (!desktopApi?.listPsionicLocalModels) return;
    setLoading(true);
    try {
      const next = await desktopApi.listPsionicLocalModels();
      setSnapshot(next);
      setErrorText("");
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Failed to inspect local models.");
    } finally {
      setLoading(false);
    }
  }, [desktopApi]);

  useEffect(() => {
    void refreshModels();
  }, [refreshModels]);

  useEffect(() => {
    const subscribe = desktopApi?.onPsionicModelDownloadProgress;
    if (!subscribe) return;
    return subscribe((progress) => {
      setProgressById((prev) => ({ ...prev, [progress.targetId]: progress }));
      if (progress.phase === "done" || progress.phase === "error") {
        void refreshModels();
        if (progress.phase === "done" && desktopApi?.listAcpAgents) {
          void desktopApi
            .listAcpAgents(true)
            .then((next) => onAgentsUpdated(next))
            .catch(() => undefined);
        }
      }
    });
  }, [desktopApi, onAgentsUpdated, refreshModels]);

  if (!desktopApi?.listPsionicLocalModels) {
    return null;
  }

  const runAction = async (
    modelId: PsionicLocalModelId,
    fn: (() => Promise<{
      readonly ok: boolean;
      readonly message: string;
      readonly error?: string | undefined;
      readonly snapshot?: PsionicLocalModelsSnapshot | undefined;
      readonly agents?: readonly AcpAgentDescriptor[] | undefined;
    }>) | undefined,
  ) => {
    if (!fn || busyModelId) return;
    setBusyModelId(modelId);
    setConfirmDeleteId(null);
    setFeedback("");
    setErrorText("");
    try {
      const res = await fn();
      if (res.snapshot) setSnapshot(res.snapshot);
      if (res.agents && res.agents.length > 0) onAgentsUpdated(res.agents);
      if (res.ok) {
        setFeedback(res.message);
      } else {
        setErrorText(res.error ?? res.message);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Model action failed.");
    } finally {
      setBusyModelId(null);
    }
  };

  return (
    <div {...stylex.props(sx.section)} data-psionic-local-models="true">
      <div {...stylex.props(sx.headerRow)}>
        <div {...stylex.props(sx.titleBlock)}>
          <div {...stylex.props(sx.title)}>Local models & downloads</div>
          <div {...stylex.props(sx.hwLine)}>
            {snapshot ? snapshot.hardwareSummary : loading ? "Inspecting local models…" : ""}
          </div>
        </div>
        <button
          type="button"
          className="oa-msg-action-btn"
          disabled={loading}
          onClick={() => void refreshModels()}
        >
          {loading ? "Checking…" : "Refresh"}
        </button>
      </div>

      {snapshot && (
        <div {...stylex.props(sx.modelList)}>
          {snapshot.models.map((model) => {
            const liveProgress = progressById[model.id] ?? model.activeDownload;
            const isDownloading =
              model.state === "downloading" ||
              liveProgress?.phase === "downloading" ||
              liveProgress?.phase === "verifying";
            const busy = busyModelId === model.id;
            const pct =
              liveProgress && liveProgress.totalBytes > 0
                ? Math.max(
                    0,
                    Math.min(100, Math.round((liveProgress.downloadedBytes / liveProgress.totalBytes) * 100)),
                  )
                : 0;

            return (
              <div
                key={model.id}
                data-psionic-model-card={model.id}
                data-psionic-model-state={model.state}
                {...stylex.props(sx.modelCard)}
              >
                <div {...stylex.props(sx.modelTopRow)}>
                  <div {...stylex.props(sx.modelInfo)}>
                    <div {...stylex.props(sx.modelNameRow)}>
                      <span {...stylex.props(sx.modelName)}>{model.shortName}</span>
                    </div>
                    <span {...stylex.props(sx.modelArch)}>
                      {formatFriendlyModelSummary(model.id, model.architectureSummary)}
                    </span>
                  </div>
                  <span
                    {...stylex.props(
                      sx.stateBadge,
                      model.state === "loaded"
                        ? sx.stateLoaded
                        : model.state === "installed"
                          ? sx.stateInstalled
                          : model.state === "partial" || isDownloading
                            ? sx.statePartial
                            : sx.stateNotInstalled,
                    )}
                  >
                    {isDownloading ? "Downloading" : formatStateLabel(model.state)}
                  </span>
                </div>

                <div {...stylex.props(sx.metaRow)}>
                  <span>
                    {model.hardwareFit.compatible ? "Compatible with this Mac" : model.hardwareFit.summary}
                  </span>
                  {model.disk.onDiskBytes > 0 ? (
                    <span className="mono">
                      {formatBytes(model.disk.onDiskBytes)} on disk
                    </span>
                  ) : (
                    <span className="mono">
                      {formatBytes(model.disk.expectedBytes)} download
                    </span>
                  )}
                </div>

                {liveProgress &&
                  (liveProgress.phase === "downloading" ||
                    liveProgress.phase === "verifying" ||
                    liveProgress.phase === "error") && (
                    <div
                      {...stylex.props(
                        sx.progressBox,
                        liveProgress.phase === "error" && sx.progressBoxError,
                      )}
                    >
                      <div {...stylex.props(sx.progressHeader)}>
                        <span>
                          {liveProgress.phase === "verifying"
                            ? `Verifying download: ${liveProgress.itemLabel}`
                            : liveProgress.phase === "error"
                              ? liveProgress.errorMessage ?? "Download failed"
                              : liveProgress.itemLabel}
                        </span>
                        {liveProgress.phase !== "error" && <span className="mono">{pct}%</span>}
                      </div>
                      {liveProgress.phase !== "error" && (
                        <progress
                          value={pct}
                          max={100}
                          {...stylex.props(sx.progressBar)}
                        />
                      )}
                      {liveProgress.phase !== "error" && (
                        <div {...stylex.props(sx.progressSub)}>
                          <span className="mono">
                            {formatBytes(liveProgress.downloadedBytes)} /{" "}
                            {formatBytes(liveProgress.totalBytes)}
                          </span>
                          <span className="mono">
                            {[
                              formatSpeed(liveProgress.bytesPerSec),
                              liveProgress.source,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                <div {...stylex.props(sx.actionsRow)}>
                  {isDownloading ? (
                    <button
                      type="button"
                      className="oa-cta-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.pausePsionicModelDownload
                            ? () => desktopApi.pausePsionicModelDownload!(model.id)
                            : undefined,
                        )
                      }
                    >
                      Pause download
                    </button>
                  ) : model.state === "not-installed" || model.state === "partial" ? (
                    <button
                      type="button"
                      className="oa-cta-primary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.downloadPsionicModel
                            ? () => desktopApi.downloadPsionicModel!(model.id)
                            : undefined,
                        )
                      }
                    >
                      {busy
                        ? "Starting…"
                        : model.state === "partial"
                          ? "Resume download"
                          : `Download (${formatBytes(model.disk.expectedBytes)})`}
                    </button>
                  ) : model.state === "installed" ? (
                    <button
                      type="button"
                      className="oa-cta-primary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.loadPsionicModel
                            ? () => desktopApi.loadPsionicModel!(model.id)
                            : undefined,
                        )
                      }
                    >
                      {busy ? "Loading…" : "Load into memory"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="oa-cta-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.unloadPsionicModel
                            ? () => desktopApi.unloadPsionicModel!(model.id)
                            : undefined,
                        )
                      }
                    >
                      {busy ? "Unloading…" : "Unload"}
                    </button>
                  )}

                  {!isDownloading && model.checkpoint?.upgradeAvailable && (
                    <button
                      type="button"
                      className="oa-cta-secondary"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.upgradePsionicModel
                            ? () => desktopApi.upgradePsionicModel!(model.id)
                            : undefined,
                        )
                      }
                    >
                      Upgrade to {model.checkpoint.latestLabel} (
                      {formatBytes(model.checkpoint.upgradeBytes)})
                    </button>
                  )}

                  {!isDownloading && (model.state === "installed" || model.state === "loaded") && (
                    <button
                      type="button"
                      className="oa-msg-action-btn"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          model.id,
                          desktopApi.redownloadPsionicModel
                            ? () => desktopApi.redownloadPsionicModel!(model.id)
                            : undefined,
                        )
                      }
                    >
                      Re-verify
                    </button>
                  )}

                  {!isDownloading && model.disk.onDiskBytes > 0 && (
                    confirmDeleteId === model.id ? (
                      <>
                        <button
                          type="button"
                          className="oa-msg-action-btn"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              model.id,
                              desktopApi.deletePsionicModel
                                ? () => desktopApi.deletePsionicModel!(model.id)
                                : undefined,
                            )
                          }
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          className="oa-msg-action-btn"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="oa-msg-action-btn"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(model.id)}
                      >
                        Delete files
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {feedback && <div {...stylex.props(sx.feedbackLine)}>{feedback}</div>}
      {errorText && <div {...stylex.props(sx.errorLine)}>{errorText}</div>}
    </div>
  );
}
