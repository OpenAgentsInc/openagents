import tailwindcss from "@tailwindcss/vite"
import { resolve } from "node:path"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  publicDir: false,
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
})
