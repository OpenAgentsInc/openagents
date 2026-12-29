import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  PeonCoreWasm,
  PeonRuntime,
  createDefaultStorageAdapter,
  type PeonEvent,
  type PeonToolExecutionResult
} from "@openagentsinc/peon"
import { PeonPagePropsSchema, type PeonPageProps } from "./shared/pageSchema.ts"

const PeonMountArgs = {
  wasmUrl: Schema.String,
  demoPackUrl: Schema.String,
  releaseTag: Schema.String
}

declare global {
  interface Window {
    __PEON__?: {
      readonly ready: () => boolean
      readonly runPrompt: (prompt: string) => Promise<void>
      readonly getState: () => {
        readonly ready: boolean
        readonly wasmBytes: number
        readonly repo: string
        readonly fileCount: number
        readonly modifiedCount: number
        readonly addedCount: number
        readonly deletedCount: number
        readonly messageCount: number
        readonly lastEngine: string
        readonly lastDiff: string
      }
    }
  }
}

interface ThreadMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly engine?: string
  readonly elapsedMs?: number
  readonly redactedCount?: number
  readonly compiledContextBytes?: number
  readonly tools?: ReadonlyArray<PeonToolExecutionResult>
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function renderDiffHtml(diff: string): string {
  return diff
    .split("\n")
    .map((line) => {
      const esc = escapeHtml(line)
      if (line.startsWith("+") && !line.startsWith("+++")) {
        return `<div class="peon-diff-add">${esc}</div>`
      }
      if (line.startsWith("-") && !line.startsWith("---")) {
        return `<div class="peon-diff-del">${esc}</div>`
      }
      if (line.startsWith("@@") || line.startsWith("diff --git")) {
        return `<div class="peon-diff-hdr">${esc}</div>`
      }
      return `<div class="peon-diff-ctx">${esc}</div>`
    })
    .join("")
}

