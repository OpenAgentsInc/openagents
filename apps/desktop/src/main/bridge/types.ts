import type {
  AcpAgentDescriptor,
  AgentPersonaRecord,
  AgyEffortLevel,
  AgyStatus,
  AgyStreamEvent,
  AgyTurnRequest,
  AntigravityConversationSummary,
  CreateWorktreeResult,
  ImportedAntigravityConversation,
  MemoryRecord,
  PsionicLocalModelActionResult,
  PsionicLocalModelsSnapshot,
  RoutineRecord,
  RoutineRunRecord,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import type { DesktopSessionDb } from "../sessionDb.ts";

export const HOST_PROOF_PREFIX = "psionic-host-proof-v1";
export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
export const MAX_SESSION_EVENTS = 1000;
export const DEFAULT_LOCAL_BRIDGE_PORT = 49377;

export interface PersistedBridgeIdentity {
  readonly serverId: string;
  readonly privateKeyPem: string;
  readonly publicKeyBase64Url: string;
  readonly fingerprint: string;
}

export interface PairedDeviceToken {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly token: string;
  readonly expiresAtMs: number;
}

export interface BridgeSessionEventRecord {
  readonly type: string;
  readonly seq: number;
  readonly sessionID: string;
  readonly turnNumber?: number;
  readonly timestamp: string;
  readonly prompt?: string;
  readonly error?: string;
  readonly event?: Record<string, unknown>;
}

export interface BridgeSessionRecord {
  id: string;
  title: string;
  cwd: string;
  agentId?: string;
  model: string;
  status: "idle" | "running";
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  permissionMode: string;
  reasoningEffort: AgyEffortLevel;
  conversationId?: string;
  activeRunId?: string;
  archived?: boolean;
  nextSeq: number;
  events: BridgeSessionEventRecord[];
}

export interface LocalBridgeHandlers {
  readonly getAgyStatus: () => Promise<AgyStatus>;
  readonly listAcpAgents: () => Promise<readonly AcpAgentDescriptor[]>;
  readonly startAgyTurn: (
    req: AgyTurnRequest,
    onEvent: (ev: AgyStreamEvent) => void,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly cancelAgyTurn: (runId: string) => boolean;
  readonly inspectWorkspace: (cwd: string) => Promise<WorkspaceGitInfo>;
  readonly switchGitBranch: (
    cwd: string,
    branch: string,
    create?: boolean,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly createGitWorktree: (cwd: string, baseBranch?: string) => Promise<CreateWorktreeResult>;
  readonly listAntigravityConversations?: (options?: {
    readonly query?: string;
    readonly limit?: number;
  }) => Promise<readonly AntigravityConversationSummary[]> | readonly AntigravityConversationSummary[];
  readonly importAntigravityConversation?: (
    conversationId: string,
  ) => Promise<ImportedAntigravityConversation> | ImportedAntigravityConversation;
  readonly getCloudAgentConfig?: () =>
    | Promise<{ readonly url: string; readonly token: string }>
    | { readonly url: string; readonly token: string };
  readonly listRoutines?: () =>
    | Promise<readonly RoutineRecord[]>
    | readonly RoutineRecord[];
  readonly upsertRoutine?: (
    raw: unknown,
  ) => Promise<RoutineRecord | null> | RoutineRecord | null;
  readonly deleteRoutine?: (id: string) => Promise<boolean> | boolean;
  readonly listRoutineRuns?: (
    routineId: string,
    limit?: number,
  ) => Promise<readonly RoutineRunRecord[]> | readonly RoutineRunRecord[];
  readonly runRoutineNow?: (
    id: string,
    options?: { readonly bypassGate?: boolean },
  ) => Promise<RoutineRunRecord | null> | RoutineRunRecord | null;
  readonly listMemoryItems?: (options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }) => Promise<readonly MemoryRecord[]> | readonly MemoryRecord[];
  readonly upsertMemoryItems?: (
    items: readonly MemoryRecord[],
  ) => Promise<readonly MemoryRecord[]> | readonly MemoryRecord[];
  readonly listPersonas?: (options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }) => Promise<readonly AgentPersonaRecord[]> | readonly AgentPersonaRecord[];
  readonly upsertPersonas?: (
    personas: readonly AgentPersonaRecord[],
  ) => Promise<readonly AgentPersonaRecord[]> | readonly AgentPersonaRecord[];
  readonly listPsionicLocalModels?: () =>
    | Promise<PsionicLocalModelsSnapshot>
    | PsionicLocalModelsSnapshot;
  readonly downloadPsionicModel?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly pausePsionicModelDownload?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly loadPsionicModel?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly unloadPsionicModel?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly upgradePsionicModel?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly redownloadPsionicModel?: (
    modelId: string,
    options?: { readonly cleanAll?: boolean | undefined },
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
  readonly deletePsionicModel?: (
    modelId: string,
  ) => Promise<PsionicLocalModelActionResult> | PsionicLocalModelActionResult;
}

export interface LocalBridgeServerOptions {
  readonly handlers: LocalBridgeHandlers;
  readonly appVersion?: string;
  readonly hostName?: string;
  readonly bindHost?: string;
  readonly preferredPort?: number;
  readonly identityFilePath?: string;
  readonly pairedDevicesFilePath?: string;
  readonly sessionsFilePath?: string;
  readonly sessionDb?: DesktopSessionDb;
  readonly defaultCwd?: string;
  readonly onBroadcastEvent?: (ev: AgyStreamEvent) => void;
  readonly maxBodyBytes?: number;
  readonly onServerError?: (err: Error) => void;
}
