// Firm reason: 6 (Reusable Darklit PirateFace sheets: catalog search, add magnet/.torrent transfer, and publish seeded model #14371 #14433)
import type { Html } from "effect/ui/html"
import { Advanced } from "../Advanced.ts"
import { Alert } from "../Alert.ts"
import { Button } from "../Button.ts"
import { Input } from "../Input.ts"
import { PanelHeader } from "../PanelHeader.ts"
import { Row, RowList } from "../Row.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { Select } from "../Select.ts"
import { Switch } from "../Switch.ts"

export interface PirateFaceCatalogFile {
  readonly path: string
  readonly sizeLabel: string
}

export interface PirateFaceCatalogEntry {
  readonly repoId: string
  readonly sizeLabel: string
  readonly seeders: number
  readonly expanded?: boolean | undefined
  readonly files?: ReadonlyArray<PirateFaceCatalogFile> | undefined
}

export interface PirateFaceSearchSheetOptions<Msg> {
  readonly query: string
  readonly results: ReadonlyArray<PirateFaceCatalogEntry>
  readonly busy?: boolean | undefined
  readonly offlineOnly?: boolean | undefined
  readonly advancedOpen?: boolean | undefined
  readonly error?: string | null | undefined
  readonly onQueryChange?: ((value: string) => Msg) | undefined
  readonly onSearch?: Msg | undefined
  readonly onToggleRepo?: ((repoId: string) => Msg) | undefined
  readonly onDownloadRepo?: ((repoId: string) => Msg) | undefined
  readonly onDownloadFile?: ((repoId: string, filePath: string) => Msg) | undefined
  readonly onToggleOffline?: ((checked: boolean) => Msg) | undefined
  readonly onSyncIndex?: Msg | undefined
  readonly onToggleAdvanced?: ((open: boolean) => Msg) | undefined
  readonly onClose?: Msg | undefined
  readonly testId?: string | undefined
}

/** Darklit PirateFace catalog search sheet (12px shadowless surface, flat InlinePair rows). */
export const PirateFaceSearchSheet = <Msg>(
  h: Html.H<Msg>,
  options: PirateFaceSearchSheetOptions<Msg>
) =>
  h.section
    .class("oa-pf-sheet")
    .attrs({ "aria-label": "Find models", "data-testid": options.testId ?? "pf-search-sheet" })
    .children(
      PanelHeader(h, {
        title: "Catalog",
        ...(options.onClose !== undefined ? { onClose: options.onClose } : {})
      }),
      h.div.class("oa-pf-sheet-body").children(
        h.div.class("oa-pf-control-row").children(
          h.div.class("oa-pf-grow").children(
            Input(h, {
              size: "sm",
              value: options.query,
              placeholder: "qwen, llama, whisper",
              ariaLabel: "Search PirateFace models",
              testId: "pf-search-input",
              ...(options.onQueryChange !== undefined ? { onInput: options.onQueryChange } : {})
            })
          ),
          Button(h, {
            size: "sm",
            variant: "solid",
            color: "primary",
            disabled: options.busy === true,
            attrs: { "data-testid": "pf-search-submit" },
            ...(options.onSearch !== undefined ? { onClick: options.onSearch } : {}),
            children: options.busy ? "Searching" : "Search"
          })
        ),
        options.error ? Alert(h, { color: "danger", description: options.error }) : null,
        options.results.length === 0
          ? h.div
              .class("oa-swarm-empty")
              .attrs({ "data-testid": "pf-search-empty" })
              .children(
                RingGlyph(h, { decorative: true, size: 14 }),
                h.span.class("oa-swarm-empty-words").children("No results")
              )
          : RowList(h, {
              label: "Catalog results",
              children: options.results.flatMap((entry) => [
                Row(h, {
                  key: `pf-repo-${entry.repoId}`,
                  size: "settings",
                  ring:
                    entry.seeders > 0
                      ? { state: "semantic", tone: "ok" }
                      : { state: "idle" },
                  pair: {
                    primary: entry.repoId.split("/").slice(-1)[0] ?? entry.repoId,
                    muted: `${entry.sizeLabel} · ${entry.seeders} seeders`
                  },
                  expanded: entry.files && entry.files.length > 0 ? entry.expanded === true : undefined,
                  ...(options.onToggleRepo !== undefined
                    ? { onSelect: options.onToggleRepo(entry.repoId) }
                    : {}),
                  testId: `pf-result-${entry.repoId}`,
                  control: Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: { "data-testid": `pf-download-${entry.repoId}` },
                    ...(options.onDownloadRepo !== undefined
                      ? { onClick: options.onDownloadRepo(entry.repoId) }
                      : {}),
                    children: "Download"
                  })
                }),
                ...(entry.expanded && entry.files
                  ? entry.files.map((file) =>
                      Row(h, {
                        key: `pf-file-${entry.repoId}-${file.path}`,
                        size: "settings",
                        className: "oa-pf-row-nested",
                        pair: { primary: file.path, muted: file.sizeLabel },
                        control: Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          ...(options.onDownloadFile !== undefined
                            ? { onClick: options.onDownloadFile(entry.repoId, file.path) }
                            : {}),
                          children: "Get"
                        })
                      })
                    )
                  : [])
              ])
            }),
        Advanced(h, {
          key: "pf-search-advanced",
          open: options.advancedOpen === true,
          onOpenChange: (open) =>
            options.onToggleAdvanced !== undefined ? options.onToggleAdvanced(open) : undefined,
          testId: "pf-search-advanced",
          children: RowList(h, {
            label: "Catalog options",
            children: [
              Row(h, {
                key: "pf-offline",
                size: "settings",
                label: "Offline index",
                control: Switch(h, {
                  checked: options.offlineOnly === true,
                  ariaLabel: "Offline index",
                  onCheckedChange: (checked) =>
                    options.onToggleOffline !== undefined
                      ? options.onToggleOffline(checked)
                      : undefined
                })
              }),
              Row(h, {
                key: "pf-sync",
                size: "settings",
                label: "Local cache",
                control: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  ...(options.onSyncIndex !== undefined ? { onClick: options.onSyncIndex } : {}),
                  children: "Sync"
                })
              })
            ]
          })
        })
      )
    )

