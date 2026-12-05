// Firm reason: 6 (Approved packages/ TypeScript host bridge types for OpenAgents OS grants, oa-signer, oa-compositor desk-control-v2, oa-vmm, and oa-update).

// ── /etc/openagents-os/*.json Capability Grants ─────────────────────────────

export interface OpenAgentsOsHostSecurityGrant {
  readonly wheel_needs_password: boolean
  readonly git_safe_wildcard: boolean
  readonly control_port: number
  readonly control_bind: string
  readonly unprivileged_userns_clone: boolean
  readonly dmesg_console_off: boolean
  readonly allowed_tcp_ports: ReadonlyArray<number>
}

export interface OpenAgentsOsHostGrant {
  readonly schema: string
  readonly hostname: string
  readonly profile: "workstation" | "build-host" | string
  readonly primary_user: string
  readonly state_version: string
  readonly security: OpenAgentsOsHostSecurityGrant
}

export interface OpenAgentsOsPowerGrant {
  readonly schema: string
  readonly hostname: string
  readonly cpu_rapl_watts: number
  readonly cpu_max_perf_pct: number
  readonly gpu_serving_pct: number
  readonly pylon_enabled: boolean
  readonly pylon_idle_s: number
  readonly pylon_rest_s: number
}

export interface OpenAgentsOsIsolationGrant {
  readonly schema: string
  readonly hostname: string
  readonly disk_floor_gb: number
  readonly vm_ram_gb: number
  readonly vm_cpus: number
  readonly max_vms: number
  readonly tasks_max: number
  readonly memory_max_gb: number
  readonly vsock_rpc_port: number
  readonly vsock_egress_port: number
}

export interface OpenAgentsOsScreenSpec {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly refresh_hz: number
  readonly rotation: number
}

export interface OpenAgentsOsScreensGrant {
  readonly schema: string
  readonly hostname: string
  readonly profile: string
  readonly screens: ReadonlyArray<OpenAgentsOsScreenSpec>
}

export interface OpenAgentsOsUpdatesGrant {
  readonly schema: string
  readonly hostname: string
  readonly channel: string
  readonly boot_tries: number
  readonly auto_reboot: boolean
  readonly dual_boot_specialisation: boolean
}

export interface OpenAgentsOsSocketProbe {
  readonly path: string | null
  readonly exists: boolean
}

export interface OpenAgentsOsBinaryProbe {
  readonly name: string
  readonly path: string | null
  readonly exists: boolean
}

export interface OpenAgentsOsDetectPaths {
  readonly etcDir?: string | undefined
  readonly signerSocketPath?: string | undefined
  readonly compositorSocketPath?: string | undefined
  readonly vmmBinaryPath?: string | undefined
  readonly updateBinaryPath?: string | undefined
  readonly updateStateDir?: string | undefined
  readonly binarySearchDirs?: ReadonlyArray<string> | undefined
}

export interface OpenAgentsOsDetectionSnapshot {
  readonly detected: boolean
  readonly host: OpenAgentsOsHostGrant | null
  readonly power: OpenAgentsOsPowerGrant | null
  readonly isolation: OpenAgentsOsIsolationGrant | null
  readonly screens: OpenAgentsOsScreensGrant | null
  readonly updates: OpenAgentsOsUpdatesGrant | null
  readonly sockets: {
    readonly signer: OpenAgentsOsSocketProbe
    readonly compositor: OpenAgentsOsSocketProbe
  }
  readonly binaries: {
    readonly oaVmm: OpenAgentsOsBinaryProbe
    readonly oaUpdate: OpenAgentsOsBinaryProbe
  }
}

// ── oa-signer Wire Contracts ────────────────────────────────────────────────

export type OpenAgentsOsSignerDomain =
  | "host_session"
  | "agent_vm"
  | "pylon_vm"
  | "untrusted_app"

export type OpenAgentsOsSignerVerdict =
  | "allow"
  | "require_human_approval"
  | "deny"

export type OpenAgentsOsSignerBackend =
  | "tpm2_hw"
  | "tpm2_tools"
  | "test_soft_seal"
  | "none"

export interface OpenAgentsOsSignerBaseReply {
  readonly ok: boolean
  readonly verdict: OpenAgentsOsSignerVerdict
  readonly current_epoch?: number | undefined
  readonly reason?: string | undefined
}

export interface OpenAgentsOsSignerStatusReply extends OpenAgentsOsSignerBaseReply {
  readonly proto_version?: number | undefined
  readonly backend?: OpenAgentsOsSignerBackend | string | undefined
  readonly tpm_present?: boolean | undefined
  readonly sealed?: boolean | undefined
  readonly pubkey?: string | undefined
  readonly spent_today_cents?: number | undefined
  readonly per_tx_cap_cents?: number | undefined
  readonly daily_cap_cents?: number | undefined
  readonly pending_approvals?: number | undefined
  readonly host_uid?: number | undefined
  readonly peer_uid?: number | undefined
  readonly peer_pid?: number | undefined
}

