import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export interface DuplicateActionAllowEntry {
  readonly screen: string
  readonly pair: readonly [string, string]
  readonly reason: string
}

export interface ClickableControlRecord {
  readonly index: number
  readonly tag: string
  readonly role: string
  readonly name: string
  readonly testId: string | null
  readonly actionSignature: string | null
  readonly stateSignature: string | null
  readonly descriptor: string
}

export interface DuplicateActionFinding {
  readonly kind: "same_message" | "same_effect" | "same_name"
  readonly value: string
  readonly first: ClickableControlRecord
  readonly second: ClickableControlRecord
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ALLOWLIST_PATH = path.resolve(
  __dirname,
  "../../../../../docs/design/screens/duplicate-actions.allow.json"
)

export const loadDuplicateActionAllowlist = (
  filePath = DEFAULT_ALLOWLIST_PATH
): ReadonlyArray<DuplicateActionAllowEntry> => {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"))
  if (!Array.isArray(raw)) {
    throw new Error(`Expected array in ${filePath}`)
  }
  for (const entry of raw) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.screen !== "string" ||
      !Array.isArray(entry.pair) ||
      entry.pair.length !== 2 ||
      typeof entry.reason !== "string" ||
      entry.reason.trim().length === 0 ||
      entry.reason.includes("\n")
    ) {
      throw new Error(
        `Invalid allowlist entry in ${filePath}: each entry requires screen, pair [a, b], and a non-empty one-line reason.`
      )
    }
  }
  return raw as ReadonlyArray<DuplicateActionAllowEntry>
}

const CLICKABLE_ROLES = [
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "switch",
  "option",
  "treeitem"
] as const