export interface PirateFaceAddSheetOptions<Msg> {
  readonly magnet: string
  readonly inspectedName?: string | null | undefined
  readonly inspectedSummary?: string | null | undefined
  readonly webseed?: string | undefined
  readonly displayName?: string | undefined
  readonly advancedOpen?: boolean | undefined
  readonly busy?: boolean | undefined
  readonly error?: string | null | undefined
  readonly onMagnetChange?: ((value: string) => Msg) | undefined
  readonly onPickTorrent?: Msg | undefined
  readonly onWebseedChange?: ((value: string) => Msg) | undefined
  readonly onDisplayNameChange?: ((value: string) => Msg) | undefined
  readonly onToggleAdvanced?: ((open: boolean) => Msg) | undefined
  readonly onCancel?: Msg | undefined
  readonly onSubmit?: Msg | undefined
  readonly testId?: string | undefined
}

/** Darklit Add Transfer sheet (magnet URI or .torrent inspection + Advanced webseed). */
export const PirateFaceAddSheet = <Msg>(
  h: Html.H<Msg>,
  options: PirateFaceAddSheetOptions<Msg>
) =>
  h.section
    .class("oa-pf-sheet")
    .attrs({ "aria-label": "Add transfer", "data-testid": options.testId ?? "pf-add-sheet" })
    .children(
      PanelHeader(h, {
        title: "Add",
        ...(options.onCancel !== undefined ? { onClose: options.onCancel } : {})
      }),
      h.div.class("oa-pf-sheet-body").children(
        h.div.class("oa-pf-field").children(
          h.span.class("oa-pf-field-label").children("Magnet link"),
          Input(h, {
            size: "sm",
            value: options.magnet,
            placeholder: "magnet:?xt=urn:btmh:...",
            ariaLabel: "Magnet link",
            testId: "pf-add-magnet-input",
            ...(options.onMagnetChange !== undefined ? { onInput: options.onMagnetChange } : {})
          })
        ),
        RowList(h, {
          label: "Torrent file",
          children: [
            Row(h, {
              key: "pf-pick-torrent",
              size: "settings",
              ring: options.inspectedName
                ? { state: "semantic", tone: "ok" }
                : { state: "idle" },
              pair: {
                primary: options.inspectedName ?? "Torrent file",
                muted: options.inspectedSummary ?? "Optional .torrent"
              },
              testId: "pf-add-torrent-row",
              control: Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": "pf-add-pick-btn" },
                ...(options.onPickTorrent !== undefined ? { onClick: options.onPickTorrent } : {}),
                children: "Choose"
              })
            })
          ]
        }),
        options.error ? Alert(h, { color: "danger", description: options.error }) : null,
        Advanced(h, {
          key: "pf-add-advanced",
          open: options.advancedOpen === true,
          onOpenChange: (open) =>
            options.onToggleAdvanced !== undefined ? options.onToggleAdvanced(open) : undefined,
          testId: "pf-add-advanced",
          children: h.div.class("oa-pf-field-group").children(
            h.div.class("oa-pf-field").children(
              h.span.class("oa-pf-field-label").children("Webseed"),
              Input(h, {
                size: "sm",
                value: options.webseed ?? "",
                placeholder: "https://pirateface.co/api/ws/...",
                ariaLabel: "Webseed URL",
                ...(options.onWebseedChange !== undefined
                  ? { onInput: options.onWebseedChange }
                  : {})
              })
            ),
            h.div.class("oa-pf-field").children(
              h.span.class("oa-pf-field-label").children("Name"),
              Input(h, {
                size: "sm",
                value: options.displayName ?? "",
                placeholder: "Qwen4-35B-A3B",
                ariaLabel: "Display name",
                ...(options.onDisplayNameChange !== undefined
                  ? { onInput: options.onDisplayNameChange }
                  : {})
              })
            )
          )
        })
      ),
      h.footer.class("oa-pf-sheet-footer").children(
        Button(h, {
          size: "sm",
          variant: "ghost",
          color: "secondary",
          ...(options.onCancel !== undefined ? { onClick: options.onCancel } : {}),
          children: "Cancel"
        }),
        Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          disabled: options.busy === true,
          attrs: { "data-testid": "pf-add-submit" },
          ...(options.onSubmit !== undefined ? { onClick: options.onSubmit } : {}),
          children: options.busy ? "Adding" : "Add"
        })
      )
    )

