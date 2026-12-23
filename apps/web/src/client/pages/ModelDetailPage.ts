import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  BlogFigure,
  CodeBlock,
  CopyButton,
  ExternalLink,
  Icon,
  RingGlyph,
  SegmentedControl
} from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import modelsContent from "../content/models.json" with { type: "json" }
import {
  psionicQwen4Post,
  renderBenchmarkChart,
  renderLayerSurgeryDiagram,
  renderLeaderboardTable
} from "./psionicQwen4Visuals.ts"
import {
  renderZealotArchitectureDiagram,
  renderZealotBenchmarkChart,
  renderZealotCartridgesTable,
  renderZealotRungTable,
  zealotGateCard
} from "./zealotGateVisuals.ts"

type ModelEntry = (typeof modelsContent.models)[number]

interface ModelAction {
  readonly label: string
  readonly href: string
  readonly primary?: boolean | undefined
  readonly native?: boolean | undefined
  readonly external?: boolean | undefined
}

interface ModelSwarmMetadata {
  readonly btmh: string
  readonly piecesRoot: string
  readonly sha256: string
  readonly fileName: string
  readonly sizeLabel: string
  readonly playgroundHref: string
  readonly primaryActionLabel?: string | undefined
  readonly seedHref: string
}

interface ModelCheckpointMetadata {
  readonly name: string
  readonly headingLabel?: string | undefined
  readonly artifactLabel?: string | undefined
  readonly shaLabel?: string | undefined
  readonly archiveShaLabel?: string | undefined
  readonly layersLabel?: string | undefined
  readonly nullspaceLabel?: string | undefined
  readonly downloadLabel?: string | undefined
  readonly seedLabel?: string | undefined
  readonly reportLabel?: string | undefined
  readonly downloadUrl: string
  readonly reportUrl: string
  readonly repoUrl: string
  readonly fileName: string
  readonly sizeLabel: string
  readonly adapterSha256: string
  readonly archiveSha256: string
  readonly btmh?: string | undefined
  readonly repoBtih?: string | undefined
  readonly repoBtmh?: string | undefined
  readonly piecesRoot?: string | undefined
  readonly magnet?: string | undefined
  readonly seedHref?: string | undefined
  readonly layers: string
  readonly nullspace: string
}

interface ModelStreamSeedGuide {
  readonly id: string
  readonly label: string
  readonly language: string
  readonly code: string
}

const getSwarmMetadata = (entry: ModelEntry): ModelSwarmMetadata | null =>
  "swarm" in entry && entry.swarm !== undefined ? entry.swarm : null

const getCheckpointMetadata = (entry: ModelEntry): ModelCheckpointMetadata | null =>
  "checkpoint" in entry && entry.checkpoint !== undefined ? entry.checkpoint : null

const getStreamAndSeedGuides = (entry: ModelEntry): ReadonlyArray<ModelStreamSeedGuide> =>
  "streamAndSeed" in entry && Array.isArray(entry.streamAndSeed) ? entry.streamAndSeed : []

export const findModelBySlug = (slug: string): ModelEntry | null => {
  const normalized = slug.trim().toLowerCase()
  for (const model of modelsContent.models) {
    if (model.slug.toLowerCase() === normalized) return model
    if ("aliases" in model && Array.isArray(model.aliases)) {
      if (model.aliases.some((alias) => alias.toLowerCase() === normalized)) {
        return model
      }
    }
  }
  return null
}

const shortBtmh = (btmh: string): string =>
  btmh.length > 34 ? `${btmh.slice(0, 26)}...${btmh.slice(-6)}` : btmh

const shortSha256 = (sha: string): string =>
  sha.length > 26 ? `${sha.slice(0, 16)}...${sha.slice(-8)}` : sha

