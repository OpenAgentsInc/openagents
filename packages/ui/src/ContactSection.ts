import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"

/**
 * Reusable Darklit v2 Contact Section primitives inspired by Tailwind Plus
 * Contact Sections:
 *   - `ContactForm` (accessible controlled form with topic/scale options, privacy link, and receipt state)
 *   - `ContactSection` (`"centered"`, `"split"`, and `"testimonial"` layouts)
 *   - `ContactDirectory` (`"grid"`, `"columns"`, and `"channels"` layouts)
 */

export type ContactFieldName =
  | "firstName"
  | "lastName"
  | "company"
  | "email"
  | "topic"
  | "scale"
  | "message"

export interface ContactFormValues {
  readonly firstName?: string | undefined
  readonly lastName?: string | undefined
  readonly company?: string | undefined
  readonly email?: string | undefined
  readonly topic?: string | undefined
  readonly scale?: string | undefined
  readonly message?: string | undefined
}

export interface ContactSelectOption {
  readonly value: string
  readonly label: string
}

export interface ContactFormOptions<Msg> {
  readonly values?: ContactFormValues | undefined
  readonly showCompany?: boolean | undefined
  readonly topics?: ReadonlyArray<ContactSelectOption> | undefined
  readonly scaleLabel?: string | undefined
  readonly scaleOptions?: ReadonlyArray<ContactSelectOption> | undefined
  readonly privacyHref?: string | undefined
  readonly submitLabel?: string | undefined
  readonly status?: "idle" | "submitting" | "submitted" | "error" | undefined
  readonly errorMessage?: string | undefined
  readonly receiptId?: string | undefined
  readonly submittedHeading?: string | undefined
  readonly submittedMessage?: string | undefined
  readonly onFieldChange?: ((field: ContactFieldName, value: string) => Msg) | undefined
  readonly onSubmit?: Msg | undefined
  readonly onReset?: Msg | undefined
  readonly testId?: string | undefined
}

export interface ContactDetailItem {
  readonly icon: IconName
  readonly label: string
  readonly value: string
  readonly href?: string | undefined
}

export interface ContactTestimonial {
  readonly quote: string
  readonly author: string
  readonly role: string
}

export interface ContactSectionOptions<Msg> {
  /** Layout variant: `"centered"`, `"split"`, or `"testimonial"`. */
  readonly variant?: "centered" | "split" | "testimonial" | undefined
  readonly eyebrow?: string | undefined
  readonly heading: string
  readonly subhead?: string | undefined
  readonly details?: ReadonlyArray<ContactDetailItem> | undefined
  readonly testimonial?: ContactTestimonial | undefined
  readonly form: ContactFormOptions<Msg>
  readonly testId?: string | undefined
}

export interface ContactDirectoryItem {
  readonly title: string
  readonly detail: string
  readonly meta?: string | undefined
  readonly icon?: IconName | undefined
  readonly actionLabel?: string | undefined
  readonly href?: string | undefined
}

export interface ContactDirectoryOptions<Msg> {
  /** Layout variant: `"grid"` (side-by-side 2×2 cards), `"columns"` (4-col hairline strip), or `"channels"` (centered icon rows). */
  readonly variant?: "grid" | "columns" | "channels" | undefined
  readonly heading: string
  readonly subhead?: string | undefined
  readonly items: ReadonlyArray<ContactDirectoryItem>
  readonly onSelect?: ((title: string) => Msg) | undefined
  readonly testId?: string | undefined
}

const bindInput = <Msg>(
  el: ReturnType<Html.H<Msg>["input"]["class"]>,
  field: ContactFieldName,
  onFieldChange: ((field: ContactFieldName, value: string) => Msg) | undefined
) => (onFieldChange !== undefined ? el.on("input", (event) => onFieldChange(field, event.value)) : el)

const bindTextarea = <Msg>(
  el: ReturnType<Html.H<Msg>["textarea"]["class"]>,
  field: ContactFieldName,
  onFieldChange: ((field: ContactFieldName, value: string) => Msg) | undefined
) => (onFieldChange !== undefined ? el.on("input", (event) => onFieldChange(field, event.value)) : el)

