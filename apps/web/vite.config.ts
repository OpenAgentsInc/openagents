import fs from "node:fs"
import path from "node:path"
import { DevToolsVite } from "@effect/ui-devtools/node"
import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, loadEnv } from "vite"
import { resolveBuildDefines } from "./vite.shared.ts"

const SSR_NATIVE_EXTERNALS = [
  "ffi-rs",
  "@parcel/watcher",
  /^@yuuang\/ffi-rs/,
  /^@parcel\/watcher-/,
  /^@opencode\//,
  /\.node$/
]

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const localEnv = {
      ...loadEnv(mode, process.cwd(), "OA_"),
      ...loadEnv(mode, process.cwd(), "PSIONIC_"),
      ...loadEnv(mode, process.cwd(), "WORKOS_")
    }
    for (const [key, value] of Object.entries(localEnv)) {
      if ((process.env[key] === undefined || process.env[key] === "") && value.length > 0) {
        process.env[key] = value
      }
    }
    const envLocalPath = path.join(process.cwd(), ".env.local")
    if (fs.existsSync(envLocalPath)) {
      for (const rawLine of fs.readFileSync(envLocalPath, "utf8").split(/\r?\n/)) {
        const line = rawLine.trim()
        if (line.length === 0 || line.startsWith("#")) continue
        const eq = line.indexOf("=")
        if (eq <= 0) continue
        const key = line.slice(0, eq).trim()
        if (!key.startsWith("OA_") && !key.startsWith("PSIONIC_") && !key.startsWith("WORKOS_")) continue
        let value = line.slice(eq + 1).trim()
        if (
          (value.startsWith("\"") && value.endsWith("\"")) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1)
        }
        if (value.length > 0) {
          process.env[key] = value
        }
      }
    }
  }
  return {
    define: resolveBuildDefines(command, mode),
    optimizeDeps: {
      include: [
        "@ui-sdk/web",
        "@ui-sdk/web/accordion",
        "@ui-sdk/web/button",
        "@ui-sdk/web/collapsible",
        "@ui-sdk/web/input",
        "@ui-sdk/web/menu",
        "@ui-sdk/web/overlays",
        "@ui-sdk/web/segmented-control",
        "@ui-sdk/web/select",
        "@ui-sdk/web/tabs",
        "@ui-sdk/web/textarea",
        "@ui-sdk/web/toggle",
        "@ui-sdk/web/toolbar",
        "@ui-sdk/web/tooltip"
      ]
    },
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
    ...(process.env["EFFECT_UI_DEVTOOLS"] === "1" || process.env["VITE_EFFECT_UI_DEVTOOLS"] === "1"
      ? [DevToolsVite.plugin({ dispatch: true })]
      : [])
  ]
  }
})
