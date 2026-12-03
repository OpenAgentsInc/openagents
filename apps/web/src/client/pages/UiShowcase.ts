import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  ActivityGroup,
  Bubble,
  BubbleContent,
  ChainOfThought,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
  Message,
  MessageContent,
  MessageCopyAction,
  MessageFooter,
  Reasoning,
  Suggestions,
  TaskList,
  TerminalBlock
} from "@openagentsinc/ui/ai"
import { UiThemeMode } from "@openagentsinc/ui/contracts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Avatar,
  AvatarGroup,
  Badge,
  Button,
  ButtonLink,
  Card,
  Checkbox,
  CircularProgress,
  CodeBlock,
  CollapsiblePanel,
  CopyButton,
  DatePicker,
  DateRangePicker,
  DateRangeValue,
  EmptyMessage,
  Image,
  Input,
  LoadingDots,
  LoadingIndicator,
  MarkdownView,
  Menu,
  Popover,
  RadioGroup,
  SegmentedControl,
  Select,
  SelectControl,
  ShimmerText,
  Slider,
  Surface,
  Switch,
  TagInput,
  TextLink,
  Textarea,
  Tooltip,
  TransitionBox,
  TransitionGroup
} from "@openagentsinc/ui/primitives"
import { ThemeToggle } from "@openagentsinc/ui/tokens"

export const UiShowcaseProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiShowcaseProps = typeof UiShowcaseProps.Type

export const UiShowcaseEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiShowcaseEvents = typeof UiShowcaseEvents.Type

const UiShowcaseModel = Schema.Struct({
  inputText: Schema.String,
  textareaText: Schema.String,
  checkedA: Schema.Boolean,
  checkedB: Schema.Boolean,
  switchNotifications: Schema.Boolean,
  switchStreaming: Schema.Boolean,
  radioValue: Schema.String,
  segmentValue: Schema.String,
  selectValue: Schema.String,
  sliderValue: Schema.Number,
  tags: Schema.Array(Schema.String),
  selectedDate: Schema.NullOr(Schema.String),
  selectedRange: Schema.NullOr(DateRangeValue),
  lastMenuAction: Schema.String,
  transitionOpen: Schema.Boolean,
  shimmerActive: Schema.Boolean
})

const UiShowcaseMessage = UiSchema.TaggedEnum({
  ClickedToggleTheme: {},
  UpdatedInput: { value: Schema.String },
  ClearedInput: {},
  UpdatedTextarea: { value: Schema.String },
  ToggledCheckA: { checked: Schema.Boolean },
  ToggledCheckB: { checked: Schema.Boolean },
  ToggledNotifications: { checked: Schema.Boolean },
  ToggledStreaming: { checked: Schema.Boolean },
  PickedRadio: { value: Schema.String },
  ChangedSegment: { value: Schema.String },
  PickedSelect: { value: Schema.String },
  MovedSlider: { value: Schema.Number },
  ChangedTags: { tags: Schema.Array(Schema.String) },
  PickedDate: { date: Schema.NullOr(Schema.String) },
  PickedRange: { range: Schema.NullOr(DateRangeValue) },
  PickedMenuAction: { value: Schema.String },
  ToggledTransition: {},
  ToggledShimmer: {}
})

const sampleCode = `import { Button, Badge, Alert } from "../ui/index.ts"

export const StatusBanner = <M>(h: Html.H<M>) =>
  Alert(h, {
    color: "info",
    variant: "soft",
    title: "Pure Effect UI Design System",
    description: "Zero React. 100% @effect/ui + @effect/ui-kit + Tailwind v4."
  })`

const sampleMarkdown = `### Markdown Typography

Renders **bold**, *italic*, \`inline code\`, and structured lists with semantic tokens.

- Full light & dark mode parity
- Accessible keyboard & focus-visible rings
- Clean tables and blockquotes

> Built on Effect v4 and \`@effect/ui\` with zero React runtime.`

const demoImageDataUri =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='120' viewBox='0 0 320 120'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%230285ff'/%3E%3Cstop offset='100%25' stop-color='%23924ff7'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='320' height='120' rx='12' fill='url(%23g)'/%3E%3Ctext x='24' y='68' fill='white' font-family='system-ui' font-size='20' font-weight='600'%3EOpenAgents UI%3C/text%3E%3C/svg%3E"

