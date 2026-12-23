import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { InlinePair } from "../InlinePair.ts"
import { RingGlyph } from "../RingGlyph.ts"

export const shortenPubkey = (pubkey: string): string => {
  const trimmed = pubkey.trim()
  if (trimmed.length <= 14) return trimmed
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`
}

export const formatUsdCredits = (centsOrFormatted: number | string): string => {
  if (typeof centsOrFormatted === "string") {
    const trimmed = centsOrFormatted.trim()
    return trimmed.startsWith("$") ? trimmed : `$${trimmed}`
  }
  const dollars = Number.isFinite(centsOrFormatted) ? centsOrFormatted / 100 : 0
  return `$${dollars.toFixed(2)}`
}

// ---------------------------------------------------------------------------
// ArcadeChannelItem
// ---------------------------------------------------------------------------

export interface ArcadeChannelItemOptions<Msg> {
  readonly key?: string | undefined
  readonly name: string
  readonly author?: string | undefined
  readonly preview?: string | undefined
  readonly timestamp?: string | undefined
  readonly unread?: boolean | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeChannelItem = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeChannelItemOptions<Msg>
) => {
  const cls = options.className
    ? `oa-arcade-channel-item ${options.className}`
    : "oa-arcade-channel-item"

  const inner = [
    h.span
      .class("oa-arcade-avatar")
      .attr("aria-hidden", "true")
      .children(Icon(h, { name: "message-square", size: 16 })),
    h.div.class("oa-arcade-channel-main").children(
      h.div.class("oa-arcade-channel-top").children(
        h.span.class("oa-arcade-channel-name").children(options.name),
        h.span.class("oa-arcade-channel-meta").children(
          options.unread
            ? RingGlyph(h, { state: "semantic", tone: "info", size: 10, label: "Unread" })
            : null,
          options.timestamp !== undefined
            ? h.span.class("oa-arcade-channel-time").children(options.timestamp)
            : null
        )
      ),
      options.author !== undefined
        ? h.span.class("oa-arcade-channel-author").children(options.author)
        : null,
      options.preview !== undefined
        ? h.p.class("oa-arcade-channel-preview").children(options.preview)
        : null
    )
  ]

  if (options.onClick !== undefined) {
    const btn = h.button
      .class(cls)
      .attrs({ type: "button", "data-testid": options.testId })
      .on("click", options.onClick)
      .children(...inner)
    return options.key !== undefined ? btn.key(options.key) : btn
  }

  const row = h.div.class(cls).attrs({ "data-testid": options.testId }).children(...inner)
  return options.key !== undefined ? row.key(options.key) : row
}

// ---------------------------------------------------------------------------
// ArcadeContactItem & ArcadeContactPicker
// ---------------------------------------------------------------------------

export interface ArcadeContactEntry {
  readonly id: string
  readonly name: string
  readonly pubkey: string
}

export interface ArcadeContactItemOptions<Msg> {
  readonly key?: string | undefined
  readonly name: string
  readonly pubkey: string
  readonly selected?: boolean | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeContactItem = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeContactItemOptions<Msg>
) => {
  const cls = options.className
    ? `oa-arcade-contact-item ${options.className}`
    : "oa-arcade-contact-item"

  const inner = [
    h.span
      .class("oa-arcade-avatar")
      .attr("aria-hidden", "true")
      .children(Icon(h, { name: "user", size: 16 })),
    h.div.class("oa-arcade-contact-meta").children(
      h.span.class("oa-arcade-contact-name").children(options.name),
      h.code.class("oa-arcade-contact-key").children(shortenPubkey(options.pubkey))
    ),
    options.selected
      ? h.span
          .class("oa-arcade-contact-check")
          .attr("aria-hidden", "true")
          .children(Icon(h, { name: "check-circle", size: 16 }))
      : null
  ]

  if (options.onClick !== undefined) {
    const btn = h.button
      .class(cls)
      .attrs({
        type: "button",
        "aria-pressed": options.selected !== undefined ? (options.selected ? "true" : "false") : undefined,
        "data-selected": options.selected ? "true" : "false",
        "data-testid": options.testId
      })
      .on("click", options.onClick)
      .children(...inner)
    return options.key !== undefined ? btn.key(options.key) : btn
  }

  const row = h.div
    .class(cls)
    .attrs({
      "data-selected": options.selected ? "true" : "false",
      "data-testid": options.testId
    })
    .children(...inner)
  return options.key !== undefined ? row.key(options.key) : row
}

export interface ArcadeContactPickerOptions<Msg> {
  readonly key?: string | undefined
  readonly contacts: ReadonlyArray<ArcadeContactEntry>
  readonly selectedIds: ReadonlyArray<string>
  readonly onToggle: (id: string) => Msg
  readonly emptyText?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeContactPicker = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeContactPickerOptions<Msg>
) => {
  const selectedSet = new Set(options.selectedIds)
  const cls = options.className
    ? `oa-arcade-contact-picker ${options.className}`
    : "oa-arcade-contact-picker"

  const node = h.div
    .class(cls)
    .attrs({ role: "group", "aria-label": "Contacts", "data-testid": options.testId })
    .children(
      options.contacts.length === 0
        ? h.p.class("oa-arcade-contact-empty").children(options.emptyText ?? "No contacts")
        : options.contacts.map((contact) =>
            ArcadeContactItem(h, {
              key: contact.id,
              name: contact.name,
              pubkey: contact.pubkey,
              selected: selectedSet.has(contact.id),
              onClick: options.onToggle(contact.id),
              testId: options.testId ? `${options.testId}-${contact.id}` : undefined
            })
          )
    )
  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeDirectMessageItem & ArcadeReply
// ---------------------------------------------------------------------------

export interface ArcadeDirectMessageItemOptions<Msg> {
  readonly key?: string | undefined
  readonly name: string
  readonly content: string
  readonly timestamp?: string | undefined
  readonly isSelf?: boolean | undefined
  readonly onClick?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeDirectMessageItem = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeDirectMessageItemOptions<Msg>
) =>
  ArcadeChannelItem(h, {
    key: options.key,
    name: options.isSelf ? `${options.name} (you)` : options.name,
    preview: options.content,
    timestamp: options.timestamp,
    onClick: options.onClick,
    className: options.className,
    testId: options.testId
  })

export interface ArcadeReplyOptions {
  readonly key?: string | undefined
  readonly author: string
  readonly content: string
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeReply = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeReplyOptions
) => {
  const cls = options.className ? `oa-arcade-reply ${options.className}` : "oa-arcade-reply"
  const node = h.blockquote
    .class(cls)
    .attrs({ "data-testid": options.testId })
    .children(
      h.span.class("oa-arcade-reply-author").children(options.author),
      h.p.class("oa-arcade-reply-text").children(options.content)
    )
  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeLinkPreview
// ---------------------------------------------------------------------------

export interface ArcadeLinkPreviewOptions {
  readonly key?: string | undefined
  readonly url: string
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly imageUrl?: string | undefined
  readonly status?: "ready" | "loading" | "error" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const extractHostname = (rawUrl: string): string => {
  try {
    return new URL(rawUrl).hostname
  } catch {
    return rawUrl
  }
}

export const ArcadeLinkPreview = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeLinkPreviewOptions
) => {
  const status = options.status ?? "ready"
  const hostname = extractHostname(options.url)
  const cls = options.className
    ? `oa-arcade-link-preview ${options.className}`
    : "oa-arcade-link-preview"

  const node = h.div
    .class(cls)
    .attrs({ "data-status": status, "data-testid": options.testId })
    .children(
      status === "loading"
        ? h.p.class("oa-arcade-link-state").children("Loading preview")
        : status === "error"
          ? h.p.class("oa-arcade-link-state").children("Preview unavailable")
          : h.a
              .class("oa-arcade-link-card")
              .attrs({
                href: options.url,
                target: "_blank",
                rel: "noopener noreferrer"
              })
              .children(
                options.imageUrl !== undefined
                  ? h.img.class("oa-arcade-link-img").attrs({
                      src: options.imageUrl,
                      alt: options.title ?? hostname,
                      loading: "lazy"
                    })
                  : null,
                h.div.class("oa-arcade-link-body").children(
                  h.span.class("oa-arcade-link-title").children(options.title ?? hostname),
                  options.description !== undefined
                    ? h.p.class("oa-arcade-link-desc").children(options.description)
                    : null,
                  h.span.class("oa-arcade-link-domain").children(hostname)
                )
              )
    )
  return options.key !== undefined ? node.key(options.key) : node
}

// ---------------------------------------------------------------------------
// ArcadeListingCard & ArcadeOfferCard (USD credits only per v1.0 contract)
// ---------------------------------------------------------------------------

export interface ArcadeListingCardOptions<Msg> {
  readonly key?: string | undefined
  readonly action: string
  readonly item: string
  readonly priceUsd: number | string
  readonly minUsd?: number | string | undefined
  readonly expires?: string | undefined
  readonly onSelect?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeListingCard = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeListingCardOptions<Msg>
) => {
  const priceText = formatUsdCredits(options.priceUsd)
  const minText = options.minUsd !== undefined ? formatUsdCredits(options.minUsd) : undefined
  const cls = options.className
    ? `oa-arcade-listing ${options.className}`
    : "oa-arcade-listing"

  const rows = [
    h.div.class("oa-arcade-listing-head").children(
      InlinePair(h, { primary: options.item, muted: options.action }),
      h.span.class("oa-arcade-listing-price").children(priceText)
    ),
    h.div.class("oa-arcade-listing-meta").children(
      minText !== undefined ? InlinePair(h, { primary: "Min", muted: minText }) : null,
      options.expires !== undefined
        ? InlinePair(h, { primary: "Expires", muted: options.expires })
        : null
    )
  ]

  if (options.onSelect !== undefined) {
    const btn = h.button
      .class(cls)
      .attrs({ type: "button", "data-testid": options.testId })
      .on("click", options.onSelect)
      .children(...rows)
    return options.key !== undefined ? btn.key(options.key) : btn
  }

  const card = h.article.class(cls).attrs({ "data-testid": options.testId }).children(...rows)
  return options.key !== undefined ? card.key(options.key) : card
}

export interface ArcadeOfferCardOptions<Msg> {
  readonly key?: string | undefined
  readonly summary: string
  readonly amountUsd: number | string
  readonly expires?: string | undefined
  readonly status?: "open" | "accepted" | "expired" | undefined
  readonly onAccept?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ArcadeOfferCard = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeOfferCardOptions<Msg>
) => {
  const status = options.status ?? "open"
  const tone = status === "accepted" ? "ok" : status === "expired" ? "alert" : "info"
  const cls = options.className ? `oa-arcade-offer ${options.className}` : "oa-arcade-offer"

  const node = h.article
    .class(cls)
    .attrs({ "data-status": status, "data-testid": options.testId })
    .children(
      h.div.class("oa-arcade-offer-row").children(
        RingGlyph(h, { state: "semantic", tone, size: 10, label: status }),
        InlinePair(h, { primary: options.summary, muted: formatUsdCredits(options.amountUsd) }),
        options.expires !== undefined
          ? h.span.class("oa-arcade-offer-exp").children(options.expires)
          : null,
        options.onAccept !== undefined && status === "open"
          ? h.button
              .class("oa-arcade-offer-accept")
              .attrs({
                type: "button",
                "data-testid": options.testId ? `${options.testId}-accept` : undefined
              })
              .on("click", options.onAccept)
              .children("Accept")
          : null
      )
    )

  return options.key !== undefined ? node.key(options.key) : node
}