const bindSelect = <Msg>(
  el: ReturnType<Html.H<Msg>["select"]["class"]>,
  field: ContactFieldName,
  onFieldChange: ((field: ContactFieldName, value: string) => Msg) | undefined
) => (onFieldChange !== undefined ? el.on("change", (event) => onFieldChange(field, event.value)) : el)

export const ContactForm = <Msg>(h: Html.H<Msg>, options: ContactFormOptions<Msg>) => {
  const values = options.values ?? {}
  const status = options.status ?? "idle"

  if (status === "submitted") {
    const resetBtn =
      options.onReset !== undefined
        ? h.button
            .class("oa-contact-reset")
            .attrs({ type: "button", "data-testid": "contact-reset" })
            .on("click", options.onReset)
            .children("Send another")
        : null

    return h.div
      .class("oa-contact-receipt")
      .attrs({ role: "status", "data-testid": options.testId ?? "contact-receipt" })
      .children(
        Icon(h, { name: "check-circle", size: 20, className: "oa-contact-receipt-icon" }),
        h.h3.class("oa-contact-receipt-title").children(options.submittedHeading ?? "Message received"),
        h.p
          .class("oa-contact-receipt-body")
          .children(options.submittedMessage ?? "We logged your note and will follow up shortly."),
        options.receiptId !== undefined
          ? h.p.class("oa-contact-receipt-id").children(`Reference ${options.receiptId}`)
          : null,
        resetBtn
      )
  }

  const formBase = h.form
    .class("oa-contact-form")
    .attrs({
      novalidate: "true",
      "data-status": status,
      "data-testid": options.testId ?? "contact-form"
    })

  const formEl =
    options.onSubmit !== undefined
      ? formBase.on("submit", options.onSubmit)
      : formBase

  const firstNameInput = bindInput(
    h.input.class("oa-contact-input").attrs({
      id: "oa-contact-first-name",
      name: "firstName",
      type: "text",
      autocomplete: "given-name",
      required: "",
      value: values.firstName ?? "",
      "data-testid": "contact-first-name"
    }),
    "firstName",
    options.onFieldChange
  )

  const lastNameInput = bindInput(
    h.input.class("oa-contact-input").attrs({
      id: "oa-contact-last-name",
      name: "lastName",
      type: "text",
      autocomplete: "family-name",
      value: values.lastName ?? "",
      "data-testid": "contact-last-name"
    }),
    "lastName",
    options.onFieldChange
  )

  const emailInput = bindInput(
    h.input.class("oa-contact-input").attrs({
      id: "oa-contact-email",
      name: "email",
      type: "email",
      autocomplete: "email",
      required: "",
      value: values.email ?? "",
      "data-testid": "contact-email"
    }),
    "email",
    options.onFieldChange
  )

  const companyField =
    options.showCompany === true
      ? h.div.class("oa-contact-field").children(
          h.label.class("oa-contact-label").attrs({ for: "oa-contact-company" }).children("Company"),
          bindInput(
            h.input.class("oa-contact-input").attrs({
              id: "oa-contact-company",
              name: "company",
              type: "text",
              autocomplete: "organization",
              value: values.company ?? "",
              "data-testid": "contact-company"
            }),
            "company",
            options.onFieldChange
          )
        )
      : null

  const topicField =
    options.topics !== undefined && options.topics.length > 0
      ? h.div.class("oa-contact-field").children(
          h.label.class("oa-contact-label").attrs({ for: "oa-contact-topic" }).children("Topic"),
          bindSelect(
            h.select.class("oa-contact-input oa-contact-select").attrs({
              id: "oa-contact-topic",
              name: "topic",
              value: values.topic ?? options.topics[0]?.value ?? "",
              "data-testid": "contact-topic"
            }),
            "topic",
            options.onFieldChange
          ).children(
            ...options.topics.map((opt) =>
              h.option
                .key(opt.value)
                .attrs({
                  value: opt.value,
                  selected: (values.topic ?? options.topics![0]?.value) === opt.value ? "" : undefined
                })
                .children(opt.label)
            )
          )
        )
      : null

  const scaleField =
    options.scaleOptions !== undefined && options.scaleOptions.length > 0
      ? h.fieldset.class("oa-contact-fieldset").children(
          h.legend.class("oa-contact-label").children(options.scaleLabel ?? "Team size"),
          h.div.class("oa-contact-radio-grid").children(
            ...options.scaleOptions.map((opt) => {
              const checked = (values.scale ?? options.scaleOptions![0]?.value) === opt.value
              const radio = h.input.class("oa-contact-radio-input").attrs({
                type: "radio",
                name: "scale",
                value: opt.value,
                checked: checked ? "" : undefined
              })
              return h.label
                .key(opt.value)
                .class("oa-contact-radio")
                .attrs({ "data-checked": checked ? "true" : "false" })
                .children(
                  options.onFieldChange !== undefined
                    ? radio.on("change", () => options.onFieldChange!("scale", opt.value))
                    : radio,
                  h.span(opt.label)
                )
            })
          )
        )
      : null

  const messageInput = bindTextarea(
    h.textarea.class("oa-contact-input oa-contact-textarea").attrs({
      id: "oa-contact-message",
      name: "message",
      rows: "4",
      required: "",
      value: values.message ?? "",
      "data-testid": "contact-message"
    }),
    "message",
    options.onFieldChange
  )

  const errorBanner =
    status === "error" && options.errorMessage !== undefined
      ? h.p.class("oa-contact-error").attrs({ role: "alert" }).children(options.errorMessage)
      : null

  const privacyNote =
    options.privacyHref !== undefined
      ? h.p.class("oa-contact-privacy").children(
          h.span("Protected under our "),
          h.a.class("oa-contact-privacy-link").attrs({ href: options.privacyHref, "data-native-nav": "true" }).children("Privacy Policy"),
          h.span(".")
        )
      : null

  return formEl.children(
    h.div.class("oa-contact-row").children(
      h.div.class("oa-contact-field").children(
        h.label.class("oa-contact-label").attrs({ for: "oa-contact-first-name" }).children("First name"),
        firstNameInput
      ),
      h.div.class("oa-contact-field").children(
        h.label.class("oa-contact-label").attrs({ for: "oa-contact-last-name" }).children("Last name"),
        lastNameInput
      )
    ),
    companyField,
    h.div.class("oa-contact-field").children(
      h.label.class("oa-contact-label").attrs({ for: "oa-contact-email" }).children("Email"),
      emailInput
    ),
    topicField,
    scaleField,
    h.div.class("oa-contact-field").children(
      h.label.class("oa-contact-label").attrs({ for: "oa-contact-message" }).children("Message"),
      messageInput
    ),
    errorBanner,
    h.div.class("oa-contact-submit-row").children(
      h.button
        .class("oa-contact-submit")
        .attrs({
          type: "submit",
          disabled: status === "submitting" ? "" : undefined,
          "data-testid": "contact-submit"
        })
        .children(status === "submitting" ? "Sending..." : (options.submitLabel ?? "Send message")),
      privacyNote
    )
  )
}

