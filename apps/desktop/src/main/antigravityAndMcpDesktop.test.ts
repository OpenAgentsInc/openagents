// Firm reason: 6 (Vitest suite verifying DesktopMcpAndReviewStore, artifact frame process isolation, compact AX snapshots, leaf TLS pinning, and virtualized 100k+ diffs #14345).
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { computeVirtualizedDiffWindow } from "@openagentsinc/ui/workbench"
import { serveWorkspaceContextArtifactRequest } from "./artifacts/artifactProtocol.ts"
import { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"
import {
  compactCdpAccessibilityTree,
  verifyArtifactFrameProcessIsolation,
  verifyPinnedCertFingerprint
} from "./security/artifactFrameAndTls.ts"

describe("Desktop MCP SQLite Store, Out-of-Process Artifacts, CDP AX Snapshot & Virtualized Diffs (#14345)", () => {
  it("persists MCP servers, per-repository exclusions with monotonic revisions, and diff comments in 0600 SQLite", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-mcp-store-"))
    const dbPath = path.join(tmp, "mcp-and-reviews.sqlite")
    const repoA = path.join(tmp, "repo-a")
    const repoB = path.join(tmp, "repo-b")
    fs.mkdirSync(repoA, { recursive: true })
    fs.mkdirSync(repoB, { recursive: true })

    const store = await DesktopMcpAndReviewStore.create({ dbPath })
    try {
      const mode = fs.statSync(dbPath).mode & 0o777
      expect(mode).toBe(0o600)

      const added = store.addFromCatalog("github")
      expect(added.server.name).toBe("github")
      expect(added.server.url).toBe("https://api.githubcopilot.com/mcp/")
      expect(added.revision).toBeGreaterThanOrEqual(1)

      // Partial OAuth token update preserves existing URL & metadata
      const withToken = store.upsertServer({
        id: added.server.id,
        name: added.server.name,
        transport: added.server.transport,
        hasAccessToken: true
      })
      expect(withToken.server.url).toBe("https://api.githubcopilot.com/mcp/")
      expect(withToken.server.hasAccessToken).toBe(true)

      const custom = store.upsertServer({
        name: "local-sqlite-inspector",
        displayName: "SQLite Inspector",
        transport: "stdio",
        command: "npx",
        args: ["-y", "mcp-sqlite"]
      })
      expect(store.listServers().length).toBe(2)
      expect(custom.revision).toBeGreaterThan(added.revision)

      // Turn off GitHub MCP for repoA while keeping it enabled for repoB
      const toggledOff = store.setServerEnabledForRepo({
        repoRoot: repoA,
        serverId: added.server.id,
        enabled: false
      })
      expect(toggledOff.excludedServerIds).toContain(added.server.id)
      expect(store.getExcludedServerIdsForRepo(repoB).has(added.server.id)).toBe(false)

      const toggledOn = store.setServerEnabledForRepo({
        repoRoot: repoA,
        serverId: added.server.id,
        enabled: true
      })
      expect(toggledOn.excludedServerIds).not.toContain(added.server.id)
      expect(toggledOn.revision).toBeGreaterThan(toggledOff.revision)

      // Diff comments round-trip & resolve
      const cmt = store.addDiffComment({
        repoRoot: repoA,
        filePath: "apps/desktop/src/main/desktop.ts",
        line: 148,
        side: "RIGHT",
        body: "Ensure antigravityDelegate closes cleanly on quit.",
        author: "user",
        authorName: "Reviewer"
      })
      expect(store.listDiffComments({ repoRoot: repoA })).toHaveLength(1)
      expect(store.resolveDiffComment(cmt.id, true)).toBe(true)
      expect(store.listDiffComments({ repoRoot: repoA, includeResolved: false })).toHaveLength(0)
      expect(store.listDiffComments({ repoRoot: repoA, includeResolved: true })).toHaveLength(1)
    } finally {
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("enforces frame.processId !== appPage.processId and .context/artifacts realpath confinement", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-artifact-iso-"))
    const artDir = path.join(tmp, ".context", "artifacts", "chart-demo")
    fs.mkdirSync(artDir, { recursive: true })
    fs.writeFileSync(
      path.join(artDir, "index.html"),
      "<!doctype html><html><body><h1>Interactive Chart</h1></body></html>"
    )
    try {
      // Same-process frame MUST be denied
      const sameProc = verifyArtifactFrameProcessIsolation({
        frameProcessId: 4100,
        appPageProcessId: 4100,
        workspaceDir: tmp,
        artifactSubpath: "chart-demo/index.html"
      })
      expect(sameProc.ok).toBe(false)

      // Path traversal outside .context/artifacts MUST be denied
      const traversal = verifyArtifactFrameProcessIsolation({
        frameProcessId: 4205,
        appPageProcessId: 4100,
        workspaceDir: tmp,
        artifactSubpath: "../../secret.txt"
      })
      expect(traversal.ok).toBe(false)

      // Out-of-process opaque frame inside .context/artifacts succeeds & strips bridge globals
      const resp = await serveWorkspaceContextArtifactRequest({
        frameProcessId: 4205,
        appPageProcessId: 4100,
        workspaceDir: tmp,
        artifactSubpath: "chart-demo/index.html"
      })
      expect(resp.status).toBe(200)
      const html = await resp.text()
      expect(html).toContain("Interactive Chart")
      expect(html).toContain("OpenAgentsDesktop")
      expect(resp.headers.get("Content-Security-Policy")).toContain("connect-src 'none'")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("compacts CDP Accessibility trees under 20 KB with ref_N + React _debugSource and verifies SHA-256 cert pins", () => {
    const nodes = Array.from({ length: 600 }, (_, i) => ({
      nodeId: `n_${i}`,
      role: { value: i % 3 === 0 ? "button" : "StaticText" },
      name: { value: `Action Item ${i} — Save Workspace Changes` },
      backendDOMNodeId: 1000 + i
    }))
    const debugMap = new Map([
      [
        1000,
        {
          fileName: "src/components/SaveButton.tsx",
          lineNumber: 42,
          columnNumber: 8,
          componentName: "SaveButton"
        }
      ]
    ])
    const compacted = compactCdpAccessibilityTree(nodes, {
      debugSourceByBackendNodeId: debugMap
    })
    expect(compacted.byteLength).toBeLessThanOrEqual(20 * 1024)
    expect(compacted.outline).toContain("[ref_1]")
    expect(compacted.outline).toContain("SaveButton.tsx:42")
    expect(compacted.refToBackendNodeId["ref_1"]).toBe(1000)

    const fakeDer = Buffer.from("corporate-inspection-leaf-cert-der", "utf8")
    const expectedSha256 = createHash("sha256").update(fakeDer).digest("hex")
    expect(verifyPinnedCertFingerprint(fakeDer, [expectedSha256.toUpperCase()])).toBe(true)
    expect(verifyPinnedCertFingerprint(fakeDer, ["00".repeat(32)])).toBe(false)
  })

  it("virtualizes 120,000-line diffs into bounded viewport windows without rendering all rows", () => {
    const rows = Array.from({ length: 120_000 }, (_, idx) => ({
      kind: "add" as const,
      oldNum: null,
      newNum: idx + 1,
      text: `+const line_${idx} = ${idx};`
    }))
    const t0 = performance.now()
    const win = computeVirtualizedDiffWindow({
      rows,
      scrollTopPx: 40_000,
      viewportHeightPx: 800
    })
    const elapsedMs = performance.now() - t0
    expect(win.virtualized).toBe(true)
    expect(win.totalRows).toBe(120_000)
    expect(win.visibleRows.length).toBeLessThan(120)
    expect(win.topSpacerPx).toBeGreaterThan(0)
    expect(win.bottomSpacerPx).toBeGreaterThan(0)
    expect(elapsedMs).toBeLessThan(50)
  })
})