const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined && typeof rec[k] !== "function")
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`
}

const isElementDisabled = (node: TestHost.TestElement): boolean => {
  if (node.props["disabled"] === true) return true
  if (node.attrs["disabled"] !== undefined && node.attrs["disabled"] !== "false") return true
  if (node.attrs["aria-disabled"] === "true") return true
  return false
}

const HIDDEN_CLASS_TOKENS = new Set(["hidden", "sr-only", "oa-sr-only"])

const isResponsiveHiddenClass = (tok: string): boolean => {
  const w = typeof window !== "undefined" ? window.innerWidth || 1440 : 1440
  if (tok === "sm:hidden" && w >= 640) return true
  if (tok === "md:hidden" && w >= 768) return true
  if (tok === "lg:hidden" && w >= 1024) return true
  if (tok === "xl:hidden" && w >= 1280) return true
  if (tok === "max-md:block" || tok === "max-sm:block") return false
  return false
}

const isHiddenOrInertSubtree = (node: TestHost.TestElement): boolean => {
  for (let cur: TestHost.TestElement | undefined = node; cur !== undefined; cur = cur.parent) {
    if (cur.props["hidden"] === true || cur.attrs["hidden"] !== undefined) return true
    if (cur.attrs["aria-hidden"] === "true") return true
    if (cur.props["inert"] === true || cur.attrs["inert"] !== undefined) return true
    if (cur.attrs["data-state"] === "closed") return true
    if (cur.attrs["data-closed"] !== undefined) return true
    if (
      cur.attrs["data-slot"] === "sidebar-backdrop" &&
      (typeof window === "undefined" || (window.innerWidth || 1440) >= 768)
    ) {
      return true
    }
    if (cur.tag === "dialog" && cur.attrs["open"] === undefined && cur.props["open"] !== true) {
      return true
    }
    if (
      cur.parent?.tag === "details" &&
      cur.tag !== "summary" &&
      cur.parent.attrs["open"] === undefined &&
      cur.parent.props["open"] !== true
    ) {
      return true
    }
    const cls = cur.attrs["class"] ?? ""
    if (cls.length > 0) {
      for (const tok of cls.split(/\s+/)) {
        if (HIDDEN_CLASS_TOKENS.has(tok) || isResponsiveHiddenClass(tok)) return true
      }
    }
    const style = cur.attrs["style"] ?? ""
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true
  }
  return false
}

const textContentOf = (node: TestHost.TestNode): string => {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  if (node.attrs["aria-hidden"] === "true") return ""
  const cls = node.attrs["class"] ?? ""
  if (cls.length > 0) {
    for (const tok of cls.split(/\s+/)) {
      if (HIDDEN_CLASS_TOKENS.has(tok)) return ""
    }
  }
  return node.children.map(textContentOf).join(" ")
}

const collectVisibleClickableNodes = (
  root: {
    readonly container: TestHost.TestElement
    readonly all: (locator: any) => ReadonlyArray<TestHost.TestNode>
  }
): ReadonlyArray<{ readonly node: TestHost.TestElement; readonly role: string }> => {
  const seen = new Set<TestHost.TestElement>()
  const found: Array<{ readonly node: TestHost.TestElement; readonly role: string }> = []

  for (const role of CLICKABLE_ROLES) {
    const matches = root.all(HtmlLocator.role(role))
    for (const m of matches) {
      if (m._tag !== "Element" || seen.has(m)) continue
      if (isElementDisabled(m) || isHiddenOrInertSubtree(m)) continue
      // In ConnectorTree, <li role="treeitem"> wraps <span class="oa-tree-row"> which owns the click handler.
      if (
        role === "treeitem" &&
        !Object.hasOwn(m.handlers, "click") &&
        m.children.some(
          (c: TestHost.TestNode) => c._tag === "Element" && Object.hasOwn(c.handlers, "click")
        )
      ) {
        continue
      }
      seen.add(m)
      found.push({ node: m, role })
    }
  }

  // Also include any visible non-role element with an explicit click handler
  const walk = (n: TestHost.TestNode) => {
    if (n._tag !== "Element") return
    if (isHiddenOrInertSubtree(n)) return
    if (!seen.has(n) && !isElementDisabled(n) && Object.hasOwn(n.handlers, "click")) {
      seen.add(n)
      found.push({ node: n, role: n.attrs["role"] ?? n.tag })
    }
    for (const child of n.children) walk(child)
  }
  walk(root.container)

  return found
}

const controlKey = (ctrl: ClickableControlRecord): string =>
  ctrl.testId ?? `${ctrl.role}:${ctrl.name || `#${ctrl.index}`}`

const isPairAllowlisted = (
  allowlist: ReadonlyArray<DuplicateActionAllowEntry>,
  screen: string,
  a: ClickableControlRecord,
  b: ClickableControlRecord
): boolean => {
  const ka = controlKey(a)
  const kb = controlKey(b)
  return allowlist.some(
    (entry) =>
      entry.screen === screen &&
      ((entry.pair[0] === ka && entry.pair[1] === kb) ||
        (entry.pair[0] === kb && entry.pair[1] === ka))
  )
}

/**
 * Mounts a screen in `TestHost`, collects every visible non-inert clickable
 * control with its computed accessible name and the effective message+args
 * dispatched on click, and reports any pair of controls on the same screen
 * that dispatch the same message+args or carry the same accessible name.
 */
export const collectScreenDuplicateActions = <Model, Msg, Events, Props>(opts: {
  readonly screen: string
  readonly mount: () => Effect.Effect<TestHost.TestRoot<Model, Msg, Events, Props>, any, any>
  readonly layer?: (() => any) | undefined
  readonly allowlist?: ReadonlyArray<DuplicateActionAllowEntry> | undefined
}) =>
  Effect.gen(function* () {
    const allowlist = opts.allowlist ?? loadDuplicateActionAllowlist()
    const runProbe = <A>(eff: Effect.Effect<A, any, any>): Effect.Effect<A, any, any> => {
      const scoped = Effect.scoped(eff)
      return opts.layer ? scoped.pipe(Effect.provide(opts.layer())) : scoped
    }

    // Initial mount to enumerate visible controls in deterministic tree order
    const baseControls = yield* runProbe(
      Effect.gen(function* () {
        const root = yield* opts.mount()
        yield* TestHost.settle
        const tree = { children: root.container.children }
        const raw = collectVisibleClickableNodes(root)
        const testIdCounts = new Map<string, number>()
        const roleNameCounts = new Map<string, number>()
        return raw.map((item, index) => {
          const ariaName = HtmlLocator.nameOf(tree, item.node).replace(/\s+/g, " ").trim()
          const name =
            ariaName.length > 0
              ? ariaName
              : textContentOf(item.node).replace(/\s+/g, " ").trim()
          const testId = item.node.attrs["data-testid"] ?? null
          const href = item.node.attrs["href"] ?? null
          const testIdOrd =
            testId !== null ? (testIdCounts.get(testId) ?? 0) : 0
          if (testId !== null) testIdCounts.set(testId, testIdOrd + 1)
          const rnKey = `${item.role}::${name}`
          const rnOrd = roleNameCounts.get(rnKey) ?? 0
          roleNameCounts.set(rnKey, rnOrd + 1)
          return {
            index,
            tag: item.node.tag,
            role: item.role,
            name,
            testId,
            testIdOrd,
            rnKey,
            rnOrd,
            href
          }
        })
      })
    )

    // Probe each control on an isolated mount so state changes from clicking
    // control k never hide or mutate control k+1, and child->parent `onEmit`
    // chains resolve to the real screen-level message+arguments!
    const controls: Array<ClickableControlRecord> = []
    for (const meta of baseControls) {
      const { actionSignature, stateSignature } = yield* runProbe(
        Effect.gen(function* () {
          const root = yield* opts.mount()
          yield* TestHost.settle
          const tree = { children: root.container.children }
          const currentNodes = collectVisibleClickableNodes(root)
          let target: TestHost.TestElement | undefined
          if (meta.testId !== null) {
            const matches = currentNodes.filter(
              (c) => (c.node.attrs["data-testid"] ?? null) === meta.testId
            )
            target = matches[meta.testIdOrd]?.node
          } else {
            const matches = currentNodes.filter((c) => {
              const an = HtmlLocator.nameOf(tree, c.node).replace(/\s+/g, " ").trim()
              const nm =
                an.length > 0 ? an : textContentOf(c.node).replace(/\s+/g, " ").trim()
              return `${c.role}::${nm}` === meta.rnKey
            })
            target = matches[meta.rnOrd]?.node ?? currentNodes[meta.index]?.node
          }
          if (!target) {
            return {
              actionSignature: meta.href ? `href:${meta.href}` : null,
              stateSignature: null
            }
          }

          const fullLogBefore = root.log().slice()
          const beforeLen = fullLogBefore.length
          let fired = false
          try {
            Locator.fire(target, "click", {
              button: 0,
              detail: 1,
              clientX: 0,
              clientY: 0,
              altKey: false,
              ctrlKey: false,
              metaKey: false,
              shiftKey: false
            })
            fired = true
          } catch {
            // Pure `<a href>` link with no component click handler
          }
          if (!fired) {
            return {
              actionSignature: meta.href ? `href:${meta.href}` : null,
              stateSignature: null
            }
          }
          yield* TestHost.settle
          const slice = root.log().slice(beforeLen)
          const entries = slice.filter((e: any) => e._tag === "Update") as ReadonlyArray<{
            readonly _tag: "Update"
            readonly path: string
            readonly component: { readonly name?: string } | string
            readonly message: unknown
            readonly model: unknown
            readonly commands?: ReadonlyArray<unknown>
          }>

          if (entries.length === 0) {
            return {
              actionSignature: meta.href ? `href:${meta.href}` : null,
              stateSignature: null
            }
          }
          // Prefer the outermost (closest to screen root `/`) update so child
          // components that `emit` up to the screen message match direct header/page
          // buttons that send the same screen message.
          const rootEntry = entries.find((e) => e.path === "/")
          const chosen =
            rootEntry ??
            [...entries].sort((x, y) => x.path.length - y.path.length)[0]!
          const compName =
            typeof chosen.component === "string"
              ? chosen.component
              : (chosen.component?.name ?? "Component")
          const actionSig = `${compName}@${chosen.path}:${canonicalJson(chosen.message)}`

          // Also capture the pure model transition at `chosen.path` when no
          // Commands were issued, so two controls wired to synonymous messages
          // (e.g. `ToggledProjectOverview` vs `ClosedProjectOverview` both
          // mutating `{ projectOverviewOpen: false }`) are caught!
          const issuedCommands = entries.some(
            (e) => Array.isArray(e.commands) && e.commands.length > 0
          )
          let stateSig: string | null = null
          if (!issuedCommands) {
            const priorAtPath = [...fullLogBefore]
              .reverse()
              .find(
                (e: any) =>
                  (e._tag === "Update" || e._tag === "Mounted") && e.path === chosen.path
              ) as { readonly model?: unknown } | undefined
            const beforeModel = priorAtPath?.model
            const afterModel = chosen.model
            if (
              beforeModel !== null &&
              afterModel !== null &&
              typeof beforeModel === "object" &&
              typeof afterModel === "object" &&
              !Array.isArray(beforeModel) &&
              !Array.isArray(afterModel)
            ) {
              const beforeRec = beforeModel as Record<string, unknown>
              const afterRec = afterModel as Record<string, unknown>
              const changedKeys = Array.from(
                new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)])
              )
                .filter((k) => canonicalJson(beforeRec[k]) !== canonicalJson(afterRec[k]))
                .sort()
              if (changedKeys.length > 0) {
                const diffObj: Record<string, unknown> = {}
                for (const k of changedKeys) diffObj[k] = afterRec[k]
                stateSig = `${compName}@${chosen.path}:state=${canonicalJson(diffObj)}`
              }
            } else if (
              beforeModel !== undefined &&
              canonicalJson(beforeModel) !== canonicalJson(afterModel)
            ) {
              stateSig = `${compName}@${chosen.path}:state=${canonicalJson(afterModel)}`
            }
          }

          return { actionSignature: actionSig, stateSignature: stateSig }
        })
      )

      const idPart = meta.testId ? `[data-testid="${meta.testId}"]` : `<${meta.tag}>#${meta.index}`
      controls.push({
        index: meta.index,
        tag: meta.tag,
        role: meta.role,
        name: meta.name,
        testId: meta.testId,
        actionSignature,
        stateSignature,
        descriptor: `${idPart} (${meta.role} "${meta.name}")`
      })
    }

    const findings: Array<DuplicateActionFinding> = []
    for (let i = 0; i < controls.length; i += 1) {
      for (let j = i + 1; j < controls.length; j += 1) {
        const a = controls[i]!
        const b = controls[j]!
        if (isPairAllowlisted(allowlist, opts.screen, a, b)) continue

        if (
          a.actionSignature !== null &&
          b.actionSignature !== null &&
          a.actionSignature === b.actionSignature
        ) {
          findings.push({
            kind: "same_message",
            value: a.actionSignature,
            first: a,
            second: b
          })
        } else if (
          a.stateSignature !== null &&
          b.stateSignature !== null &&
          a.stateSignature === b.stateSignature
        ) {
          findings.push({
            kind: "same_effect",
            value: a.stateSignature,
            first: a,
            second: b
          })
        }

        if (a.name.length > 0 && a.name === b.name) {
          findings.push({
            kind: "same_name",
            value: a.name,
            first: a,
            second: b
          })
        }
      }
    }

    return {
      screen: opts.screen,
      controls,
      findings
    }
  })

export const assertNoDuplicateActions = <Model, Msg, Events, Props>(opts: {
  readonly screen: string
  readonly mount: () => Effect.Effect<TestHost.TestRoot<Model, Msg, Events, Props>, any, any>
  readonly layer?: (() => any) | undefined
  readonly allowlist?: ReadonlyArray<DuplicateActionAllowEntry> | undefined
}) =>
  collectScreenDuplicateActions(opts).pipe(
    Effect.map((report) => {
      if (report.controls.length === 0) {
        throw new Error(
          `Screen "${report.screen}" rendered 0 visible clickable controls; refusing to pass vacuously.`
        )
      }
      if (report.findings.length > 0) {
        const lines = report.findings.map(
          (f) =>
            `  - [${f.kind}] ${f.first.descriptor} vs ${f.second.descriptor} -> ${f.value}`
        )
        throw new Error(
          `Duplicate controls on screen "${report.screen}" (${report.findings.length}):\n${lines.join("\n")}`
        )
      }
      return report
    })
  )