export const ContactSection = <Msg>(h: Html.H<Msg>, options: ContactSectionOptions<Msg>) => {
  const variant = options.variant ?? "centered"

  const header = h.div.class("oa-contact-header").children(
    options.eyebrow !== undefined ? h.p.class("oa-contact-eyebrow").children(options.eyebrow) : null,
    h.h2.class("oa-contact-heading").children(options.heading),
    options.subhead !== undefined ? h.p.class("oa-contact-subhead").children(options.subhead) : null
  )

  if (variant === "centered") {
    return h.section
      .class("oa-contact-section")
      .attrs({ "data-variant": "centered", "data-testid": options.testId })
      .children(header, h.div.class("oa-contact-centered-card").children(ContactForm(h, options.form)))
  }

  if (variant === "testimonial") {
    const quoteBlock =
      options.testimonial !== undefined
        ? h.figure.class("oa-contact-quote").children(
            h.blockquote.class("oa-contact-quote-text").children(`“${options.testimonial.quote}”`),
            h.figcaption.class("oa-contact-quote-meta").children(
              h.span.class("oa-contact-quote-author").children(options.testimonial.author),
              h.span.class("oa-contact-quote-role").children(options.testimonial.role)
            )
          )
        : null

    return h.section
      .class("oa-contact-section")
      .attrs({ "data-variant": "testimonial", "data-testid": options.testId })
      .children(
        header,
        h.div.class("oa-contact-split-grid").children(
          h.div.class("oa-contact-form-panel").children(ContactForm(h, options.form)),
          quoteBlock
        )
      )
  }

  const detailsList =
    options.details !== undefined && options.details.length > 0
      ? h.dl.class("oa-contact-details").children(
          ...options.details.map((item) =>
            h.div.key(item.label).class("oa-contact-detail").children(
              h.dt.class("oa-contact-detail-term").children(
                Icon(h, { name: item.icon, size: 16, className: "oa-contact-detail-icon" }),
                h.span(item.label)
              ),
              h.dd.class("oa-contact-detail-val").children(
                item.href !== undefined
                  ? h.a.class("oa-contact-detail-link").attrs({ href: item.href }).children(item.value)
                  : item.value
              )
            )
          )
        )
      : null

  return h.section
    .class("oa-contact-section")
    .attrs({ "data-variant": "split", "data-testid": options.testId })
    .children(
      h.div.class("oa-contact-split-grid").children(
        h.div.class("oa-contact-info-panel").children(header, detailsList),
        h.div.class("oa-contact-form-panel").children(ContactForm(h, options.form))
      )
    )
}