const AttachPeonWorkbench = Mount.makeStream(
  "peon-site/AttachPeonWorkbench",
  { args: PeonMountArgs },
  (container: HTMLElement, args) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (typeof window === "undefined" || typeof document === "undefined") {
          return Stream.empty
        }

        let disposed = false
        let runtime: PeonRuntime | null = null
        let ready = false
        let busy = false
        let filterQuery = ""
        let selectedFile: string | null = null
        let showDiffModal = false
        let showGithubBar = false
        let lastEngine = "Peon Sandbox"
        let draftTimer: ReturnType<typeof setTimeout> | null = null
        const messages: ThreadMessage[] = []

        const setStatus = (text: string, state: "idle" | "working" | "ready" | "error") => {
          const dot = container.querySelector<HTMLElement>("[data-peon-ring]")
          const label = container.querySelector<HTMLElement>("[data-peon-engine]")
          if (dot) {
            dot.dataset["state"] = state
            dot.textContent = state === "working" ? "◠" : state === "ready" ? "●" : "○"
          }
          if (label) label.textContent = text
        }

        const renderHeader = () => {
          const repoEl = container.querySelector<HTMLElement>("[data-peon-repo]")
          const diffBtn = container.querySelector<HTMLElement>("[data-peon-diff-btn]")
          const patchBtn = container.querySelector<HTMLButtonElement>("[data-peon-patch-btn]")
          if (!runtime) return
          const s = runtime.workspace.currentSummary()
          const changes = s.modifiedCount + s.addedCount + s.deletedCount
          if (repoEl) {
            repoEl.textContent = `${s.repo} · ${s.fileCount} files`
          }
          if (diffBtn) {
            diffBtn.textContent = changes > 0 ? `Diff (${changes})` : "Diff"
          }
          if (patchBtn) {
            patchBtn.disabled = changes === 0
          }
        }

        const renderFileTree = () => {
          const listEl = container.querySelector<HTMLElement>("[data-peon-files]")
          if (!listEl || !runtime) return
          const allPaths = runtime.workspace.listAllPaths()
          const cowMap = new Map(runtime.workspace.listCowChanges().map((c) => [c.path, c.kind]))
          const q = filterQuery.trim()
          const visiblePaths = q
            ? runtime.core.fuzzyRank(q, allPaths, 80, 0).map((r) => allPaths[r.index]!).filter(Boolean)
            : allPaths.slice(0, 120)

          if (visiblePaths.length === 0) {
            listEl.innerHTML = `<div class="peon-empty-hint">No matching files</div>`
            return
          }

          listEl.innerHTML = visiblePaths
            .map((p) => {
              const active = selectedFile === p ? " is-active" : ""
              const badge = cowMap.get(p)
              const badgeHtml = badge
                ? `<span class="peon-cow-tag is-${badge.toLowerCase()}">${badge}</span>`
                : ""
              return `<button type="button" class="peon-file-row${active}" data-open-file="${escapeHtml(p)}"><span class="peon-file-path">${escapeHtml(p)}</span>${badgeHtml}</button>`
            })
            .join("")
        }

        const renderInspector = () => {
          const pane = container.querySelector<HTMLElement>("[data-peon-inspector]")
          const titleEl = container.querySelector<HTMLElement>("[data-peon-inspector-title]")
          const bodyEl = container.querySelector<HTMLElement>("[data-peon-inspector-body]")
          const resetBtn = container.querySelector<HTMLButtonElement>("[data-peon-reset-file]")
          if (!pane || !titleEl || !bodyEl || !runtime) return

          if (showDiffModal) {
            pane.classList.add("is-open")
            const diff = runtime.workspace.repoDiff()
            titleEl.textContent = "Workspace diff"
            if (resetBtn) resetBtn.hidden = !diff
            bodyEl.innerHTML = diff
              ? `<div class="peon-diff-view">${renderDiffHtml(diff)}</div>`
              : `<div class="peon-empty-hint">Working tree clean</div>`
            return
          }

          if (!selectedFile) {
            pane.classList.remove("is-open")
            return
          }

          pane.classList.add("is-open")
          const content = runtime.workspace.readFile(selectedFile)
          const fileDiff = runtime.workspace.repoDiff(selectedFile)
          titleEl.textContent = selectedFile
          if (resetBtn) resetBtn.hidden = !fileDiff
          if (content === null) {
            bodyEl.innerHTML = `<div class="peon-empty-hint">File deleted in overlay</div>`
            return
          }
          const linesHtml = content
            .split("\n")
            .slice(0, 600)
            .map(
              (ln, i) =>
                `<div class="peon-code-line"><span class="peon-ln">${i + 1}</span><span>${escapeHtml(ln)}</span></div>`
            )
            .join("")
          const diffBlock = fileDiff
            ? `<div class="peon-inspector-diff"><div class="peon-sub-label">Overlay diff</div><div class="peon-diff-view">${renderDiffHtml(fileDiff)}</div></div>`
            : ""
          bodyEl.innerHTML = `${diffBlock}<div class="peon-code-view">${linesHtml}</div>`
        }

        const renderThread = () => {
          const threadEl = container.querySelector<HTMLElement>("[data-peon-thread]")
          if (!threadEl) return
          if (messages.length === 0) {
            threadEl.innerHTML = `
              <div class="peon-welcome">
                <div class="peon-welcome-ring">○</div>
                <h1 class="peon-welcome-title">Peon</h1>
                <p class="peon-welcome-sub">Tiny coding agent in the browser. Zero-import Coax WASM, OARP1 repo pack, CoW diffs.</p>
                <div class="peon-chips">
                  <button type="button" class="peon-chip" data-quick-prompt="repo_map">Map repo</button>
                  <button type="button" class="peon-chip" data-quick-prompt="grep Peon">Search Peon</button>
                  <button type="button" class="peon-chip" data-quick-prompt="js: repo.info()">Run js_eval</button>
                  <button type="button" class="peon-chip" data-quick-prompt="device_status">Runtime info</button>
                </div>
              </div>
            `
            return
          }

          threadEl.innerHTML = messages
            .map((m) => {
              if (m.role === "user") {
                return `<article class="peon-msg is-user"><div class="peon-msg-body">${escapeHtml(m.text)}</div></article>`
              }
              const toolsHtml = (m.tools ?? [])
                .map((t) => {
                  const statusCls = t.ok ? "is-ok" : "is-err"
                  const diffHtml = t.diff
                    ? `<div class="peon-diff-view peon-inline-diff">${renderDiffHtml(t.diff)}</div>`
                    : `<pre class="peon-tool-pre">${escapeHtml(t.content.slice(0, 2400))}</pre>`
                  return `
                    <details class="peon-tool-card" ${t.diff ? "open" : ""}>
                      <summary class="peon-tool-summary">
                        <span class="peon-tool-dot ${statusCls}"></span>
                        <span class="peon-tool-name">${escapeHtml(t.preview)}</span>
                        <span class="peon-tool-ms">${t.elapsedMs.toFixed(1)} ms</span>
                      </summary>
                      ${diffHtml}
                    </details>
                  `
                })
                .join("")

              const metaParts: string[] = []
              if (m.engine) metaParts.push(m.engine)
              if (typeof m.elapsedMs === "number") metaParts.push(`${m.elapsedMs.toFixed(1)} ms`)
              if (typeof m.compiledContextBytes === "number") metaParts.push(`ctx ${m.compiledContextBytes} B`)
              if (m.redactedCount && m.redactedCount > 0) metaParts.push(`redacted ${m.redactedCount}`)

              return `
                <article class="peon-msg is-assistant">
                  ${toolsHtml}
                  ${toolsHtml ? "" : `<pre class="peon-tool-pre">${escapeHtml(m.text)}</pre>`}
                  <div class="peon-msg-meta">${escapeHtml(metaParts.join(" · "))}</div>
                </article>
              `
            })
            .join("")
          threadEl.scrollTop = threadEl.scrollHeight
        }

        const executePrompt = async (raw: string) => {
          const text = raw.trim()
          if (!text || !runtime) return
          if (draftTimer) {
            clearTimeout(draftTimer)
            draftTimer = null
          }
          const inputEl = container.querySelector<HTMLTextAreaElement>("[data-peon-input]")
          if (inputEl) inputEl.value = ""
          void runtime.journal.saveDraft("")

          if (busy) {
            const q = runtime.queueSteering(text)
            setStatus(`Steered (${q.pendingCount} queued)`, "working")
            return
          }

          busy = true
          setStatus("Working", "working")
          const collectedTools: PeonToolExecutionResult[] = []
          messages.push({ id: `u_${Date.now()}`, role: "user", text })
          renderThread()

          try {
            const onEvent = (ev: PeonEvent) => {
              if (ev._tag === "ToolCallResult") {
                collectedTools.push(ev.result)
                if (ev.result.filePath && (ev.result.name === "read" || ev.result.name === "edit" || ev.result.name === "write")) {
                  selectedFile = ev.result.filePath
                  showDiffModal = false
                }
              } else if (ev._tag === "Done") {
                lastEngine = ev.engine
                messages.push({
                  id: ev.turnId,
                  role: "assistant",
                  text: ev.text,
                  engine: ev.engine,
                  elapsedMs: ev.elapsedMs,
                  redactedCount: ev.redactedCount,
                  compiledContextBytes: ev.compiledContextBytes,
                  tools: collectedTools
                })
              }
            }
            await runtime.runTurn(text, onEvent)
          } catch (err) {
            messages.push({
              id: `e_${Date.now()}`,
              role: "assistant",
              text: err instanceof Error ? err.message : String(err),
              engine: "Peon Sandbox · Error"
            })
          } finally {
            busy = false
            setStatus(lastEngine, "ready")
            renderHeader()
            renderFileTree()
            renderInspector()
            renderThread()
          }
        }

        // Delegate DOM events cleanly
        const onClick = (ev: Event) => {
          const target = ev.target as HTMLElement | null
          if (!target || !runtime) return

          const openFileBtn = target.closest<HTMLElement>("[data-open-file]")
          if (openFileBtn) {
            selectedFile = openFileBtn.dataset["openFile"] ?? null
            showDiffModal = false
            renderFileTree()
            renderInspector()
            return
          }

          const quickBtn = target.closest<HTMLElement>("[data-quick-prompt]")
          if (quickBtn) {
            const p = quickBtn.dataset["quickPrompt"] ?? ""
            if (p) void executePrompt(p)
            return
          }

          if (target.closest("[data-peon-diff-btn]")) {
            showDiffModal = !showDiffModal
            renderInspector()
            return
          }

          if (target.closest("[data-peon-close-inspector]")) {
            showDiffModal = false
            selectedFile = null
            renderFileTree()
            renderInspector()
            return
          }

          if (target.closest("[data-peon-reset-file]")) {
            const p = showDiffModal ? undefined : (selectedFile ?? undefined)
            void runtime.workspace.repoReset(p).then(() => {
              renderHeader()
              renderFileTree()
              renderInspector()
            })
            return
          }

          if (target.closest("[data-peon-patch-btn]")) {
            const patch = runtime.workspace.repoDiff()
            if (!patch) return
            const blob = new Blob([`${patch}\n`], { type: "text/x-diff" })
            const url = URL.createObjectURL(blob)
            const a = document.createElement("a")
            a.href = url
            a.download = "peon-changes.patch"
            a.click()
            URL.revokeObjectURL(url)
            return
          }

          if (target.closest("[data-peon-trace-btn]")) {
            void runtime.exportSanitizedTraceJsonl().then((jsonl) => {
              const blob = new Blob([jsonl], { type: "application/x-ndjson" })
              const url = URL.createObjectURL(blob)
              const a = document.createElement("a")
              a.href = url
              a.download = "peon-trace.jsonl"
              a.click()
              URL.revokeObjectURL(url)
            })
            return
          }

          if (target.closest("[data-peon-github-toggle]")) {
            showGithubBar = !showGithubBar
            const bar = container.querySelector<HTMLElement>("[data-peon-github-bar]")
            if (bar) bar.hidden = !showGithubBar
            return
          }
        }

        const onSubmit = (ev: Event) => {
          const form = ev.target as HTMLFormElement | null
          if (!form) return
          ev.preventDefault()
          if (form.matches("[data-peon-composer-form]")) {
            const inputEl = container.querySelector<HTMLTextAreaElement>("[data-peon-input]")
            if (inputEl) void executePrompt(inputEl.value)
          } else if (form.matches("[data-peon-github-form]")) {
            const repoIn = form.querySelector<HTMLInputElement>("[data-peon-github-repo]")
            const refIn = form.querySelector<HTMLInputElement>("[data-peon-github-ref]")
            const repo = repoIn?.value.trim() ?? ""
            const ref = refIn?.value.trim() || "main"
            if (repo) {
              showGithubBar = false
              const bar = container.querySelector<HTMLElement>("[data-peon-github-bar]")
              if (bar) bar.hidden = true
              void executePrompt(`github_sync ${repo} ${ref}`)
            }
          }
        }

        const onInput = (ev: Event) => {
          const el = ev.target as HTMLElement | null
          if (!el) return
          if (el.matches("[data-peon-search]")) {
            filterQuery = (el as HTMLInputElement).value
            renderFileTree()
          } else if (el.matches("[data-peon-input]") && runtime) {
            const val = (el as HTMLTextAreaElement).value
            if (draftTimer) clearTimeout(draftTimer)
            draftTimer = setTimeout(() => {
              void runtime?.journal.saveDraft(val)
            }, 300)
          }
        }

        const onKeyDown = (ev: KeyboardEvent) => {
          const el = ev.target as HTMLElement | null
          if (el?.matches("[data-peon-input]") && ev.key === "Enter" && !ev.shiftKey) {
            ev.preventDefault()
            void executePrompt((el as HTMLTextAreaElement).value)
          }
        }

        container.addEventListener("click", onClick)
        container.addEventListener("submit", onSubmit)
        container.addEventListener("input", onInput)
        container.addEventListener("keydown", onKeyDown)

        // Boot Peon asynchronously: fetch peon-core.wasm + demo OARP1 pack + recover OPFS session!
        void (async () => {
          try {
            setStatus("Loading peon-core.wasm", "working")
            const [core, demoResp] = await Promise.all([
              PeonCoreWasm.fromUrl(args.wasmUrl),
              fetch(args.demoPackUrl)
            ])
            if (disposed) return
            const storage = createDefaultStorageAdapter()
            runtime = new PeonRuntime(core, storage, { sessionId: "peon-web-main" })

            if (demoResp.ok) {
              const zstBytes = new Uint8Array(await demoResp.arrayBuffer())
              await runtime.mountDemoOarp1Zst(zstBytes)
            } else {
              await runtime.workspace.mountInMemoryFiles({
                repo: "OpenAgentsInc/peon-starter",
                files: [
                  {
                    path: "README.md",
                    content: "# Peon Starter Workspace\n\nLoad any public GitHub repo or edit files locally.\n"
                  }
                ]
              })
            }

            const recovered = await runtime.recoverSession()
            if (recovered.draft) {
              const inputEl = container.querySelector<HTMLTextAreaElement>("[data-peon-input]")
              if (inputEl) inputEl.value = recovered.draft
            }
            for (const entry of recovered.entries) {
              if (entry.kind === "turn_started") {
                messages.push({
                  id: `r_u_${entry.seq}`,
                  role: "user",
                  text: String(entry.data["prompt"] ?? "")
                })
              } else if (entry.kind === "turn_committed") {
                messages.push({
                  id: `r_a_${entry.seq}`,
                  role: "assistant",
                  text: `Restored from OPFS journal (seq ${entry.seq}, ${String(entry.data["toolCount"] ?? 0)} tools).`,
                  engine: String(entry.data["engine"] ?? "Peon Sandbox")
                })
              }
            }

            lastEngine = `Peon Sandbox · ${(core.wasmBytes / 1024).toFixed(1)} KiB wasm`
            ready = true
            container.dataset["peonReady"] = "true"
            setStatus(lastEngine, "ready")
            renderHeader()
            renderFileTree()
            renderInspector()
            renderThread()
          } catch (err) {
            setStatus(err instanceof Error ? err.message : "Boot error", "error")
          }
        })()

        window.__PEON__ = {
          ready: () => ready,
          runPrompt: async (p: string) => {
            await executePrompt(p)
          },
          getState: () => {
            const s = runtime?.workspace.currentSummary()
            return {
              ready,
              wasmBytes: runtime?.core.wasmBytes ?? 0,
              repo: s?.repo ?? "unmounted",
              fileCount: s?.fileCount ?? 0,
              modifiedCount: s?.modifiedCount ?? 0,
              addedCount: s?.addedCount ?? 0,
              deletedCount: s?.deletedCount ?? 0,
              messageCount: messages.length,
              lastEngine,
              lastDiff: runtime?.workspace.repoDiff() ?? ""
            }
          }
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true
            if (draftTimer) clearTimeout(draftTimer)
            container.removeEventListener("click", onClick)
            container.removeEventListener("submit", onSubmit)
            container.removeEventListener("input", onInput)
            container.removeEventListener("keydown", onKeyDown)
            delete window.__PEON__
          })
        )

        return Stream.never
      })
    )
)

