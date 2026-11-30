// Firm reason: 6 (Electron Vite bundler configuration — electron-vite/Vite exist only in Node/TS).
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "electron-vite"
import path from "node:path"
import type { Plugin } from "vite"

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

const desktopRoot = import.meta.dirname
const webRoot = path.resolve(desktopRoot, "../../web")

export default defineConfig(({ command }) => {
  const channel = resolveChannel()
  const version = process.env.OA_VERSION ?? "1.0.0"

  return {
    main: {
      define: {
        "import.meta.env.OA_CHANNEL": JSON.stringify(channel === "local" ? "dev" : channel),
        "import.meta.env.OA_VERSION": JSON.stringify(version)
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
        externalizeDeps: true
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
        "import.meta.env.VITE_OA_CHANNEL": JSON.stringify(channel)
      },
      resolve: {
        // Resolve @effect/ui, effect, convex, etc. from web/node_modules seamlessly.
        preserveSymlinks: false
      },
      server: {
        fs: {
          allow: [desktopRoot, webRoot]
        }
      },
      plugins: [tailwindcss(), initialChunk],
      root: path.resolve(desktopRoot, "src/renderer"),
      build: {
        minify: command === "build",
        sourcemap: true,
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