const ShowcaseSection = <Msg>(
  h: Html.H<Msg>,
  title: string,
  subtitle: string
) =>
  Card(h, { elevation: "secondary", className: "p-5" }).children(
    h.div.class("mb-4").children(
      h.h2.class("heading-sm text-primary").children(title),
      h.p.class("mt-0.5 text-xs text-secondary").children(subtitle)
    )
  )

export const UiShowcase = Html.component({
  name: "UiShowcase",
  props: UiShowcaseProps,
  model: UiShowcaseModel,
  message: UiShowcaseMessage,
  events: UiShowcaseEvents
}).make({
  init: () => ({
    inputText: "OpenAgents",
    textareaText: "Multi-line prompt text styled with semantic tokens.",
    checkedA: true,
    checkedB: false,
    switchNotifications: true,
    switchStreaming: false,
    radioValue: "balanced",
    segmentValue: "preview",
    selectValue: "neon",
    sliderValue: 64,
    tags: ["effect-v4", "ui-kit", "tailwind-v4"],
    selectedDate: "2026-11-28",
    selectedRange: { start: "2026-11-24", end: "2026-11-28" },
    lastMenuAction: "None",
    transitionOpen: true,
    shimmerActive: true
  }),
  update: {
    ClickedToggleTheme: ($) => $.emit(UiShowcaseEvents.RequestedToggleTheme()),
    UpdatedInput: ($, { value }) => $.evolve({ inputText: value }),
    ClearedInput: ($) => $.evolve({ inputText: "" }),
    UpdatedTextarea: ($, { value }) => $.evolve({ textareaText: value }),
    ToggledCheckA: ($, { checked }) => $.evolve({ checkedA: checked }),
    ToggledCheckB: ($, { checked }) => $.evolve({ checkedB: checked }),
    ToggledNotifications: ($, { checked }) => $.evolve({ switchNotifications: checked }),
    ToggledStreaming: ($, { checked }) => $.evolve({ switchStreaming: checked }),
    PickedRadio: ($, { value }) => $.evolve({ radioValue: value }),
    ChangedSegment: ($, { value }) => $.evolve({ segmentValue: value }),
    PickedSelect: ($, { value }) => $.evolve({ selectValue: value }),
    MovedSlider: ($, { value }) => $.evolve({ sliderValue: value }),
    ChangedTags: ($, { tags }) => $.evolve({ tags }),
    PickedDate: ($, { date }) => $.evolve({ selectedDate: date }),
    PickedRange: ($, { range }) => $.evolve({ selectedRange: range }),
    PickedMenuAction: ($, { value }) => $.evolve({ lastMenuAction: value }),
    ToggledTransition: ($) => $.evolve({ transitionOpen: !$.model.transitionOpen }),
    ToggledShimmer: ($) => $.evolve({ shimmerActive: !$.model.shimmerActive })
  },
  view: (h, model) => {
    const theme = h.props.theme
    return h.main
      .attrs({ "data-testid": "ui-showcase" })
      .class("mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-8")
      .children(
        // Hero header
        h.div.class("flex flex-wrap items-center justify-between gap-4 border-b border-default pb-6").children(
          h.div.children(
            h.div.class("mb-2 flex items-center gap-2").children(
              Badge(h, { color: "info", variant: "soft", pill: true, children: "Design System" }),
              Badge(h, { color: "success", variant: "outline", pill: true, children: "Zero React" })
            ),
            h.h1.class("heading-xl text-primary").children("OpenAgents UI System"),
            h.p.class("mt-1 text-sm text-secondary").children(
              "Complete semantic token foundation and @effect/ui + @effect/ui-kit component library."
            )
          ),
          h.div.class("flex items-center gap-2").children(
            ButtonLink(h, {
              href: "/ui/composer",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [
                Icon(h, { name: "sparkles", size: 14 }),
                h.span("OA Composer")
              ]
            }),
            ButtonLink(h, {
              href: "/ui/desktop-kit",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "showcase-desktop-kit-link" },
              children: [
                Icon(h, { name: "monitor", size: 14 }),
                h.span("Desktop Kit")
              ]
            }),
            ThemeToggle(h, {
              theme,
              showLabel: true,
              testId: "showcase-theme-toggle",
              onToggle: UiShowcaseMessage.ClickedToggleTheme()
            }),
            ButtonLink(h, {
              href: "/ui/sidebar",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [
                Icon(h, { name: "panel-left", size: 14 }),
                h.span("Sidebar Showcase")
              ]
            }),
            ButtonLink(h, {
              href: "/chat",
              color: "primary",
              variant: "soft",
              size: "sm",
              pill: true,
              children: [
                Icon(h, { name: "arrow-left", size: 14 }),
                h.span("Back to Chat")
              ]
            })
          )
        ),

        // 1. Buttons & CopyButton & Links
        ShowcaseSection(
          h,
          "Buttons, CopyButton & Links",
          "Solid, soft, outline, and ghost variants across semantic colors, sizes, pill, loading, and clipboard actions."
        ).children(
          h.div.class("space-y-4").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              Button(h, { color: "primary", variant: "solid", children: "Primary" }),
              Button(h, { color: "secondary", variant: "soft", children: "Secondary" }),
              Button(h, { color: "info", variant: "solid", children: "Info" }),
              Button(h, { color: "success", variant: "solid", children: "Success" }),
              Button(h, { color: "warning", variant: "soft", children: "Warning" }),
              Button(h, { color: "caution", variant: "outline", children: "Caution" }),
              Button(h, { color: "danger", variant: "solid", children: "Danger" }),
              Button(h, { color: "discovery", variant: "ghost", children: "Discovery" })
            ),
            h.div.class("flex flex-wrap items-center gap-2").children(
              Button(h, { size: "3xs", variant: "outline", color: "secondary", children: "3xs" }),
              Button(h, { size: "xs", variant: "outline", color: "secondary", children: "xs" }),
              Button(h, { size: "sm", variant: "outline", color: "secondary", children: "sm" }),
              Button(h, { size: "md", variant: "outline", color: "secondary", children: "md" }),
              Button(h, { size: "lg", variant: "outline", color: "secondary", children: "lg" }),
              Button(h, { size: "md", pill: true, color: "primary", children: "Pill" }),
              Button(h, { size: "md", loading: true, color: "primary", children: "Saving" }),
              Button(h, { size: "md", disabled: true, color: "primary", children: "Disabled" }),
              CopyButton(h, {
                key: "showcase-copy-btn",
                props: {
                  copyValue: "pnpm verify",
                  label: "Copy command",
                  copiedLabel: "Copied!",
                  variant: "outline",
                  size: "md",
                  testId: "showcase-copy"
                }
              })
            ),
            h.div.class("flex flex-wrap items-center gap-4 text-sm").children(
              TextLink(h, { href: "/", color: "primary", children: "Primary TextLink" }),
              TextLink(h, { href: "/ui", color: "secondary", children: "Secondary TextLink" }),
              ButtonLink(h, { href: "/", variant: "outline", color: "info", size: "sm", children: "ButtonLink" })
            )
          )
        ),

        // 2. Badges & Avatars
        ShowcaseSection(
          h,
          "Badges & Avatars",
          "Semantic status badges and stacked AvatarGroup with initials, icons, and overflow count."
        ).children(
          h.div.class("space-y-4").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              Badge(h, { color: "secondary", variant: "soft", children: "Secondary" }),
              Badge(h, { color: "info", variant: "soft", children: "Info" }),
              Badge(h, { color: "success", variant: "soft", pill: true, children: "Success" }),
              Badge(h, { color: "warning", variant: "solid", pill: true, children: "Warning" }),
              Badge(h, { color: "danger", variant: "outline", size: "md", children: "Danger" }),
              Badge(h, { color: "discovery", variant: "solid", size: "lg", children: "Discovery" })
            ),
            h.div.class("flex flex-wrap items-center gap-4").children(
              Avatar(h, { name: "Ada Lovelace", color: "primary", variant: "solid", size: 36 }),
              Avatar(h, { name: "Grace Hopper", color: "info", variant: "soft", size: 36 }),
              Avatar(h, { icon: "bot", color: "discovery", variant: "soft", size: 36 }),
              AvatarGroup(h, {
                size: 32,
                children: [
                  Avatar(h, { name: "Alice", color: "info", variant: "solid", size: 32 }),
                  Avatar(h, { name: "Bob", color: "success", variant: "solid", size: 32 }),
                  Avatar(h, { name: "Carol", color: "discovery", variant: "solid", size: 32 }),
                  Avatar(h, { overflowCount: 12, color: "secondary", variant: "soft", size: 32 })
                ]
              })
            )
          )
        ),

        // 3. Alerts
        ShowcaseSection(
          h,
          "Alerts",
          "Soft, outline, and solid semantic alerts with titles, descriptions, and inline actions."
        ).children(
          h.div.class("space-y-3").children(
            Alert(h, {
              color: "info",
              variant: "soft",
              title: "Worker Connected",
              description: "Compiled Coax oa-worker session is streaming over SSE."
            }),
            Alert(h, {
              color: "success",
              variant: "outline",
              title: "All checks passed",
              description: "TypeScript strict mode, UI boundary audit, and Vitest suite green."
            }),
            Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Approval gated mode enabled",
              description: "Shell tool executions require interactive confirmation."
            }),
            Alert(h, {
              color: "danger",
              variant: "solid",
              title: "Connection interrupted",
              description: "Automatic reconnect armed."
            })
          )
        ),

        // 4. Inputs, Textarea & TagInput
        ShowcaseSection(
          h,
          "Input, Textarea & TagInput",
          "Outline and soft text inputs with adornments, clearable controls, auto-resize textarea, and interactive chips."
        ).children(
          h.div.class("grid gap-4 md:grid-cols-2").children(
            h.div.class("space-y-3").children(
              Input(h, {
                value: model.inputText,
                placeholder: "Search components…",
                variant: "outline",
                clearable: true,
                startAdornment: Icon(h, { name: "search", size: 15 }),
                attrs: { "aria-label": "Showcase input", "data-testid": "showcase-input" },
                onInput: (value) => UiShowcaseMessage.UpdatedInput({ value }),
                onClear: UiShowcaseMessage.ClearedInput()
              }),
              Input(h, {
                value: model.inputText,
                placeholder: "Soft pill input",
                variant: "soft",
                pill: true,
                attrs: { "aria-label": "Soft input" },
                onInput: (value) => UiShowcaseMessage.UpdatedInput({ value })
              }),
              TagInput(h, {
                key: "showcase-tags",
                props: {
                  tags: model.tags,
                  placeholder: "Type tag and press Enter…",
                  ariaLabel: "Tags",
                  testId: "showcase-tags"
                },
                onEmit: {
                  Changed: ({ tags }) => UiShowcaseMessage.ChangedTags({ tags })
                }
              })
            ),
            Textarea(h, {
              value: model.textareaText,
              variant: "outline",
              rows: 4,
              autoResize: true,
              attrs: { "aria-label": "Showcase textarea", "data-testid": "showcase-textarea" },
              onInput: (value) => UiShowcaseMessage.UpdatedTextarea({ value })
            })
          )
        ),

        // 5. Selection & Boolean Controls
        ShowcaseSection(
          h,
          "Checkbox, Switch, RadioGroup, SegmentedControl, Select & Slider",
          "Accessible headless @effect/ui-kit controls styled with design-system tokens."
        ).children(
          h.div.class("grid gap-5 md:grid-cols-2").children(
            h.div.class("space-y-4").children(
              h.div.class("flex flex-wrap gap-5").children(
                Checkbox(h, {
                  key: "cb-a",
                  checked: model.checkedA,
                  label: "Require approvals",
                  testId: "showcase-checkbox-a",
                  onCheckedChange: (checked) => UiShowcaseMessage.ToggledCheckA({ checked })
                }),
                Checkbox(h, {
                  key: "cb-b",
                  checked: model.checkedB,
                  label: "Compact transcript",
                  testId: "showcase-checkbox-b",
                  onCheckedChange: (checked) => UiShowcaseMessage.ToggledCheckB({ checked })
                })
              ),
              h.div.class("flex flex-wrap gap-5").children(
                Switch(h, {
                  checked: model.switchNotifications,
                  label: "Desktop notifications",
                  testId: "showcase-switch-notify",
                  onCheckedChange: (checked) => UiShowcaseMessage.ToggledNotifications({ checked })
                }),
                Switch(h, {
                  checked: model.switchStreaming,
                  label: "Auto-steer",
                  testId: "showcase-switch-steer",
                  onCheckedChange: (checked) => UiShowcaseMessage.ToggledStreaming({ checked })
                })
              ),
              RadioGroup(h, {
                key: "showcase-radio",
                value: model.radioValue,
                ariaLabel: "Execution profile",
                testId: "showcase-radio",
                options: [
                  { value: "fast", label: "Fast" },
                  { value: "balanced", label: "Balanced" },
                  { value: "thorough", label: "Thorough" }
                ],
                onChange: (value) => UiShowcaseMessage.PickedRadio({ value })
              })
            ),
            h.div.class("space-y-4").children(
              h.div.class("flex flex-wrap items-center gap-3").children(
                SegmentedControl(h, {
                  key: "showcase-segmented",
                  value: model.segmentValue,
                  ariaLabel: "View mode",
                  testId: "showcase-segmented",
                  pill: true,
                  options: [
                    { value: "preview", label: "Preview", icon: "sparkles" },
                    { value: "code", label: "Code", icon: "code" },
                    { value: "tokens", label: "Tokens", icon: "palette" }
                  ],
                  onChange: (value) => UiShowcaseMessage.ChangedSegment({ value })
                }),
                Select(h, {
                  key: "showcase-select",
                  props: {
                    value: model.selectValue,
                    ariaLabel: "Showcase model",
                    testId: "showcase-select",
                    items: [
                      { value: "neon", label: "Gemini 4 Neon" },
                      { value: "carbon", label: "Gemini 4 Carbon" },
                      { value: "inkling", label: "Psionic Inkling" }
                    ]
                  },
                  onEmit: {
                    Picked: ({ value }) => UiShowcaseMessage.PickedSelect({ value })
                  }
                }),
                SelectControl(h, {
                  text: "Static SelectControl",
                  variant: "soft",
                  size: "sm",
                  startIcon: "layers"
                })
              ),
              Slider(h, {
                key: "showcase-slider",
                value: model.sliderValue,
                min: 0,
                max: 100,
                step: 1,
                label: "Context budget",
                unit: "%",
                testId: "showcase-slider",
                onChange: (value) => UiShowcaseMessage.MovedSlider({ value })
              })
            )
          )
        ),

        // 6. Overlays & Pickers
        ShowcaseSection(
          h,
          "Menu, Popover, Tooltip, DatePicker & DateRangePicker",
          "Top-layer overlays and calendar pickers backed by @effect/ui-kit."
        ).children(
          h.div.class("flex flex-wrap items-center gap-3").children(
            Menu(h, {
              key: "showcase-menu",
              props: {
                triggerLabel: `Actions (${model.lastMenuAction})`,
                triggerIcon: "menu",
                testId: "showcase-menu",
                items: [
                  { value: "New session", label: "New session" },
                  { value: "Export transcript", label: "Export transcript" },
                  { value: "Clear history", label: "Clear history", separatorBefore: true }
                ]
              },
              onEmit: {
                Picked: ({ value }) => UiShowcaseMessage.PickedMenuAction({ value })
              }
            }),
            Popover(h, {
              key: "showcase-popover",
              props: {
                triggerLabel: "Open Popover",
                title: "Session Info",
                description: "Popover content rendered via @effect/ui-kit Popover.",
                body: "Press Escape or click outside to close.",
                testId: "showcase-popover"
              }
            }),
            Tooltip(h, {
              key: "showcase-tooltip",
              props: {
                triggerLabel: "Hover or Focus Tooltip",
                content: "Tooltips describe controls without cluttering the layout.",
                testId: "showcase-tooltip"
              }
            }),
            DatePicker(h, {
              key: "showcase-datepicker",
              props: {
                value: model.selectedDate,
                today: "2026-11-28",
                testId: "showcase-datepicker"
              },
              onEmit: {
                Picked: ({ date }) => UiShowcaseMessage.PickedDate({ date })
              }
            }),
            DateRangePicker(h, {
              key: "showcase-daterangepicker",
              props: {
                value: model.selectedRange,
                today: "2026-11-28",
                testId: "showcase-daterangepicker"
              },
              onEmit: {
                Picked: ({ range }) => UiShowcaseMessage.PickedRange({ range })
              }
            })
          )
        ),

        // 7. CodeBlock, Markdown & Collapsible
        ShowcaseSection(
          h,
          "CodeBlock, Markdown & CollapsiblePanel",
          "Code blocks with copy support, rich markdown rendering, and collapsible disclosures."
        ).children(
          h.div.class("space-y-4").children(
            CodeBlock(h, {
              code: sampleCode,
              language: "typescript",
              keyPrefix: "showcase-code",
              testId: "showcase-codeblock"
            }),
            Surface(h, {
              elevation: "surface",
              className: "rounded-lg border border-default p-4"
            }).children(MarkdownView(h, { content: sampleMarkdown })),
            CollapsiblePanel(h, {
              key: "showcase-collapsible",
              props: {
                title: "Inspect Thinking / Tool Output Disclosure",
                content: "Disclosure panel backed by @effect/ui-kit Collapsible.",
                mono: true,
                testId: "showcase-collapsible"
              }
            })
          )
        ),

        // 8. Indicators, ShimmerText, Transition, Image & EmptyMessage
        ShowcaseSection(
          h,
          "Indicators, ShimmerText, Transition, Image & EmptyMessage",
          "Loading spinners, pulsing dots, circular progress, shimmer sweep, transitions, media, and empty states."
        ).children(
          h.div.class("grid gap-5 md:grid-cols-2").children(
            h.div.class("space-y-4").children(
              h.div.class("flex flex-wrap items-center gap-5").children(
                LoadingIndicator(h, { size: 22 }),
                LoadingDots(h),
                CircularProgress(h, { progress: model.sliderValue, size: 32 })
              ),
              h.div.class("flex items-center gap-3").children(
                ShimmerText(h, {
                  idle: !model.shimmerActive,
                  className: "text-sm font-medium text-primary",
                  children: "Reasoning across workspace modules…"
                }),
                Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: UiShowcaseMessage.ToggledShimmer(),
                  children: model.shimmerActive ? "Pause" : "Resume"
                })
              ),
              h.div.class("space-y-2").children(
                Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  onClick: UiShowcaseMessage.ToggledTransition(),
                  children: model.transitionOpen ? "Hide TransitionBox" : "Show TransitionBox"
                }),
                TransitionGroup(h, {
                  children: TransitionBox(h, {
                    state: model.transitionOpen ? "entered" : "exiting",
                    className: "rounded-lg border border-default bg-surface p-3 text-xs text-secondary",
                    children: "Animated TransitionBox container using design-system motion curves."
                  })
                })
              ),
              Image(h, {
                src: demoImageDataUri,
                alt: "OpenAgents UI banner",
                width: 320,
                height: 120
              })
            ),
            Surface(h, {
              elevation: "surface",
              className: "flex items-center justify-center rounded-lg border border-subtle"
            }).children(
              EmptyMessage(h, {
                icon: "inbox",
                title: "No active alerts",
                description: "EmptyMessage communicates zero-data states with clear hierarchy and actions.",
                actions: Button(h, {
                  size: "sm",
                  variant: "soft",
                  color: "primary",
                  children: "Create task"
                })
              })
            )
          )
        ),

        // 9. AI Elements (shadcn Base ported to Effect UI)
        ShowcaseSection(
          h,
          "AI Elements (Trace, Reasoning, Chain of Thought, Tool, Task, Confirmation, Message)",
          "Ported from shadcn AI Elements Base directly to pure Effect UI + @effect/ui-kit Collapsible on Institute Noir."
        ).children(
          h.div.class("flex flex-col gap-6").children(
            Message(h, { align: "end" }).children(
              MessageContent(h).children(
                Bubble(h, { align: "end", variant: "muted" }).children(
                  BubbleContent(h, {
                    children: "Why is the checkout deploy slow and what repo am I in?"
                  })
                )
              )
            ),
            Message(h, { align: "start" }).children(
              MessageContent(h).children(
                ActivityGroup(h, {
                  key: "showcase-activity",
                  props: {
                    streaming: false,
                    durationMs: 14_000,
                    defaultOpen: true,
                    items: [
                      {
                        id: "sc-th-1",
                        kind: "thought",
                        text: "**Investigating deploy timings**\n\nLet me inspect the repository status and cache configuration first.",
                        running: false
                      },
                      {
                        id: "sc-rd-1",
                        kind: "view",
                        path: "src/client/components/MessageRow.ts",
                        found: true,
                        output: "",
                        running: false
                      },
                      {
                        id: "sc-ed-1",
                        kind: "command",
                        command: "Edit src/client/components/MessageRow.ts",
                        exit: 0,
                        timedOut: false,
                        output:
                          "@@ -95,4 +95,6 @@\n-  hasThinking ? Reasoning(h, ...) : null\n+  hasActivity ? ActivityGroup(h, ...) : null\n",
                        running: false
                      },
                      {
                        id: "sc-th-2",
                        kind: "thought",
                        text: "**Verifying build**\n\nRunning typecheck to make sure the interleaved tree compiles cleanly.",
                        running: false
                      },
                      {
                        id: "sc-cmd-1",
                        kind: "command",
                        command: "pnpm check",
                        exit: 0,
                        timedOut: false,
                        output: "tsc --noEmit passed (0 errors)",
                        durationMs: 2400,
                        running: false
                      }
                    ]
                  }
                }),
                Reasoning(h, {
                  key: "showcase-reasoning",
                  props: {
                    text: "**Checking build timings**\n\nInstall takes 38s and compile takes 52s. Image optimization takes 3m 50s because its cache key includes the commit hash.",
                    streaming: false,
                    durationSeconds: 4,
                    defaultOpen: true
                  }
                }),
                ChainOfThought(h, {
                  key: "showcase-cot",
                  props: {
                    streaming: false,
                    answering: true,
                    defaultOpen: true,
                    tools: [
                      {
                        id: "demo-1",
                        kind: "command",
                        command: "git status -sb",
                        path: "",
                        found: true,
                        exit: 0,
                        timedOut: false,
                        output: "## main...origin/main\n"
                      },
                      {
                        id: "demo-2",
                        kind: "view",
                        command: "",
                        path: "src/client/App.ts",
                        found: true,
                        exit: null,
                        timedOut: false,
                        output: ""
                      }
                    ]
                  }
                }),
                TaskList(h, {
                  key: "showcase-tasks",
                  props: {
                    todos: [
                      { id: "t1", content: "Inspect workspace repo", status: "completed" },
                      { id: "t2", content: "Verify build output", status: "in_progress" }
                    ]
                  }
                }),
                MarkdownView(h, {
                  content:
                    "You are on `main` with a clean working tree. Keying the image cache on `pnpm-lock.yaml` drops deploy time under **2 minutes**.",
                  className: "oa-ai-prose"
                }),
                MessageFooter(h).children(
                  MessageCopyAction(h, {
                    key: "showcase-copy-msg",
                    text: "You are on main with a clean working tree.",
                    ariaLabel: "Copy demo reply"
                  })
                )
              )
            ),
            Item(h, { variant: "outline" }).children(
              ItemMedia(h, { icon: "terminal", size: 15 }),
              ItemContent(h, [
                ItemTitle(h, h.span("Run rm -rf dist?")),
                ItemDescription(
                  h,
                  TerminalBlock(h, {
                    keyPrefix: "showcase-confirm",
                    output: "rm -rf dist"
                  })
                )
              ]),
              ItemActions(h, [
                Button(h, { color: "secondary", variant: "outline", size: "xs", children: "Deny" }),
                Button(h, { color: "primary", variant: "solid", size: "xs", children: "Allow" })
              ])
            ),
            Suggestions(h, {
              items: [
                "Inspect git status",
                "Run pnpm verify",
                "Explain Trace architecture"
              ],
              onSelect: (prompt) => UiShowcaseMessage.UpdatedInput({ value: prompt })
            })
          )
        )
      )
  }
})
