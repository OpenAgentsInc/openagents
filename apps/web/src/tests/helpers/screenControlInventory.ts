import { HtmlLocator } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_SCREENS_DIR = path.resolve(__dirname, "../../../../../docs/design/screens")

export interface InventoryControlEntry {
  readonly control: string
  readonly testIdPattern: string
  readonly whatItDoes: string
  readonly whereItSits: string
  readonly optional: boolean
  readonly section: string
}

export interface ParsedScreenInventory {
  readonly screen: string
  readonly filePath: string
  readonly entries: ReadonlyArray<InventoryControlEntry>
}

export interface MountedInteractiveControl {
  readonly tag: string
  readonly role: string
  readonly name: string
  readonly testId: string | null
}

const INTERACTIVE_ROLES = [
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "switch",
  "option",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio"
] as const

const HIDDEN_CLASS_TOKENS = new Set(["hidden", "sr-only", "oa-sr-only"])

const isResponsiveHiddenClass = (tok: string): boolean => {
  const w = typeof window !== "undefined" ? window.innerWidth || 1440 : 1440
  if (tok === "sm:hidden" && w >= 640) return true
  if (tok === "md:hidden" && w >= 768) return true
  if (tok === "lg:hidden" && w >= 1024) return true
  if (tok === "xl:hidden" && w >= 1280) return true
  return false
}

const isElementDisabled = (node: TestHost.TestElement): boolean => {
  if (node.props["disabled"] === true) return true
  if (node.attrs["disabled"] !== undefined && node.attrs["disabled"] !== "false") return true
  if (node.attrs["aria-disabled"] === "true") return true
  return false
}

const isHiddenOrInertSubtree = (node: TestHost.TestElement): boolean => {
  for (let cur: TestHost.TestElement | undefined = node; cur !== undefined; cur = cur.parent) {
    if (cur.props["hidden"] === true || cur.attrs["hidden"] !== undefined) return true
    if (cur.attrs["aria-hidden"] === "true") return true
    if (cur.props["inert"] === true || cur.attrs["inert"] !== undefined) return true
    if (cur.attrs["data-state"] === "closed") return true
    if (cur.attrs["data-closed"] !== undefined) return true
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
    if (
      cur.attrs["data-slot"] === "sidebar-backdrop" &&
      (typeof window === "undefined" || (window.innerWidth || 1440) >= 768)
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

const nearestTestIdOf = (node: TestHost.TestElement): string | null => {
  if (node.attrs["data-testid"]) return node.attrs["data-testid"]!
  if (node.attrs["data-menu-item"]) {
    const val = node.attrs["data-menu-item"]!
    return `menu-item-${val.replace(/[^a-zA-Z0-9_-]+/g, "-")}`
  }
  const p = node.parent
  if (
    p &&
    p.attrs["data-testid"] &&
    (node.tag === "input" ||
      node.tag === "textarea" ||
      node.tag === "select" ||
      node.attrs["contenteditable"] === "true" ||
      (node.tag === "button" && (node.attrs["class"] ?? "").includes("oa-row-main")))
  ) {
    return p.attrs["data-testid"]!
  }
  return null
}

export const collectVisibleInteractiveControls = (
  root: {
    readonly container: TestHost.TestElement
    readonly all: (locator: any) => ReadonlyArray<TestHost.TestNode>
  },
  withinSubtreeTestId?: string | undefined
): ReadonlyArray<MountedInteractiveControl> => {
  const tree = { children: root.container.children }
  const seen = new Set<TestHost.TestElement>()
  const out: Array<MountedInteractiveControl> = []

  const isInsideScope = (node: TestHost.TestElement): boolean => {
    if (!withinSubtreeTestId) return true
    for (let cur: TestHost.TestElement | undefined = node; cur !== undefined; cur = cur.parent) {
      if (cur.attrs["data-testid"] === withinSubtreeTestId) return true
      if (
        withinSubtreeTestId === "workspace-sidebar" &&
        cur.tag === "aside" &&
        cur.attrs["aria-label"] === "Workspace navigation"
      ) {
        return true
      }
    }
    return false
  }

  const pushNode = (node: TestHost.TestElement, role: string) => {
    if (seen.has(node)) return
    if (isElementDisabled(node) || isHiddenOrInertSubtree(node)) return
    if (!isInsideScope(node)) return
    // File `<input type="file">` hidden behind an explicit button trigger
    if (node.tag === "input" && node.attrs["type"] === "file") return
    // Modal backdrop / dialog container wrappers are not controls themselves
    if (role === "presentation" || role === "dialog" || role === "alertdialog") return
    seen.add(node)
    const ariaName = HtmlLocator.nameOf(tree, node).replace(/\s+/g, " ").trim()
    const name =
      ariaName.length > 0
        ? ariaName
        : (node.attrs["placeholder"] ?? textContentOf(node)).replace(/\s+/g, " ").trim()
    out.push({
      tag: node.tag,
      role,
      name,
      testId: nearestTestIdOf(node)
    })
  }

  for (const role of INTERACTIVE_ROLES) {
    const matches = root.all(HtmlLocator.role(role))
    for (const m of matches) {
      if (m._tag === "Element") pushNode(m, role)
    }
  }

  const walk = (n: TestHost.TestNode) => {
    if (n._tag !== "Element") return
    if (isHiddenOrInertSubtree(n)) return
    if (
      n.tag === "input" ||
      n.tag === "textarea" ||
      n.tag === "select" ||
      n.attrs["contenteditable"] === "true" ||
      Object.hasOwn(n.handlers, "click")
    ) {
      pushNode(n, n.attrs["role"] ?? n.tag)
    }
    for (const c of n.children) walk(c)
  }
  walk(root.container)

  return out
}

export const parseScreenInventoryMarkdown = (
  screen: string,
  markdown: string,
  filePath = `${screen}.md`
): ParsedScreenInventory => {
  const lines = markdown.split(/\r?\n/)
  const entries: Array<InventoryControlEntry> = []
  let currentH2 = ""
  let currentSection = "default"

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.startsWith("## ")) {
      currentH2 = line.slice(3).trim().toLowerCase()
      currentSection = "default"
      continue
    }
    if (line.startsWith("### ")) {
      currentSection = line.slice(4).trim().toLowerCase()
      continue
    }
    // Skip Findings section — findings are defects, never allowed controls!
    if (currentH2.startsWith("finding")) continue
    if (!line.startsWith("|") || !line.endsWith("|")) continue

    const cells = line
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim())
    if (cells.length < 4) continue
    if (cells[0]!.toLowerCase() === "control" || /^-+$/.test(cells[0]!)) continue

    const rawId = cells[1]!.replace(/^`+|`+$/g, "").trim()
    if (!rawId) continue
    const optional =
      currentH2.includes("optional") ||
      (cells[2] ?? "").toLowerCase().includes("(optional)") ||
      (cells[3] ?? "").toLowerCase().includes("(optional)") ||
      (cells[4] ?? "").toLowerCase().includes("optional")

    entries.push({
      control: cells[0]!,
      testIdPattern: rawId,
      whatItDoes: cells[2]!,
      whereItSits: cells[3]!,
      optional,
      section: currentSection
    })
  }

  return { screen, filePath, entries }
}

