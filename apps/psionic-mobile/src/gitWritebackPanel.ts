/**
 * Workspace-confined Git writeback panel (Stage, Commit, Push, Pull, Branch
 * switch, PR status/create) plus decoupled fuzzy file filter and line-numbered
 * file viewer with Jump to line.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeButton,
  CodeBlock,
  GitActionsBar,
  InlinePair,
  RingGlyph,
  Row,
  RowList,
  SciFiFrame,
  type GitActionsBarProps
} from "@openagentsinc/ui"
import { requiresDefaultBranchConfirm, type WorkspaceGitActionRequest } from "@openagentsinc/shared/workspace.ts"

export interface FuzzyRankMatch {
  readonly value: string
  readonly score: number
}

export type FuzzyRankerCallback = (
  candidates: ReadonlyArray<string>,
  query: string,
  limit?: number
) => ReadonlyArray<FuzzyRankMatch>

/**
 * Filter and rank file paths using a caller-supplied ranker callback
 * (e.g. `rankFuzzyCandidates` / `pmc_fuzzy_score` from `bridge.ts`), keeping
 * this module decoupled from bridge internals.
 */
export function filterFilesWithRanker(
  files: ReadonlyArray<string>,
  query: string,
  ranker: FuzzyRankerCallback,
  limit = 60
): ReadonlyArray<string> {
  const trimmed = query.trim()
  if (!trimmed) {
    return files.slice(0, limit)
  }
  return ranker(files, trimmed, limit).map((m) => m.value)
}

export interface LineNumberedLine {
  readonly lineNumber: number
  readonly text: string
  readonly highlighted: boolean
}

export function buildLineNumberedPreview(
  content: string,
  jumpToLine?: number | undefined
): ReadonlyArray<LineNumberedLine> {
  const lines = content.split("\n")
  const target =
    typeof jumpToLine === "number" && Number.isInteger(jumpToLine) && jumpToLine >= 1
      ? Math.min(lines.length, jumpToLine)
      : undefined
  return lines.map((text, idx) => ({
    lineNumber: idx + 1,
    text,
    highlighted: target !== undefined && idx + 1 === target
  }))
}

export type GitPrCiRollup = "passing" | "pending" | "failing"

export interface MobileGitPrView {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly state: string
  readonly ciRollup: GitPrCiRollup
}

export interface RenderGitWritebackPanelOptions<Msg> {
  readonly branch: string
  readonly defaultBranch?: string | undefined
  readonly ahead: number
  readonly behind: number
  readonly clean: boolean
  readonly busy: boolean
  readonly availableBranches?: ReadonlyArray<string> | undefined
  readonly commitMessage: string
  readonly confirmDefaultBranchPush?: boolean | undefined
  readonly pr?: MobileGitPrView | null | undefined
  readonly prAvailable?: boolean | undefined
  readonly lastError?: string | null | undefined
  readonly gitActionsBarProps?: GitActionsBarProps | undefined
  readonly onGitActionsBarRequest?: ((req: WorkspaceGitActionRequest) => Msg) | undefined
  readonly onGenerateText?: Msg | undefined
  readonly onRefresh: Msg
  readonly onChangeCommitMessage: (value: string) => Msg
  readonly onCommit: Msg
  readonly onPush: (confirmDefaultBranch: boolean) => Msg
  readonly onPull: Msg
  readonly onCheckoutBranch?: ((branch: string) => Msg) | undefined
  readonly onCreatePr?: Msg | undefined
}

export function isDefaultBranchName(branch: string, defaultBranch?: string): boolean {
  const normalized = branch.trim()
  if (!normalized) return false
  if (defaultBranch && normalized === defaultBranch.trim()) return true
  return normalized === "main" || normalized === "master"
}

