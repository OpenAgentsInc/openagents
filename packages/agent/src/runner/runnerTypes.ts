// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)

export type QuitScope = "restart" | "quit"

export interface RunnerBootstrapHandshake {
  readonly protocol: "runner-bootstrap-v1"
  readonly bearerToken: string
  readonly runnerId: string
  readonly version: string
  readonly stateRootDir: string
  readonly socketDir?: string | undefined
  readonly warmIdleTimeoutMs?: number | undefined
  readonly undrivenIdleTimeoutMs?: number | undefined
  readonly maxWarmProcesses?: number | undefined
}

export type RunnerSessionStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "waiting_question"
  | "completed"
  | "failed"
  | "stopped"

export interface RunnerPendingRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly kind: "toolApproval" | "question"
  readonly payload: Readonly<Record<string, unknown>>
  readonly createdAtMs: number
}

export interface RunnerSessionLiveState {
  readonly sessionId: string
  readonly runtime: string
  readonly cwd: string
  readonly status: RunnerSessionStatus
  readonly pid: number | null
  readonly startedAtMs: number
  readonly updatedAtMs: number
  readonly acceptedMessageIds: ReadonlyArray<string>
  readonly pendingRequestIds: ReadonlyArray<string>
  readonly pendingRequests: ReadonlyArray<RunnerPendingRequest>
}

export interface RunnerOutboxEvent {
  readonly seq: number
  readonly eventId: string
  readonly runnerId: string
  readonly sessionId: string
  readonly timestampMs: number
  readonly kind: string
  readonly payload: Readonly<Record<string, unknown>>
}

export interface RunnerDescriptor {
  readonly runnerId: string
  readonly pid: number
  readonly version: string
  readonly httpPort: number
  readonly runnerSocketPath: string
  readonly frontendSocketPath: string
  readonly stateRootDir: string
  readonly startedAtMs: number
  readonly supersededAtMs: number | null
  readonly stoppingAtMs: number | null
}

export interface RunnerHealthSnapshot {
  readonly ok: true
  readonly runnerId: string
  readonly pid: number
  readonly version: string
  readonly activeSessions: number
  readonly totalSessions: number
  readonly warmProcesses: number
  readonly supersededAtMs: number | null
  readonly stoppingAtMs: number | null
}

export interface SpawnRunnerSessionRequest {
  readonly sessionId: string
  readonly runtime: string
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly messageId?: string | undefined
  readonly initialStdin?: string | undefined
  readonly keepWarmOnExit?: boolean | undefined
}
