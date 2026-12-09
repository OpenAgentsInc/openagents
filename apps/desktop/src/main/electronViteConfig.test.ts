import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import path from "node:path"

describe("electron.vite.config externalizeDeps", () => {
  it("bundles every workspace @openagentsinc/* main dependency so app.asar never imports raw .ts under node_modules", () => {
    const desktopRoot = path.resolve(import.meta.dirname, "../..")
    const pkg = JSON.parse(readFileSync(path.join(desktopRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>
    }
    const viteConfigSrc = readFileSync(path.join(desktopRoot, "electron.vite.config.ts"), "utf8")
    const workspaceDeps = Object.entries(pkg.dependencies ?? {})
      .filter(([name, spec]) => name.startsWith("@openagentsinc/") && spec.startsWith("workspace:") && name !== "@openagentsinc/web")
      .map(([name]) => name)

    expect(workspaceDeps.length).toBeGreaterThan(0)
    for (const dep of workspaceDeps) {
      expect(viteConfigSrc, `Missing ${dep} in apps/desktop/electron.vite.config.ts externalizeDeps.exclude`).toContain(`"${dep}"`)
    }
  })
})
