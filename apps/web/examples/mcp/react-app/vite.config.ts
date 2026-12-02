// Firm reason: 1 (Vite browser dev/build configuration for the React MCP 2026-07-28 example app)
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const target = process.env.OA_MCP_TARGET || "https://openagents.com";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5179,
    proxy: {
      "/mcp": { target, changeOrigin: true },
      "/.well-known": { target, changeOrigin: true },
    },
  },
  test: {
    environment: "happy-dom",
  },
});
