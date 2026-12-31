import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER_DIR = resolve(import.meta.dirname);

function readRendererFile(name: string): string {
  return readFileSync(resolve(RENDERER_DIR, name), "utf8");
}

function extractCssBlock(css: string, selector: string): string {
  const idx = css.indexOf(`${selector} {`);
  expect(idx, `Missing CSS rule for ${selector}`).toBeGreaterThanOrEqual(0);
  const openBrace = css.indexOf("{", idx);
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block for ${selector}`);
}

describe("Desktop sidebar fixed-width collapse/expand layout", () => {
  const css = readRendererFile("desktop-sidebar.css");

  it("clips the outer rail with overflow: hidden and hides it cleanly when closed", () => {
    const railBlock = extractCssBlock(css, ".oa-sb-rail");
    expect(railBlock).toContain("overflow: hidden;");
    expect(railBlock).toContain("visibility: visible;");

    const closedRailBlock = extractCssBlock(
      css,
      '.oa-shell-root[data-sidebar-closed="true"] .oa-sb-rail',
    );
    expect(closedRailBlock).toContain("width: 0px;");
    expect(closedRailBlock).toContain("opacity: 0;");
    expect(closedRailBlock).toContain("visibility: hidden;");
    expect(closedRailBlock).toContain("pointer-events: none;");
    expect(closedRailBlock).toContain("overflow: hidden;");

    const closedDragBlock = extractCssBlock(
      css,
      '.oa-shell-root[data-sidebar-closed="true"] .oa-sb-rail *',
    );
    expect(closedDragBlock).toContain("-webkit-app-region: no-drag;");
  });

  it("locks sidebar inner strips to --oa-sidebar-width so content never squishes during expand", () => {
    const topStripBlock = extractCssBlock(css, ".oa-sb-top-strip");
    expect(topStripBlock).toContain("width: var(--oa-sidebar-width);");
    expect(topStripBlock).toContain("min-width: var(--oa-sidebar-width);");
    expect(topStripBlock).toContain("box-sizing: border-box;");

    const bodyBlock = extractCssBlock(css, ".oa-sb-body");
    expect(bodyBlock).toContain("width: var(--oa-sidebar-width);");
    expect(bodyBlock).toContain("min-width: var(--oa-sidebar-width);");
    expect(bodyBlock).toContain("box-sizing: border-box;");
  });

  it("prevents New Conversation and primary nav buttons from wrapping to two lines", () => {
    const newBtnBlock = extractCssBlock(css, ".oa-sb-new-btn");
    expect(newBtnBlock).toContain("white-space: nowrap;");
    expect(newBtnBlock).toContain("overflow: hidden;");

    const navItemBlock = extractCssBlock(css, ".oa-sb-nav-item");
    expect(navItemBlock).toContain("white-space: nowrap;");
    expect(navItemBlock).toContain("overflow: hidden;");
  });

  it("keeps sidebar DOM mounted with aria-hidden and inert when collapsed", () => {
    const desktopSidebar = readRendererFile("DesktopSidebar.tsx");
    expect(desktopSidebar).toContain("aria-hidden={collapsed || undefined}");
    expect(desktopSidebar).toContain("inert={collapsed || undefined}");

    const settingsPages = readRendererFile("SettingsPages.tsx");
    expect(settingsPages).toContain("aria-hidden={collapsed || undefined}");
    expect(settingsPages).toContain("inert={collapsed || undefined}");
  });
});
