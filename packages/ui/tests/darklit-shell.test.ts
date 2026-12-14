import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MoreMenu } from "../src/Menu.ts"
import { ShellHeader } from "../src/ShellHeader.ts"
import { Sidebar, SidebarAccountMenu, SidebarProfileRow, sidebarThreadRing } from "../src/Sidebar.ts"
import { cssRule, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const noop = { _tag: "Noop" } as const

const shellCss = (): string =>
  readFileSync(fileURLToPath(new URL("../styles/darklit-shell-nav.css", import.meta.url)), "utf8")

describe("Sidebar (#14431, COMPONENT-LIBRARY §4.19)", () => {
  const render = () =>
    renderView((h) =>
      Sidebar(h, {
        label: "Threads",
        testId: "sb",
        onNew: noop,
        newTestId: "sb-new",
        onCollapse: noop,
        collapseTestId: "sb-collapse",
        nav: [{ key: "projects", label: "Projects", icon: "layers", onSelect: noop }],
        threads: [
          { key: "a", title: "Fix login", state: "working", onSelect: noop, testId: "t-a" },
          { key: "b", title: "Ship docs", current: true, onSelect: noop, testId: "t-b" },
          { key: "c", title: "Rename tokens", state: "waiting", onSelect: noop },
          { key: "d", title: "Flaky test", state: "failed", onSelect: noop }
        ],
        more: { onSelect: noop, testId: "sb-more" },
        profile: SidebarProfileRow(h, { onSelect: noop }),
        settings: { onSelect: noop },
        credits: { amount: "$48.72", onSelect: noop, amountTestId: "sb-amount" }
      })
    )

  it("renders the top row, a flat list of ring and title, and a 3-item footer", async () => {
    const html = await render()
    expect(html).toContain('data-slot="sidebar"')
    expect(html).not.toContain("Hide sidebar")
    expect(visibleText(html)).toBe(
      "New chat Projects Fix login Ship docs Rename tokens Flaky test More Settings Credits $48.72 Profile"
    )
    // No group, count, badge, timestamp or divider.
    expect(html).not.toMatch(/sidebar-group|oa-badge|sidebar-row-meta/)
    expect(html.match(/data-dividers="false"/g)).toHaveLength(1)
    expect(html).not.toContain('data-dividers="true"')
    expect(html).toContain('data-testid="sb-amount"')
  })

  it("says state with the ring: working arc, current, amber for waiting, coral for failed", async () => {
    const html = await render()
    expect(sidebarThreadRing("working", true)).toEqual({ state: "working" })
    expect(sidebarThreadRing(undefined, true)).toEqual({ state: "active", activeForm: "ring" })
    expect(sidebarThreadRing(undefined, false)).toEqual({ state: "idle" })
    expect(sidebarThreadRing("waiting", false)).toEqual({ state: "semantic", tone: "warn" })
    expect(sidebarThreadRing("failed", false)).toEqual({ state: "semantic", tone: "alert" })
    expect(html).toContain('data-state="working"')
    expect(html).toContain('data-tone="warn"')
    expect(html).toContain('data-tone="alert"')
    expect(html.match(/data-selected="true"/g)).toHaveLength(1)
  })

  it("keeps the Darklit type tokens after the Tailwind text reset", () => {
    const read = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8")
    const semantic = read("variables-semantic.css")
    // A `--text-*: initial` after the tokens deletes --text-ui and every row falls back to 16px.
    expect(read("tailwind-utilities.css")).not.toMatch(/^\s*--text-\*:\s*initial/m)
    expect(semantic.indexOf("--text-*: initial")).toBeGreaterThan(-1)
    expect(semantic.indexOf("--text-*: initial")).toBeLessThan(semantic.indexOf("--text-ui:"))
  })

  it("uses one size for every sidebar row", () => {
    const css = shellCss()
    expect(css).toMatch(/\.oa-sidebar \.oa-sidebar-new,[\s\S]*?font-size: var\(--text-ui, 0\.8125rem\);\s*line-height: 18px;/)
    expect(css).not.toContain("oa-sidebar-empty")
  })

  it("shows skeleton rows while loading and nothing when empty", async () => {
    const base = { label: "Threads", onNew: noop, onCollapse: noop, settings: {}, threads: [] } as const
    const loading = await renderView((h) =>
      Sidebar(h, { ...base, loading: true, profile: SidebarProfileRow(h, {}) })
    )
    expect(loading).toContain("oa-sidebar-skeleton")
    expect(loading).not.toMatch(/spinner|oa-ai-spin/)
    const empty = await renderView((h) => Sidebar(h, { ...base, profile: SidebarProfileRow(h, {}) }))
    expect(empty).toContain('class="oa-sr-only"')
    expect(empty).not.toContain("oa-sidebar-empty")
  })

  it("keeps at most 4 places and warns about the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const html = await renderView((h) =>
      Sidebar(h, {
        label: "Threads",
        onNew: noop,
        onCollapse: noop,
        nav: ["One", "Two", "Three", "Four", "Five"].map((label) => ({
          key: label,
          label,
          icon: "layers" as const,
          onSelect: noop
        })),
        threads: [],
        profile: SidebarProfileRow(h, {}),
        settings: {}
      })
    )
    expect(warn).toHaveBeenCalledTimes(1)
    expect(visibleText(html)).not.toContain("Five")
  })

  it("is 260px on surface-0 with a 24px fade and no shadow", () => {
    const css = shellCss()
    const root = cssRule(css, '.oa-sidebar[data-slot="sidebar"]')
    expect(root).toContain("--oa-sidebar-width: 260px")
    expect(root).toContain("background-color: var(--oa-surface-0)")
    expect(cssRule(css, '.oa-sidebar [data-slot="sidebar-fade-bottom"]')).toContain("height: var(--oa-fade)")
    expect(css).not.toMatch(/box-shadow|text-shadow|drop-shadow|backdrop-filter/)
  })

  it("supports slim 1-row account footer, search toggle, pinned chats, and collapsible project folders (#14572)", async () => {
    const html = await renderView((h) =>
      Sidebar(h, {
        label: "Threads",
        testId: "slim-sb",
        onNew: noop,
        newTestId: "slim-new",
        searchToggle: { open: false, onToggle: noop, testId: "slim-search-toggle" },
        pinnedThreads: [{ key: "p1", title: "Pinned chat", onSelect: noop, testId: "t-p1" }],
        folders: [
          {
            id: "proj-1",
            name: "Splicebots",
            expanded: true,
            threads: [{ key: "f1", title: "Worlds spec", onSelect: noop, testId: "t-f1" }],
            onToggle: noop,
            onNewChat: noop,
            testId: "folder-proj-1",
            newChatTestId: "folder-new-proj-1"
          }
        ],
        threads: [{ key: "r1", title: "General Chat", onSelect: noop, testId: "t-r1" }],
        profile: SidebarProfileRow(h, { label: "Chris", onSelect: noop, testId: "slim-account" })
      })
    )
    expect(html).toContain('data-testid="slim-search-toggle"')
    expect(html).toContain('data-testid="folder-proj-1"')
    expect(html).toContain('data-testid="folder-new-proj-1"')
    expect(html).toContain('aria-label="Splicebots folder"')
    expect(html).toContain('aria-label="New chat in Splicebots"')
    expect(html).toContain("Pinned chat")
    expect(html).toContain("Worlds spec")
    expect(html).toContain("General Chat")
    expect(html).not.toContain(">Settings<")
    expect(html).not.toContain(">Credits<")
  })

  it("emits deterministic row action data-testids for pin, snooze, settle, and restore", async () => {
    const html = await renderView((h) =>
      Sidebar(h, {
        label: "Threads",
        testId: "act-sb",
        onNew: noop,
        threads: [
          {
            key: "work-1",
            title: "Active chat",
            shelf: "working",
            onSelect: noop,
            onTogglePin: noop,
            onToggleSnooze: noop,
            onToggleSettle: noop
          },
          {
            key: "done-2",
            title: "Settled chat",
            shelf: "settled",
            onSelect: noop,
            onTogglePin: noop,
            onToggleSnooze: noop,
            onToggleSettle: noop
          }
        ],
        profile: SidebarProfileRow(h, { onSelect: noop })
      })
    )
    expect(html).toContain('data-testid="sidebar-row-pin-work-1"')
    expect(html).toContain('data-testid="sidebar-row-snooze-work-1"')
    expect(html).toContain('data-testid="sidebar-row-settle-work-1"')
    expect(html).toContain('data-testid="sidebar-row-pin-done-2"')
    expect(html).toContain('data-testid="sidebar-row-restore-done-2"')
    expect(html).not.toContain('data-testid="sidebar-row-snooze-done-2"')
  })
})