export const parseLiveSeederCount = (payload: unknown): {
  readonly listed: boolean | null
  readonly seeders: number | null
  readonly btmh: string | null
} => {
  if (typeof payload !== "object" || payload === null) {
    return { listed: null, seeders: null, btmh: null }
  }
  const rec = payload as Record<string, unknown>
  const explicitListed = typeof rec["listed"] === "boolean" ? rec["listed"] : null
  const directSeeders =
    typeof rec["seeders"] === "number" && Number.isFinite(rec["seeders"])
      ? Math.max(0, Math.floor(rec["seeders"]))
      : null
  const directBtmh =
    typeof rec["btmh"] === "string" && rec["btmh"].trim().length > 0
      ? rec["btmh"].trim()
      : null
  if (explicitListed !== null || directSeeders !== null || directBtmh !== null) {
    return {
      listed: explicitListed,
      seeders: explicitListed === false ? 0 : directSeeders,
      btmh: directBtmh
    }
  }
  const nested =
    (typeof rec["file"] === "object" && rec["file"] !== null
      ? (rec["file"] as Record<string, unknown>)
      : null) ??
    (Array.isArray(rec["rows"]) &&
    rec["rows"].length > 0 &&
    typeof rec["rows"][0] === "object" &&
    rec["rows"][0] !== null
      ? (rec["rows"][0] as Record<string, unknown>)
      : null)
  if (nested === null) {
    return { listed: null, seeders: null, btmh: null }
  }
  const nestedListed = typeof nested["listed"] === "boolean" ? nested["listed"] : null
  const nestedSeeders =
    typeof nested["seeders"] === "number" && Number.isFinite(nested["seeders"])
      ? Math.max(0, Math.floor(nested["seeders"]))
      : null
  const nestedBtmh =
    typeof nested["btmh"] === "string" && nested["btmh"].trim().length > 0
      ? nested["btmh"].trim()
      : null
  return {
    listed: nestedListed,
    seeders: nestedListed === false ? 0 : nestedSeeders,
    btmh: nestedBtmh
  }
}

const fetchLiveSeederStats = (sha256: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function") {
        return { listed: null as boolean | null, seeders: null as number | null, btmh: null as string | null }
      }
      const res = await fetch(
        `/api/mesh/pirateface/by-sha256?sha256=${encodeURIComponent(sha256)}`,
        {
          headers: { accept: "application/json" },
          signal
        }
      )
      if (!res.ok) {
        return { listed: null as boolean | null, seeders: null as number | null, btmh: null as string | null }
      }
      const body: unknown = await res.json()
      return parseLiveSeederCount(body)
    },
    catch: () => ({ listed: null as boolean | null, seeders: null as number | null, btmh: null as string | null })
  }).pipe(
    Effect.orElseSucceed(() => ({
      listed: null as boolean | null,
      seeders: null as number | null,
      btmh: null as string | null
    }))
  )

const renderAction = <Msg>(h: Html.H<Msg>, action: ModelAction) => {
  const cls = action.primary === true ? "oa-landing-btn-primary" : "oa-landing-btn-secondary"
  if (action.external === true) {
    return ExternalLink(h, {
      key: action.label,
      href: action.href,
      className: cls,
      children: action.label
    })
  }
  return h.a
    .key(action.label)
    .class(cls)
    .attrs({
      href: action.href,
      "data-native-nav": action.native === true ? "true" : undefined
    })
    .children(action.label)
}

const ModelDetailModelSchema = Schema.Struct({
  hydratedSha256: Schema.NullOr(Schema.String),
  liveListed: Schema.NullOr(Schema.Boolean),
  liveSeeders: Schema.NullOr(Schema.Number),
  liveBtmh: Schema.NullOr(Schema.String),
  selectedGuideId: Schema.NullOr(Schema.String)
})

const ModelDetailMessage = UiSchema.TaggedEnum({
  LoadedSwarmStats: {
    sha256: Schema.String,
    listed: Schema.NullOr(Schema.Boolean),
    seeders: Schema.NullOr(Schema.Number),
    btmh: Schema.NullOr(Schema.String)
  },
  SelectedGuide: {
    guideId: Schema.String
  }
})

