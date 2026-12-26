import * as fs from "node:fs"
import * as path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig, type Plugin } from "vite"
import { coaxWgslPlugin } from "../../scripts/vite-plugin-coax-wgsl.mjs"

const PROTOMOLECULE_FONT_FACE_RE = /@font-face\s*\{[^}]*Protomolecule[^}]*\}/gi
const PROTOMOLECULE_STACK_RE = /"Protomolecule"\s*,\s*"Psionic Sans"/gi
const PROTOMOLECULE_TOKEN_RE = /["']?Protomolecule["']?/gi

function scrubProtomoleculeFromSource(input: string): string {
  return input
    .replace(PROTOMOLECULE_FONT_FACE_RE, "")
    .replace(PROTOMOLECULE_STACK_RE, '"Psionic Sans"')
    .replace(PROTOMOLECULE_TOKEN_RE, '"Psionic Sans"')
}

/**
 * Strips the retired `Protomolecule` `@font-face` and font-family references from
 * `@openagentsinc/ui` stylesheets and theme tokens during `coalesce-site` bundling
 * (without modifying `packages/ui/`) so `dist/` contains `0` `*Protomolecule*` files
 * and `0` `Protomolecule` strings across HTML, CSS, JS, and `.vite/manifest.json`.
 */
function stripProtomoleculePlugins(): Array<Plugin> {
  return [
    {
      name: "coalesce-site:strip-protomolecule-pre",
      enforce: "pre",
      transform(code, id) {
        if (!/protomolecule/i.test(code)) return null
        if (/\.(?:css|ts|tsx|js|mjs)(?:\?.*)?$/.test(id)) {
          return {
            code: scrubProtomoleculeFromSource(code),
            map: null
          }
        }
        return null
      }
    },
    {
      name: "coalesce-site:strip-protomolecule-post-tailwind",
      transform(code, id) {
        if (!/protomolecule/i.test(code)) return null
        if (/\.(?:css|ts|tsx|js|mjs)(?:\?.*)?$/.test(id)) {
          return {
            code: scrubProtomoleculeFromSource(code),
            map: null
          }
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
              item.source = scrubProtomoleculeFromSource(raw)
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
              item.code = scrubProtomoleculeFromSource(item.code)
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
  optimizeDeps: {
    include: [
      "@ui-sdk/web",
      "@ui-sdk/web/collapsible",
      "@ui-sdk/web/tabs"
    ]
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    manifest: true
  },
  plugins: [
    coaxWgslPlugin(),
    tailwindcss(),
    ...stripProtomoleculePlugins()
  ]
})