export const renderGitWritebackPanel = <Msg>(
  h: Html.H<Msg>,
  opts: RenderGitWritebackPanelOptions<Msg>
) => {
  const needsConfirm =
    opts.gitActionsBarProps?.status
      ? requiresDefaultBranchConfirm("push", opts.gitActionsBarProps.status)
      : isDefaultBranchName(opts.branch, opts.defaultBranch)
  const ciTone =
    opts.pr?.ciRollup === "passing"
      ? "ok"
      : opts.pr?.ciRollup === "failing"
        ? "alert"
        : "warn"

  return h.div
    .class("pm-sheet-section")
    .attrs({ "data-testid": "git-writeback-panel" })
    .children(
      opts.gitActionsBarProps && opts.onGitActionsBarRequest
        ? GitActionsBar(h, {
            key: "mobile-git-actions-bar",
            props: opts.gitActionsBarProps,
            onEmit: {
              RequestedAction: ({ request }) => opts.onGitActionsBarRequest!(request),
              RequestedGenerateText: () => opts.onGenerateText ?? opts.onRefresh,
              RequestedRefreshStatus: () => opts.onRefresh
            }
          })
        : null,
      h.div.class("pm-sheet-row-between").children(
        InlinePair(h, {
          primary: opts.branch || "HEAD",
          muted:
            opts.ahead > 0 || opts.behind > 0
              ? `+${opts.ahead} -${opts.behind}`
              : opts.clean
                ? "Clean"
                : "Modified"
        }),
        ArcadeButton(h, {
          key: "git-wb-refresh",
          preset: "hud",
          size: "xs",
          loading: opts.busy,
          onClick: opts.onRefresh,
          testId: "git-wb-refresh-btn",
          text: "Refresh"
        })
      ),
      h.div.class("pm-gate-link-row").children(
        h.input
          .class("pm-pair-input")
          .attrs({
            type: "text",
            value: opts.commitMessage,
            placeholder: "Commit message",
            "aria-label": "Commit message",
            "data-testid": "git-commit-message-input"
          })
          .on("input", (ev) => opts.onChangeCommitMessage(ev.value)),
        ArcadeButton(h, {
          key: "git-wb-commit",
          preset: "hud",
          size: "sm",
          disabled: opts.busy || opts.clean || opts.commitMessage.trim().length === 0,
          onClick: opts.onCommit,
          testId: "git-wb-commit-btn",
          text: "Commit"
        })
      ),
      h.div.class("pm-actions-row").children(
        ArcadeButton(h, {
          key: "git-wb-pull",
          preset: "hud",
          size: "xs",
          disabled: opts.busy,
          onClick: opts.onPull,
          testId: "git-wb-pull-btn",
          text: "Pull"
        }),
        ArcadeButton(h, {
          key: "git-wb-push",
          preset: "hud",
          size: "xs",
          disabled: opts.busy,
          onClick: opts.onPush(needsConfirm ? Boolean(opts.confirmDefaultBranchPush) : true),
          testId: "git-wb-push-btn",
          text: needsConfirm && !opts.confirmDefaultBranchPush ? "Confirm push" : "Push"
        }),
        opts.onCreatePr && !opts.pr && opts.prAvailable !== false
          ? ArcadeButton(h, {
              key: "git-wb-create-pr",
              preset: "hud",
              size: "xs",
              disabled: opts.busy,
              onClick: opts.onCreatePr,
              testId: "git-wb-create-pr-btn",
              text: "Create PR"
            })
          : null
      ),
      opts.pr
        ? h.div
            .class("pm-sheet-row-between")
            .attrs({ "data-testid": "git-pr-status-row" })
            .children(
              h.div.class("pm-status-line").children(
                RingGlyph(h, { state: "semantic", tone: ciTone, size: 10, decorative: true }),
                InlinePair(h, {
                  primary: `#${opts.pr.number} ${opts.pr.title}`.slice(0, 48),
                  muted: opts.pr.ciRollup
                })
              ),
              opts.pr.url
                ? h.a
                    .attrs({
                      href: opts.pr.url,
                      target: "_blank",
                      rel: "noreferrer",
                      "data-testid": "git-pr-link"
                    })
                    .children("Open")
                : null
            )
        : null,
      opts.availableBranches && opts.availableBranches.length > 1 && opts.onCheckoutBranch
        ? h.div.class("pm-hud-bay").children(
            SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
            RowList(h, {
              label: "Branches",
              dividers: true,
              testId: "git-branch-switcher-list",
              children: opts.availableBranches.slice(0, 8).map((br) =>
                Row(h, {
                  key: `git-br-${br}`,
                  size: "settings",
                  selected: br === opts.branch,
                  ring: {
                    state: br === opts.branch ? "semantic" : "idle",
                    tone: br === opts.branch ? "ok" : undefined,
                    size: 10
                  },
                  pair: {
                    primary: br,
                    muted: br === opts.branch ? "Current" : ""
                  },
                  onSelect: opts.onCheckoutBranch!(br),
                  mainTestId: `git-branch-${br}`
                })
              )
            })
          )
        : null,
      opts.lastError
        ? h.div
            .class("pm-status-line")
            .attrs({ "data-testid": "git-wb-error", role: "alert" })
            .children(
              RingGlyph(h, { state: "semantic", tone: "alert", size: 10, decorative: true }),
              h.span(opts.lastError)
            )
        : null
    )
}

export interface RenderFuzzyFileFilterOptions<Msg> {
  readonly query: string
  readonly filteredFiles: ReadonlyArray<string>
  readonly onChangeQuery: (value: string) => Msg
  readonly onSelectFile: (relPath: string) => Msg
}

