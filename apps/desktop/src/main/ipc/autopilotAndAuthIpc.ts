import type {
  AgentPersonaRecord,
  AutopilotConfig,
  AutopilotPresenceStatus,
  CloudAgentConfig,
  MemoryRecord,
} from "@openagentsinc/app-contracts";
import type { AutopilotAuditLogStore } from "../autopilotAuditLog.ts";
import type { AutopilotNotificationGate } from "../autopilotPresence.ts";
import type { DesktopAutopilotRuntime } from "../autopilotRuntime.ts";
import {
  getDesktopCloudAgentConfig,
  liftLocalAgyAuthToCloud,
  setDesktopCloudAgentConfig,
} from "../cloudAgentMain.ts";
import type { DesktopAuthManager } from "../desktopAuth.ts";
import {
  normalizeEntityId,
  normalizeMemoryRecordForIpc,
  normalizePersonaRecordForIpc,
  normalizeSyncListOptions,
} from "../memoryPersonasValidation.ts";
import type { DesktopRoutineCoordinator } from "../routineBridge.ts";
import type { DesktopSecureStore } from "../secureStore.ts";
import type { DesktopSessionDb } from "../sessionDb.ts";
import type { TrustedIpc } from "./platformIpc.ts";

export interface AutopilotAndAuthIpcDeps {
  readonly ipc: TrustedIpc;
  readonly secureStore: DesktopSecureStore;
  readonly authManager: DesktopAuthManager;
  readonly sessionDb: DesktopSessionDb;
  readonly autopilotRuntime: DesktopAutopilotRuntime;
  readonly autopilotNotificationGate: AutopilotNotificationGate;
  readonly autopilotAuditLog: AutopilotAuditLogStore;
  readonly routineCoordinator: DesktopRoutineCoordinator;
  readonly getTrackedProjectCwds: () => string[];
  readonly getActiveMemories: () => readonly MemoryRecord[];
  readonly getActivePersonas: () => readonly AgentPersonaRecord[];
  readonly syncAutopilotWorkspaceContext: () => void;
}