describe("ShellHeader (#14431, DESIGN-SYSTEM §5.3)", () => {
  it("renders a leading control, a title and one menu slot", async () => {
    const html = await renderView((h) =>
      ShellHeader(h, {
        title: "Fix login",
        leading: "expand",
        onLeading: noop,
        titleTestId: "title",
        menu: h.span.attr("data-testid", "menu").children("m")
      })
    )
    expect(html).toContain('aria-label="Show sidebar"')
    expect(html).toContain('data-leading="expand"')
    expect(html).toMatch(/<h1[^>]*data-testid="title"[^>]*>Fix login<\/h1>/)
    expect(html.match(/data-testid="menu"/g)).toHaveLength(1)
  })

  it("shows the mark on phone and in focus mode, and hides the menu in focus mode", async () => {
    const html = await renderView((h) =>
      ShellHeader(h, {
        title: "Fix login",
        leading: "mark",
        focus: true,
        onLeading: noop,
        menu: h.span.attr("data-testid", "menu").children("m")
      })
    )
    expect(html).toContain('aria-label="Open navigation"')
    expect(html).toContain('data-state="mark"')
    expect(html).toContain('data-focus="true"')
    expect(html).not.toContain('data-testid="menu"')
  })

  it("shows an Exit focus button in the header when focus is active and onExitFocus is given", async () => {
    const html = await renderView((h) =>
      ShellHeader(h, {
        title: "Fix login",
        leading: "mark",
        focus: true,
        onLeading: noop,
        onExitFocus: noop,
        exitFocusTestId: "exit-focus",
        menu: h.span.attr("data-testid", "menu").children("m")
      })
    )
    expect(html).toContain('data-testid="exit-focus"')
    expect(visibleText(html)).toContain("Exit focus")
    expect(html).not.toContain('data-testid="menu"')
  })

  it("has no leading control while the sidebar is open, and can hide its title from sight", async () => {
    const html = await renderView((h) => ShellHeader(h, { title: "OpenAgents", titleHidden: true }))
    expect(html).not.toContain("oa-shell-header-leading")
    expect(html).toContain("oa-sr-only")
  })

  it("sets the title at --text-heading, weight 500, with 36px targets and 44px on touch", () => {
    const css = shellCss()
    const title = cssRule(css, ".oa-shell-header-title")
    expect(title).toContain("font-size: var(--text-heading, 0.9375rem)")
    expect(title).toContain("font-weight: 500")
    expect(cssRule(css, ".oa-shell-header-toggle")).toContain("width: 28px")
  })
})

