#!/usr/bin/env bun
/**
 * Psionic Code v0.2 — Admin Visual Review Workbench Generator
 *
 * Renders every story in `scripts/visual-review/stories.ts` through OpenTUI's real
 * `createTestRenderer` across multiple themes and terminal widths, capturing exact
 * true-color cell spans (`captureSpans()`) into a self-contained HTML Admin Review
 * Workbench (`dist/visual-review/index.html`) plus `manifest.json`.
 *
 * Usage:
 *   bun apps/psionic-code/scripts/tui-review-gallery.ts
 *   bun apps/psionic-code/scripts/tui-review-gallery.ts --themes all --serve 4199
 *   bun apps/psionic-code/scripts/tui-review-gallery.ts --filter modal --out /tmp/review
 */
import * as fs from "node:fs"
import * as http from "node:http"
import * as path from "node:path"
import { BoxRenderable, TextAttributes } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import {
  ALL_REVIEW_THEME_IDS,
  REVIEW_THEMES,
  VISUAL_REVIEW_STORIES,
  type ReviewThemeId,
  type VisualReviewStory
} from "./visual-review/stories.ts"

export interface ViewportSpec {
  readonly id: string
  readonly label: string
  readonly width: number
  readonly height: number
}

export interface CapturedFrame {
  readonly storyId: string
  readonly themeId: ReviewThemeId
  readonly viewportId: string
  readonly width: number
  readonly height: number
  readonly html: string
  readonly nonEmptyLines: number
  readonly renderMs: number
  readonly error?: string | undefined
}

export interface GalleryManifest {
  readonly generatedAt: string
  readonly storyCount: number
  readonly themes: ReadonlyArray<{ readonly id: ReviewThemeId; readonly label: string; readonly ground: string }>
  readonly viewports: ReadonlyArray<ViewportSpec>
  readonly stories: ReadonlyArray<{
    readonly id: string
    readonly title: string
    readonly category: string
    readonly wave: string
    readonly description: string
    readonly checklist: ReadonlyArray<string>
  }>
  readonly frames: ReadonlyArray<CapturedFrame>
  readonly errors: ReadonlyArray<{ readonly storyId: string; readonly themeId: string; readonly viewportId: string; readonly error: string }>
}

interface RawSpan {
  readonly text: string
  readonly fg?: { readonly buffer?: ArrayLike<number> | undefined; readonly r?: number | undefined; readonly g?: number | undefined; readonly b?: number | undefined; readonly a?: number | undefined } | undefined
  readonly bg?: { readonly buffer?: ArrayLike<number> | undefined; readonly r?: number | undefined; readonly g?: number | undefined; readonly b?: number | undefined; readonly a?: number | undefined } | undefined
  readonly attributes?: number | undefined
}

interface CapturedSpanFrame {
  readonly cols: number
  readonly rows: number
  readonly lines: ReadonlyArray<{ readonly spans: ReadonlyArray<RawSpan> }>
}

export const DEFAULT_VIEWPORTS: ReadonlyArray<ViewportSpec> = [
  { id: "wide", label: "Wide (120×36)", width: 120, height: 36 },
  { id: "narrow", label: "Narrow (76×26)", width: 76, height: 26 }
]

export const DEFAULT_THEMES: ReadonlyArray<ReviewThemeId> = [
  "dark",
  "light",
  "dark-daltonized",
  "dark-ansi"
]

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function readRgba(
  color: RawSpan["fg"]
): readonly [number, number, number, number] | undefined {
  if (!color) return undefined
  if (color.buffer && color.buffer.length >= 4) {
    const r = Number(color.buffer[0] ?? 0)
    const g = Number(color.buffer[1] ?? 0)
    const b = Number(color.buffer[2] ?? 0)
    const a = Number(color.buffer[3] ?? 255)
    // OpenTUI may return 0..1 floats or 0..255 ints depending on buffer view
    if (r <= 1 && g <= 1 && b <= 1 && a <= 1 && (r > 0 || g > 0 || b > 0 || a > 0)) {
      return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255), Math.round(a * 255)]
    }
    return [Math.round(r), Math.round(g), Math.round(b), Math.round(a)]
  }
  if (typeof color.r === "number") {
    const scale = color.r <= 1 && (color.g ?? 0) <= 1 && (color.b ?? 0) <= 1 ? 255 : 1
    return [
      Math.round(color.r * scale),
      Math.round((color.g ?? 0) * scale),
      Math.round((color.b ?? 0) * scale),
      Math.round((color.a ?? 1) * (scale === 255 ? 255 : 1))
    ]
  }
  return undefined
}