export const ContactDirectory = <Msg>(h: Html.H<Msg>, options: ContactDirectoryOptions<Msg>) => {
  const variant = options.variant ?? "grid"

  const header = h.div.class("oa-contact-header").children(
    h.h2.class("oa-contact-heading").children(options.heading),
    options.subhead !== undefined ? h.p.class("oa-contact-subhead").children(options.subhead) : null
  )

  const renderAction = (item: ContactDirectoryItem) => {
    if (item.actionLabel === undefined) return null
    const content = [
      h.span(item.actionLabel),
      Icon(h, { name: "arrow-right", size: 14, className: "oa-contact-dir-arrow" })
    ]
    if (item.href !== undefined) {
      const link = h.a.class("oa-contact-dir-action").attrs({ href: item.href })
      return (options.onSelect !== undefined ? link.on("click", options.onSelect(item.title)) : link).children(...content)
    }
    const btn = h.button.class("oa-contact-dir-action").attrs({ type: "button" })
    return (options.onSelect !== undefined ? btn.on("click", options.onSelect(item.title)) : btn).children(...content)
  }

  if (variant === "channels") {
    return h.section
      .class("oa-contact-directory")
      .attrs({ "data-variant": "channels", "data-testid": options.testId })
      .children(
        header,
        h.div.class("oa-contact-channel-list").children(
          ...options.items.map((item) =>
            h.div.key(item.title).class("oa-contact-channel").children(
              item.icon !== undefined
                ? h.span.class("oa-contact-channel-tile").children(Icon(h, { name: item.icon, size: 16 }))
                : null,
              h.div.class("oa-contact-channel-body").children(
                h.h3.class("oa-contact-dir-title").children(item.title),
                h.p.class("oa-contact-dir-detail").children(item.detail),
                renderAction(item)
              )
            )
          )
        )
      )
  }

  if (variant === "columns") {
    return h.section
      .class("oa-contact-directory")
      .attrs({ "data-variant": "columns", "data-testid": options.testId })
      .children(
        header,
        h.div.class("oa-contact-dir-columns").children(
          ...options.items.map((item) =>
            h.div.key(item.title).class("oa-contact-dir-col").children(
              h.h3.class("oa-contact-dir-title").children(item.title),
              h.p.class("oa-contact-dir-detail").children(item.detail),
              item.meta !== undefined ? h.p.class("oa-contact-dir-meta").children(item.meta) : null
            )
          )
        )
      )
  }

  return h.section
    .class("oa-contact-directory")
    .attrs({ "data-variant": "grid", "data-testid": options.testId })
    .children(
      h.div.class("oa-contact-dir-side").children(
        header,
        h.div.class("oa-contact-dir-grid").children(
          ...options.items.map((item) =>
            h.div.key(item.title).class("oa-contact-dir-card").children(
              h.h3.class("oa-contact-dir-title").children(item.title),
              h.p.class("oa-contact-dir-detail").children(item.detail),
              item.meta !== undefined ? h.p.class("oa-contact-dir-meta").children(item.meta) : null,
              renderAction(item)
            )
          )
        )
      )
    )
}
