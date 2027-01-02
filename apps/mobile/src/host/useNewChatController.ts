import {
  createCloudAgent,
  listCloudAgents,
  saveStoredCloudAgentConfig,
} from "@openagentsinc/client-runtime";
import {
  DEFAULT_CLOUD_AGENT_URL,
  resolveRuntimeFetch,
  type CloudAgentConfig,
  type WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TextInputRef } from "nitro-ui-renderer";
import { triggerHaptic } from "../ui/haptics.ts";
import { useAppSessions } from "./appSessionContext.tsx";
import {
  ensureFreshMobileCloudAgentConfig,
  resolveMobileCloudAgentConfig,
} from "./cloudAgentAuth.ts";
import { sendSessionPrompt } from "./hostClient.ts";
import {
  canSubmitNewChatDraft,
  isUnauthorizedCloudError,
  resolveActiveCwd,
  resolveDefaultHarnessId,
  resolveInitialNewChatMode,
  resolveModelForHarness,
  resolveModelLabelForHarness,
  resolveNewChatExecutionStrategy,
  resolveNewChatWorkspaceSubtitle,
  resolveNextHarnessModelId,
  resolveSelectableHarnesses,
  type NewChatRunMode,
} from "./newChatModel.ts";

export interface UseNewChatControllerOptions {
  readonly initialMode?: NewChatRunMode;
  readonly onCreatedLocalChat: (sessionId: string) => void;
  readonly onCreatedCloudAgent: (agentId: string, name: string) => void;
}