function rgbaToCss(rgba: readonly [number, number, number, number]): string {
  const [r, g, b, a] = rgba
  if (a >= 255) return `rgb(${r},${g},${b})`
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`
}

export function spansFrameToHtml(
  frame: CapturedSpanFrame,
  fallbackBgHex: string,
  fallbackFgHex: string
): { readonly html: string; readonly nonEmptyLines: number } {
  const renderedLines: Array<string> = []
  let nonEmptyLines = 0

  for (const line of frame.lines) {
    let lineText = ""
    const chunks: Array<string> = []
    for (const span of line.spans) {
      const text = span.text ?? ""
      lineText += text
      const attrs = span.attributes ?? 0
      const inverse = (attrs & TextAttributes.INVERSE) !== 0
      let fg = readRgba(span.fg)
      let bg = readRgba(span.bg)
      if (inverse) {
        const tmp = fg
        fg = bg
        bg = tmp
      }

      const styles: Array<string> = []
      if (fg && fg[3] > 0) {
        styles.push(`color:${rgbaToCss(fg)}`)
      }
      if (bg && bg[3] > 0) {
        styles.push(`background:${rgbaToCss(bg)}`)
      }
      if ((attrs & TextAttributes.BOLD) !== 0) styles.push("font-weight:700")
      if ((attrs & TextAttributes.DIM) !== 0) styles.push("opacity:0.62")
      if ((attrs & TextAttributes.ITALIC) !== 0) styles.push("font-style:italic")
      const decorations: Array<string> = []
      if ((attrs & TextAttributes.UNDERLINE) !== 0) decorations.push("underline")
      if ((attrs & TextAttributes.STRIKETHROUGH) !== 0) decorations.push("line-through")
      if (decorations.length > 0) styles.push(`text-decoration:${decorations.join(" ")}`)
      if ((attrs & TextAttributes.HIDDEN) !== 0) styles.push("visibility:hidden")

      const escaped = escapeHtml(text)
      if (styles.length > 0) {
        chunks.push(`<span style="${styles.join(";")}">${escaped}</span>`)
      } else {
        chunks.push(escaped)
      }
    }
    if (lineText.trim().length > 0) nonEmptyLines += 1
    renderedLines.push(chunks.join(""))
  }

  // Trim completely blank trailing rows to keep review cards crisp while preserving layout structure
  let lastNonBlank = renderedLines.length - 1
  while (lastNonBlank > 4 && frame.lines[lastNonBlank]!.spans.every((s) => s.text.trim().length === 0)) {
    lastNonBlank -= 1
  }
  const trimmed = renderedLines.slice(0, Math.min(renderedLines.length, lastNonBlank + 2))
  const html = `<pre class="term-frame" style="background:${fallbackBgHex};color:${fallbackFgHex}">${trimmed.join("\n")}</pre>`
  return { html, nonEmptyLines }
}

export async function captureGalleryManifest(options: {
  readonly stories?: ReadonlyArray<VisualReviewStory> | undefined
  readonly themes?: ReadonlyArray<ReviewThemeId> | undefined
  readonly viewports?: ReadonlyArray<ViewportSpec> | undefined
} = {}): Promise<GalleryManifest> {
  const stories = options.stories ?? VISUAL_REVIEW_STORIES
  const themeIds = options.themes ?? DEFAULT_THEMES
  const viewports = options.viewports ?? DEFAULT_VIEWPORTS

  const frames: Array<CapturedFrame> = []
  const errors: Array<{ readonly storyId: string; readonly themeId: string; readonly viewportId: string; readonly error: string }> = []

  for (const viewport of viewports) {
    const setup = await createTestRenderer({ width: viewport.width, height: viewport.height })
    try {
      const { renderer } = setup
      for (const themeId of themeIds) {
        const themeEntry = REVIEW_THEMES[themeId]
        const theme = themeEntry.tokens

        for (const story of stories) {
          const startedAt = performance.now()
          // Clear root cleanly between stories
          for (const child of [...renderer.root.getChildren()]) {
            renderer.root.remove(child)
          }

          const host = new BoxRenderable(renderer, {
            id: `host-${story.id}-${themeId}-${viewport.id}`,
            width: "100%",
            height: "100%",
            flexDirection: "column",
            backgroundColor: theme.surface.ground
          })
          renderer.root.add(host)

          let handle: { readonly cleanup?: (() => void) | undefined } | undefined
          try {
            handle = story.mount(renderer, host, theme, {
              width: viewport.width,
              height: viewport.height,
              verbose: false
            }) || undefined
            // Allow async initializers (e.g. /btw side-query stream fixture) to settle cleanly
            await new Promise((resolve) => setTimeout(resolve, 10))
            await setup.renderOnce()
            const spanFrame = setup.captureSpans() as unknown as CapturedSpanFrame
            const { html, nonEmptyLines } = spansFrameToHtml(
              spanFrame,
              theme.surface.ground,
              theme.text.primary
            )
            frames.push({
              storyId: story.id,
              themeId,
              viewportId: viewport.id,
              width: viewport.width,
              height: viewport.height,
              html,
              nonEmptyLines,
              renderMs: Math.round((performance.now() - startedAt) * 10) / 10
            })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            errors.push({
              storyId: story.id,
              themeId,
              viewportId: viewport.id,
              error: msg
            })
            frames.push({
              storyId: story.id,
              themeId,
              viewportId: viewport.id,
              width: viewport.width,
              height: viewport.height,
              html: `<pre class="term-frame term-error">Render Error: ${escapeHtml(msg)}</pre>`,
              nonEmptyLines: 0,
              renderMs: Math.round((performance.now() - startedAt) * 10) / 10,
              error: msg
            })
          } finally {
            try {
              handle?.cleanup?.()
            } catch {
              // ignore cleanup errors in gallery capture
            }
          }
        }
      }
    } finally {
      setup.renderer.destroy()
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    storyCount: stories.length,
    themes: themeIds.map((id) => ({
      id,
      label: REVIEW_THEMES[id].label,
      ground: REVIEW_THEMES[id].tokens.surface.ground
    })),
    viewports,
    stories: stories.map((s) => ({
      id: s.id,
      title: s.title,
      category: s.category,
      wave: s.wave,
      description: s.description,
      checklist: s.checklist
    })),
    frames,
    errors
  }
}

export function buildReviewWorkbenchHtml(manifest: GalleryManifest): string {
  const safeJson = JSON.stringify(manifest).replaceAll("</script>", "<\\/script>")
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Psionic Code v0.2 — Admin Visual Review Sandbox</title>
  <style>
    :root {
      --ground: #000000;
      --panel: #0a0a0c;
      --panel-2: #111115;
      --border: #22222a;
      --text: #f4f4f6;
      --muted: #8b8b99;
      --accent: #38bdf8;
      --pass: #22c55e;
      --flag: #ef4444;
      --polish: #f59e0b;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; height: 100%;
      background: var(--ground); color: var(--text);
      font-family: "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px; line-height: 1.45;
    }
    .app { display: grid; grid-template-columns: 300px 1fr; height: 100vh; overflow: hidden; }
    .sidebar {
      background: var(--panel); border-right: 1px solid var(--border);
      display: flex; flex-direction: column; overflow: hidden;
    }
    .sidebar-header {
      padding: 14px 14px 10px; border-bottom: 1px solid var(--border);
      display: flex; flex-direction: column; gap: 8px;
    }
    .brand { font-weight: 600; font-size: 14px; display: flex; justify-content: space-between; align-items: center; }
    .badge { font-size: 11px; color: var(--muted); border: 1px solid var(--border); padding: 1px 7px; border-radius: 999px; }
    .progress-bar { height: 4px; background: #1a1a22; border-radius: 999px; overflow: hidden; }
    .progress-fill { height: 100%; background: var(--pass); width: 0%; transition: width 0.2s ease; }
    .search {
      width: 100%; background: var(--panel-2); color: var(--text);
      border: 1px solid var(--border); border-radius: 6px; padding: 6px 9px; font-size: 12px;
      outline: none;
    }
    .search:focus { border-color: var(--accent); }
    .filter-row { display: flex; gap: 4px; flex-wrap: wrap; }
    .pill {
      background: var(--panel-2); border: 1px solid var(--border); color: var(--muted);
      border-radius: 999px; padding: 2px 8px; font-size: 11px; cursor: pointer;
    }
    .pill.active { border-color: var(--accent); color: var(--text); background: #0c1f2e; }
    .story-list { flex: 1; overflow-y: auto; padding: 6px 8px 20px; }
    .cat-title {
      font-size: 11px; font-weight: 600; color: var(--muted);
      padding: 10px 6px 4px; position: sticky; top: 0; background: var(--panel);
    }
    .story-btn {
      width: 100%; text-align: left; background: transparent; border: 1px solid transparent;
      color: var(--text); padding: 6px 8px; border-radius: 6px; cursor: pointer;
      display: flex; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 2px;
    }
    .story-btn:hover { background: var(--panel-2); }
    .story-btn.active { background: #131924; border-color: #25364a; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #2c2c38; flex-shrink: 0; }
    .dot.pass { background: var(--pass); }
    .dot.flag { background: var(--flag); }
    .dot.polish { background: var(--polish); }
    .story-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
    .wave-tag { font-size: 10px; color: var(--muted); flex-shrink: 0; }

    .main { display: flex; flex-direction: column; overflow: hidden; }
    .topbar {
      padding: 10px 18px; border-bottom: 1px solid var(--border); background: var(--panel);
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    }
    .topbar-group { display: flex; align-items: center; gap: 6px; }
    .spacer { flex: 1; }
    select, .btn {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer;
    }
    .btn:hover, select:hover { border-color: #3a3a48; }
    .btn-pass.selected { background: #0d2b18; border-color: var(--pass); color: #86efac; }
    .btn-polish.selected { background: #2e1f07; border-color: var(--polish); color: #fde68a; }
    .btn-flag.selected { background: #2d0e12; border-color: var(--flag); color: #fca5a5; }
    .btn-primary { background: #0e2436; border-color: #2563eb; color: #93c5fd; }

    .stage { flex: 1; overflow-y: auto; padding: 18px 22px 40px; display: flex; flex-direction: column; gap: 16px; }
    .story-header { display: flex; flex-direction: column; gap: 4px; }
    .story-title { font-size: 18px; font-weight: 600; margin: 0; }
    .story-desc { color: var(--muted); margin: 0; max-width: 900px; }

    .frames-wrap { display: flex; flex-wrap: wrap; gap: 18px; align-items: flex-start; }
    .term-card {
      border: 1px solid var(--border); border-radius: 10px; overflow: hidden;
      background: #050507; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55); max-width: 100%;
    }
    .term-chrome {
      padding: 7px 12px; background: #101016; border-bottom: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11px; color: var(--muted);
    }
    .term-dots { display: flex; gap: 5px; }
    .term-dots span { width: 9px; height: 9px; border-radius: 50%; background: #2b2b36; display: inline-block; }
    .term-scroll { overflow-x: auto; }
    .term-frame {
      margin: 0; padding: 10px 12px;
      font-family: "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace;
      font-size: 12px; line-height: 1.28; white-space: pre; tab-size: 2;
    }
    .term-error { color: #fca5a5; background: #2a0a0d; }

    .review-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; max-width: 1160px; }
    @media (max-width: 960px) { .review-grid { grid-template-columns: 1fr; } }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px;
      display: flex; flex-direction: column; gap: 8px;
    }
    .card h3 { margin: 0; font-size: 12px; font-weight: 600; color: var(--muted); }
    .check-item { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; cursor: pointer; }
    textarea {
      width: 100%; min-height: 76px; background: var(--panel-2); color: var(--text);
      border: 1px solid var(--border); border-radius: 6px; padding: 8px; font-family: inherit; font-size: 12px;
      resize: vertical;
    }
    textarea:focus { outline: none; border-color: var(--accent); }
    .kbd-hint { font-size: 11px; color: var(--muted); }
    kbd {
      background: #1a1a22; border: 1px solid #2e2e3a; border-radius: 4px;
      padding: 0 5px; font-family: inherit; font-size: 10px; color: var(--text);
    }
    .export-modal {
      position: fixed; inset: 0; background: rgba(0,0,0,0.75); display: none;
      align-items: center; justify-content: center; z-index: 40; padding: 20px;
    }
    .export-modal.open { display: flex; }
    .export-box {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      width: min(780px, 95vw); max-height: 85vh; display: flex; flex-direction: column; padding: 16px; gap: 10px;
    }
    .export-pre {
      flex: 1; overflow: auto; background: #050507; border: 1px solid var(--border); border-radius: 6px;
      padding: 12px; font-family: "JetBrains Mono", Menlo, monospace; font-size: 11.5px; white-space: pre-wrap; margin: 0;
    }
  </style>
</head>
<body>
  <div class="app">
    <aside class="sidebar">
      <div class="sidebar-header">
        <div class="brand">
          <span>Psionic Code v0.2</span>
          <span class="badge" id="progressBadge">0 / 0</span>
        </div>
        <div class="progress-bar"><div class="progress-fill" id="progressFill"></div></div>
        <input id="searchInput" class="search" type="search" placeholder="Search states, /commands, waves… (/)" />
        <div class="filter-row" id="statusFilters">
          <button class="pill active" data-filter="all">All</button>
          <button class="pill" data-filter="unreviewed">Unreviewed</button>
          <button class="pill" data-filter="pass">Pass</button>
          <button class="pill" data-filter="polish">Polish</button>
          <button class="pill" data-filter="flag">Flagged</button>
        </div>
      </div>
      <div class="story-list" id="storyList"></div>
    </aside>

    <main class="main">
      <header class="topbar">
        <div class="topbar-group">
          <label for="themeSelect" class="kbd-hint">Theme</label>
          <select id="themeSelect"></select>
        </div>
        <div class="topbar-group">
          <label for="viewportSelect" class="kbd-hint">Viewport</label>
          <select id="viewportSelect"></select>
        </div>
        <div class="topbar-group">
          <button class="btn" id="prevBtn" title="Previous (k)">← Prev</button>
          <button class="btn" id="nextBtn" title="Next (j)">Next →</button>
        </div>
        <div class="spacer"></div>
        <div class="topbar-group">
          <button class="btn btn-pass" id="btnPass">Pass (p)</button>
          <button class="btn btn-polish" id="btnPolish">Polish (n)</button>
          <button class="btn btn-flag" id="btnFlag">Flag (f)</button>
          <button class="btn btn-primary" id="btnExport">Export Report</button>
        </div>
      </header>

      <section class="stage" id="stage"></section>
    </main>
  </div>

  <div class="export-modal" id="exportModal">
    <div class="export-box">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>Admin Visual Review Report (Markdown)</strong>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-primary" id="copyReportBtn">Copy Markdown</button>
          <button class="btn" id="closeExportBtn">Close</button>
        </div>
      </div>
      <pre class="export-pre" id="exportPre"></pre>
    </div>
  </div>

  <script id="manifestData" type="application/json">${safeJson}</script>
  <script>
    const manifest = JSON.parse(document.getElementById("manifestData").textContent);
    const STORAGE_KEY = "psionic_code_v02_visual_review_v1";
    const reviewState = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");

    let activeStoryId = manifest.stories[0]?.id || "";
    let activeThemeId = manifest.themes[0]?.id || "dark";
    let activeViewportMode = manifest.viewports.length > 1 ? "split" : (manifest.viewports[0]?.id || "wide");
    let statusFilter = "all";
    let searchQuery = "";

    const frameMap = new Map();
    for (const f of manifest.frames) {
      frameMap.set(f.storyId + "|" + f.themeId + "|" + f.viewportId, f);
    }

    function saveState() {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(reviewState));
    }

    function getReview(id) {
      return reviewState[id] || { status: "", note: "", checks: {} };
    }

    function setReview(id, patch) {
      reviewState[id] = { ...getReview(id), ...patch };
      saveState();
      renderSidebar();
      renderDecisionButtons();
    }

    function filteredStories() {
      const q = searchQuery.trim().toLowerCase();
      return manifest.stories.filter((s) => {
        const rev = getReview(s.id);
        if (statusFilter === "unreviewed" && rev.status) return false;
        if (statusFilter !== "all" && statusFilter !== "unreviewed" && rev.status !== statusFilter) return false;
        if (!q) return true;
        return (
          s.id.toLowerCase().includes(q) ||
          s.title.toLowerCase().includes(q) ||
          s.category.toLowerCase().includes(q) ||
          s.wave.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q)
        );
      });
    }

    function initSelects() {
      const themeSel = document.getElementById("themeSelect");
      themeSel.innerHTML = manifest.themes
        .map((t) => '<option value="' + t.id + '">' + t.label + "</option>")
        .join("");
      themeSel.value = activeThemeId;
      themeSel.addEventListener("change", () => {
        activeThemeId = themeSel.value;
        renderStage();
      });

      const vpSel = document.getElementById("viewportSelect");
      const vpOpts = [];
      if (manifest.viewports.length > 1) {
        vpOpts.push('<option value="split">Side-by-Side (Wide + Narrow)</option>');
      }
      for (const vp of manifest.viewports) {
        vpOpts.push('<option value="' + vp.id + '">' + vp.label + "</option>");
      }
      vpSel.innerHTML = vpOpts.join("");
      vpSel.value = activeViewportMode;
      vpSel.addEventListener("change", () => {
        activeViewportMode = vpSel.value;
        renderStage();
      });
    }

    function renderSidebar() {
      const total = manifest.stories.length;
      const reviewed = manifest.stories.filter((s) => !!getReview(s.id).status).length;
      document.getElementById("progressBadge").textContent = reviewed + " / " + total;
      document.getElementById("progressFill").style.width = total ? Math.round((reviewed / total) * 100) + "%" : "0%";

      const listEl = document.getElementById("storyList");
      const stories = filteredStories();
      const byCat = new Map();
      for (const s of stories) {
        if (!byCat.has(s.category)) byCat.set(s.category, []);
        byCat.get(s.category).push(s);
      }

      listEl.innerHTML = "";
      for (const [cat, items] of byCat.entries()) {
        const hdr = document.createElement("div");
        hdr.className = "cat-title";
        hdr.textContent = cat + " (" + items.length + ")";
        listEl.appendChild(hdr);

        for (const s of items) {
          const rev = getReview(s.id);
          const btn = document.createElement("button");
          btn.className = "story-btn" + (s.id === activeStoryId ? " active" : "");
          btn.innerHTML =
            '<span class="dot ' + (rev.status || "") + '"></span>' +
            '<span class="story-name"></span>' +
            '<span class="wave-tag"></span>';
          btn.querySelector(".story-name").textContent = s.title;
          btn.querySelector(".wave-tag").textContent = s.wave;
          btn.addEventListener("click", () => {
            activeStoryId = s.id;
            renderSidebar();
            renderStage();
          });
          listEl.appendChild(btn);
        }
      }
    }

    function renderDecisionButtons() {
      const rev = getReview(activeStoryId);
      document.getElementById("btnPass").classList.toggle("selected", rev.status === "pass");
      document.getElementById("btnPolish").classList.toggle("selected", rev.status === "polish");
      document.getElementById("btnFlag").classList.toggle("selected", rev.status === "flag");
    }

    function renderStage() {
      const story = manifest.stories.find((s) => s.id === activeStoryId) || manifest.stories[0];
      if (!story) return;
      activeStoryId = story.id;
      renderDecisionButtons();

      const rev = getReview(story.id);
      const vps =
        activeViewportMode === "split"
          ? manifest.viewports
          : manifest.viewports.filter((v) => v.id === activeViewportMode);

      const framesHtml = vps
        .map((vp) => {
          const frame = frameMap.get(story.id + "|" + activeThemeId + "|" + vp.id);
          if (!frame) return "";
          return (
            '<div class="term-card">' +
            '<div class="term-chrome">' +
            '<div class="term-dots"><span></span><span></span><span></span></div>' +
            "<span>" + vp.label + " · " + activeThemeId + " · " + frame.nonEmptyLines + " rows · " + frame.renderMs + "ms</span>" +
            "</div>" +
            '<div class="term-scroll">' + frame.html + "</div>" +
            "</div>"
          );
        })
        .join("");

      const stage = document.getElementById("stage");
      stage.innerHTML =
        '<div class="story-header">' +
        '<div style="display:flex;align-items:center;gap:10px;">' +
        '<h1 class="story-title"></h1>' +
        '<span class="badge"></span>' +
        '<span class="badge"></span>' +
        "</div>" +
        '<p class="story-desc"></p>' +
        "</div>" +
        '<div class="frames-wrap">' + framesHtml + "</div>" +
        '<div class="review-grid">' +
        '<div class="card"><h3>Visual Verification Checklist</h3><div id="checklistWrap"></div></div>' +
        '<div class="card"><h3>Admin Notes</h3>' +
        '<textarea id="noteInput" placeholder="Record layout clipping, contrast issues, truncation bugs, or copy tweaks..."></textarea>' +
        '<div class="kbd-hint">Keys: <kbd>j</kbd>/<kbd>k</kbd> nav · <kbd>p</kbd> pass · <kbd>n</kbd> polish · <kbd>f</kbd> flag · <kbd>t</kbd> theme · <kbd>w</kbd> viewport</div>' +
        "</div></div>";

      stage.querySelector(".story-title").textContent = story.title;
      const badges = stage.querySelectorAll(".story-header .badge");
      badges[0].textContent = story.category;
      badges[1].textContent = story.wave;
      stage.querySelector(".story-desc").textContent = story.description;

      const checkWrap = document.getElementById("checklistWrap");
      story.checklist.forEach((item, idx) => {
        const label = document.createElement("label");
        label.className = "check-item";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(rev.checks && rev.checks[idx]);
        cb.addEventListener("change", () => {
          const cur = getReview(story.id);
          setReview(story.id, { checks: { ...(cur.checks || {}), [idx]: cb.checked } });
        });
        const span = document.createElement("span");
        span.textContent = item;
        label.appendChild(cb);
        label.appendChild(span);
        checkWrap.appendChild(label);
      });

      const noteEl = document.getElementById("noteInput");
      noteEl.value = rev.note || "";
      noteEl.addEventListener("input", () => {
        setReview(story.id, { note: noteEl.value });
      });
    }

    function stepStory(delta) {
      const stories = filteredStories();
      if (!stories.length) return;
      const idx = Math.max(0, stories.findIndex((s) => s.id === activeStoryId));
      const next = stories[(idx + delta + stories.length) % stories.length];
      activeStoryId = next.id;
      renderSidebar();
      renderStage();
    }

    function buildMarkdownReport() {
      const lines = [
        "# Psionic Code v0.2 — Admin Visual Review Report",
        "",
        "- Generated: " + new Date().toISOString(),
        "- Gallery snapshot: " + manifest.generatedAt,
        ""
      ];
      const flagged = [];
      const polish = [];
      const passed = [];
      const unreviewed = [];
      for (const s of manifest.stories) {
        const rev = getReview(s.id);
        if (rev.status === "flag") flagged.push({ s, rev });
        else if (rev.status === "polish") polish.push({ s, rev });
        else if (rev.status === "pass") passed.push({ s, rev });
        else unreviewed.push({ s, rev });
      }
      lines.push("## Summary");
      lines.push("- **Flagged:** " + flagged.length);
      lines.push("- **Needs Polish:** " + polish.length);
      lines.push("- **Passed:** " + passed.length);
      lines.push("- **Unreviewed:** " + unreviewed.length);
      lines.push("");

      const bt = String.fromCharCode(96);
      if (flagged.length) {
        lines.push("## Flagged Issues");
        for (const { s, rev } of flagged) {
          lines.push("- **[FLAG] " + bt + s.id + bt + " (" + s.title + "):** " + (rev.note || "(no note)"));
        }
        lines.push("");
      }
      if (polish.length) {
        lines.push("## Needs Polish");
        for (const { s, rev } of polish) {
          lines.push("- **[POLISH] " + bt + s.id + bt + " (" + s.title + "):** " + (rev.note || "(no note)"));
        }
        lines.push("");
      }
      if (passed.length) {
        lines.push("## Passed (" + passed.length + ")");
        lines.push(passed.map(({ s }) => bt + s.id + bt).join(", "));
      }
      return lines.join("\\n");
    }

    document.getElementById("prevBtn").addEventListener("click", () => stepStory(-1));
    document.getElementById("nextBtn").addEventListener("click", () => stepStory(1));
    document.getElementById("btnPass").addEventListener("click", () => setReview(activeStoryId, { status: "pass" }));
    document.getElementById("btnPolish").addEventListener("click", () => setReview(activeStoryId, { status: "polish" }));
    document.getElementById("btnFlag").addEventListener("click", () => setReview(activeStoryId, { status: "flag" }));

    document.getElementById("searchInput").addEventListener("input", (e) => {
      searchQuery = e.target.value;
      renderSidebar();
    });

    document.getElementById("statusFilters").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-filter]");
      if (!btn) return;
      statusFilter = btn.dataset.filter;
      for (const b of document.querySelectorAll("#statusFilters .pill")) {
        b.classList.toggle("active", b === btn);
      }
      renderSidebar();
    });

    const exportModal = document.getElementById("exportModal");
    document.getElementById("btnExport").addEventListener("click", () => {
      document.getElementById("exportPre").textContent = buildMarkdownReport();
      exportModal.classList.add("open");
    });
    document.getElementById("closeExportBtn").addEventListener("click", () => exportModal.classList.remove("open"));
    document.getElementById("copyReportBtn").addEventListener("click", async () => {
      await navigator.clipboard.writeText(document.getElementById("exportPre").textContent);
      document.getElementById("copyReportBtn").textContent = "Copied!";
      setTimeout(() => {
        document.getElementById("copyReportBtn").textContent = "Copy Markdown";
      }, 1500);
    });

    window.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") document.activeElement.blur();
        return;
      }
      if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); stepStory(1); }
      else if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); stepStory(-1); }
      else if (e.key === "p") { setReview(activeStoryId, { status: "pass" }); }
      else if (e.key === "n") { setReview(activeStoryId, { status: "polish" }); }
      else if (e.key === "f") { setReview(activeStoryId, { status: "flag" }); }
      else if (e.key === "t") {
        const idx = manifest.themes.findIndex((t) => t.id === activeThemeId);
        activeThemeId = manifest.themes[(idx + 1) % manifest.themes.length].id;
        document.getElementById("themeSelect").value = activeThemeId;
        renderStage();
      } else if (e.key === "w") {
        const sel = document.getElementById("viewportSelect");
        sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
        activeViewportMode = sel.value;
        renderStage();
      } else if (e.key === "/") {
        e.preventDefault();
        document.getElementById("searchInput").focus();
      }
    });

    initSelects();
    renderSidebar();
    renderStage();
  </script>
</body>
</html>`
}

