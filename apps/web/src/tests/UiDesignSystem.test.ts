// @vitest-environment happy-dom
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  Alert,
  Avatar,
  AvatarGroup,
  Badge,
  Button,
  Checkbox,
  CircularProgress,
  CodeBlock,
  CollapsiblePanel,
  CopyButton,
  DatePicker,
  DateRangePicker,
  EmptyMessage,
  Input,
  LoadingDots,
  LoadingIndicator,
  MarkdownView,
  Menu,
  Popover,
  RadioGroup,
  SegmentedControl,
  Select,
  ShimmerText,
  Slider,
  Switch,
  TagInput,
  TextLink,
  Textarea,
  Tooltip,
  TransitionBox
} from "@openagentsinc/ui/primitives"

const HarnessModel = Schema.Struct({
  clicks: Schema.Number,
  checked: Schema.Boolean,
  switched: Schema.Boolean,
  radio: Schema.String,
  segment: Schema.String,
  selected: Schema.String,
  slider: Schema.Number,
  input: Schema.String,
  textarea: Schema.String,
  tags: Schema.Array(Schema.String),
  pickedMenu: Schema.String,
  date: Schema.NullOr(Schema.String)
})

const HarnessMessage = UiSchema.TaggedEnum({
  ClickedBtn: {},
  ToggledCheck: { checked: Schema.Boolean },
  ToggledSwitch: { checked: Schema.Boolean },
  PickedRadio: { value: Schema.String },
  PickedSegment: { value: Schema.String },
  PickedSelect: { value: Schema.String },
  MovedSlider: { value: Schema.Number },
  UpdatedInput: { value: Schema.String },
  ClearedInput: {},
  UpdatedTextarea: { value: Schema.String },
  ChangedTags: { tags: Schema.Array(Schema.String) },
  PickedMenu: { value: Schema.String },
  PickedDate: { date: Schema.NullOr(Schema.String) }
})

