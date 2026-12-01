import tailwindcss from "@tailwindcss/vite"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig } from "vite"

const resolveDesktopWebDefines = (command: "serve" | "build"): Record<string, string> => {
  const version =
    (process.env["VITE_OA_BUILD_VERSION"] ?? process.env["OA_VERSION"] ?? "")
      .trim()
      .replace(/^[vV]/, "") ||
    (() => {
      try {
        return readFileSync(resolve(import.meta.dirname, "../apps/desktop/VERSION"), "utf8")
          .trim()
          .replace(/^[vV]/, "")
      } catch {
        return ""
      }
    })() ||
    "1.0.0-rc6"
  const commit = (() => {
    const envCommit = (process.env["VITE_OA_BUILD_COMMIT"] ?? process.env["OA_COMMIT"] ?? "")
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
  const rawChannel = (process.env["VITE_OA_BUILD_CHANNEL"] ?? process.env["OA_CHANNEL"] ?? "")
    .trim()
    .toLowerCase()
  const isDevBuild = command === "serve" || rawChannel === "dev" || rawChannel === "local"
  return {
    "import.meta.env.VITE_OA_BUILD_VERSION": JSON.stringify(version),
    "import.meta.env.VITE_OA_BUILD_COMMIT": JSON.stringify(commit),
    "import.meta.env.VITE_OA_IS_DEV_BUILD": JSON.stringify(isDevBuild ? "true" : "false")
  }
}

export default defineConfig(({ command }) => ({
  base: "./",
  publicDir: false,
  define: resolveDesktopWebDefines(command),
  build: {
    outDir: "dist/desktop",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "desktop.html")
      }
    }
  },
  plugins: [tailwindcss()]
}))
