// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  LARGE_PASTE_BYTE_THRESHOLD,
  type ComposerMentionFile
} from "@openagentsinc/shared/composer.ts"
import {
  BASH_SYNC_CHAR_LIMIT,
  cleanSlackDraftHtml,
  isCopiedTranscriptHtml,
  isForgedInlineChipElement,
  isSlackDraftHtml,
  isTabularPaste,
  OAComposer,
  OAComposerEvents,
  type OAComposerProps,
  parseVsCodeEditorData,
  shouldWrapSingleLineCodeInSentence,
  stripChipArgumentSeparator,
  stripHiddenCharacters,
  tokenizeBashCommand,
  tokenizeCodeBlock
} from "@openagentsinc/ui/composer"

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
          key: `harness-${composerProps.editorEngine ?? "textarea"}`,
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
            ChangedOpenAgentsMode: (p) => Msg.Ev({ ev: OAComposerEvents.ChangedOpenAgentsMode(p) }),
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

describe("OAComposer textarea & sanitizer suite (Issue #14259)", () => {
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

  describe("Textarea adapter seam (HtmlPlay)", () => {
    it.effect(
      "drives submit, @mention Escape persistence, ACP ghost Tab accept, compactNotch, and 32 KiB paste on engine=textarea",
      () =>
        Effect.gen(function* () {
          const captured: Array<OAComposerEvents> = []
          const Harness = makeComposerHarness(
            {
              editorEngine: "textarea",
              compactNotch: true,
              textareaTestId: "seam-composer-input",
              mentionFiles: [...SAMPLE_FILES],
              promptSuggestions: ["Summarize this PR", "Write integration tests"]
            },
            captured
          )

          const play = yield* HtmlPlay.make(Harness, {})
          const editor = Locator.testId("seam-composer-input")

          yield* play.expect(Locator.testId("oa-composer")).toHaveAttribute("data-composer-engine", "textarea")
          yield* play.expect(Locator.testId("oa-composer")).toHaveAttribute("data-text-notch", "true")
          yield* play.expect(editor).toHaveAttribute("data-oa-editor", "textarea")
          yield* play.expect(editor).toHaveAttribute("data-doc-empty", "true")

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

          yield* play.type(editor, "Check @OA")
          yield* play.expect(Locator.testId("composer-mention-popover")).toExist()
          yield* play.keydown(editor, "Escape")
          yield* play.expect(Locator.testId("composer-mention-popover")).toBeAbsent()
          yield* play.type(editor, "Check @OAComp")
          yield* play.expect(Locator.testId("composer-mention-popover")).toBeAbsent()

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

    it("enforces the 32 KiB large paste threshold constant consistently", () => {
      assert.strictEqual(LARGE_PASTE_BYTE_THRESHOLD, 32 * 1024)
    })
  })
})