const DesignSystemHarness = Html.component({
  name: "DesignSystemHarness",
  model: HarnessModel,
  message: HarnessMessage
}).make({
  init: () => ({
    clicks: 0,
    checked: false,
    switched: false,
    radio: "alpha",
    segment: "one",
    selected: "neon",
    slider: 25,
    input: "hello",
    textarea: "draft",
    tags: ["coax"],
    pickedMenu: "none",
    date: "2026-11-28"
  }),
  update: {
    ClickedBtn: ($) => $.evolve({ clicks: (n) => n + 1 }),
    ToggledCheck: ($, { checked }) => $.evolve({ checked }),
    ToggledSwitch: ($, { checked }) => $.evolve({ switched: checked }),
    PickedRadio: ($, { value }) => $.evolve({ radio: value }),
    PickedSegment: ($, { value }) => $.evolve({ segment: value }),
    PickedSelect: ($, { value }) => $.evolve({ selected: value }),
    MovedSlider: ($, { value }) => $.evolve({ slider: value }),
    UpdatedInput: ($, { value }) => $.evolve({ input: value }),
    ClearedInput: ($) => $.evolve({ input: "" }),
    UpdatedTextarea: ($, { value }) => $.evolve({ textarea: value }),
    ChangedTags: ($, { tags }) => $.evolve({ tags }),
    PickedMenu: ($, { value }) => $.evolve({ pickedMenu: value }),
    PickedDate: ($, { date }) => $.evolve({ date })
  },
  view: (h, model) =>
    h.div.children(
      Button(h, {
        color: "primary",
        variant: "solid",
        onClick: HarnessMessage.ClickedBtn(),
        children: `Clicks: ${model.clicks}`
      }),
      CopyButton(h, {
        key: "copy-demo",
        props: {
          copyValue: "openagents",
          label: "Copy Value",
          copiedLabel: "Copied Value"
        }
      }),
      Checkbox(h, {
        key: "cb-demo",
        checked: model.checked,
        label: "Accept policy",
        onCheckedChange: (checked) => HarnessMessage.ToggledCheck({ checked })
      }),
      Switch(h, {
        checked: model.switched,
        label: "Live mode",
        onCheckedChange: (checked) => HarnessMessage.ToggledSwitch({ checked })
      }),
      RadioGroup(h, {
        key: "rg-demo",
        value: model.radio,
        ariaLabel: "Tier",
        options: [
          { value: "alpha", label: "Alpha" },
          { value: "beta", label: "Beta" }
        ],
        onChange: (value) => HarnessMessage.PickedRadio({ value })
      }),
      SegmentedControl(h, {
        key: "seg-demo",
        value: model.segment,
        ariaLabel: "Mode",
        options: [
          { value: "one", label: "Mode One" },
          { value: "two", label: "Mode Two" }
        ],
        onChange: (value) => HarnessMessage.PickedSegment({ value })
      }),
      Select(h, {
        key: "sel-demo",
        props: {
          value: model.selected,
          ariaLabel: "Engine",
          items: [
            { value: "neon", label: "Gemini 4 Neon" },
            { value: "carbon", label: "Gemini 4 Carbon" }
          ]
        },
        onEmit: {
          Picked: ({ value }) => HarnessMessage.PickedSelect({ value })
        }
      }),
      Input(h, {
        value: model.input,
        clearable: true,
        attrs: { "aria-label": "Search field" },
        onInput: (value) => HarnessMessage.UpdatedInput({ value }),
        onClear: HarnessMessage.ClearedInput()
      }),
      Textarea(h, {
        value: model.textarea,
        attrs: { "aria-label": "Notes field" },
        onInput: (value) => HarnessMessage.UpdatedTextarea({ value })
      }),
      TagInput(h, {
        key: "tags-demo",
        props: {
          tags: model.tags,
          ariaLabel: "Tag input"
        },
        onEmit: {
          Changed: ({ tags }) => HarnessMessage.ChangedTags({ tags })
        }
      }),
      Slider(h, {
        key: "slider-demo",
        value: model.slider,
        min: 0,
        max: 100,
        label: "Budget",
        unit: "%",
        onChange: (value) => HarnessMessage.MovedSlider({ value })
      }),
      Menu(h, {
        key: "menu-demo",
        props: {
          triggerLabel: `Menu: ${model.pickedMenu}`,
          items: [
            { value: "export", label: "Export JSON" },
            { value: "reset", label: "Reset State" }
          ]
        },
        onEmit: {
          Picked: ({ value }) => HarnessMessage.PickedMenu({ value })
        }
      }),
      Popover(h, {
        key: "pop-demo",
        props: {
          triggerLabel: "Show Popover",
          title: "Details",
          body: "Popover body text"
        }
      }),
      Tooltip(h, {
        key: "tip-demo",
        props: {
          triggerLabel: "Help",
          content: "Tooltip explanation"
        }
      }),
      DatePicker(h, {
        key: "dp-demo",
        props: { value: model.date, today: "2026-11-28" },
        onEmit: { Picked: ({ date }) => HarnessMessage.PickedDate({ date }) }
      }),
      DateRangePicker(h, {
        key: "drp-demo",
        props: { value: { start: "2026-11-24", end: "2026-11-28" }, today: "2026-11-28" },
        onEmit: { Picked: () => undefined }
      }),
      Alert(h, {
        color: "info",
        variant: "soft",
        title: "System Ready",
        description: "All design tokens active."
      }),
      Badge(h, { color: "success", variant: "soft", children: "Verified" }),
      AvatarGroup(h, {
        children: [
          Avatar(h, { name: "Ada Lovelace", color: "primary", variant: "solid" }),
          Avatar(h, { overflowCount: 3 })
        ]
      }),
      CodeBlock(h, { code: "const x = 42", language: "ts", keyPrefix: "cb" }),
      MarkdownView(h, { content: "Hello **design system**" }),
      CollapsiblePanel(h, {
        key: "coll-demo",
        props: {
          title: "Expand details",
          content: "Hidden disclosure details"
        }
      }),
      EmptyMessage(h, {
        icon: "inbox",
        title: "Nothing queued",
        description: "Empty state description"
      }),
      LoadingIndicator(h),
      LoadingDots(h),
      CircularProgress(h, { progress: 75 }),
      ShimmerText(h, { children: "Streaming token…" }),
      TextLink(h, { href: "/ui", children: "Open UI" }),
      TransitionBox(h, { state: "entered", children: "Transition content" }),
      h.output.attrs({ "data-testid": "state-summary" }).children(
        `radio=${model.radio}|seg=${model.segment}|sel=${model.selected}|tags=${model.tags.join(",")}|input=${model.input}|ta=${model.textarea}|menu=${model.pickedMenu}`
      )
    )
})