export interface OpenAgentsOsSignerPubkeyReply extends OpenAgentsOsSignerBaseReply {
  readonly pubkey?: string | undefined
}

export interface OpenAgentsOsSignerSignNostrRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly kind: number
  readonly content: string
  readonly tags?: string | ReadonlyArray<ReadonlyArray<string>> | undefined
  readonly grantEpoch?: number | undefined
  readonly createdAt?: number | undefined
}

export interface OpenAgentsOsSignerSignNostrReply extends OpenAgentsOsSignerBaseReply {
  readonly id?: string | undefined
  readonly pubkey?: string | undefined
  readonly sig?: string | undefined
  readonly event?: Record<string, unknown> | undefined
}

export interface OpenAgentsOsSignerSpendRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly amountCents: number
  readonly grantEpoch?: number | undefined
  readonly memo?: string | undefined
}

export interface OpenAgentsOsSignerSpendReply extends OpenAgentsOsSignerBaseReply {
  readonly approval_id?: string | undefined
  readonly amount_cents?: number | undefined
  readonly spent_today_cents?: number | undefined
  readonly remaining_daily_cents?: number | undefined
}

export interface OpenAgentsOsSignerMintTokenRequest {
  readonly domain: OpenAgentsOsSignerDomain
  readonly scope: string
  readonly ttlSeconds: number
  readonly grantEpoch?: number | undefined
}

export interface OpenAgentsOsSignerMintTokenReply extends OpenAgentsOsSignerBaseReply {
  readonly token?: string | undefined
  readonly granted_ttl_s?: number | undefined
  readonly expires_at?: number | undefined
}

export interface OpenAgentsOsSignerApproveReply extends OpenAgentsOsSignerBaseReply {
  readonly approval_id?: string | undefined
  readonly amount_cents?: number | undefined
  readonly spent_today_cents?: number | undefined
  readonly remaining_daily_cents?: number | undefined
}

export interface OpenAgentsOsSignerRevokeEpochReply extends OpenAgentsOsSignerBaseReply {}

// ── oa-compositor desk-control-v2 Wire Contracts ────────────────────────────

export interface OpenAgentsOsCompositorHeadDetail {
  readonly card: number
  readonly conn: number
  readonly name: string
  readonly panel_w: number
  readonly panel_h: number
  readonly stood_w: number
  readonly stood_h: number
  readonly transform: number
  readonly x: number
  readonly y: number
  readonly refresh_mhz: number
  readonly crtc?: number | undefined
  readonly fb_id?: number | undefined
}

export interface OpenAgentsOsCompositorInfoReply {
  readonly generation: number
  readonly type: "info" | "refused" | string
  readonly session: number
  readonly code?: string | undefined
  readonly heads: number
  readonly bbox_w: number
  readonly bbox_h: number
  readonly active: boolean
  readonly cpu_readbacks: number
  readonly stuck_keys: number
  readonly drm_cards: number
  readonly drm_master: boolean
  readonly drm_setcrtcs: number
  readonly drm_pageflips: number
  readonly drm_master_drops: number
  readonly drm_master_reacquires: number
  readonly vt_active_num: number
  readonly vt_sigusr1?: number | undefined
  readonly vt_sigusr2?: number | undefined
  readonly vt_switches: number
  readonly wl_clients: number
  readonly wl_commits: number
  readonly shm_commits: number
  readonly dmabuf_commits: number
  readonly dmabuf_imports: number
  readonly dmabuf_presents: number
  readonly prime_imports: number
  readonly fb2_imports: number
  readonly direct_scanouts: number
  readonly virtio_gpu_imports: number
  readonly xwayland_display: number
  readonly xwayland_ready: boolean
  readonly xwayland_windows: number
  readonly head_details: ReadonlyArray<OpenAgentsOsCompositorHeadDetail>
}

export interface OpenAgentsOsCompositorWindowEntry {
  readonly handle: number
  readonly revision: number
  readonly width: number
  readonly height: number
  readonly focused: boolean
}

export interface OpenAgentsOsCompositorListReply {
  readonly generation: number
  readonly type: "windows" | "refused" | string
  readonly session: number
  readonly code?: string | undefined
  readonly windows: ReadonlyArray<OpenAgentsOsCompositorWindowEntry>
}

// ── oa-vmm CLI/IPC Wire Contracts ───────────────────────────────────────────

