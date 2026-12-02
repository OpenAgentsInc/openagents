import type { Node as PMNode } from "prosemirror-model"
import { Plugin, PluginKey, type EditorState } from "prosemirror-state"
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view"
import {
  BASH_SYNC_CHAR_LIMIT,
  syntaxClassForKind,
  tokenizeBashCommand,
  type SyntaxRangeToken
} from "../../syntaxTokenizer.ts"
import {
  createComposerSyntaxWorker,
  type ComposerSyntaxWorkerClient,
  type SyntaxWorkerBlockRequest,
  type SyntaxWorkerResponse
} from "../../syntaxWorker.ts"
import { isBashModePrompt } from "../../pasteSanitizer.ts"

/**
 * Code-Block Async Worker Highlighting + Live `!` Bash-Mode Highlighting + Ultrathink Cues:
 *
 * - Fenced `codeBlock` nodes: offloads tokenization to `ComposerSyntaxWorkerClient` with a
 *   monotonic generation counter (`gen`), mapping stale decorations through `tr.mapping`
 *   while background tokenization runs so zero frames drop while typing.
 * - `!` Bash mode: highlights synchronously when `doc.content.size < 2000` (`BASH_SYNC_CHAR_LIMIT`),
 *   switching seamlessly to the async Web Worker at `>= 2000` chars.
 * - `ultra(code|plan|review|think)` live inline keyword emphasis (automatically suppressed
 *   when in `!` bash mode).
 */

const ULTRATHINK_RE = /\bultra(?:code|plan|review|think)\b/gi

interface CodeAndBashState {
  readonly gen: number
  readonly codeDecorations: DecorationSet
  readonly bashDecorations: DecorationSet
  readonly bashActive: boolean
}

export const codeAndBashPluginKey = new PluginKey<CodeAndBashState>("oa/codeAndBash")

const collectCodeBlocks = (doc: PMNode): ReadonlyArray<SyntaxWorkerBlockRequest> => {
  const blocks: Array<SyntaxWorkerBlockRequest> = []
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      blocks.push({
        pos: pos + 1,
        text: node.textContent,
        language: typeof node.attrs["language"] === "string" ? node.attrs["language"] : undefined
      })
      return false
    }
    return true
  })
  return blocks
}

const tokensToInlineDecorations = (
  doc: PMNode,
  basePos: number,
  tokens: ReadonlyArray<SyntaxRangeToken>
): Array<Decoration> => {
  const maxPos = doc.content.size
  const decos: Array<Decoration> = []
  for (const tok of tokens) {
    const cls = syntaxClassForKind(tok.kind)
    if (cls.length === 0) continue
    const from = basePos + tok.from
    const to = basePos + tok.to
    if (from >= 0 && to > from && to <= maxPos) {
      decos.push(Decoration.inline(from, to, { class: cls }))
    }
  }
  return decos
}

const buildSyncBashDecorations = (doc: PMNode): DecorationSet => {
  const first = doc.firstChild
  if (!first || first.type.name !== "paragraph") return DecorationSet.empty
  const decos: Array<Decoration> = []
  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return false
    const text = node.textContent
    if (text.length === 0) return false
    const tokens = tokenizeBashCommand(text)
    decos.push(...tokensToInlineDecorations(doc, pos + 1, tokens))
    return false
  })
  return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty
}

const buildUltrathinkDecorations = (doc: PMNode): DecorationSet => {
  const decos: Array<Decoration> = []
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false
    if (!node.isTextblock) return true
    let offset = pos + 1
    node.forEach((child) => {
      if (child.isText && child.text) {
        ULTRATHINK_RE.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = ULTRATHINK_RE.exec(child.text)) !== null) {
          decos.push(
            Decoration.inline(offset + m.index, offset + m.index + m[0].length, {
              class: "oa-pm-ultrathink",
              spellcheck: "false",
              title: "Extended reasoning keyword"
            })
          )
        }
      }
      offset += child.nodeSize
    })
    return false
  })
  return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty
}

