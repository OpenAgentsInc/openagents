// Firm reason: 6 (Shared Vite build-metadata define helper across web, desktop app, and mobile entry configs).
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const BUILD_ENV: NodeJS.ProcessEnv = process.env

export const resolveBuildDefines = (
  command: "serve" | "build",
  mode?: string
): Record<string, string> => {
  if (mode === "test") return {}
  const version =
    (BUILD_ENV["VITE_OA_BUILD_VERSION"] ?? BUILD_ENV["OA_VERSION"] ?? "")
      .trim()
      .replace(/^[vV]/, "") ||
    (() => {
      try {
        return readFileSync(resolve(import.meta.dirname, "../desktop/VERSION"), "utf8")
          .trim()
          .replace(/^[vV]/, "")
      } catch {
        return ""
      }
    })() ||
    "1.0.0-rc15"
  const commit = (() => {
    const envCommit = (BUILD_ENV["VITE_OA_BUILD_COMMIT"] ?? BUILD_ENV["OA_COMMIT"] ?? "")
      .trim()
      .toLowerCase()
    if (/^[0-9a-f]{7,40}$/.test(envCommit)) return envCommit
    try {
      return execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: import.meta.dirname,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      })
        .trim()
        .toLowerCase()
    } catch {
      return ""
    }
  })()
  const rawChannel = (BUILD_ENV["VITE_OA_BUILD_CHANNEL"] ?? BUILD_ENV["OA_CHANNEL"] ?? "")
    .trim()
    .toLowerCase()
  const isDevBuild = command === "serve" || rawChannel === "dev" || rawChannel === "local"
  const effectUiDevToolsEnabled =
    command === "serve" &&
    (BUILD_ENV["EFFECT_UI_DEVTOOLS"] === "1" || BUILD_ENV["VITE_EFFECT_UI_DEVTOOLS"] === "1")
  return {
    "import.meta.env.VITE_OA_BUILD_VERSION": JSON.stringify(version),
    "import.meta.env.VITE_OA_BUILD_COMMIT": JSON.stringify(commit),
    "import.meta.env.VITE_OA_IS_DEV_BUILD": JSON.stringify(isDevBuild ? "true" : "false"),
    "import.meta.env.VITE_EFFECT_UI_DEVTOOLS": JSON.stringify(effectUiDevToolsEnabled ? "1" : "0")
  }
}
