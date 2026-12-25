import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { coaxWgslPlugin } from "../../scripts/vite-plugin-coax-wgsl.mjs"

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
    emptyOutDir: true
  },
  plugins: [
    coaxWgslPlugin(),
    tailwindcss()
  ]
})
