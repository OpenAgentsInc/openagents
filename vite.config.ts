// Firm reason: 6 (Root Vite+ (vp) workspace configuration for Oxfmt, Oxlint, and cached monorepo task orchestration).
import { defineConfig } from "vite-plus"

export default defineConfig({
  fmt: {
    printWidth: 100,
    semi: false,
    trailingComma: "none",
    sortPackageJson: false
  },
  lint: {
    plugins: ["typescript", "import"],
    ignorePatterns: [
      "**/dist/**",
      "**/out/**",
      "**/build/**",
      "**/_generated/**",
      "**/Generated/**",
      "vendor/**",
      "runtime/**",
      "apps/ios/**",
      "apps/android/**"
    ],
    rules: {
      "import/namespace": "off",
      "typescript/no-misused-spread": "off",
      "typescript/unbound-method": "off"
    }
  },
  run: {
    cache: true,
    tasks: {
      "pkg:ui": {
        command: "pnpm --dir packages/ui build"
      },
      "pkg:effect-acp": {
        command: "pnpm --dir packages/effect-acp build"
      },
      "pkg:effect-3d": {
        command: "pnpm --dir packages/effect-3d build"
      },
      "pkg:voice": {
        command: "pnpm --dir packages/voice build"
      },
      "vp:build:packages": {
        command: "pnpm build:packages",
        dependsOn: ["pkg:ui", "pkg:effect-acp", "pkg:effect-3d", "pkg:voice"]
      },
      "vp:build:web": {
        command: "pnpm --dir apps/web build",
        dependsOn: ["vp:build:packages"]
      },
      "vp:build:mobile": {
        command: "pnpm --dir apps/web build:mobile",
        dependsOn: ["pkg:voice"]
      },
      "vp:build:desktop": {
        command: "pnpm --dir apps/desktop build",
        dependsOn: ["vp:build:packages"]
      },
      "vp:build:gamebuilder": {
        command: "pnpm --dir apps/gamebuilder build",
        dependsOn: ["pkg:effect-3d"]
      },
      "vp:lint": {
        command: "vp lint packages apps/desktop/src apps/gamebuilder/src apps/web/src"
      }
    }
  }
})
