import path from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "../../../web/node_modules/@tailwindcss/vite/dist/index.mjs"
import { defineConfig, type Plugin } from "vite"
import {
  getInspectorChat,
  getInspectorOverview,
  listInspectorChats
} from "./data.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../../../..")

function inspectorApiPlugin(): Plugin {
  return {
    name: "psionic-inspector-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "/"
        if (!rawUrl.startsWith("/api/")) {
          next()
          return
        }
        const url = new URL(rawUrl, "http://127.0.0.1")
        if (url.pathname === "/api/chats") {
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store"
          })
          res.end(JSON.stringify(listInspectorChats()))
          return
        }
        if (url.pathname === "/api/chat") {
          const id = url.searchParams.get("id") ?? ""
          const detail = getInspectorChat(id)
          if (!detail) {
            res.writeHead(404, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "Not found" }))
            return
          }
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store"
          })
          res.end(JSON.stringify(detail))
          return
        }
        if (url.pathname === "/api/overview") {
          const overview = await getInspectorOverview()
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store"
          })
          res.end(JSON.stringify(overview))
          return
        }
        next()
      })
    }
  }
}

export default defineConfig({
  root: __dirname,
  plugins: [tailwindcss(), inspectorApiPlugin()],
  resolve: {
    alias: {
      "@openagentsinc/ui/styles": path.join(repoRoot, "packages/ui/styles"),
      "@openagentsinc/ui/ai": path.join(repoRoot, "packages/ui/src/ai/index.ts"),
      "@openagentsinc/ui/rsi": path.join(repoRoot, "packages/ui/src/RsiLoopPrimitives.ts"),
      "@openagentsinc/ui": path.join(repoRoot, "packages/ui/src/index.ts"),
      "@openagentsinc/shared": path.join(repoRoot, "packages/shared/src"),
      "@ui-sdk/core": path.join(repoRoot, "apps/web/node_modules/@ui-sdk/core"),
      "@ui-sdk/web": path.join(repoRoot, "apps/web/node_modules/@ui-sdk/web"),
      tailwindcss: path.join(repoRoot, "apps/web/node_modules/tailwindcss")
    }
  },
  server: {
    host: "127.0.0.1",
    port: Number.parseInt(process.env["PSIONIC_INSPECTOR_PORT"] ?? "4389", 10),
    strictPort: true,
    fs: {
      allow: [repoRoot]
    }
  }
})