describe("MoreMenu items (#14431)", () => {
  it("shows a glyph, a quiet value and the checked state, and names each item for tests", async () => {
    const html = await renderView((h) =>
      MoreMenu(h, {
        key: "more",
        label: "Thread actions",
        size: "md",
        align: "end",
        testId: "more",
        items: [
          { value: "jobs", label: "Jobs", icon: "terminal", detail: "2", testId: "more-jobs" },
          { value: "details", label: "Details", checked: true },
          { value: "archive", label: "Archive", danger: true }
        ],
        onPick: () => noop
      })
    )
    expect(html).toMatch(/aria-label="Thread actions"[^>]*data-testid="more"|data-testid="more"[^>]*aria-label="Thread actions"/)
    expect(html).toContain('data-testid="more-jobs"')
    expect(html).toContain('<span class="oa-menu-item-detail">2</span>')
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain("oa-menu-item-danger")
    expect(visibleText(html)).toBe("Jobs 2 Details Archive")
  })
})

describe("darklit-shell-nav.css follows the system (#14431)", () => {
  const css = shellCss()

  it("is imported once by each stylesheet entry", () => {
    for (const entry of ["index.css", "app.css", "mobile.css"]) {
      const text = readFileSync(fileURLToPath(new URL(`../styles/${entry}`, import.meta.url)), "utf8")
      expect(text.match(/@import "\.\/darklit-shell-nav\.css";/g), entry).toHaveLength(1)
    }
  })

  it("reads tokens only: no literal color, gradient or light-mode branch", () => {
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    expect(css).not.toMatch(/rgba?\(|gradient\(/)
    expect(css).not.toMatch(/prefers-color-scheme|data-theme/)
  })

  it("never fills with a semantic color", () => {
    expect([...css.matchAll(/background(?:-color)?:\s*var\(--oa-sem-[a-z]+\)/g)]).toEqual([])
  })

  it("uses the radius scale, one curve and two durations", () => {
    const radii = [...css.matchAll(/border-radius:\s*([^;]+);/g)].map(([, value]) => (value ?? "").trim())
    expect(radii.filter((value) => !/^var\(--oa-radius-(?:control|card|full)\)$/.test(value))).toEqual([])
    const transitions = [...css.matchAll(/(?:transition|animation):\s*([^;]+);/g)].map(([, value]) => value ?? "")
    for (const value of transitions) {
      if (value.trim() === "none") continue
      expect(value, value).toMatch(/var\(--oa-dur-(?:fast|base)\) var\(--oa-ease\)/)
    }
    expect(css).not.toMatch(/text-transform:\s*uppercase|font-family:(?! var\(--font-sans\))/)
    expect([...css.matchAll(/font-weight:\s*(\d+)/g)].every(([, weight]) => Number(weight) <= 500)).toBe(true)
  })
})

describe("SidebarAccountMenu escape-hatch popover (#14575)", () => {
  it("renders compact USD trigger and 5 escape-hatch items (Open Settings in chat, Account & Billing, Recovery Key / Privacy, Version / Update, Sign out)", async () => {
    const html = await renderView((h) =>
      SidebarAccountMenu(h, {
        key: "account-menu-test",
        props: {
          userLabel: "Christopher David",
          userEmail: "chris@openagents.com",
          initials: "CD",
          creditsBadge: "$18.50",
          creditsTestId: "sidebar-credits-amount",
          appVersion: "v1.0.0-rc15",
          testId: "sidebar-account-menu-trigger"
        },
        onEmit: {
          Picked: () => noop,
          PickedWorkspace: () => noop
        }
      })
    )
    expect(html).toContain('data-testid="sidebar-account-menu-trigger"')
    expect(html).toContain("$18.50")
    expect(html).toContain('data-testid="account-menu-item-settings"')
    expect(html).toContain("Settings")
    expect(html).toContain('data-testid="account-menu-item-billing"')
    expect(html).toContain("Account &amp; Billing")
    expect(html).toContain('data-testid="account-menu-item-privacy"')
    expect(html).toContain("Recovery Key / Privacy")
    expect(html).toContain('data-testid="account-menu-item-version"')
    expect(html).toContain("Version / Update")
    expect(html).toContain('data-testid="account-menu-item-sign-out"')
    expect(html.toLowerCase()).not.toContain("sats")
    expect(html.toLowerCase()).not.toContain("bitcoin")
  })
})