export const loadScreenInventory = (
  screen: string,
  screensDir = DEFAULT_SCREENS_DIR
): ParsedScreenInventory => {
  const filePath = path.join(screensDir, `${screen}.md`)
  const markdown = fs.readFileSync(filePath, "utf8")
  return parseScreenInventoryMarkdown(screen, markdown, filePath)
}

export const matchesTestIdPattern = (pattern: string, testId: string): boolean => {
  if (!pattern.includes("*")) return pattern === testId
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".+")
  return new RegExp(`^${escaped}$`).test(testId)
}

export const verifyMountedScreenInventory = <Model, Msg, Events, Props>(opts: {
  readonly screen: string
  readonly inventories: ReadonlyArray<string>
  readonly activeSections?: ReadonlyArray<string> | undefined
  readonly withinSubtreeTestId?: string | undefined
  readonly screensDir?: string | undefined
  readonly mount: () => Effect.Effect<TestHost.TestRoot<Model, Msg, Events, Props>, any, any>
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const root = yield* opts.mount()
      yield* TestHost.settle

      const allowedSections = new Set(
        ["default", ...(opts.activeSections ?? [])].map((s) => s.toLowerCase())
      )
      const parsedList = opts.inventories.map((name) =>
        loadScreenInventory(name, opts.screensDir)
      )
      const applicableEntries = parsedList.flatMap((inv) =>
        inv.entries.filter((e) => allowedSections.has(e.section))
      )

      const mounted = collectVisibleInteractiveControls(root, opts.withinSubtreeTestId)
      if (mounted.length === 0) {
        throw new Error(
          `Screen "${opts.screen}" rendered 0 visible interactive controls; refusing to pass vacuously.`
        )
      }

      const missingTestIds = mounted.filter((c) => c.testId === null)
      const unlistedControls = mounted.filter(
        (c) =>
          c.testId !== null &&
          !applicableEntries.some((entry) => matchesTestIdPattern(entry.testIdPattern, c.testId!))
      )
      const missingFromScreen = applicableEntries.filter(
        (entry) =>
          !entry.optional &&
          !mounted.some(
            (c) => c.testId !== null && matchesTestIdPattern(entry.testIdPattern, c.testId)
          )
      )

      if (
        missingTestIds.length > 0 ||
        unlistedControls.length > 0 ||
        missingFromScreen.length > 0
      ) {
        const parts: Array<string> = [
          `Control inventory mismatch on screen "${opts.screen}":`
        ]
        if (missingTestIds.length > 0) {
          parts.push(
            `  Interactive elements missing data-testid (${missingTestIds.length}):\n` +
              missingTestIds
                .map((c) => `    - <${c.tag}> role="${c.role}" name="${c.name}"`)
                .join("\n")
          )
        }
        if (unlistedControls.length > 0) {
          parts.push(
            `  Unlisted controls on screen not in inventory (${unlistedControls.length}):\n` +
              unlistedControls
                .map((c) => `    - [data-testid="${c.testId}"] (${c.role} "${c.name}")`)
                .join("\n")
          )
        }
        if (missingFromScreen.length > 0) {
          parts.push(
            `  Required inventory entries missing from screen (${missingFromScreen.length}):\n` +
              missingFromScreen
                .map((e) => `    - \`${e.testIdPattern}\` (${e.control} — ${e.whereItSits})`)
                .join("\n")
          )
        }
        throw new Error(parts.join("\n"))
      }

      return {
        screen: opts.screen,
        mountedCount: mounted.length,
        checkedInventoryCount: applicableEntries.length
      }
    })
  )
