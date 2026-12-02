// Firm reason: 6 (Electron Vite bundler configuration — electron-vite/Vite exist only in Node/TS).
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "electron-vite"
import path from "node:path"
import type { Plugin } from "vite"
import {
  resolveDesktopVersion,
  resolveGitCommitSha,
  resolveIsDevBuild
} from "./script/utils.ts"

function resolveChannel(): "local" | "dev" | "beta" | "prod" {
  const raw = process.env.OA_CHANNEL
  if (raw === "local" || raw === "dev" || raw === "beta" || raw === "prod") return raw
  if (raw === "latest") return "prod"
  return "prod"
}

// Keep every statically-imported renderer module in a single initial chunk so
// first paint completes in one round trip through the custom openagents:// protocol
// (modeled on OpenCode packages/desktop/electron.vite.config.ts).
const initialGraph = new Set<string>()

const initialChunk: Plugin = {
  name: "openagents-desktop:initial-chunk",
  renderStart() {
    const entries = [...this.getModuleIds()].filter((id) => this.getModuleInfo(id)?.isEntry)
    initialGraph.clear()
    for (const id of entries) initialGraph.add(id)
    for (const id of initialGraph) {
      for (const imported of this.getModuleInfo(id)?.importedIds ?? []) {
        initialGraph.add(imported)
      }
    }
  }
}

const PRODUCTION_RENDERER_CSP_META = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://openagents.com https://*.openagents.com https://avatars.githubusercontent.com",
  "font-src 'self' data:",
  "media-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "connect-src 'self' openagents://app https://openagents.com wss://openagents.com https://staging.openagents.com wss://staging.openagents.com https://convex.openagents.com wss://convex.openagents.com https://*.convex.cloud wss://*.convex.cloud https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com http://127.0.0.1:* ws://127.0.0.1:* http://localhost:* ws://localhost:*",
  "frame-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join("; ")

const injectProductionCspMeta: Plugin = {
  name: "openagents-desktop:inject-csp-meta",
  apply: "build",
  transformIndexHtml(html) {
    if (html.includes('http-equiv="Content-Security-Policy"')) return html
    return html.replace(
      "<head>",
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_RENDERER_CSP_META}" />`
    )
  }
}

const desktopRoot = import.meta.dirname
const workspaceRoot = path.resolve(desktopRoot, "../..")

export default defineConfig(({ command }) => {
  const channel = resolveChannel()
  const version = resolveDesktopVersion(desktopRoot)
  const commit = resolveGitCommitSha(desktopRoot)
  const shortCommit = commit.slice(0, 10)
  const build = (process.env.OA_BUILD ?? "0").trim()
  const isDevBuild = resolveIsDevBuild({ channel, command, cwd: desktopRoot })

  return {
    main: {
      define: {
        "import.meta.env.OA_CHANNEL": JSON.stringify(channel === "local" ? "dev" : channel),
        "import.meta.env.OA_VERSION": JSON.stringify(version),
        "import.meta.env.OA_COMMIT": JSON.stringify(commit),
        "import.meta.env.OA_SHORT_COMMIT": JSON.stringify(shortCommit),
        "import.meta.env.OA_BUILD": JSON.stringify(build),
        "import.meta.env.OA_IS_DEV_BUILD": JSON.stringify(isDevBuild ? "true" : "false")
      },
      build: {
        minify: command === "build",
        rolldownOptions: {
          input: { index: path.resolve(desktopRoot, "src/main/index.ts") },
          output: {
            format: "es",
            chunkFileNames: "[name]-[hash].js"
          }
        },
        externalizeDeps: {
          exclude: ["@openagentsinc/agent", "@openagentsinc/shared", "@openagentsinc/voice"]
        }
      },
      plugins: [
        {
          // Rolldown emits its own scoped createRequire runtime for CommonJS deps;
          // disable electron-vite's regex esm-shim to avoid top-level `const require` collisions.
          name: "openagents:disable-esm-shim",
          configResolved(config) {
            const shim = config.plugins.find((plugin) => plugin.name === "vite:esm-shim")
            if (shim) delete shim.renderChunk
          }
        }
      ]
    },
    preload: {
      build: {
        minify: command === "build",
        externalizeDeps: {
          exclude: ["@openagentsinc/shared"]
        },
        rolldownOptions: {
          input: { index: path.resolve(desktopRoot, "src/preload/index.ts") },
          output: {
            format: "cjs",
            // Keep .cjs so Node/Electron always loads preload as CommonJS even when package.json has "type": "module".
            entryFileNames: "[name].cjs"
          }
        }
      }
    },
    renderer: {
      define: {
        "import.meta.env.OA_VERSION": JSON.stringify(version),
        "import.meta.env.OA_COMMIT": JSON.stringify(commit),
        "import.meta.env.OA_IS_DEV_BUILD": JSON.stringify(isDevBuild ? "true" : "false"),
        "import.meta.env.VITE_OA_CHANNEL": JSON.stringify(channel),
        "import.meta.env.VITE_OA_BUILD_VERSION": JSON.stringify(version),
        "import.meta.env.VITE_OA_BUILD_COMMIT": JSON.stringify(commit),
        "import.meta.env.VITE_OA_BUILD_CHANNEL": JSON.stringify(isDevBuild ? "dev" : "production"),
        "import.meta.env.VITE_OA_IS_DEV_BUILD": JSON.stringify(isDevBuild ? "true" : "false")
      },
      resolve: {
        // Resolve @effect/ui, effect, convex, etc. from web/node_modules seamlessly.
        preserveSymlinks: false
      },
      server: {
        fs: {
          allow: [desktopRoot, workspaceRoot]
        }
      },
      plugins: [tailwindcss(), initialChunk, injectProductionCspMeta],
      root: path.resolve(desktopRoot, "src/renderer"),
      build: {
        minify: command === "build",
        sourcemap: command !== "build",
        rolldownOptions: {
          input: {
            main: path.resolve(desktopRoot, "src/renderer/index.html")
          },
          output: {
            codeSplitting: {
              groups: [{ name: (id: string) => (initialGraph.has(id) ? "app" : null), priority: 10 }]
            }
          }
        }
      }
    }
  }
})
