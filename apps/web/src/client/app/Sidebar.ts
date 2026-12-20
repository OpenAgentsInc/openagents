import { Html } from "effect/ui/html"
import {
  computeInboxTriageCounts,
  renderSidebarThreadList,
  type InboxShelfId,
  type InboxTriageCounts,
  type LiveInboxFolderItem,
  type LiveInboxThreadItem,
  type TriageFilterId
} from "@openagentsinc/ui/workbench"
import { TRIAGE_LABELS } from "../pages/projectUiShared.ts"
import {
  buildWorkspaceSidebarThreads,
  shouldSuppressRemoteNotification,
  SingleWinnerApprovalBroker,
  type BuildWorkspaceSidebarThreadsOptions,
  type RemoteNotificationPresenceInput,
  type TriageApprovalClaimResult,
  type TriageApprovalDecision,
  type TriageApprovalSource
} from "./sidebarHelpers.ts"

export {
  TRIAGE_LABELS,
  buildWorkspaceSidebarThreads,
  computeInboxTriageCounts,
  shouldSuppressRemoteNotification,
  SingleWinnerApprovalBroker,
  type InboxTriageCounts,
  type RemoteNotificationPresenceInput,
  type TriageApprovalClaimResult,
  type TriageApprovalDecision,
  type TriageApprovalSource,
  type TriageFilterId
}

export interface ResponsiveTriageSidebarOptions<Msg, R = never> {
  readonly threads: ReadonlyArray<LiveInboxThreadItem<Msg, R>>
  readonly folders?: ReadonlyArray<LiveInboxFolderItem<Msg, R>> | undefined
  readonly triageFilter?: TriageFilterId | undefined
  readonly onSelectTriageFilter?: ((filter: TriageFilterId) => Msg) | undefined
  readonly collapsedShelves?: ReadonlyArray<string> | undefined
  readonly onToggleShelf?: ((shelf: InboxShelfId) => Msg) | undefined
  readonly emptyLabel?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Responsive Mobile & Web Triage Sidebar adapter wiring `TRIAGE_LABELS`
 * (`Needs input`, `Working`, `Ready for review`), live bucket counts, and
 * race-safe one-tap inline approval/rejection controls.
 */
export const renderTriageInboxSidebar = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ResponsiveTriageSidebarOptions<Msg, R>
) =>
  renderSidebarThreadList(h, {
    threads: options.threads,
    folders: options.folders,
    collapsedShelves: options.collapsedShelves,
    onToggleShelf: options.onToggleShelf,
    triageFilter: options.triageFilter ?? "all",
    onSelectTriageFilter: options.onSelectTriageFilter,
    triageLabels: TRIAGE_LABELS,
    emptyLabel: options.emptyLabel ?? "No threads",
    testId: options.testId ?? "mobile-triage-sidebar"
  })

export interface BuildTriageSidebarOptions<Msg> extends BuildWorkspaceSidebarThreadsOptions<Msg> {
  readonly triageFilter?: TriageFilterId | undefined
  readonly onSelectTriageFilter?: ((filter: TriageFilterId) => Msg) | undefined
  readonly collapsedShelves?: ReadonlyArray<string> | undefined
  readonly onToggleShelf?: ((shelf: InboxShelfId) => Msg) | undefined
  readonly testId?: string | undefined
}

export const renderWorkspaceTriageSidebar = <Msg>(
  h: Html.H<Msg>,
  options: BuildTriageSidebarOptions<Msg>
) => {
  const threads = buildWorkspaceSidebarThreads(options)
  return renderTriageInboxSidebar(h, {
    threads,
    triageFilter: options.triageFilter ?? "all",
    onSelectTriageFilter: options.onSelectTriageFilter,
    collapsedShelves: options.collapsedShelves,
    onToggleShelf: options.onToggleShelf,
    testId: options.testId ?? "mobile-triage-sidebar"
  })
}
