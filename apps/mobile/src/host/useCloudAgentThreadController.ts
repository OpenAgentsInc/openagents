import {
  deleteCloudAgent,
  getCloudAgentDiff,
  getCloudAgentEvents,
  steerCloudAgent,
  stopCloudAgent,
} from "@openagentsinc/client-runtime";
import type { CloudAgentDetail, CloudAgentDiffResponse } from "@openagentsinc/app-contracts";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TextInputRef } from "nitro-ui-renderer";
import { triggerHaptic } from "../ui/haptics.ts";
import { useAppSessions } from "./appSessionContext.tsx";
import {
  ensureFreshMobileCloudAgentConfig,
  resolveMobileCloudAgentConfig,
} from "./cloudAgentAuth.ts";
import {
  buildOptimisticUserTurn,
  formatCloudAgentError,
  getCloudAgentPollIntervalMs,
  isCloudAgentRunning,
  isCloudAgentUnauthorizedError,
  resolveCloudAgentHeaderTitle,
  rollbackOptimisticUserTurn,
} from "./cloudAgentThreadModel.ts";

export interface UseCloudAgentThreadControllerParams {
  readonly agentId: string;
  readonly initialName?: string;
  readonly onBack: () => void;
}

export interface CloudAgentThreadController {
  readonly agent: CloudAgentDetail | null;
  readonly draft: string;
  readonly sending: boolean;
  readonly error: string | null;
  readonly menuOpen: boolean;
  readonly diffData: CloudAgentDiffResponse | null;
  readonly showDiff: boolean;
  readonly expandedToolIds: Readonly<Record<string, boolean>>;
  readonly inputRef: RefObject<TextInputRef | null>;
  readonly isRunning: boolean;
  readonly headerTitle: string;
  readonly setDraft: (text: string) => void;
  readonly toggleMenu: () => void;
  readonly toggleToolExpanded: (toolId: string) => void;
  readonly handleSend: (interrupt: boolean) => Promise<void>;
  readonly handleStop: () => Promise<void>;
  readonly handleToggleDiff: () => Promise<void>;
  readonly handleDelete: () => Promise<void>;
}

export function useCloudAgentThreadController(
  params: UseCloudAgentThreadControllerParams,
): CloudAgentThreadController {
  const { agentId, initialName, onBack } = params;
  const app = useAppSessions();
  const config = useMemo(
    () => resolveMobileCloudAgentConfig(app.cloudAccount),
    [app.cloudAccount],
  );
  const [agent, setAgent] = useState<CloudAgentDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [diffData, setDiffData] = useState<CloudAgentDiffResponse | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [expandedToolIds, setExpandedToolIds] = useState<Readonly<Record<string, boolean>>>({});

  const inputRef = useRef<TextInputRef | null>(null);
  const lastSeqRef = useRef(0);

  const poll = useCallback(async () => {
    if (!config.token) return;
    try {
      const freshCfg = await ensureFreshMobileCloudAgentConfig(app.cloudAccount);
      const res = await getCloudAgentEvents(freshCfg, agentId, lastSeqRef.current);
      lastSeqRef.current = res.lastSeq;
      setAgent(res.agent);
      setError(null);
    } catch (err) {
      if (isCloudAgentUnauthorizedError(err)) {
        try {
          const retried = await ensureFreshMobileCloudAgentConfig(app.cloudAccount, true);
          const res = await getCloudAgentEvents(retried, agentId, lastSeqRef.current);
          lastSeqRef.current = res.lastSeq;
          setAgent(res.agent);
          setError(null);
          return;
        } catch {
          // Fall through to report error.
        }
      }
      setError(formatCloudAgentError(err));
    }
  }, [app.cloudAccount, config.token, agentId]);

  useEffect(() => {
    lastSeqRef.current = 0;
    void poll();
  }, [poll]);

  useEffect(() => {
    const intervalMs = getCloudAgentPollIntervalMs(agent);
    const timer = setInterval(() => {
      void poll();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [agent?.status, poll]);

  const handleSend = useCallback(
    async (interrupt: boolean) => {
      const trimmed = draft.trim();
      if (!trimmed || sending) return;
      // Instant 0ms optimistic clear + user bubble.
      const prevDraft = draft;
      const optimisticId = `opt_usr_${Date.now().toString(36)}`;
      const nowIso = new Date().toISOString();
      triggerHaptic("light");
      setDraft("");
      try {
        inputRef.current?.setText("");
      } catch {
        // Ignore outside native runtime.
      }
      setSending(true);
      setError(null);
      setAgent((prev) =>
        buildOptimisticUserTurn(prev, trimmed, interrupt, nowIso, optimisticId),
      );
      try {
        const updated = await steerCloudAgent(config, agentId, {
          prompt: trimmed,
          interrupt,
        });
        setAgent(updated);
      } catch (err) {
        triggerHaptic("error");
        setDraft(prevDraft);
        try {
          inputRef.current?.setText(prevDraft);
        } catch {
          // Ignore outside native runtime.
        }
        setAgent((prev) => rollbackOptimisticUserTurn(prev, optimisticId));
        setError(formatCloudAgentError(err));
      } finally {
        setSending(false);
      }
    },
    [agentId, config, draft, sending],
  );

  const handleStop = useCallback(async () => {
    setMenuOpen(false);
    try {
      triggerHaptic("warning");
      const updated = await stopCloudAgent(config, agentId);
      setAgent(updated);
    } catch (err) {
      setError(formatCloudAgentError(err));
    }
  }, [agentId, config]);

  const handleToggleDiff = useCallback(async () => {
    setMenuOpen(false);
    if (showDiff) {
      setShowDiff(false);
      return;
    }
    try {
      const res = await getCloudAgentDiff(config, agentId);
      setDiffData(res);
      setShowDiff(true);
    } catch (err) {
      setError(formatCloudAgentError(err));
    }
  }, [agentId, config, showDiff]);

  const handleDelete = useCallback(async () => {
    setMenuOpen(false);
    try {
      triggerHaptic("warning");
      await deleteCloudAgent(config, agentId);
      onBack();
    } catch (err) {
      setError(formatCloudAgentError(err));
    }
  }, [agentId, config, onBack]);

  const toggleMenu = useCallback(() => {
    triggerHaptic("light");
    setMenuOpen((v) => !v);
  }, []);

  const toggleToolExpanded = useCallback((toolId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [toolId]: !prev[toolId] }));
  }, []);

  const isRunning = isCloudAgentRunning(agent);
  const headerTitle = resolveCloudAgentHeaderTitle(agent, initialName);

  return {
    agent,
    draft,
    sending,
    error,
    menuOpen,
    diffData,
    showDiff,
    expandedToolIds,
    inputRef,
    isRunning,
    headerTitle,
    setDraft,
    toggleMenu,
    toggleToolExpanded,
    handleSend,
    handleStop,
    handleToggleDiff,
    handleDelete,
  };
}
