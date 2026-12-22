import tailwindcss from "@tailwindcss/vite"
import { resolve } from "node:path"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  publicDir: false,
  server: {
    host: "127.0.0.1",
    port: 5184,
    strictPort: true
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "index.html")
      }
    }
  },
  plugins: [tailwindcss()]
})