export interface OpenAgentsOsVmmRunSummary {
  readonly run_id: string
  readonly events: number
  readonly terminal: string
  readonly action: string
}

export interface OpenAgentsOsVmmListRunsReply {
  readonly ok: boolean
  readonly runs: ReadonlyArray<OpenAgentsOsVmmRunSummary>
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmOrderRunRequest {
  readonly runId: string
  readonly vmId?: string | undefined
  readonly stateDir?: string | undefined
  readonly cid?: number | undefined
  readonly unixSock?: string | undefined
  readonly tool: "exec" | "read_file" | "write_file" | "git_commit" | "egress_check" | string
  readonly cmd?: string | undefined
  readonly path?: string | undefined
  readonly content?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly egressPort?: number | undefined
  readonly message?: string | undefined
  readonly idempotent?: boolean | undefined
  readonly vmRamGb?: number | undefined
  readonly vmCpus?: number | undefined
}

export interface OpenAgentsOsVmmLimitError {
  readonly ok: false
  readonly error: "VmLimitError"
  readonly verdict: string
  readonly limit_name: string
  readonly current_value: number
  readonly limit_value: number
  readonly knob: string
}

export interface OpenAgentsOsVmmOrderRunReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly vm_id?: string | undefined
  readonly terminal?: string | undefined
  readonly events?: number | undefined
  readonly reply_raw?: string | undefined
  readonly error?: string | undefined
  readonly verdict?: string | undefined
  readonly limit_name?: string | undefined
  readonly current_value?: number | undefined
  readonly limit_value?: number | undefined
  readonly knob?: string | undefined
}

export interface OpenAgentsOsVmmReadRunEventsReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly event_count?: number | undefined
  readonly action?: string | undefined
  readonly terminal?: string | undefined
  readonly log_checksum?: number | undefined
  readonly jsonl?: string | undefined
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmStopRunReply {
  readonly ok: boolean
  readonly run_id?: string | undefined
  readonly action?: string | undefined
  readonly terminal?: string | undefined
  readonly unknown_outcome?: boolean | undefined
  readonly unknown_outcome_tool_id?: number | undefined
  readonly may_auto_retry?: boolean | undefined
  readonly retry_tool_id?: number | undefined
  readonly re_executed?: boolean | undefined
  readonly appended_terminal?: boolean | undefined
  readonly used_checkpoint?: boolean | undefined
  readonly fell_back_to_replay?: boolean | undefined
  readonly event_count?: number | undefined
  readonly error?: string | undefined
}

export interface OpenAgentsOsVmmAdmitCheckReply {
  readonly ok: boolean
  readonly verdict?: string | undefined
  readonly max_vms?: number | undefined
  readonly active_vms?: number | undefined
  readonly error?: string | undefined
  readonly limit_name?: string | undefined
  readonly current_value?: number | undefined
  readonly limit_value?: number | undefined
  readonly knob?: string | undefined
}

// ── oa-update & Aggregate Status Snapshot ───────────────────────────────────

export interface OpenAgentsOsUpdateStateSnapshot {
  readonly stateDir: string
  readonly installedCommit: string | null
  readonly rejectedCommits: ReadonlyArray<string>
  readonly pinnedCommits: ReadonlyArray<string>
  readonly lockActive: boolean
}

export interface OpenAgentsOsStatusSnapshot {
  readonly detected: boolean
  readonly checkedAtMs: number
  readonly detection: OpenAgentsOsDetectionSnapshot
  readonly signer: {
    readonly reachable: boolean
    readonly socketPath: string | null
    readonly status: OpenAgentsOsSignerStatusReply | null
    readonly error: string | null
  }
  readonly compositor: {
    readonly reachable: boolean
    readonly socketPath: string | null
    readonly info: OpenAgentsOsCompositorInfoReply | null
    readonly windows: ReadonlyArray<OpenAgentsOsCompositorWindowEntry>
    readonly error: string | null
  }
  readonly vmm: {
    readonly available: boolean
    readonly binaryPath: string | null
    readonly runs: ReadonlyArray<OpenAgentsOsVmmRunSummary>
    readonly error: string | null
  }
  readonly updates: {
    readonly available: boolean
    readonly binaryPath: string | null
    readonly grant: OpenAgentsOsUpdatesGrant | null
    readonly state: OpenAgentsOsUpdateStateSnapshot | null
  }
}

export interface OpenAgentsOsBridgeOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly paths?: OpenAgentsOsDetectPaths | undefined
  readonly timeoutMs?: number | undefined
  readonly vmmTimeoutMs?: number | undefined
  readonly vmmStateDir?: string | undefined
  readonly updateStateDir?: string | undefined
}
