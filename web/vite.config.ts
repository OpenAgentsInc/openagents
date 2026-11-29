import { DevToolsVite } from "@effect/ui-devtools/node"
import { plugin as htmlServer } from "@effect/ui/html/HtmlServerVite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  build: {
    outDir: "dist/client"
  },
  ssr: {
    noExternal: true
  },
  environments: {
    ssr: {
      resolve: {
        noExternal: true
      }
    }
  },
  plugins: [
    tailwindcss(),
    htmlServer({
      entry: "/src/server/entry.server.ts",
      serverOutDir: "dist/server"
    }),
    DevToolsVite.plugin({ dispatch: true })
  ]
})