export const createCodeAndBashPlugin = (): Plugin => {
  let activeView: EditorView | null = null
  let worker: ComposerSyntaxWorkerClient | null = null

  const applyWorkerResponse = (res: SyntaxWorkerResponse) => {
    if (!activeView || activeView.isDestroyed) return
    const current = codeAndBashPluginKey.getState(activeView.state)
    if (!current || res.gen !== current.gen) return

    if (res.mode === "codeblocks" && res.blocks) {
      const decos: Array<Decoration> = []
      for (const block of res.blocks) {
        decos.push(...tokensToInlineDecorations(activeView.state.doc, block.pos, block.tokens))
      }
      const nextSet = decos.length > 0 ? DecorationSet.create(activeView.state.doc, decos) : DecorationSet.empty
      activeView.dispatch(
        activeView.state.tr
          .setMeta(codeAndBashPluginKey, { type: "codeblocks", gen: res.gen, set: nextSet })
          .setMeta("addToHistory", false)
      )
      return
    }

    if (res.mode === "bash" && res.bashTokens) {
      const decos = tokensToInlineDecorations(
        activeView.state.doc,
        res.bashBasePos ?? 1,
        res.bashTokens
      )
      const nextSet = decos.length > 0 ? DecorationSet.create(activeView.state.doc, decos) : DecorationSet.empty
      activeView.dispatch(
        activeView.state.tr
          .setMeta(codeAndBashPluginKey, { type: "bash", gen: res.gen, set: nextSet })
          .setMeta("addToHistory", false)
      )
    }
  }

  const scheduleAsyncHighlight = (state: EditorState, gen: number) => {
    if (!worker) return
    const blocks = collectCodeBlocks(state.doc)
    if (blocks.length > 0) {
      worker.schedule({ gen, mode: "codeblocks", blocks })
    }
    const text = state.doc.textContent
    if (isBashModePrompt(text) && state.doc.content.size >= BASH_SYNC_CHAR_LIMIT) {
      const first = state.doc.firstChild
      if (first && first.type.name === "paragraph") {
        worker.schedule({
          gen,
          mode: "bash",
          bashText: first.textContent,
          bashBasePos: 1
        })
      }
    }
  }

  return new Plugin<CodeAndBashState>({
    key: codeAndBashPluginKey,
    state: {
      init: (_cfg, state) => {
        const bashActive = isBashModePrompt(state.doc.textContent)
        const bashDecorations =
          bashActive && state.doc.content.size < BASH_SYNC_CHAR_LIMIT
            ? buildSyncBashDecorations(state.doc)
            : DecorationSet.empty
        return {
          gen: 1,
          codeDecorations: DecorationSet.empty,
          bashDecorations,
          bashActive
        }
      },
      apply: (tr, prev, _oldState, newState) => {
        const meta = tr.getMeta(codeAndBashPluginKey) as
          | { readonly type: "codeblocks" | "bash"; readonly gen: number; readonly set: DecorationSet }
          | undefined
        if (meta) {
          if (meta.gen !== prev.gen) return prev
          return meta.type === "codeblocks"
            ? { ...prev, codeDecorations: meta.set }
            : { ...prev, bashDecorations: meta.set }
        }
        if (!tr.docChanged) return prev
        const nextGen = prev.gen + 1
        const bashActive = isBashModePrompt(newState.doc.textContent)
        const mappedCode = prev.codeDecorations.map(tr.mapping, newState.doc)
        const bashDecorations = bashActive
          ? newState.doc.content.size < BASH_SYNC_CHAR_LIMIT
            ? buildSyncBashDecorations(newState.doc)
            : prev.bashDecorations.map(tr.mapping, newState.doc)
          : DecorationSet.empty
        return {
          gen: nextGen,
          codeDecorations: mappedCode,
          bashDecorations,
          bashActive
        }
      }
    },
    props: {
      attributes: (state) => {
        const st = codeAndBashPluginKey.getState(state)
        return st?.bashActive ? { "data-bash-mode": "true" } : {}
      },
      decorations: (state) => {
        const st = codeAndBashPluginKey.getState(state)
        if (!st) return DecorationSet.empty
        const all: Array<Decoration> = []
        st.codeDecorations.find().forEach((d) => all.push(d))
        if (st.bashActive) {
          st.bashDecorations.find().forEach((d) => all.push(d))
        } else {
          buildUltrathinkDecorations(state.doc).find().forEach((d) => all.push(d))
        }
        return all.length > 0 ? DecorationSet.create(state.doc, all) : DecorationSet.empty
      }
    },
    view: (view) => {
      activeView = view
      worker = createComposerSyntaxWorker(applyWorkerResponse)
      const initState = codeAndBashPluginKey.getState(view.state)
      if (initState) {
        scheduleAsyncHighlight(view.state, initState.gen)
      }
      return {
        update: (nextView, prevState) => {
          activeView = nextView
          if (nextView.state.doc === prevState.doc) return
          const st = codeAndBashPluginKey.getState(nextView.state)
          if (st) {
            scheduleAsyncHighlight(nextView.state, st.gen)
          }
        },
        destroy: () => {
          activeView = null
          worker?.dispose()
          worker = null
        }
      }
    }
  })
}