export interface PirateFacePublishSheetOptions<Msg> {
  readonly repo: string
  readonly selectedSource: string
  readonly sources: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly receipt?: string | null | undefined
  readonly busy?: boolean | undefined
  readonly error?: string | null | undefined
  readonly onRepoChange?: ((value: string) => Msg) | undefined
  readonly onSourceChange?: ((value: string) => Msg) | undefined
  readonly onDryRun?: Msg | undefined
  readonly onPublish?: Msg | undefined
  readonly onCancel?: Msg | undefined
  readonly testId?: string | undefined
}

/** Darklit Publish Model sheet for announcing a locally verified torrent to PirateFace. */
export const PirateFacePublishSheet = <Msg>(
  h: Html.H<Msg>,
  options: PirateFacePublishSheetOptions<Msg>
) =>
  h.section
    .class("oa-pf-sheet")
    .attrs({
      "aria-label": "Publish model",
      "data-testid": options.testId ?? "pf-publish-sheet"
    })
    .children(
      PanelHeader(h, {
        title: "Publish",
        ...(options.onCancel !== undefined ? { onClose: options.onCancel } : {})
      }),
      h.div.class("oa-pf-sheet-body").children(
        h.div.class("oa-pf-field").children(
          h.span.class("oa-pf-field-label").children("Repository"),
          Input(h, {
            size: "sm",
            value: options.repo,
            placeholder: "OpenAgents/Inkling-2-Mini-GGUF",
            ariaLabel: "Target repository",
            testId: "pf-publish-repo-input",
            ...(options.onRepoChange !== undefined ? { onInput: options.onRepoChange } : {})
          })
        ),
        RowList(h, {
          label: "Source model",
          children: [
            Row(h, {
              key: "pf-publish-source",
              size: "settings",
              label: "Seeded model",
              control: Select(h, {
                key: "pf-publish-source-select",
                props: {
                  value: options.selectedSource,
                  items: options.sources,
                  size: "xs",
                  variant: "ghost",
                  ariaLabel: "Seeded model",
                  testId: "pf-publish-source-select"
                },
                onEmit: {
                  Picked: ({ value }) =>
                    options.onSourceChange !== undefined
                      ? options.onSourceChange(value)
                      : undefined
                }
              })
            })
          ]
        }),
        options.receipt
          ? Alert(h, {
              color: "primary",
              attrs: { "data-testid": "pf-publish-receipt" },
              description: options.receipt
            })
          : null,
        options.error ? Alert(h, { color: "danger", description: options.error }) : null
      ),
      h.footer.class("oa-pf-sheet-footer").children(
        Button(h, {
          size: "sm",
          variant: "ghost",
          color: "secondary",
          disabled: options.busy === true,
          attrs: { "data-testid": "pf-publish-dryrun" },
          ...(options.onDryRun !== undefined ? { onClick: options.onDryRun } : {}),
          children: "Dry run"
        }),
        Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          disabled: options.busy === true,
          attrs: { "data-testid": "pf-publish-submit" },
          ...(options.onPublish !== undefined ? { onClick: options.onPublish } : {}),
          children: options.busy ? "Publishing" : "Publish"
        })
      )
    )