function parseCliArgs(argv: ReadonlyArray<string>): {
  readonly outDir: string
  readonly themes: ReadonlyArray<ReviewThemeId>
  readonly filter?: string | undefined
  readonly servePort?: number | undefined
} {
  let outDir = path.resolve(import.meta.dirname, "..", "dist", "visual-review")
  let themes: ReadonlyArray<ReviewThemeId> = DEFAULT_THEMES
  let filter: string | undefined
  let servePort: number | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--out" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]!)
    } else if (arg === "--themes" && argv[i + 1]) {
      const raw = argv[++i]!.trim()
      if (raw === "all") {
        themes = ALL_REVIEW_THEME_IDS
      } else {
        const parsed = raw
          .split(",")
          .map((t) => t.trim())
          .filter((t): t is ReviewThemeId => t in REVIEW_THEMES)
        if (parsed.length > 0) themes = parsed
      }
    } else if (arg === "--filter" && argv[i + 1]) {
      filter = argv[++i]!.trim().toLowerCase()
    } else if (arg === "--serve") {
      const next = argv[i + 1]
      if (next && /^\d+$/.test(next)) {
        servePort = Number.parseInt(argv[++i]!, 10)
      } else {
        servePort = 4199
      }
    }
  }
  return { outDir, themes, filter, servePort }
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2))
  const selectedStories = args.filter
    ? VISUAL_REVIEW_STORIES.filter(
        (s) =>
          s.id.toLowerCase().includes(args.filter!) ||
          s.title.toLowerCase().includes(args.filter!) ||
          s.category.toLowerCase().includes(args.filter!)
      )
    : VISUAL_REVIEW_STORIES

  console.log(
    `Capturing ${selectedStories.length} visual states × ${args.themes.length} themes × ${DEFAULT_VIEWPORTS.length} viewports...`
  )
  const manifest = await captureGalleryManifest({
    stories: selectedStories,
    themes: args.themes,
    viewports: DEFAULT_VIEWPORTS
  })

  fs.mkdirSync(args.outDir, { recursive: true })
  const htmlPath = path.join(args.outDir, "index.html")
  const manifestPath = path.join(args.outDir, "manifest.json")
  fs.writeFileSync(htmlPath, buildReviewWorkbenchHtml(manifest), "utf8")
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8")

  console.log(
    `Generated ${manifest.frames.length} true-color OpenTUI frames (${manifest.errors.length} errors).`
  )
  console.log(`Workbench: ${htmlPath}`)
  console.log(`Manifest:  ${manifestPath}`)

  if (manifest.errors.length > 0) {
    console.error("Render errors detected:")
    for (const err of manifest.errors) {
      console.error(`  - ${err.storyId} [${err.themeId}/${err.viewportId}]: ${err.error}`)
    }
    process.exitCode = 1
  }

  if (args.servePort !== undefined) {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${args.servePort}`)
      if (reqUrl.pathname === "/manifest.json") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" })
        res.end(fs.readFileSync(manifestPath))
        return
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(fs.readFileSync(htmlPath))
    })
    server.listen(args.servePort, "127.0.0.1", () => {
      const addr = server.address()
      const boundPort = typeof addr === "object" && addr ? addr.port : args.servePort
      console.log(`Serving Admin Visual Review Workbench at http://127.0.0.1:${boundPort}/`)
    })
  }
}
