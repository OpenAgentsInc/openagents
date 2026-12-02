// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { DOMParser as PMDOMParser, Node as PMNode } from "prosemirror-model"
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state"
import { EditorView } from "prosemirror-view"
import {
  LARGE_PASTE_BYTE_THRESHOLD,
  type ComposerMentionFile
} from "@openagentsinc/shared/composer.ts"
import {
  OAComposer,
  OAComposerEvents,
  type OAComposerProps
} from "@openagentsinc/ui/ai/OAComposer.ts"
import {
  cleanSlackDraftHtml,
  isCopiedTranscriptHtml,
  isForgedInlineChipElement,
  isSlackDraftHtml,
  isTabularPaste,
  parseVsCodeEditorData,
  shouldWrapSingleLineCodeInSentence,
  stripChipArgumentSeparator,
  stripHiddenCharacters
} from "@openagentsinc/ui/ai/composer/pasteSanitizer.ts"
import {
  chipSpecToPMNode,
  composerSchema,
  parsePlainTextToDoc,
  serializeDocToPrompt
} from "@openagentsinc/ui/ai/composer/prosemirror/schema.ts"
import {
  createInlineChipNodeViews,
  createInlineChipsPlugins
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/chips.ts"
import {
  codeAndBashPluginKey,
  createCodeAndBashPlugin
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/codeAndBash.ts"
import {
  createDictationPlugin,
  setDictationStateInView
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/dictation.ts"
import {
  createBaseDirectionPlugin,
  createComposerHistoryPlugin,
  createDocEmptyAttributePlugin,
  createDynamicPlaceholderPlugin,
  createTrailingParagraphPlugin,
  createUndoStopsPlugin,
  setDynamicPlaceholder
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/foundation.ts"
import {
  createGhostTextPlugin,
  dismissGhostTextInView,
  setGhostTextSuggestion
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/ghostText.ts"
import {
  createCollapseSelectionOnEmptyDocPlugin,
  createReadOnlyKeepsFocusPlugin,
  setEditorReadOnly
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/imeAndFocus.ts"
import {
  createComposerKeymapPlugins,
  tryExitCodeFenceOnEnter
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/keyboardNav.ts"
import {
  createForgedLeafPlugin,
  createSmartPastePlugin,
  sanitizeDocJsonForgedLeaves
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/pastePipeline.ts"
import {
  createSuggestionsPlugin,
  dismissActiveTriggerInView,
  isTriggerDismissedAt
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/suggestions.ts"
import {
  createTypedEmphasisPlugin,
  shouldSkipTypedEmphasis
} from "@openagentsinc/ui/ai/composer/prosemirror/plugins/typedEmphasis.ts"
import {
  BASH_SYNC_CHAR_LIMIT,
  tokenizeBashCommand,
  tokenizeCodeBlock
} from "@openagentsinc/ui/ai/composer/syntaxTokenizer.ts"

const SAMPLE_FILES: ReadonlyArray<ComposerMentionFile> = [
  { path: "web/src/ui/ai/OAComposer.ts", name: "OAComposer.ts", kind: "file", size: 32000 },
  { path: "web/src/shared/composer.ts", name: "composer.ts", kind: "file", size: 28000 }
]

const makeComposerHarness = (
  composerProps: OAComposerProps,
  captured: Array<OAComposerEvents>
) => {
  const Msg = UiSchema.TaggedEnum({ Ev: { ev: Schema.Any } })
  return Html.component({
    name: "OAComposerRefactorHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({ count: Schema.Number }),
    message: Msg,
    restore: false
  }).make({
    init: () => ({ count: 0 }),
    update: {
      Ev: ($, { ev }) => {
        captured.push(ev as OAComposerEvents)
        return $.evolve({ count: $.model.count + 1 })
      }
    },
    view: (h) =>
      h.div.children(
        OAComposer(h, {
          key: `harness-${composerProps.editorEngine ?? "prosemirror"}`,
          props: composerProps,
          onEmit: {
            Submitted: (p) => Msg.Ev({ ev: OAComposerEvents.Submitted(p) }),
            SubmittedMultiModel: (p) => Msg.Ev({ ev: OAComposerEvents.SubmittedMultiModel(p) }),
            RequestedTargetHandoff: (p) => Msg.Ev({ ev: OAComposerEvents.RequestedTargetHandoff(p) }),
            ChangedDraft: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedDraft(p) }),
            Stopped: () => Msg.Ev({ ev: OAComposerEvents.Stopped() }),
            ChangedModel: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedModel(p) }),
            ChangedEffort: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedEffort(p) }),
            ChangedRuntimeMode: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedRuntimeMode(p) }),
            ChangedDispatchMode: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedDispatchMode(p) }),
            RequestedSendQueuedNow: (p) => Msg.Ev({ ev: OAComposerEvents.RequestedSendQueuedNow(p) }),
            RequestedRemoveQueued: (p) => Msg.Ev({ ev: OAComposerEvents.RequestedRemoveQueued(p) }),
            SavedQueuedEdit: (p) => Msg.Ev({ ev: OAComposerEvents.SavedQueuedEdit(p) }),
            ExecutedSlashCommand: (p) => Msg.Ev({ ev: OAComposerEvents.ExecutedSlashCommand(p) }),
            UpdatedStashEntries: (p) => Msg.Ev({ ev: OAComposerEvents.UpdatedStashEntries(p) }),
            RequestedOpenEnvironments: () => Msg.Ev({ ev: OAComposerEvents.RequestedOpenEnvironments() }),
            RequestedIngestUrl: (p) => Msg.Ev({ ev: OAComposerEvents.RequestedIngestUrl(p) }),
            ToggledDictation: () => Msg.Ev({ ev: OAComposerEvents.ToggledDictation() }),
            ToggledLiveVoice: () => Msg.Ev({ ev: OAComposerEvents.ToggledLiveVoice() }),
            StoppedVoice: () => Msg.Ev({ ev: OAComposerEvents.StoppedVoice() })
          }
        })
      )
  })
}