export const formatSeederStatus = (
  seeders: number | null,
  listed: boolean | null = null
): string => {
  if (listed === false) return "Unlisted"
  if (seeders === null) return modelsContent.ui.swarmVerifiedFallback
  if (seeders <= 0) return "0 seeders"
  if (seeders === 1) return "1 live seeder"
  return `${seeders.toLocaleString("en-US")} live seeders`
}

export const ModelDetailPage = Html.component({
  name: "ModelDetailPage",
  props: Schema.Struct({
    slug: Schema.String
  }),
  model: ModelDetailModelSchema,
  message: ModelDetailMessage
}).make({
  init: () => ({
    hydratedSha256: null,
    liveListed: null,
    liveSeeders: null,
    liveBtmh: null,
    selectedGuideId: null
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") return []
    const entry = findModelBySlug(props.slug)
    const swarm = entry !== null ? getSwarmMetadata(entry) : null
    if (swarm === null || model.hydratedSha256 === swarm.sha256) return []
    return [
      Subscription.make(
        `model-detail/pirateface:${swarm.sha256}`,
        Stream.fromEffect(fetchLiveSeederStats(swarm.sha256)).pipe(
          Stream.map((stats) =>
            ModelDetailMessage.LoadedSwarmStats({
              sha256: swarm.sha256,
              listed: stats.listed,
              seeders: stats.seeders,
              btmh: stats.btmh
            })
          )
        )
      )
    ]
  },
  update: {
    LoadedSwarmStats: ($, { sha256, listed, seeders, btmh }) =>
      $.evolve({
        hydratedSha256: sha256,
        liveListed: listed,
        liveSeeders: seeders,
        liveBtmh: btmh
      }),
    SelectedGuide: ($, { guideId }) =>
      $.evolve({
        selectedGuideId: guideId
      })
  },
  view: (h, model) => {
    const props = h.props
    const entry = findModelBySlug(props.slug)
    const canonicalPath = entry !== null ? `/models/${entry.slug}` : `/models/${props.slug}`
    const header = LandingHeader(h, {
      brandName: landerContent.brandName,
      navLinks: landerContent.navLinks,
      navAriaLabel: landerContent.navAriaLabel,
      loginLabel: landerContent.loginLabel,
      loginHref: landerContent.loginHref,
      currentPath: canonicalPath
    })
    const footer = LandingFooter(h, {
      brandName: landerContent.brandName,
      footerMission: landerContent.footerMission,
      footerBottomNote: landerContent.footerBottomNote,
      footerColumns: landerContent.footerColumns,
      footerCopy: landerContent.footerCopy,
      footerLinks: landerContent.footerLinks,
      footerAriaLabel: landerContent.footerAriaLabel,
      currentPath: canonicalPath
    })

    if (entry === null) {
      return h.div
        .class("oa-landing-page")
        .attrs({ "data-standalone": "true", "data-testid": "model-not-found" })
        .children(
          header,
          h.main.class("oa-dl-main").children(
            h.div.class("oa-landing-container").children(
              h.section.class("oa-dl-hero").children(
                h.a.class("oa-models-back").attrs({ href: "/models" }).children(
                  Icon(h, { name: "arrow-left", size: 14 }),
                  h.span(modelsContent.ui.backLabel)
                ),
                h.h1.class("oa-dl-title").children(modelsContent.ui.notFoundTitle),
                h.p.class("oa-models-subtitle").children(modelsContent.ui.notFoundBody),
                h.div.class("oa-models-actions").children(
                  h.a
                    .class("oa-landing-btn-primary")
                    .attrs({ href: "/models" })
                    .children(modelsContent.ui.notFoundCta)
                )
              )
            )
          ),
          footer
        )
    }

    const benchmarks = "benchmarks" in entry ? entry.benchmarks : null
    const checkpoint = getCheckpointMetadata(entry)
    const isPq4a = entry.slug === "pq4a"
    const isZealot = entry.slug === "zealot"
    const swarm = getSwarmMetadata(entry)
    const streamAndSeedGuides = getStreamAndSeedGuides(entry)
    const activeGuide =
      streamAndSeedGuides.find((g) => g.id === model.selectedGuideId) ??
      streamAndSeedGuides[0] ??
      null
    const resolvedBtmh =
      swarm !== null && model.hydratedSha256 === swarm.sha256 && model.liveBtmh !== null
        ? model.liveBtmh
        : (swarm?.btmh ?? null)
    const resolvedSeeders =
      swarm !== null && model.hydratedSha256 === swarm.sha256 ? model.liveSeeders : null
    const resolvedListed =
      swarm !== null && model.hydratedSha256 === swarm.sha256 ? model.liveListed : null

    return h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": `model-detail-${entry.slug}` })
      .children(
        header,
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.section.class("oa-models-detail-hero").children(
              h.a.class("oa-models-back").attrs({ href: "/models" }).children(
                Icon(h, { name: "arrow-left", size: 14 }),
                h.span(modelsContent.ui.backLabel)
              ),
              h.div.class("oa-models-detail-kicker").children(entry.category),
              h.h1.class("oa-dl-title").children(entry.name),
              h.p.class("oa-models-detail-lead").children(entry.tagline),
              h.p.class("oa-models-detail-body").children(entry.summary),
              h.div.class("oa-models-actions").children(
                ...entry.actions.map((action) => renderAction(h, action))
              )
            ),
            checkpoint !== null
              ? h.section
                  .class("oa-models-section")
                  .attrs({ id: "checkpoint", "data-testid": "model-checkpoint-strip" })
                  .children(
                    h.div.class("flex flex-wrap items-center justify-between gap-3 mb-5").children(
                      h.div.class("inline-flex items-center gap-2").children(
                        RingGlyph(h, {
                          state: "semantic",
                          tone: "ok",
                          size: 10,
                          label: "Verified"
                        }),
                        h.h2
                          .class("oa-models-section-heading m-0")
                          .children(checkpoint.headingLabel ?? modelsContent.ui.checkpointHeading)
                      ),
                      h.code
                        .class("oa-models-code-pill")
                        .attrs({ "data-testid": "model-checkpoint-name" })
                        .children(checkpoint.name)
                    ),
                    h.dl.class("oa-models-spec-list").children(
                      h.div.key("ckpt-artifact").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(
                            checkpoint.artifactLabel ?? modelsContent.ui.checkpointArtifactLabel
                          ),
                        h.dd
                          .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                          .children(
                            h.code.class("oa-models-code-pill").children(checkpoint.fileName),
                            h.span
                              .class("text-[13px] text-[var(--oa-ink-muted)]")
                              .children(checkpoint.sizeLabel)
                          )
                      ),
                      h.div.key("ckpt-adapter-sha").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(checkpoint.shaLabel ?? modelsContent.ui.checkpointShaLabel),
                        h.dd
                          .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                          .children(
                            h.code
                              .class("oa-models-code-pill")
                              .attrs({
                                title: checkpoint.adapterSha256,
                                "data-testid": "model-checkpoint-sha256"
                              })
                              .children(shortSha256(checkpoint.adapterSha256)),
                            CopyButton(h, {
                              key: `copy-ckpt-sha-${entry.slug}`,
                              props: {
                                copyValue: checkpoint.adapterSha256,
                                label: modelsContent.ui.checkpointCopyShaLabel,
                                copiedLabel: modelsContent.ui.swarmCopiedLabel,
                                size: "sm",
                                variant: "outline",
                                ariaLabel: "Copy checkpoint SHA-256",
                                testId: "model-copy-checkpoint-sha"
                              }
                            })
                          )
                      ),
                      h.div.key("ckpt-archive-sha").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(
                            checkpoint.archiveShaLabel ?? modelsContent.ui.checkpointArchiveShaLabel
                          ),
                        h.dd
                          .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                          .children(
                            h.code
                              .class("oa-models-code-pill")
                              .attrs({
                                title: checkpoint.archiveSha256,
                                "data-testid": "model-checkpoint-archive-sha256"
                              })
                              .children(shortSha256(checkpoint.archiveSha256)),
                            CopyButton(h, {
                              key: `copy-archive-sha-${entry.slug}`,
                              props: {
                                copyValue: checkpoint.archiveSha256,
                                label: modelsContent.ui.checkpointCopyShaLabel,
                                copiedLabel: modelsContent.ui.swarmCopiedLabel,
                                size: "sm",
                                variant: "outline",
                                ariaLabel: "Copy secondary SHA-256",
                                testId: "model-copy-archive-sha"
                              }
                            })
                          )
                      ),
                      h.div.key("ckpt-layers").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(
                            checkpoint.layersLabel ?? modelsContent.ui.checkpointLayersLabel
                          ),
                        h.dd.class("oa-models-spec-value").children(checkpoint.layers)
                      ),
                      h.div.key("ckpt-nullspace").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(
                            checkpoint.nullspaceLabel ?? modelsContent.ui.checkpointNullspaceLabel
                          ),
                        h.dd.class("oa-models-spec-value").children(checkpoint.nullspace)
                      ),
                      checkpoint.btmh !== undefined && checkpoint.magnet !== undefined
                        ? h.div.key("ckpt-torrent").class("oa-models-spec-row").children(
                            h.dt
                              .class("oa-models-spec-label")
                              .children(modelsContent.ui.checkpointTorrentLabel),
                            h.dd
                              .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                              .children(
                                h.code
                                  .class("oa-models-code-pill")
                                  .attrs({
                                    title: checkpoint.repoBtmh ?? checkpoint.btmh,
                                    "data-testid": "model-checkpoint-btmh"
                                  })
                                  .children(shortBtmh(checkpoint.btmh)),
                                CopyButton(h, {
                                  key: `copy-ckpt-magnet-${entry.slug}`,
                                  props: {
                                    copyValue: checkpoint.magnet,
                                    label: modelsContent.ui.checkpointCopyMagnetLabel,
                                    copiedLabel: modelsContent.ui.swarmCopiedLabel,
                                    size: "sm",
                                    variant: "outline",
                                    ariaLabel: "Copy BEP 52 magnet",
                                    testId: "model-copy-checkpoint-magnet"
                                  }
                                })
                              )
                          )
                        : null
                    ),
                    h.div.class("oa-models-actions").children(
                      h.a
                        .class("oa-landing-btn-primary")
                        .attrs({
                          href: checkpoint.downloadUrl,
                          target: "_blank",
                          rel: "noopener noreferrer",
                          "data-testid": "model-checkpoint-download"
                        })
                        .children(
                          checkpoint.downloadLabel ?? modelsContent.ui.checkpointDownloadLabel
                        ),
                      checkpoint.seedHref !== undefined
                        ? h.a
                            .class("oa-landing-btn-secondary")
                            .attrs({
                              href: checkpoint.seedHref,
                              "data-native-nav": "true",
                              "data-testid": "model-checkpoint-seed"
                            })
                            .children(checkpoint.seedLabel ?? modelsContent.ui.checkpointSeedLabel)
                        : null,
                      h.a
                        .class("oa-landing-btn-secondary")
                        .attrs({
                          href: checkpoint.reportUrl,
                          target: "_blank",
                          rel: "noopener noreferrer",
                          "data-testid": "model-checkpoint-report"
                        })
                        .children(
                          checkpoint.reportLabel ?? modelsContent.ui.checkpointReportLabel
                        ),
                      h.a
                        .class("oa-dl-meta-link")
                        .attrs({
                          href: checkpoint.repoUrl,
                          target: "_blank",
                          rel: "noopener noreferrer",
                          "data-testid": "model-checkpoint-repo"
                        })
                        .children(modelsContent.ui.checkpointRepoLabel)
                    )
                  )
              : null,
            isPq4a
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "pq4a-surgery-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(modelsContent.ui.surgeryHeading),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 0 0 24px" })
                      .children(psionicQwen4Post.secondParagraph),
                    h.div
                      .attrs({ style: "max-width: 720px; margin-bottom: 28px" })
                      .children(
                        BlogFigure(h, {
                          testId: "pq4a-layer-diagram",
                          children: renderLayerSurgeryDiagram(h)
                        })
                      ),
                    h.ul
                      .attrs({
                        style:
                          "display: flex; flex-direction: column; gap: 14px; max-width: 720px; margin: 0; padding-left: 20px; color: var(--oa-ink-body); font-size: 14px; line-height: 22px"
                      })
                      .children(
                        ...psionicQwen4Post.bullets.map((item, idx) =>
                          h.li.key(`pq4a-b-${idx}`).children(
                            h.strong
                              .attrs({ style: "color: var(--oa-ink-primary); font-weight: 500" })
                              .children(`${item.lead} `),
                            item.body
                          )
                        )
                      )
                  )
              : null,
            isZealot
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "zealot-architecture-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(zealotGateCard.architectureHeading),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 0 0 24px" })
                      .children(zealotGateCard.architectureIntro),
                    h.div
                      .attrs({ style: "max-width: 720px; margin-bottom: 28px" })
                      .children(
                        BlogFigure(h, {
                          testId: "zealot-architecture-diagram",
                          children: renderZealotArchitectureDiagram(h)
                        })
                      ),
                    h.ul
                      .attrs({
                        style:
                          "display: flex; flex-direction: column; gap: 14px; max-width: 720px; margin: 0; padding-left: 20px; color: var(--oa-ink-body); font-size: 14px; line-height: 22px"
                      })
                      .children(
                        ...zealotGateCard.bullets.map((item, idx) =>
                          h.li.key(`zealot-b-${idx}`).children(
                            h.strong
                              .attrs({ style: "color: var(--oa-ink-primary); font-weight: 500" })
                              .children(`${item.lead} `),
                            item.body
                          )
                        )
                      )
                  )
              : null,
            benchmarks !== null
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "model-benchmarks-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(modelsContent.ui.benchmarksHeading),
                    isPq4a
                      ? h.div.children(
                          h.p
                            .class("oa-models-detail-body")
                            .attrs({ style: "margin: 0 0 24px" })
                            .children(psionicQwen4Post.benchmarksIntro),
                          h.div
                            .attrs({ style: "max-width: 720px; margin-bottom: 28px" })
                            .children(
                              BlogFigure(h, {
                                caption: psionicQwen4Post.benchmarkChart.caption,
                                testId: "pq4a-benchmarks-chart",
                                children: renderBenchmarkChart(h)
                              })
                            )
                        )
                      : null,
                    isZealot
                      ? h.div.children(
                          h.p
                            .class("oa-models-detail-body")
                            .attrs({ style: "margin: 0 0 24px" })
                            .children(zealotGateCard.benchmarksIntro),
                          h.div
                            .attrs({ style: "max-width: 720px; margin-bottom: 28px" })
                            .children(
                              BlogFigure(h, {
                                caption: zealotGateCard.benchmarkChart.caption,
                                testId: "zealot-benchmarks-chart",
                                children: renderZealotBenchmarkChart(h)
                              })
                            )
                        )
                      : null,
                    h.div.class("oa-models-table-wrap").children(
                      h.table.class("oa-models-table").children(
                        h.thead.children(
                          h.tr.children(
                            ...benchmarks.columns.map((col) =>
                              h.th
                                .key(col.label)
                                .attrs({
                                  "data-align": "align" in col ? col.align : undefined,
                                  "data-highlight":
                                    "highlight" in col && col.highlight === true ? "true" : undefined
                                })
                                .children(col.label)
                            )
                          )
                        ),
                        h.tbody.children(
                          ...benchmarks.rows.map((row, rowIdx) =>
                            h.tr.key(`b-${rowIdx}`).children(
                              ...row.map((cell, colIdx) => {
                                const col = benchmarks.columns[colIdx]
                                return h.td
                                  .key(`b-${rowIdx}-${colIdx}`)
                                  .attrs({
                                    "data-align": col && "align" in col ? col.align : undefined,
                                    "data-highlight":
                                      col && "highlight" in col && col.highlight === true
                                        ? "true"
                                        : undefined
                                  })
                                  .children(cell)
                              })
                            )
                          )
                        )
                      )
                    )
                  )
              : null,
            isPq4a
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "pq4a-leaderboard-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(psionicQwen4Post.leaderboardHeading),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 0 0 20px" })
                      .children(psionicQwen4Post.leaderboardIntro),
                    renderLeaderboardTable(h, "pq4a-benchmarks-table")
                  )
              : null,
            isZealot
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "zealot-rungs-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(zealotGateCard.rungsHeading),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 0 0 20px" })
                      .children(zealotGateCard.rungsIntro),
                    renderZealotRungTable(h, "zealot-rungs-table")
                  )
              : null,
            isZealot
              ? h.section
                  .class("oa-models-section")
                  .attrs({ id: "cartridges", "data-testid": "zealot-cartridges-section" })
                  .children(
                    h.h2
                      .class("oa-models-section-heading")
                      .children(zealotGateCard.cartridgesHeading),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 0 0 20px" })
                      .children(zealotGateCard.cartridgesIntro),
                    renderZealotCartridgesTable(h, "zealot-cartridges-table"),
                    h.p
                      .class("oa-models-detail-body")
                      .attrs({ style: "margin: 20px 0 0" })
                      .children(
                        h.strong
                          .attrs({ style: "color: var(--oa-ink-primary); font-weight: 500" })
                          .children(`${zealotGateCard.cartridgesSuperpositionLead} `),
                        zealotGateCard.cartridgesSuperpositionBody
                      ),
                    h.div.class("oa-models-actions").children(
                      ...zealotGateCard.cartridgesLinks.map((link) =>
                        ExternalLink(h, {
                          key: link.label,
                          href: link.href,
                          className: "oa-landing-btn-secondary",
                          children: link.label
                        })
                      )
                    )
                  )
              : null,
            swarm !== null && resolvedBtmh !== null
              ? h.section
                  .class("oa-models-section")
                  .attrs({ "data-testid": "model-pirateface-strip" })
                  .children(
                    h.div.class("flex flex-wrap items-center justify-between gap-3 mb-5").children(
                      h.div.class("inline-flex items-center gap-2").children(
                        RingGlyph(h, {
                          state: "semantic",
                          tone: "ok",
                          size: 10,
                          label: "Verified"
                        }),
                        h.h2
                          .class("oa-models-section-heading m-0")
                          .children(modelsContent.ui.swarmHeading)
                      ),
                      h.a
                        .class("oa-dl-meta-link")
                        .attrs({ href: "/swarm", "data-testid": "model-swarm-link" })
                        .children("Open swarm")
                    ),
                    h.dl.class("oa-models-spec-list").children(
                      h.div.key("bep52-root").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(modelsContent.ui.swarmRootLabel),
                        h.dd
                          .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                          .children(
                            h.code
                              .class("oa-models-code-pill")
                              .attrs({
                                title: resolvedBtmh,
                                "data-testid": "model-bep52-btmh"
                              })
                              .children(shortBtmh(resolvedBtmh)),
                            CopyButton(h, {
                              key: `copy-btmh-${entry.slug}`,
                              props: {
                                copyValue: resolvedBtmh,
                                label: modelsContent.ui.swarmCopyLabel,
                                copiedLabel: modelsContent.ui.swarmCopiedLabel,
                                size: "sm",
                                variant: "outline",
                                ariaLabel: "Copy BEP 52 root",
                                testId: "model-copy-btmh"
                              }
                            })
                          )
                      ),
                      h.div.key("swarm-status").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(modelsContent.ui.swarmStatusLabel),
                        h.dd
                          .class("oa-models-spec-value inline-flex items-center gap-2")
                          .attrs({ "data-testid": "model-swarm-seeders" })
                          .children(
                            RingGlyph(h, {
                              state:
                                resolvedListed !== false &&
                                resolvedSeeders !== null &&
                                resolvedSeeders > 0
                                  ? "semantic"
                                  : "idle",
                              tone: "ok",
                              size: 10,
                              decorative: true
                            }),
                            h.span(formatSeederStatus(resolvedSeeders, resolvedListed))
                          )
                      ),
                      h.div.key("swarm-artifact").class("oa-models-spec-row").children(
                        h.dt
                          .class("oa-models-spec-label")
                          .children(modelsContent.ui.swarmArtifactLabel),
                        h.dd
                          .class("oa-models-spec-value flex flex-wrap items-center gap-2")
                          .children(
                            h.code.class("oa-models-code-pill").children(swarm.fileName),
                            h.span
                              .class("text-[13px] text-[var(--oa-ink-muted)]")
                              .children(swarm.sizeLabel)
                          )
                      )
                    ),
                    h.div.class("oa-models-actions").children(
                      h.a
                        .class("oa-landing-btn-secondary")
                        .attrs({
                          href: swarm.playgroundHref,
                          "data-testid": "model-swarm-playground-cta"
                        })
                        .children(
                          swarm.primaryActionLabel ?? modelsContent.ui.tryPlaygroundLabel
                        ),
                      h.a
                        .class("oa-landing-btn-secondary")
                        .attrs({
                          href: swarm.seedHref,
                          "data-native-nav": "true",
                          "data-testid": "model-swarm-seed-cta"
                        })
                        .children(modelsContent.ui.seedDesktopLabel),
                      h.a
                        .class("oa-dl-meta-link")
                        .attrs({
                          href: "/download",
                          "data-testid": "model-swarm-download-link"
                        })
                        .children(modelsContent.ui.downloadDesktopLabel)
                    )
                  )
              : null,
            activeGuide !== null
              ? h.section
                  .class("oa-models-section")
                  .attrs({
                    id: "stream-and-seed",
                    "data-testid": "model-stream-seed-section"
                  })
                  .children(
                    h.div.class("flex flex-wrap items-center justify-between gap-3 mb-5").children(
                      h.h2
                        .class("oa-models-section-heading m-0")
                        .children(modelsContent.ui.streamAndSeedHeading),
                      SegmentedControl(h, {
                        key: `model-stream-seed-tabs-${entry.slug}`,
                        value: activeGuide.id,
                        ariaLabel: modelsContent.ui.streamAndSeedHeading,
                        size: "sm",
                        pill: true,
                        testId: "model-stream-seed-tabs",
                        options: streamAndSeedGuides.map((g) => ({
                          value: g.id,
                          label: g.label
                        })),
                        onChange: (value) =>
                          ModelDetailMessage.SelectedGuide({ guideId: value })
                      })
                    ),
                    CodeBlock(h, {
                      code: activeGuide.code,
                      language: activeGuide.language,
                      keyPrefix: `model-stream-seed-${entry.slug}-${activeGuide.id}`,
                      showCopyButton: true
                    })
                  )
              : null,
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.specsHeading),
              h.dl.class("oa-models-spec-list").children(
                ...entry.specs.map((spec) =>
                  h.div.key(spec.label).class("oa-models-spec-row").children(
                    h.dt.class("oa-models-spec-label").children(spec.label),
                    h.dd.class("oa-models-spec-value").children(
                      "mono" in spec && spec.mono === true
                        ? h.code.class("oa-models-code-pill").children(spec.value)
                        : spec.value
                    )
                  )
                )
              )
            ),
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.usageHeading),
              CodeBlock(h, {
                code: entry.usage.code,
                language: entry.usage.language,
                keyPrefix: `model-usage-${entry.slug}`,
                showCopyButton: true
              })
            ),
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.variantsHeading),
              h.div.class("oa-models-table-wrap").children(
                h.table.class("oa-models-table").children(
                  h.thead.children(
                    h.tr.children(
                      ...entry.variants.columns.map((col) => h.th.key(col).children(col))
                    )
                  ),
                  h.tbody.children(
                    ...entry.variants.rows.map((row, rowIdx) =>
                      h.tr.key(`v-${rowIdx}`).children(
                        ...row.map((cell, colIdx) =>
                          h.td.key(`v-${rowIdx}-${colIdx}`).children(
                            colIdx === 0
                              ? h.code.class("oa-models-code-pill").children(cell)
                              : cell
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        ),
        footer
      )
  }
})
