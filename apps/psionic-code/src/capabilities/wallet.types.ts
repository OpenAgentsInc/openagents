/**
 * Shared TypeScript contract for `#capabilities/wallet` subpath imports.
 *
 * Resolved to `wallet.disabled.ts` across ALL `< 0.5.0` builds (`v0.2`, `v0.3`, `v0.4.x`),
 * guaranteeing zero `@openagentsinc/wallet` / `@breeztech/breez-sdk-spark` bytes, zero
 * `/wallet` commands, zero `wallet_*` tools, and zero sats badges in `v0.4.1`.
 *
 * Resolved to `wallet.live.ts` strictly under `--conditions=psionic-wallet` (`0.5.0+`).
 */
import type { CommandDescriptor } from "../contracts/command.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export interface WalletSendApprovalRequestInfo {
  readonly destination: string
  readonly amountSats: number
  readonly feeSats: number
  readonly totalSats?: number | undefined
  readonly method: string
  readonly memo?: string | undefined
  readonly reason: string
}

export interface WalletSlashCommandOutcome {
  readonly kind: "output"
  readonly text: string
  readonly openModal?: "wallet" | undefined
  readonly modalArgs?: string | undefined
  readonly modalPayload?: { readonly initialTab: string } | undefined
}

export interface WalletCapabilities {
  readonly walletEnabled: boolean
  getBuiltinSlashCommands(): ReadonlyArray<CommandDescriptor>
  handleSlashCommand(args: string): WalletSlashCommandOutcome | undefined
  createWorkspaceTools(deps: {
    readonly requestSpendApproval: (req: WalletSendApprovalRequestInfo) => Promise<boolean>
  }): ReadonlyArray<WorkspaceTool>
  hydrateFooterBadge(
    onBadgeText: (badge: string) => void,
    options?: { readonly skipLiveSync?: boolean | undefined }
  ): Promise<() => void>
  loadWalletModalModule(): Promise<unknown>
  getRuntime(): Promise<unknown>
  handleDaemonRequest(request: Request): Promise<Response | null>
  attachDaemonClient(options: {
    readonly url: string
    readonly token?: string | undefined
    readonly daemonDir?: string | undefined
  }): Promise<boolean>
  detachDaemonClient(): void
  runWalletCli(argv: ReadonlyArray<string>): Promise<number>
}