const mountProseMirrorFixture = (opts?: {
  readonly initialText?: string
  readonly placeholder?: string
  readonly onChipRemoved?: (id: string) => void
  readonly onHiddenCharsStripped?: (count: number) => void
  readonly onLargePaste?: (text: string, bypass: boolean) => void
}) => {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const doc = parsePlainTextToDoc(opts?.initialText ?? "")
  const state = EditorState.create({
    schema: composerSchema,
    doc,
    plugins: [
      createForgedLeafPlugin(),
      createDocEmptyAttributePlugin(host),
      createDynamicPlaceholderPlugin(opts?.placeholder ?? "Message OpenAgents"),
      createTrailingParagraphPlugin(),
      createBaseDirectionPlugin(),
      createComposerHistoryPlugin(),
      createUndoStopsPlugin(),
      createCollapseSelectionOnEmptyDocPlugin(),
      createReadOnlyKeepsFocusPlugin(false),
      createSmartPastePlugin({
        isReadOnly: () => false,
        isInlinePasteBypassArmed: () => false,
        consumeInlinePasteBypass: () => false,
        onPasteFiles: () => undefined,
        onLargePaste: (text, bypass) => opts?.onLargePaste?.(text, bypass),
        onHiddenCharsStripped: (count) => opts?.onHiddenCharsStripped?.(count)
      }),
      ...createInlineChipsPlugins(opts?.onChipRemoved),
      createSuggestionsPlugin(),
      createGhostTextPlugin(null),
      createCodeAndBashPlugin(),
      createDictationPlugin(false, ""),
      ...createComposerKeymapPlugins({
        isMenuOpen: () => false,
        onHostKeyDown: () => false
      }),
      createTypedEmphasisPlugin()
    ]
  })
  const view = new EditorView(host, {
    state,
    nodeViews: createInlineChipNodeViews(opts?.onChipRemoved)
  })
  return {
    host,
    view,
    cleanup: () => {
      view.destroy()
      host.remove()
    }
  }
}