export function registerAutopilotAndAuthIpc(deps: AutopilotAndAuthIpcDeps): void {
  const {
    ipc,
    secureStore,
    authManager,
    sessionDb,
    autopilotRuntime,
    autopilotNotificationGate,
    autopilotAuditLog,
    routineCoordinator,
    getTrackedProjectCwds,
    getActiveMemories,
    getActivePersonas,
    syncAutopilotWorkspaceContext,
  } = deps;

  ipc.handle("oa:auth:getSession", async () => authManager.getSession());
  ipc.handle("oa:auth:startBrowserSignIn", async () => authManager.startBrowserSignIn());
  ipc.handle("oa:auth:cancelBrowserSignIn", async () => authManager.cancelSignIn());
  ipc.handle("oa:auth:signOut", async () => authManager.signOut());

  ipc.handle("oa:cloudAgent:getConfig", async () => {
    const freshToken = await authManager.getFreshAccessToken();
    return getDesktopCloudAgentConfig(secureStore, freshToken);
  });

  ipc.handle("oa:cloudAgent:setConfig", async (_event, rawConfig: unknown) => {
    if (!rawConfig || typeof rawConfig !== "object") {
      const freshToken = await authManager.getFreshAccessToken();
      return getDesktopCloudAgentConfig(secureStore, freshToken);
    }
    const cfg = rawConfig as Partial<CloudAgentConfig>;
    return setDesktopCloudAgentConfig(secureStore, {
      url: typeof cfg.url === "string" ? cfg.url : "",
      token: typeof cfg.token === "string" ? cfg.token : "",
    });
  });

  ipc.handle("oa:cloudAgent:liftAuth", async (_event, rawOverride: unknown) => {
    const override =
      rawOverride && typeof rawOverride === "object"
        ? (rawOverride as Partial<CloudAgentConfig>)
        : undefined;
    const freshToken = await authManager.getFreshAccessToken();
    return liftLocalAgyAuthToCloud(secureStore, override, freshToken);
  });

  ipc.handle("oa:autopilot:getConfig", async () => autopilotRuntime.getConfig());

  ipc.handle("oa:autopilot:setConfig", async (_event, rawPatch: unknown) => {
    const patch =
      rawPatch && typeof rawPatch === "object" ? (rawPatch as Partial<AutopilotConfig>) : {};
    const session = authManager.getSession();
    const updated = autopilotRuntime.setConfig(
      patch,
      getTrackedProjectCwds(),
      session?.displayName,
      getActiveMemories(),
      getActivePersonas(),
    );
    routineCoordinator.syncMorningBrief(updated, autopilotRuntime.buildMorningBriefPrompt());
    const changedKeys = Object.keys(patch).sort().join(", ");
    autopilotAuditLog.record({
      action: "config.updated",
      summary: changedKeys
        ? `Updated Autopilot config (${changedKeys})`
        : "Updated Autopilot config",
      status: "ok",
    });
    return updated;
  });

  ipc.handle("oa:autopilot:getAuditLog", async (_event, rawLimit: unknown) => {
    const limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? rawLimit : 50;
    return autopilotAuditLog.readRecent(limit);
  });

  ipc.handle("oa:autopilot:getPresence", async (): Promise<AutopilotPresenceStatus> => {
    const presence = await autopilotRuntime.evaluatePresence();
    return {
      state: presence.state,
      allowProactiveNotification: presence.allowProactiveNotification,
      suppressVisualPreview: presence.suppressVisualPreview,
      pendingNotificationCount: autopilotNotificationGate.getPendingCount(),
      reason: presence.reason,
      checkedAt: presence.checkedAt,
    };
  });

  ipc.handle("oa:autopilot:triggerBrief", async () => {
    routineCoordinator.syncMorningBrief(
      autopilotRuntime.getConfig(),
      autopilotRuntime.buildMorningBriefPrompt(),
    );
    return routineCoordinator.triggerMorningBrief();
  });

  ipc.handle("oa:routines:list", async () => routineCoordinator.listRoutines());

  ipc.handle("oa:routines:upsert", async (_event, rawRoutine: unknown) =>
    routineCoordinator.upsertRoutine(rawRoutine),
  );

  ipc.handle("oa:routines:delete", async (_event, id: unknown) => {
    if (typeof id !== "string") return false;
    return routineCoordinator.deleteRoutine(id);
  });

  ipc.handle("oa:routines:listRuns", async (_event, routineId: unknown, limit: unknown) => {
    if (typeof routineId !== "string") return [];
    return routineCoordinator.listRoutineRuns(routineId, typeof limit === "number" ? limit : 50);
  });

  ipc.handle("oa:routines:runNow", async (_event, id: unknown, rawOptions: unknown) => {
    if (typeof id !== "string") return null;
    const bypassGate = Boolean(
      rawOptions &&
        typeof rawOptions === "object" &&
        (rawOptions as { bypassGate?: unknown }).bypassGate === true,
    );
    return routineCoordinator.runRoutineNow(id, { bypassGate });
  });

  ipc.handle("oa:memory:list", async (_event, rawOptions: unknown) =>
    sessionDb.listMemoryItems(normalizeSyncListOptions(rawOptions)),
  );

  ipc.handle("oa:memory:upsert", async (_event, rawItem: unknown) => {
    const normalized = normalizeMemoryRecordForIpc(rawItem);
    if (!normalized) return null;
    const saved = sessionDb.upsertMemoryItem(normalized);
    syncAutopilotWorkspaceContext();
    autopilotAuditLog.record({
      action: "memory.upsert",
      targetId: saved.id,
      summary: `Saved ${saved.category} memory (${saved.scope})`,
      status: "ok",
    });
    return saved;
  });

  ipc.handle("oa:memory:delete", async (_event, rawId: unknown) => {
    const id = normalizeEntityId(rawId);
    if (!id) return false;
    const deleted = sessionDb.deleteMemoryItem(id);
    if (deleted) {
      syncAutopilotWorkspaceContext();
      autopilotAuditLog.record({
        action: "memory.delete",
        targetId: id,
        summary: `Deleted memory ${id}`,
        status: "ok",
      });
    }
    return deleted;
  });

  ipc.handle("oa:personas:list", async (_event, rawOptions: unknown) =>
    sessionDb.listPersonas(normalizeSyncListOptions(rawOptions)),
  );

  ipc.handle("oa:personas:upsert", async (_event, rawPersona: unknown) => {
    const normalized = normalizePersonaRecordForIpc(rawPersona);
    if (!normalized) return null;
    const saved = sessionDb.upsertPersona(normalized);
    syncAutopilotWorkspaceContext();
    autopilotAuditLog.record({
      action: "persona.upsert",
      targetId: saved.id,
      summary: `Saved persona "${saved.name}" (${saved.role})`,
      status: "ok",
    });
    return saved;
  });

  ipc.handle("oa:personas:delete", async (_event, rawId: unknown) => {
    const id = normalizeEntityId(rawId);
    if (!id) return false;
    const deleted = sessionDb.deletePersona(id);
    if (deleted) {
      syncAutopilotWorkspaceContext();
      autopilotAuditLog.record({
        action: "persona.delete",
        targetId: id,
        summary: `Deleted persona ${id}`,
        status: "ok",
      });
    }
    return deleted;
  });
}
