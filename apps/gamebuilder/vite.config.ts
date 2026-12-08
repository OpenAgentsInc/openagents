import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: here,
  base: process.env.GAMEBUILDER_BASE || "/",
  resolve: {
    conditions: ["development"]
  },
  server: {
    port: 5179,
    fs: {
      allow: [path.resolve(here, "../..")]
    },
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/assets/bot.glb": "http://127.0.0.1:8080",
      "/ws": {
        target: "ws://127.0.0.1:8080",
        ws: true
      }
    }
  },
  build: {
    outDir: path.resolve(here, "dist/web"),
    emptyOutDir: true,
    target: "es2022"
  }
})