export const renderFuzzyFileFilter = <Msg>(
  h: Html.H<Msg>,
  opts: RenderFuzzyFileFilterOptions<Msg>
) =>
  h.div.class("pm-sheet-section").attrs({ "data-testid": "fuzzy-file-filter" }).children(
    h.input
      .class("pm-pair-input")
      .attrs({
        type: "search",
        value: opts.query,
        placeholder: "Filter files",
        "aria-label": "Filter files",
        "data-testid": "files-fuzzy-filter-input"
      })
      .on("input", (ev) => opts.onChangeQuery(ev.value)),
    opts.query.trim().length > 0
      ? opts.filteredFiles.length === 0
        ? h.div.class("pm-status-line").children(
            RingGlyph(h, { state: "idle", size: 10, decorative: true }),
            h.span("No matches")
          )
        : h.div.class("pm-hud-bay").children(
            SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
            RowList(h, {
              label: "Matching files",
              dividers: true,
              testId: "files-fuzzy-results",
              children: opts.filteredFiles.map((filePath, idx) =>
                Row(h, {
                  key: `ff-${filePath}`,
                  size: "settings",
                  ring: { state: "idle", size: 10 },
                  pair: {
                    primary: filePath.split("/").pop() ?? filePath,
                    muted: filePath
                  },
                  onSelect: opts.onSelectFile(filePath),
                  mainTestId: `fuzzy-file-entry-${idx}`
                })
              )
            })
          )
      : null
  )

export interface RenderLineNumberedFileViewerOptions<Msg> {
  readonly path: string
  readonly content: string
  readonly language: string
  readonly jumpLineInput: string
  readonly activeLine?: number | undefined
  readonly onChangeJumpLine: (value: string) => Msg
  readonly onJumpToLine: Msg
  readonly onMention: Msg
  readonly onBack: Msg
}

export const renderLineNumberedFileViewer = <Msg>(
  h: Html.H<Msg>,
  opts: RenderLineNumberedFileViewerOptions<Msg>
) => {
  const numbered = buildLineNumberedPreview(opts.content, opts.activeLine)
  return h.div
    .class("pm-sheet-section")
    .attrs({ "data-testid": "line-numbered-file-viewer" })
    .children(
      h.div.class("pm-sheet-row-between").children(
        InlinePair(h, {
          primary: opts.path.split("/").pop() ?? opts.path,
          muted: `${numbered.length} lines`
        }),
        h.div.class("pm-actions-row").children(
          ArcadeButton(h, {
            key: "fv-mention",
            preset: "hud",
            size: "xs",
            onClick: opts.onMention,
            testId: "fv-mention-btn",
            text: "Mention"
          }),
          ArcadeButton(h, {
            key: "fv-back",
            preset: "hud",
            size: "xs",
            onClick: opts.onBack,
            testId: "fv-back-btn",
            text: "Back"
          })
        )
      ),
      h.form
        .class("pm-gate-link-row")
        .on("submit", () => opts.onJumpToLine, { preventDefault: true })
        .children(
          h.input
            .class("pm-pair-input")
            .attrs({
              type: "number",
              min: "1",
              max: String(Math.max(1, numbered.length)),
              value: opts.jumpLineInput,
              placeholder: "Line number",
              "aria-label": "Jump to line",
              "data-testid": "fv-jump-line-input"
            })
            .on("input", (ev) => opts.onChangeJumpLine(ev.value)),
          ArcadeButton(h, {
            key: "fv-jump-btn",
            preset: "hud",
            size: "xs",
            onClick: opts.onJumpToLine,
            testId: "fv-jump-line-btn",
            text: "Jump to line"
          })
        ),
      numbered.length <= 400
        ? h.div
            .class("pm-file-lines")
            .attrs({
              "data-testid": "fv-numbered-lines",
              style: "font-family:var(--font-mono, 'Psionic Mono', monospace);overflow:auto;"
            })
            .children(
              ...numbered.map((line) =>
                h.div
                  .key(`ln-${line.lineNumber}`)
                  .class(line.highlighted ? "pm-file-line pm-file-line-active" : "pm-file-line")
                  .attrs({
                    "data-line": String(line.lineNumber),
                    "data-highlighted": line.highlighted ? "true" : "false"
                  })
                  .children(
                    h.span.class("pm-file-line-num").children(String(line.lineNumber)),
                    h.span.class("pm-file-line-text").children(line.text || " ")
                  )
              )
            )
        : CodeBlock(h, {
            language: opts.language,
            code: opts.content,
            showCopyButton: true,
            className: "pm-code pm-file-code"
          })
    )
}
