import * as fs from "node:fs"
import * as path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, type Plugin } from "vite"

const RETIRED_FONT_FACE_RE = /@font-face\s*\{[^}]*Protomolecule[^}]*\}/gi
const RETIRED_FONT_STACK_RE = /"Protomolecule"\s*,\s*"Psionic Sans"/gi
const RETIRED_FONT_TOKEN_RE = /["']?Protomolecule["']?/gi

function scrubRetiredFont(input: string): string {
  return input
    .replace(RETIRED_FONT_FACE_RE, "")
    .replace(RETIRED_FONT_STACK_RE, '"Psionic Sans"')
    .replace(RETIRED_FONT_TOKEN_RE, '"Psionic Sans"')
}

function stripRetiredFontPlugins(): Array<Plugin> {
  return [
    {
      name: "effuse-webui:strip-retired-font-pre",
      enforce: "pre",
      transform(code, id) {
        if (!/protomolecule/i.test(code)) return null
        if (/\.(?:css|ts|tsx|js|mjs)(?:\?.*)?$/.test(id)) {
          return { code: scrubRetiredFont(code), map: null }
        }
        return null
      }
    },
    {
      name: "effuse-webui:strip-retired-font-post",
      transform(code, id) {
        if (!/protomolecule/i.test(code)) return null
        if (/\.(?:css|ts|tsx|js|mjs)(?:\?.*)?$/.test(id)) {
          return { code: scrubRetiredFont(code), map: null }
        }
        return null
      },
      generateBundle(_options, bundle) {
        for (const [fileName, item] of Object.entries(bundle)) {
          if (/protomolecule/i.test(fileName)) {
            delete bundle[fileName]
            continue
          }
          if (item.type === "asset" && fileName.endsWith(".css")) {
            const raw =
              typeof item.source === "string"
                ? item.source
                : Buffer.from(item.source).toString("utf8")
            if (/protomolecule/i.test(raw)) {
              item.source = scrubRetiredFont(raw)
            }
          } else if (item.type === "chunk") {
            if (item.viteMetadata?.importedAssets) {
              for (const assetName of [...item.viteMetadata.importedAssets]) {
                if (/protomolecule/i.test(assetName)) {
                  item.viteMetadata.importedAssets.delete(assetName)
                }
              }
            }
            if (/protomolecule/i.test(item.code)) {
              item.code = scrubRetiredFont(item.code)
            }
          }
        }
      },
      writeBundle(outputOptions) {
        const outDir = outputOptions.dir ?? path.resolve("dist")
        const manifestPath = path.join(outDir, ".vite", "manifest.json")
        if (fs.existsSync(manifestPath)) {
          const raw = fs.readFileSync(manifestPath, "utf8")
          if (/protomolecule/i.test(raw)) {
            const parsed = JSON.parse(raw) as Record<
              string,
              { assets?: Array<string>; [k: string]: unknown }
            >
            for (const [k, v] of Object.entries(parsed)) {
              if (/protomolecule/i.test(k)) {
                delete parsed[k]
                continue
              }
              if (Array.isArray(v.assets)) {
                v.assets = v.assets.filter((a) => !/protomolecule/i.test(a))
              }
            }
            fs.writeFileSync(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8")
          }
        }
      }
    }
  ]
}

export default defineConfig({
  base: "/",
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4188",
      "/_effuse": {
        target: "ws://127.0.0.1:4188",
        ws: true
      }
    }
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    manifest: true
  },
  plugins: [tailwindcss(), ...stripRetiredFontPlugins()]
})