export function useNewChatController(options: UseNewChatControllerOptions) {
  const app = useAppSessions();

  const [cloudConfig, setCloudConfig] = useState<CloudAgentConfig>(() =>
    resolveMobileCloudAgentConfig(app.cloudAccount),
  );
  const [mode, setMode] = useState<NewChatRunMode>(() =>
    resolveInitialNewChatMode({
      initialMode: options.initialMode,
      hasHost: Boolean(app.host),
      hasCloudToken: Boolean(resolveMobileCloudAgentConfig(app.cloudAccount).token),
    }),
  );
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectedRepoUrl, setDetectedRepoUrl] = useState<string | null>(null);
  const [selectedHarnessId, setSelectedHarnessId] = useState<string | undefined>(() =>
    resolveDefaultHarnessId(app.capabilities?.agents),
  );
  const [selectedModelByHarness, setSelectedModelByHarness] = useState<Record<string, string>>({});
  const inputRef = useRef<TextInputRef | null>(null);

  const harnesses = useMemo(
    () => resolveSelectableHarnesses(app.capabilities?.agents),
    [app.capabilities?.agents],
  );

  // Refresh host capabilities whenever New Chat opens on a paired host so newly
  // installed harnesses or daemon updates appear immediately without restarting the app.
  useEffect(() => {
    if (!app.host) return;
    void app.refreshCapabilities();
  }, [app.host, app.refreshCapabilities]);

  useEffect(() => {
    setSelectedHarnessId((prev) => {
      if (prev && harnesses.some((h) => h.id === prev && h.ready)) return prev;
      return resolveDefaultHarnessId(app.capabilities?.agents, prev);
    });
  }, [app.capabilities?.agents, harnesses]);

  const selectedHarness = useMemo(
    () => harnesses.find((h) => h.id === selectedHarnessId),
    [harnesses, selectedHarnessId],
  );

  const activeCwd = useMemo(
    () => resolveActiveCwd(app.prefs.defaultCwd, app.sessions),
    [app.prefs.defaultCwd, app.sessions],
  );

  const effectiveModel = useMemo(
    () =>
      resolveModelForHarness(
        selectedHarness,
        app.capabilities?.availableModels,
        app.prefs.defaultModel,
        selectedHarness ? selectedModelByHarness[selectedHarness.id] : undefined,
      ),
    [
      selectedHarness,
      app.capabilities?.availableModels,
      app.prefs.defaultModel,
      selectedModelByHarness,
    ],
  );

  const selectedModelDisplayLabel = useMemo(
    () => resolveModelLabelForHarness(selectedHarness, effectiveModel),
    [selectedHarness, effectiveModel],
  );

  const canCycleModel = (selectedHarness?.models.length ?? 0) > 1;

  const cycleModel = () => {
    if (!selectedHarness || selectedHarness.models.length <= 1) return;
    const nextModel = resolveNextHarnessModelId(selectedHarness, effectiveModel);
    if (!nextModel) return;
    triggerHaptic("light");
    setSelectedModelByHarness((prev) => ({
      ...prev,
      [selectedHarness.id]: nextModel,
    }));
  };

  useEffect(() => {
    const resolved = resolveMobileCloudAgentConfig(app.cloudAccount);
    setCloudConfig((prev) =>
      prev.url === resolved.url && prev.token === resolved.token ? prev : resolved,
    );
  }, [app.cloudAccount]);

  // Auto-pull Cloud Agent config from paired Desktop if Mobile doesn't have a token yet.
  useEffect(() => {
    if (cloudConfig.token || !app.host) return;
    let cancelled = false;
    const base = app.host.activeUrl.replace(/\/+$/, "");
    void resolveRuntimeFetch()(`${base}/api/cloud-agent/config`, {
      method: "GET",
      headers: { Authorization: `Bearer ${app.host.sessionToken}` },
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as Partial<CloudAgentConfig>;
        if (!cancelled && typeof data.token === "string" && data.token.trim()) {
          const saved = saveStoredCloudAgentConfig({
            url:
              typeof data.url === "string" && data.url.trim()
                ? data.url
                : DEFAULT_CLOUD_AGENT_URL,
            token: data.token.trim(),
          });
          setCloudConfig(saved);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [app.host, cloudConfig.token]);

  // Auto-detect git remote URL from the active workspace on the paired computer (or most recent Cloud Agent).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (app.host && activeCwd) {
        try {
          const base = app.host.activeUrl.replace(/\/+$/, "");
          const res = await resolveRuntimeFetch()(`${base}/api/workspace/inspect`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${app.host.sessionToken}`,
            },
            body: JSON.stringify({ cwd: activeCwd }),
          });
          if (res.ok) {
            const info = (await res.json()) as WorkspaceGitInfo;
            if (!cancelled && info.remoteUrl) {
              setDetectedRepoUrl(info.remoteUrl);
              return;
            }
          }
        } catch {
          // Fall through to recent cloud agent repo lookup.
        }
      }
      if (cloudConfig.token) {
        try {
          const fresh = await ensureFreshMobileCloudAgentConfig(app.cloudAccount);
          const list = await listCloudAgents(fresh);
          const withRepo = list.find((a) => a.repoUrl && a.repoUrl.trim().length > 0);
          if (!cancelled && withRepo?.repoUrl) {
            setDetectedRepoUrl(withRepo.repoUrl);
          }
        } catch {
          // Non-fatal; Cloud Agent can start without a repo.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeCwd, app.cloudAccount, app.host, cloudConfig.token]);

  const selectMode = (nextMode: NewChatRunMode) => {
    triggerHaptic("light");
    setMode(nextMode);
    setError(null);
  };

  const selectHarness = (harnessId: string) => {
    const target = harnesses.find((h) => h.id === harnessId);
    if (!target) return;
    triggerHaptic("light");
    if (!target.ready) {
      setError(`${target.name}: ${target.statusDetail || "Authentication required"}`);
      return;
    }
    setSelectedHarnessId(target.id);
    setError(null);
  };

  const handleSubmit = async () => {
    const prompt = draft.trim();
    if (!canSubmitNewChatDraft(draft, submitting)) return;
    setError(null);
    setSubmitting(true);
    triggerHaptic("light");

    const prevDraft = draft;
    setDraft("");
    try {
      inputRef.current?.setText("");
    } catch {
      // Ignore outside native runtime.
    }

    try {
      if (mode === "cloud") {
        let activeCfg = await ensureFreshMobileCloudAgentConfig(app.cloudAccount);
        if (!activeCfg.token) {
          throw new Error("Log in to OpenAgents to start a Cloud chat.");
        }
        let created;
        try {
          created = await createCloudAgent(activeCfg, {
            prompt,
            repoUrl: detectedRepoUrl || undefined,
          });
        } catch (err) {
          if (isUnauthorizedCloudError(err)) {
            activeCfg = await ensureFreshMobileCloudAgentConfig(app.cloudAccount, true);
            created = await createCloudAgent(activeCfg, {
              prompt,
              repoUrl: detectedRepoUrl || undefined,
            });
          } else {
            throw err;
          }
        }
        triggerHaptic("success");
        options.onCreatedCloudAgent(created.id, created.name);
        return;
      }

      // Local mode
      if (!app.host) {
        throw new Error("No local computer connected. Switch to Cloud or pair a computer first.");
      }
      const host = app.host;
      let createdId: string | null = null;
      const err = await app.createAndOpenChat(
        {
          ...(selectedHarnessId ? { agentId: selectedHarnessId } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(activeCwd ? { cwd: activeCwd } : {}),
          permissionMode: app.prefs.defaultPermissionMode,
          reasoningEffort: app.prefs.defaultReasoningEffort,
          executionStrategy: resolveNewChatExecutionStrategy(app.prefs.executionStrategy),
        },
        (created) => {
          createdId = created.id;
        },
      );
      if (err || !createdId) {
        throw new Error(err ?? "Could not start local chat.");
      }
      const promptRes = await sendSessionPrompt(host, createdId, prompt, "prompt", undefined, {
        ...(selectedHarnessId ? { agentId: selectedHarnessId } : {}),
        ...(effectiveModel ? { model: effectiveModel } : {}),
      });
      if (!promptRes.ok) {
        throw new Error(promptRes.error ?? "Could not send first message.");
      }
      options.onCreatedLocalChat(createdId);
    } catch (err) {
      triggerHaptic("error");
      setDraft(prevDraft);
      try {
        inputRef.current?.setText(prevDraft);
      } catch {
        // Ignore outside native runtime.
      }
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  const workspaceSubtitle = resolveNewChatWorkspaceSubtitle({
    mode,
    detectedRepoUrl,
    activeCwd,
    hostName: app.host?.hostName,
  });

  return {
    mode,
    draft,
    setDraft,
    submitting,
    error,
    harnesses,
    selectedHarnessId,
    selectHarness,
    effectiveModel,
    selectedModelDisplayLabel,
    canCycleModel,
    cycleModel,
    hasCloudToken: Boolean(cloudConfig.token),
    inputRef,
    workspaceSubtitle,
    selectMode,
    handleSubmit,
  };
}
