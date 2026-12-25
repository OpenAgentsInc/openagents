import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, "../..")
const coaxWgslPluginModuleUrl: string = new URL(
  "../../scripts/vite-plugin-coax-wgsl.mjs",
  import.meta.url
).href

export default defineConfig(async () => {
  const { coaxWgslPlugin } = (await import(coaxWgslPluginModuleUrl)) as {
    readonly coaxWgslPlugin: (options?: { readonly root?: string }) => Plugin
  }
  return {
    plugins: [coaxWgslPlugin({ root: repoRoot })],
    server: {
      fs: {
        allow: [repoRoot]
      }
    }
  }
})