describe("OpenAgents UI Design System", () => {
  it.effect("exercises interactive src/ui components end-to-end on TestHost", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(DesignSystemHarness, {})

      // Button click
      yield* play.click(HtmlLocator.role("button", { name: "Clicks: 0" }))
      yield* play.expect(HtmlLocator.role("button", { name: "Clicks: 1" })).toExist()

      // CopyButton click -> Copied -> auto-resets via TestClock
      yield* play.click(HtmlLocator.role("button", { name: "Copy Value" }))
      yield* play.expect(HtmlLocator.role("button", { name: "Copied Value" })).toExist()
      yield* TestClock.adjust("1400 millis")
      yield* play.expect(HtmlLocator.role("button", { name: "Copy Value" })).toExist()

      // Checkbox & Switch
      yield* play.click(HtmlLocator.role("checkbox", { name: "Accept policy" }))
      yield* play
        .expect(HtmlLocator.role("checkbox", { name: "Accept policy" }))
        .toHaveAttribute("aria-checked", "true")

      yield* play.click(HtmlLocator.role("switch", { name: "Live mode" }))
      yield* play
        .expect(HtmlLocator.role("switch", { name: "Live mode" }))
        .toHaveAttribute("aria-checked", "true")

      // RadioGroup & SegmentedControl
      yield* play.click(HtmlLocator.role("radio", { name: "Beta" }))
      yield* play.click(HtmlLocator.role("button", { name: "Mode Two" }))

      // Select: open combobox and pick option
      yield* play.click(HtmlLocator.role("combobox", { name: "Engine" }))
      yield* play.click(HtmlLocator.role("option", { name: "Gemini 4 Carbon" }))

      // Input clear + Textarea update
      yield* play.click(HtmlLocator.role("button", { name: "Clear input" }))
      const notes = HtmlLocator.role("textbox", { name: "Notes field" })
      yield* play.type(notes, "updated notes")

      // TagInput add via comma + remove existing chip
      const tagField = HtmlLocator.role("textbox", { name: "Tag input" })
      yield* play.type(tagField, "effect,")
      yield* play.click(HtmlLocator.role("button", { name: "Remove coax" }))

      // CollapsiblePanel open & close
      yield* play.expect(Locator.text("Hidden disclosure details")).toBeAbsent()
      yield* play.click(HtmlLocator.role("button", { name: "Expand details" }))
      yield* play.expect(Locator.text("Hidden disclosure details")).toExist()

      // Menu open & pick
      yield* play.click(HtmlLocator.role("button", { name: "Menu: none" }))
      yield* play.click(HtmlLocator.role("menuitem", { name: "Export JSON" }))

      // Popover open
      yield* play.click(HtmlLocator.role("button", { name: "Show Popover" }))
      yield* play.expect(Locator.text("Popover body text")).toExist()

      // DatePicker open calendar
      yield* play.click(HtmlLocator.role("button", { name: "Select date" }))
      yield* play.expect(HtmlLocator.role("grid")).toExist()

      // Verify combined interactive state + static display components
      yield* play.expect(Locator.text("System Ready")).toExist()
      yield* play.expect(Locator.text("Verified")).toExist()
      yield* play.expect(Locator.text("const x = 42")).toExist()
      yield* play.expect(Locator.text("Nothing queued")).toExist()
      yield* play.expect(Locator.text("Budget")).toExist()
      yield* play.expect(Locator.text("25%")).toExist()
      yield* play
        .expect(Locator.testId("state-summary"))
        .toHaveText(
          "radio=beta|seg=two|sel=carbon|tags=effect|input=|ta=updated notes|menu=export"
        )
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("renders /ui showcase via SSR and hydrates cleanly with zero mismatch", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/ui" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const result = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(result.html.includes("OpenAgents UI System"))
      assert.isTrue(result.html.includes("data-testid=\"ui-showcase\""))
      assert.isTrue(result.html.includes("Zero React"))
      assert.include(result.adopted, "/App")
      assert.include(result.adopted, "/App/UiShowcase[ui-showcase]")
    }))

  it.effect("interacts with /ui showcase page including live light/dark theme toggle", () =>
    Effect.gen(function*() {
      const uiLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/ui" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* play.expect(Locator.text("OpenAgents UI System")).toExist()

        // Toggle theme from dark -> light
        yield* play.click(Locator.testId("showcase-theme-toggle"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.text("Dark")).toExist()

        // Expand CollapsiblePanel on showcase
        yield* play.click(
          HtmlLocator.role("button", { name: "Inspect Thinking / Tool Output Disclosure" })
        )
        yield* play
          .expect(Locator.text("Disclosure panel backed by @effect/ui-kit Collapsible."))
          .toExist()

        // Verify ported shadcn AI Elements section renders and interacts on /ui
        yield* play.expect(Locator.text("Thought")).toExist()
        yield* play.expect(Locator.text("Completed 2 steps")).toExist()
        yield* play.expect(Locator.text("Ran git status -sb")).toExist()
        yield* play.expect(Locator.text("Read src/client/App.ts")).toExist()
        yield* play.expect(Locator.text("Working on tasks")).toExist()
        yield* play.expect(Locator.text("Run rm -rf dist?")).toExist()
      }).pipe(Effect.provide(uiLayer))
    }))

  it.effect("renders /ui/sidebar showcase via SSR and drives rail collapse, new session, and theme toggle", () =>
    Effect.gen(function*() {
      const ssrLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/ui/sidebar" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        SessionCommandsNoop
      )
      const ssrResult = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(ssrLayer)
      )
      assert.isTrue(ssrResult.html.includes("data-testid=\"ui-sidebar-showcase\""))
      assert.isTrue(ssrResult.html.includes("Two-tier sidebar &amp; workspace frame"))
      assert.isFalse(ssrResult.html.includes("data-slot=\"sidebar-group-icon\""))
      assert.isTrue(ssrResult.html.includes("data-slot=\"sidebar-group-count\""))
      const recentActionsIdx = ssrResult.html.indexOf("data-testid=\"showcase-search-toggle\"")
      const recentCountIdx = ssrResult.html.indexOf("data-slot=\"sidebar-group-count\"", recentActionsIdx)
      assert.isTrue(recentActionsIdx > 0 && recentCountIdx > recentActionsIdx)
      assert.include(ssrResult.adopted, "/App/UiSidebarShowcase[ui-sidebar-showcase]")

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* play.expect(Locator.testId("showcase-sidebar")).toExist()
        yield* play.expect(Locator.testId("showcase-active-title")).toHaveText(
          "Two-tier sidebar & workspace frame"
        )

        // Select another session row
        yield* play.click(
          HtmlLocator.role("button", { name: "WorkOS Pipes GitHub OAuth PKCE flow" })
        )
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("showcase-active-title")).toHaveText(
          "WorkOS Pipes GitHub OAuth PKCE flow"
        )

        // Create a demo session
        yield* play.click(Locator.testId("showcase-new-session"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("showcase-active-title")).toHaveText(
          "New cloud session #1"
        )

        // Collapse and re-expand sidebar via 52px service rail
        yield* play.click(Locator.testId("showcase-toggle-sidebar"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("showcase-sidebar")).toBeAbsent()
        yield* play.click(Locator.testId("showcase-toggle-sidebar"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("showcase-sidebar")).toExist()
      }).pipe(Effect.provide(ssrLayer))
    }))

  it.effect("MarkdownView never throws on GFM task lists, raw HTML, YAML frontmatter, footnotes, reference links, directives, or disallowed URLs", () =>
    Effect.gen(function*() {
      const hostileMarkdown = [
        "---",
        "title: Pilot Runbook",
        "owner: chris@openagents.com",
        "---",
        "",
        "# Psionic Pilot Runbook",
        "",
        "Run `psionic/check.sh --only <UNIT>` or check <UNIT> and <details><summary>info</summary>ok</details><br/>line2.",
        "",
        "## Pre-Flight Checklist",
        "- [ ] Install GitHub webhook on `OpenAgentsInc/openagents`",
        "- [x] Verify `OA_GITHUB_WEBHOOK_SECRET` in Vercel Production",
        "1. [ ] Run Wave 1 pilot[^1]",
        "",
        "See [OpenAgents Docs][oa-docs] and [local file](file:///tmp/test.txt) and [bad](javascript:alert(1)).",
        "",
        "::callout[label]",
        "Inline :badge[beta] text",
        "",
        "```text",
        "- [ ] code fence untouched <tag>",
        "```",
        "",
        "[oa-docs]: https://openagents.com/docs",
        "[^1]: Footnote explanation"
      ].join("\n")

      const MarkdownHost = Html.component({
        name: "MarkdownHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: {},
        view: (h) =>
          h.div.attrs({ "data-testid": "safe-md-host" }).children(
            MarkdownView(h, { content: hostileMarkdown })
          )
      })

      const play = yield* HtmlPlay.make(MarkdownHost, {})
      yield* play.expect(Locator.testId("safe-md-host")).toExist()
      yield* play.expect(Locator.text("Psionic Pilot Runbook")).toExist()
      // Task boxes are icons, never the `☐` / `☑` text glyphs.
      yield* play.expect(Locator.text("Install GitHub webhook on")).toExist()
      yield* play.expect(Locator.text("Verify")).toExist()
      yield* play.expect(HtmlLocator.role("img", { name: "Not done" })).toExist()
      yield* play.expect(HtmlLocator.role("img", { name: "Done" })).toExist()
      yield* play.expect(Locator.text("- [ ] code fence untouched <tag>")).toExist()
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("MarkdownView wraps GFM tables in a scrollable container and classifies compact vs prose cells (static, streaming, and highlighted)", () =>
    Effect.gen(function*() {
      const tableMarkdown = [
        "Launched **Wave 1** across parallel subagents:",
        "",
        "| Issue | Scope | Worktree | Cost |",
        "| :--- | :--- | :--- | ---: |",
        "| **#14194** | `psionic-inkling-serve --probe-hw` JSON CLI & macOS `_NSGetExecutablePath()` kernel resolution (`psionic/platform/`) | `/Users/christopherdavid/.local/share/opencode/worktree/559bdb/psionic-14194-probe-hw` | $0.00 |"
      ].join("\n")

      const TableHost = Html.component({
        name: "TableHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: {},
        view: (h) =>
          h.div.children(
            h.div.attrs({ "data-testid": "static-table" }).children(
              MarkdownView(h, { content: tableMarkdown, className: "oa-app-reply" })
            ),
            h.div.attrs({ "data-testid": "streaming-table" }).children(
              MarkdownView(h, {
                content: tableMarkdown,
                className: "oa-app-reply",
                streaming: true
              })
            ),
            h.div.attrs({ "data-testid": "highlighted-table" }).children(
              MarkdownView(h, {
                content: tableMarkdown,
                className: "oa-app-reply",
                highlightQuery: "14194",
                activeHighlightIndex: 0
              })
            )
          )
      })

      const play = yield* HtmlPlay.make(TableHost, {})
      const staticWrap = Locator.inside(
        Locator.testId("static-table"),
        Locator.attr("class", "oa-markdown-table-wrap")
      )
      const streamingWrap = Locator.inside(
        Locator.testId("streaming-table"),
        Locator.attr("class", "oa-markdown-table-wrap")
      )
      const highlightedWrap = Locator.inside(
        Locator.testId("highlighted-table"),
        Locator.attr("class", "oa-markdown-table-wrap")
      )

      yield* play.expect(Locator.inside(staticWrap, Locator.tag("table"))).toExist()
      yield* play.expect(Locator.inside(streamingWrap, Locator.tag("table"))).toExist()
      yield* play.expect(Locator.inside(highlightedWrap, Locator.tag("table"))).toExist()
      yield* play.expect(Locator.inside(highlightedWrap, Locator.tag("mark"))).toHaveCount(2)

      yield* play.expect(Locator.inside(staticWrap, Locator.tag("th"))).toHaveCount(4)
      yield* play.expect(Locator.inside(staticWrap, Locator.tag("td"))).toHaveCount(4)
      yield* play
        .expect(Locator.inside(staticWrap, Locator.attr("class", "oa-md-td-compact")))
        .toHaveCount(2)
      yield* play
        .expect(Locator.inside(staticWrap, Locator.attr("class", "oa-md-td-prose")))
        .toHaveCount(1)
      yield* play
        .expect(Locator.inside(staticWrap, Locator.text("#14194")))
        .toExist()
      yield* play
        .expect(Locator.inside(staticWrap, Locator.text("$0.00")))
        .toHaveAttribute("class", "oa-md-td-compact")
    }).pipe(Effect.provide(TestHost.layer())))
})