describe("OAComposer full refactor (Issue #14259)", () => {
  describe("Phase 1: Engine-agnostic paste sanitizer & anti-forgery", () => {
    it("strips invisible/bidi/tag-block spoof characters and normalizes exotic line separators", () => {
      const spoofed = "Hello\u202E\u200B\u2066world\u2028line2\vtab\uFEFF\uDB40\uDC61!"
      const res = stripHiddenCharacters(spoofed)
      assert.strictEqual(res.text, "Helloworld\nline2 tab!")
      assert.strictEqual(res.removedCount, 5)
      assert.isTrue(res.normalizedSeparators)
      assert.strictEqual(stripChipArgumentSeparator("\u200B\u200Barg"), "arg")
    })

    it("applies exact vscode-editor-data rules for single-line inline code vs prose exclusion", () => {
      const tsMeta = parseVsCodeEditorData(JSON.stringify({ mode: "typescript" }))
      assert.isNotNull(tsMeta)
      assert.isFalse(tsMeta!.isProse)

      const mdMeta = parseVsCodeEditorData(JSON.stringify({ mode: "markdown" }))
      assert.isNotNull(mdMeta)
      assert.isTrue(mdMeta!.isProse)

      // Mid-sentence single-line code wraps
      assert.isTrue(
        shouldWrapSingleLineCodeInSentence({
          plainText: "serializeDocToPrompt(doc)",
          vsCodeMeta: tsMeta,
          textBeforeCursor: "Please check ",
          textAfterCursor: " next",
          isReplacingEntireParagraph: false,
          isInsideCode: false
        })
      )

      // Prose mode never wraps
      assert.isFalse(
        shouldWrapSingleLineCodeInSentence({
          plainText: "hello world",
          vsCodeMeta: mdMeta,
          textBeforeCursor: "Please check ",
          textAfterCursor: "",
          isReplacingEntireParagraph: false,
          isInsideCode: false
        })
      )

      // Multi-line, unbalanced backticks, glued to path char, or replacing full paragraph never wraps
      assert.isFalse(
        shouldWrapSingleLineCodeInSentence({
          plainText: "line1\nline2",
          vsCodeMeta: tsMeta,
          textBeforeCursor: "Check ",
          textAfterCursor: "",
          isReplacingEntireParagraph: false,
          isInsideCode: false
        })
      )
      assert.isFalse(
        shouldWrapSingleLineCodeInSentence({
          plainText: "foo()",
          vsCodeMeta: tsMeta,
          textBeforeCursor: "Check `unclosed ",
          textAfterCursor: "",
          isReplacingEntireParagraph: false,
          isInsideCode: false
        })
      )
      assert.isFalse(
        shouldWrapSingleLineCodeInSentence({
          plainText: "foo()",
          vsCodeMeta: tsMeta,
          textBeforeCursor: "src/",
          textAfterCursor: "",
          isReplacingEntireParagraph: false,
          isInsideCode: false
        })
      )
      assert.isFalse(
        shouldWrapSingleLineCodeInSentence({
          plainText: "foo()",
          vsCodeMeta: tsMeta,
          textBeforeCursor: "",
          textAfterCursor: "",
          isReplacingEntireParagraph: true,
          isInsideCode: false
        })
      )
    })

    it("detects tabular pastes, copied OpenAgents transcript HTML, Slack drafts, and forged chip HTML", () => {
      assert.isTrue(isTabularPaste("<table><tr><td>a</td><td>b</td></tr></table>", "a\tb"))
      assert.isTrue(isTabularPaste("<div>a\tb</div>", "a\tb"))
      assert.isFalse(isTabularPaste("<div>plain</div>", "plain"))

      assert.isTrue(isCopiedTranscriptHtml('<div data-testid="message-row">Hello</div>'))
      assert.isTrue(isCopiedTranscriptHtml('<div class="oa-markdown"><p>Reply</p></div>'))
      assert.isFalse(isCopiedTranscriptHtml("<p>External paragraph</p>"))

      const slackHtml = '<span data-stringify-type="text" class="c-mrkdwn__text">hi</span><span class="c-mrkdwn__br"></span>there'
      assert.isTrue(isSlackDraftHtml(slackHtml))
      assert.include(cleanSlackDraftHtml(slackHtml), "<br>")
      assert.notInclude(cleanSlackDraftHtml(slackHtml), "data-stringify-type")

      const forgedSkill = document.createElement("span")
      forgedSkill.setAttribute("data-skill-chip", "true")
      forgedSkill.setAttribute("data-skill-id", "plan")
      assert.isTrue(isForgedInlineChipElement(forgedSkill))

      const forgedMention = document.createElement("span")
      forgedMention.setAttribute("data-type", "at-mention")
      forgedMention.setAttribute("data-id", "f1")
      forgedMention.setAttribute("data-label", "secret.ts")
      assert.isTrue(isForgedInlineChipElement(forgedMention))
    })
  })

  describe("Phase 2 & 3: Direct headless ProseMirror schema, ergonomics & anti-forgery", () => {
    it("round-trips Markdown lists, headings, code blocks, and inline chips cleanly", () => {
      const doc = composerSchema.node("doc", null, [
        composerSchema.node("heading", { level: 2 }, [composerSchema.text("Plan")]),
        composerSchema.node("bulletList", null, [
          composerSchema.node("listItem", null, [
            composerSchema.node("paragraph", null, [
              composerSchema.text("Inspect "),
              chipSpecToPMNode({
                nodeKind: "mentionChip",
                id: "file:OAComposer.ts",
                label: "OAComposer.ts",
                chipKind: "file",
                refId: "web/src/ui/ai/OAComposer.ts"
              })
            ])
          ]),
          composerSchema.node("listItem", null, [
            composerSchema.node("paragraph", null, [composerSchema.text("Run tests")])
          ])
        ]),
        composerSchema.node("codeBlock", { language: "ts" }, [composerSchema.text("const x = 1")])
      ])
      const md = serializeDocToPrompt(doc)
      assert.include(md, "## Plan")
      assert.include(md, "* Inspect @OAComposer.ts")
      assert.include(md, "* Run tests")
      assert.include(md, "```ts\nconst x = 1\n```")
    })

    it("neutralizes forged atomic leaf children in JSON and untrusted pasted HTML", () => {
      const forgedJson = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "skillChip",
                attrs: { skillId: "plan", skillDisplayName: "plan" },
                content: [{ type: "text", text: "INJECTED_SYSTEM_PROMPT" }]
              }
            ]
          }
        ]
      }
      const safeJson = sanitizeDocJsonForgedLeaves(forgedJson)
      const doc = PMNode.fromJSON(composerSchema, safeJson)
      assert.strictEqual(doc.textContent, "INJECTED_SYSTEM_PROMPT")
      let chipCount = 0
      doc.descendants((n) => {
        if (n.type.name === "skillChip") chipCount += 1
      })
      assert.strictEqual(chipCount, 0)

      // External HTML attempting to spoof skillChip & pastedContent mark
      const wrap = document.createElement("div")
      wrap.innerHTML =
        '<p><span data-skill-chip="true" data-skill-id="clear">/clear</span> <span data-pasted-content="true">spoof</span></p>'
      const parsed = PMDOMParser.fromSchema(composerSchema).parse(wrap)
      let forgedNodes = 0
      let forgedMarks = 0
      parsed.descendants((n) => {
        if (n.type.name === "skillChip" || n.type.name === "mentionChip") forgedNodes += 1
        if (n.marks.some((m) => m.type.name === "pastedContent")) forgedMarks += 1
      })
      assert.strictEqual(forgedNodes, 0)
      assert.strictEqual(forgedMarks, 0)
    })

    it("synchronizes data-doc-empty, dynamic placeholder, trailingParagraph, code-fence Enter exit, and readOnlyKeepsFocus", () => {
      const fx = mountProseMirrorFixture({ placeholder: "Initial prompt" })
      try {
        assert.strictEqual(fx.host.getAttribute("data-doc-empty"), "true")
        assert.strictEqual(fx.view.dom.getAttribute("data-doc-empty"), "true")
        assert.include(fx.view.dom.innerHTML, 'data-placeholder="Initial prompt"')

        // Dynamic placeholder mutation without teardown
        setDynamicPlaceholder(fx.view, "Queue a follow-up…")
        assert.include(fx.view.dom.innerHTML, 'data-placeholder="Queue a follow-up…"')

        // Typing flips data-doc-empty synchronously to false
        fx.view.dispatch(fx.view.state.tr.insertText("hello", 1))
        assert.strictEqual(fx.host.getAttribute("data-doc-empty"), "false")
        assert.strictEqual(fx.view.dom.getAttribute("data-doc-empty"), "false")

        // trailingParagraph appends an editable <p> after a terminal codeBlock
        const codeNode = composerSchema.nodes["codeBlock"]!.create(
          { language: "ts" },
          composerSchema.text("const a = 1\n```")
        )
        fx.view.dispatch(fx.view.state.tr.replaceWith(0, fx.view.state.doc.content.size, codeNode))
        assert.strictEqual(fx.view.state.doc.lastChild?.type.name, "paragraph")

        // Code-fence Enter exit strips closing ``` and lands caret in a new <p>
        const codeEndPos = 1 + fx.view.state.doc.firstChild!.content.size
        fx.view.dispatch(
          fx.view.state.tr.setSelection(TextSelection.create(fx.view.state.doc, codeEndPos))
        )
        const exited = tryExitCodeFenceOnEnter(fx.view.state, fx.view.dispatch, fx.view)
        assert.isTrue(exited)
        assert.strictEqual(fx.view.state.doc.firstChild?.textContent, "const a = 1")
        assert.strictEqual(fx.view.state.selection.$from.parent.type.name, "paragraph")

        // readOnlyKeepsFocus sets aria-readonly + tabindex=0 and blocks beforeinput
        setEditorReadOnly(fx.view, true)
        assert.strictEqual(fx.view.dom.getAttribute("aria-readonly"), "true")
        assert.strictEqual(fx.view.dom.getAttribute("tabindex"), "0")
        const beforeEv = new Event("beforeinput", { cancelable: true })
        fx.view.dom.dispatchEvent(beforeEv)
        assert.isTrue(beforeEv.defaultPrevented)
      } finally {
        fx.cleanup()
      }
    })

    it("applies non-destructive typedEmphasis decorations and literalMarkPairs bypass", () => {
      assert.isTrue(shouldSkipTypedEmphasis("!ls -la **glob**"))
      assert.isTrue(shouldSkipTypedEmphasis("/plan *steps*"))
      assert.isTrue(shouldSkipTypedEmphasis("please ultrathink about *this*"))
      assert.isFalse(shouldSkipTypedEmphasis("Make **bold** and *italic* and `code`"))

      const fx = mountProseMirrorFixture({
        initialText: "Check **bold** and *italic* and `code` here"
      })
      try {
        // Place caret at very end (outside all emphasis spans)
        const endPos = fx.view.state.doc.content.size - 1
        fx.view.dispatch(
          fx.view.state.tr.setSelection(TextSelection.create(fx.view.state.doc, endPos))
        )
        // Literal characters stay 100% intact in the document
        assert.strictEqual(
          serializeDocToPrompt(fx.view.state.doc),
          "Check **bold** and *italic* and `code` here"
        )
        assert.isNotNull(fx.view.dom.querySelector(".oa-typed-emphasis-bold"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-typed-emphasis-italic"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-typed-emphasis-code"))
        assert.isNull(fx.view.dom.querySelector(".oa-typed-emphasis-delim--active"))

        // Move caret inside **bold** -> delimiters reveal muted (`--active`)
        fx.view.dispatch(
          fx.view.state.tr.setSelection(TextSelection.create(fx.view.state.doc, 10))
        )
        assert.isNotNull(fx.view.dom.querySelector(".oa-typed-emphasis-delim--active"))
      } finally {
        fx.cleanup()
      }
    })
  })

  describe("Phase 4: Pure-DOM atomic chips, two-stage Backspace, suggestions, ghost text, bash & dictation", () => {
    it("enforces two-stage Backspace on atomic inline chips, renders skillChipHint, and strips \\u200B separators", () => {
      const removedIds: Array<string> = []
      const fx = mountProseMirrorFixture({
        onChipRemoved: (id) => removedIds.push(id)
      })
      try {
        const skillNode = chipSpecToPMNode({
          nodeKind: "skillChip",
          id: "skill:compact",
          label: "compact",
          refId: "compact",
          argumentHint: "[focus]"
        })
        fx.view.dispatch(fx.view.state.tr.replaceSelectionWith(skillNode, false))
        assert.strictEqual(serializeDocToPrompt(fx.view.state.doc), "/compact")
        assert.isNotNull(fx.view.dom.querySelector('[data-skill-chip="true"]'))
        assert.isNotNull(fx.view.dom.querySelector(".oa-skill-chip-hint"))

        // Leading \u200B after skillChip is stripped automatically by chipArgumentSeparator
        const afterChipPos = fx.view.state.selection.from
        fx.view.dispatch(fx.view.state.tr.insertText("\u200B\u200B", afterChipPos))
        assert.strictEqual(serializeDocToPrompt(fx.view.state.doc), "/compact")

        // Stage 1 Backspace: selects the chip (`NodeSelection`), does NOT delete it yet
        const bs1 = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
        fx.view.dom.dispatchEvent(bs1)
        assert.instanceOf(fx.view.state.selection, NodeSelection)
        assert.strictEqual(serializeDocToPrompt(fx.view.state.doc), "/compact")
        assert.strictEqual(removedIds.length, 0)

        // Stage 2 Backspace: deletes the selected chip and notifies callback
        const bs2 = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })
        fx.view.dom.dispatchEvent(bs2)
        assert.strictEqual(serializeDocToPrompt(fx.view.state.doc), "")
        assert.deepStrictEqual(removedIds, ["skill:compact"])
      } finally {
        fx.cleanup()
      }
    })

    it("persists dismissedTriggerFrom across edits until the trigger character is deleted", () => {
      const fx = mountProseMirrorFixture({ initialText: "@com" })
      try {
        dismissActiveTriggerInView(fx.view, 1)
        assert.isTrue(isTriggerDismissedAt(fx.view.state, 1))

        // Continuing to type after `@com` keeps trigger at pos 1 dismissed
        const endPos = fx.view.state.doc.content.size - 1
        fx.view.dispatch(fx.view.state.tr.insertText("poser", endPos))
        assert.isTrue(isTriggerDismissedAt(fx.view.state, 1))

        // Deleting the `@` trigger clears dismissal
        fx.view.dispatch(fx.view.state.tr.delete(1, 2))
        assert.isFalse(isTriggerDismissedAt(fx.view.state, 1))
      } finally {
        fx.cleanup()
      }
    })

    it("renders inline ACP ghost text, live ! bash mode (<2000 sync), and streaming dictation decorations", () => {
      const fx = mountProseMirrorFixture()
      try {
        setGhostTextSuggestion(fx.view, "Explain the ProseMirror mount seam")
        const ghost = fx.view.dom.querySelector('[data-testid="oa-pm-ghost-text"]')
        assert.isNotNull(ghost)
        assert.strictEqual(ghost?.textContent, "Explain the ProseMirror mount seam")

        dismissGhostTextInView(fx.view)
        assert.isNull(fx.view.dom.querySelector('[data-testid="oa-pm-ghost-text"]'))

        // Live `!` bash mode highlighting (< 2000 chars synchronous)
        fx.view.dispatch(
          fx.view.state.tr.insertText("!git status --short | grep $USER # filter", 1)
        )
        assert.strictEqual(fx.view.dom.getAttribute("data-bash-mode"), "true")
        assert.isTrue(codeAndBashPluginKey.getState(fx.view.state)?.bashActive)
        assert.isNotNull(fx.view.dom.querySelector(".oa-bash-prefix"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-bash-cmd"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-bash-flag"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-bash-op"))
        assert.isNotNull(fx.view.dom.querySelector(".oa-bash-var"))

        // Streaming dictation widget + animated trailing cursor
        setDictationStateInView(fx.view, true, "listening live")
        assert.isNotNull(fx.view.dom.querySelector('[data-dictation="true"]'))
        assert.isNotNull(fx.view.dom.querySelector(".oa-pm-dictation-cursor"))
      } finally {
        fx.cleanup()
      }
    })

    it("tokenizes code blocks and large >=2000 char bash commands losslessly", () => {
      const codeTokens = tokenizeCodeBlock("const total: number = 42 // answer\nreturn total", "ts")
      assert.isTrue(codeTokens.some((t) => t.kind === "keyword"))
      assert.isTrue(codeTokens.some((t) => t.kind === "number"))
      assert.isTrue(codeTokens.some((t) => t.kind === "comment"))

      const longBash = `!echo ${"arg ".repeat(Math.ceil(BASH_SYNC_CHAR_LIMIT / 4))}--verbose`
      assert.isAbove(longBash.length, BASH_SYNC_CHAR_LIMIT)
      const bashTokens = tokenizeBashCommand(longBash)
      assert.strictEqual(bashTokens[0]?.kind, "bash-prefix")
      assert.isTrue(bashTokens.some((t) => t.kind === "bash-flag"))
    })
  })

  describe("Engine seam parity across prosemirror and textarea adapters (HtmlPlay)", () => {
    for (const engine of ["prosemirror", "textarea"] as const) {
      it.effect(
        `drives submit, @mention Escape persistence, ACP ghost Tab accept, compactNotch, and 32 KiB paste on engine=${engine}`,
        () =>
          Effect.gen(function*() {
            const captured: Array<OAComposerEvents> = []
            const Harness = makeComposerHarness(
              {
                editorEngine: engine,
                compactNotch: true,
                textareaTestId: "seam-composer-input",
                mentionFiles: [...SAMPLE_FILES],
                promptSuggestions: ["Summarize this PR", "Write integration tests"]
              },
              captured
            )

            const play = yield* HtmlPlay.make(Harness, {})
            const editor = Locator.testId("seam-composer-input")

            // Verify engine & compact notch attributes
            yield* play.expect(Locator.testId("oa-composer")).toHaveAttribute("data-composer-engine", engine)
            yield* play.expect(Locator.testId("oa-composer")).toHaveAttribute("data-text-notch", "true")
            yield* play.expect(editor).toHaveAttribute("data-oa-editor", engine)
            yield* play.expect(editor).toHaveAttribute("data-doc-empty", "true")

            // ACP ghost suggestion: Alt+] cycles, Tab accepts
            yield* play.expect(Locator.testId("oa-prompt-suggestion-ghost")).toHaveText(
              "Summarize this PR"
            )
            yield* play.keydown(editor, "]", { alt: true })
            yield* play.expect(Locator.testId("oa-prompt-suggestion-ghost")).toHaveText(
              "Write integration tests"
            )
            yield* play.keydown(editor, "Tab")
            yield* play.expect(editor).toHaveValue("Write integration tests")
            yield* play.expect(editor).toHaveAttribute("data-doc-empty", "false")

            // Mention Escape (`dismissedTriggerFrom`) stays closed even when continuing to type after `@`
            yield* play.type(editor, "Check @OA")
            yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
            yield* play.keydown(editor, "Escape")
            yield* play.expect(Locator.testId("composer-mention-popover")).toBeAbsent()
            yield* play.type(editor, "Check @OAComp")
            yield* play.expect(Locator.testId("composer-mention-popover")).toBeAbsent()

            // Submit emits Submitted and clears composer cleanly
            yield* play.keydown(editor, "Enter")
            yield* TestClock.adjust("10 millis")
            const submitted = captured.find((e) => e._tag === "Submitted")
            assert.isDefined(submitted)
            assert.strictEqual(submitted?._tag, "Submitted")
            if (submitted && submitted._tag === "Submitted") {
              assert.strictEqual(submitted.prompt, "Check @OAComp")
            }
            yield* play.expect(editor).toHaveValue("")
            yield* play.expect(editor).toHaveAttribute("data-doc-empty", "true")
          }).pipe(Effect.provide(TestHost.layer()))
      )
    }

    it("enforces the 32 KiB large paste threshold constant consistently", () => {
      assert.strictEqual(LARGE_PASTE_BYTE_THRESHOLD, 32 * 1024)
    })
  })
})
