import tailwindcss from "@tailwindcss/vite"
import { resolve } from "node:path"
import { defineConfig } from "vite"
import { resolveBuildDefines } from "./vite.shared.ts"

export default defineConfig(({ command, mode }) => ({
  base: "./",
  publicDir: false,
  define: resolveBuildDefines(command, mode),
  build: {
    outDir: "dist/mobile",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "mobile.html")
      }
    }
  },
  plugins: [tailwindcss()]
}))
