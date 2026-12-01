import { DevToolsVite } from "@effect/ui-devtools/node"
import { plugin as htmlServer } from "@effect/ui/html/HtmlServerVite"
import tailwindcss from "@tailwindcss/vite"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { defineConfig } from "vite"

const SSR_NATIVE_EXTERNALS = [
  "ffi-rs",
  "@parcel/watcher",
  /^@yuuang\/ffi-rs/,
  /^@parcel\/watcher-/,
  /^@opencode\//,
  /\.node$/
]

const resolveWebBuildDefines = (command: "serve" | "build", mode: string): Record<string, string> => {
  if (mode === "test") return {}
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

export default defineConfig(({ command, mode }) => ({
  define: resolveWebBuildDefines(command, mode),
  build: {
    outDir: "dist/client"
  },
  ssr: {
    noExternal: true,
    external: ["ffi-rs", "@parcel/watcher", "@opencode/sdk", "@opencode/plugin", "@opencode/client", "@opencode/schema"]
  },
  environments: {
    ssr: {
      resolve: {
        noExternal: true,
        external: ["ffi-rs", "@parcel/watcher", "@opencode/sdk", "@opencode/plugin", "@opencode/client", "@opencode/schema"]
      },
      build: {
        rolldownOptions: {
          external: SSR_NATIVE_EXTERNALS
        }
      }
    }
  },
  plugins: [
    tailwindcss(),
    htmlServer({
      entry: "/src/server/entry.server.ts",
      serverOutDir: "dist/server"
    }),
    DevToolsVite.plugin({ dispatch: true })
  ]
}))