export const PeonModelSchema = PeonPagePropsSchema
export type PeonModel = PeonPageProps

export const PeonMsgSchema = Schema.Union([Schema.TaggedStruct("Noop", {})])
export type PeonMsg = typeof PeonMsgSchema.Type

export function renderPeonSiteView(h: Html.H<PeonMsg>, model: PeonModel) {
  return h
    .div([
      h
        .header([
          h
            .div([
              h.span("○").class("peon-ring").attrs({ "data-peon-ring": "true", "data-state": "idle" }),
              h.span("Peon").class("peon-brand"),
              h.span("Loading workspace").class("peon-repo-pill").attrs({ "data-peon-repo": "true" })
            ])
            .class("peon-bar-left"),
          h
            .div([
              h.span("Booting").class("peon-engine-pill").attrs({ "data-peon-engine": "true" }),
              h.button("Load GitHub").class("peon-btn").attrs({ type: "button", "data-peon-github-toggle": "true" }),
              h.button("Diff").class("peon-btn").attrs({ type: "button", "data-peon-diff-btn": "true" }),
              h.button("Download patch").class("peon-btn").attrs({ type: "button", "data-peon-patch-btn": "true", disabled: "true" }),
              h.button("Export trace").class("peon-btn").attrs({ type: "button", "data-peon-trace-btn": "true" })
            ])
            .class("peon-bar-right")
        ])
        .class("peon-topbar"),
      h
        .form([
          h
            .input
            .class("peon-gh-input")
            .attrs({
              type: "text",
              placeholder: "owner/repo (e.g. OpenAgentsInc/openagents)",
              "data-peon-github-repo": "true"
            }),
          h
            .input
            .class("peon-gh-ref")
            .attrs({
              type: "text",
              value: "main",
              placeholder: "branch",
              "data-peon-github-ref": "true"
            }),
          h.button("Sync repo").class("peon-btn is-primary").attrs({ type: "submit" })
        ])
        .class("peon-github-bar")
        .attrs({ hidden: "true", "data-peon-github-bar": "true", "data-peon-github-form": "true" }),
      h
        .div([
          h
            .aside([
              h
                .input
                .class("peon-search")
                .attrs({
                  type: "search",
                  placeholder: "Filter files",
                  "data-peon-search": "true"
                }),
              h.div([]).class("peon-files").attrs({ "data-peon-files": "true" })
            ])
            .class("peon-rail"),
          h
            .main([
              h.section([]).class("peon-thread").attrs({ "data-peon-thread": "true" }),
              h
                .form([
                  h
                    .textarea
                    .class("peon-input")
                    .attrs({
                      rows: "2",
                      placeholder: "Ask Peon or run repo_map, grep, read, edit, js:",
                      "data-peon-input": "true"
                    }),
                  h.button("Send").class("peon-send").attrs({ type: "submit" })
                ])
                .class("peon-composer")
                .attrs({ "data-peon-composer-form": "true" })
            ])
            .class("peon-stage"),
          h
            .aside([
              h
                .div([
                  h.span("File").class("peon-inspector-title").attrs({ "data-peon-inspector-title": "true" }),
                  h
                    .div([
                      h.button("Reset").class("peon-btn").attrs({ type: "button", hidden: "true", "data-peon-reset-file": "true" }),
                      h.button("Close").class("peon-btn").attrs({ type: "button", "data-peon-close-inspector": "true" })
                    ])
                    .class("peon-inspector-actions")
                ])
                .class("peon-inspector-head"),
              h.div([]).class("peon-inspector-body").attrs({ "data-peon-inspector-body": "true" })
            ])
            .class("peon-inspector")
            .attrs({ "data-peon-inspector": "true" })
        ])
        .class("peon-body")
    ])
    .class("peon-shell")
    .attrs({ "data-peon-release": model.releaseTag })
    .onMount(
      AttachPeonWorkbench({
        wasmUrl: model.wasmUrl,
        demoPackUrl: model.demoPackUrl,
        releaseTag: model.releaseTag
      })
    )
}

export const PeonSiteApp = Html.component({
  name: "PeonSiteApp",
  props: PeonPagePropsSchema,
  model: PeonModelSchema,
  message: PeonMsgSchema,
  restore: false
}).make({
  init: ($): PeonModel => $.props,
  update: {
    Noop: ($) => $.model
  },
  view: (h, model) => renderPeonSiteView(h, model)
})
