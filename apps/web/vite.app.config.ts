import tailwindcss from "@tailwindcss/vite"
import { resolve } from "node:path"
import { defineConfig } from "vite"
import {
  analyzeBundleMultiChunkSccs,
  verifyZeroMultiChunkSccsPlugin
} from "./scripts/vite-chunk-scc-gate.ts"
import { resolveBuildDefines } from "./vite.shared.ts"

export { analyzeBundleMultiChunkSccs, verifyZeroMultiChunkSccsPlugin }

export default defineConfig(({ command, mode }) => ({
  base: "./",
  publicDir: false,
  define: resolveBuildDefines(command, mode),
  build: {
    outDir: "dist/app",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "app.html")
      }
    }
  },
  plugins: [tailwindcss(), verifyZeroMultiChunkSccsPlugin()]
}))
