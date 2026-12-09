// Firm reason: 6 (Electron Vite bundler configuration for main & preload — renderer offline snapshot is copied from apps/web/dist/app by script/build.ts).
import { defineConfig } from "electron-vite"
import path from "node:path"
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

const desktopRoot = import.meta.dirname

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
            chunkFileNames: "[name]-[hash].js",
            banner:
              'import { fileURLToPath as __oaFileUrlToPath } from "node:url"; import { dirname as __oaDirname } from "node:path"; const __filename = __oaFileUrlToPath(import.meta.url); const __dirname = __oaDirname(__filename);'
          }
        },
        externalizeDeps: {
          exclude: [
            "@openagentsinc/agent",
            "@openagentsinc/effect-3d",
            "@openagentsinc/effect-acp",
            "@openagentsinc/shared",
            "@openagentsinc/ui",
            "@openagentsinc/voice",
            "@openagentsinc/wallet",
            "@openagentsinc/worlds"
          ]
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
          exclude: ["@openagentsinc/effect-3d", "@openagentsinc/shared", "@openagentsinc/worlds", "effect"]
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
    }
  }
})
