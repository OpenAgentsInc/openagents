// Firm reason: 6 (Root Vite+ (vp) workspace configuration for Oxfmt, Oxlint, @cloudflare/oxlint-config, @effect/tsgo, and cached monorepo task orchestration).
import cloudflare from "@cloudflare/oxlint-config/vite-plus"
import { recommended as effectRecommended } from "@effect/tsgo/oxlint-presets"
import { defineConfig } from "vite-plus"

const hasEffectTsgo = Boolean(process.env["EFFECT_TSGO_OXLINT_BINDING"])

// Strip React/JSX plugins from @cloudflare/oxlint-config — OpenAgents uses @effect/ui, not React.
const stripReactRules = (rules: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(rules ?? {}).filter(
      ([rule]) => !rule.startsWith("react/") && !rule.startsWith("react-hooks/") && !rule.startsWith("jsx-a11y/")
    )
  )

const cloudflareNoReact = {
  ...cloudflare,
  plugins: (cloudflare.plugins ?? []).filter((p) => p !== "react" && p !== "jsx-a11y"),
  rules: stripReactRules(cloudflare.rules),
  overrides: (cloudflare.overrides ?? []).map((ov) => ({
    ...ov,
    rules: stripReactRules(ov.rules)
  }))
}

const sharedIgnorePatterns = [
  "**/dist/**",
  "**/out/**",
  "**/build/**",
  "**/_generated/**",
  "**/Generated/**",
  "**/.shots/**",
  ".agents/**",
  "vendor/**",
  "runtime/**",
  "protocols/**",
  "evals/**",
  "docs/**",
  "apps/ios/**",
  "apps/android/**",
  "scripts/oxlint/anti-slop-effect/**"
]

export default defineConfig({
  fmt: {
    printWidth: 100,
    semi: false,
    trailingComma: "none",
    sortPackageJson: false,
    ignorePatterns: sharedIgnorePatterns
  },
  lint: {
    extends: hasEffectTsgo ? [cloudflareNoReact, effectRecommended] : [cloudflareNoReact],
    env: cloudflare.env,
    options: {
      typeAware: true
    },
    jsPlugins: [
      {
        name: "anti-slop-effect",
        specifier: "./scripts/oxlint/anti-slop-effect/index.ts"
      }
    ],
    ignorePatterns: [...(cloudflare.ignorePatterns ?? []), ...sharedIgnorePatterns],
    rules: {
      // Conflicts with Effect conventions or existing Oxfmt style:
      "import/namespace": "off",
      "import/no-namespace": "off",
      "import/export": "off",
      "import/consistent-type-specifier-style": "off",
      "typescript/consistent-type-imports": "off",
      "typescript/no-import-type-side-effects": "off",
      "typescript/no-misused-spread": "off",
      "typescript/unbound-method": "off",
      "typescript/array-type": "off",
      "eslint/curly": "off",
      "eslint/no-console": "off",
      "@nkzw/no-instanceof": "off",
      "unicorn/numeric-separators-style": "off",
      "unicorn/catch-error-name": "off",
      "unicorn/prefer-string-replace-all": "off",
      "unicorn/consistent-function-scoping": "off",
      "unicorn/prefer-at": "off",
      "unicorn/prefer-single-call": "off",
      "unicorn/prefer-string-raw": "off",
      "unicorn/no-useless-spread": "off",
      "unicorn/no-hex-escape": "off",
      "unicorn/prefer-import-meta-properties": "off",
      "unicorn/prefer-dom-node-append": "off",
      "unicorn/no-typeof-undefined": "off",
      "unicorn/prefer-top-level-await": "off",
      "unicorn/prefer-native-coercion-functions": "off",
      "unicorn/prefer-structured-clone": "off",
      "unicorn/prefer-number-properties": "off",
      "unicorn/prefer-set-has": "off",
      "unicorn/text-encoding-identifier-case": "off",
      "unicorn/no-unnecessary-slice-end": "off",
      "unicorn/prefer-node-protocol": "off",

      // Effect 4.2 marks effect/ui, FileSystem, Path, HttpClient, and McpClient @unstable/@experimental:
      ...(hasEffectTsgo
        ? {
            "effecttsgo/unstable-api-usage": "off",
            "effecttsgo/experimental-api-usage": "off",
            "effecttsgo/schema-number": "off"
          }
        : {}),

      // High-signal Cloudflare & anti-slop rules with existing repo debt:
      // kept as warn so agents see them immediately while zero-debt rules stay error.
      "quality/no-conditional-empty-object-spread": "warn",
      "quality/no-unsafe-dictionary-type": "warn",
      "quality/no-known-value-widening": "warn",
      "quality/no-chained-type-assertions": "warn",
      "quality/no-unknown-returns": "warn",
      "quality/no-array-filter-map": "warn",
      "quality/no-object-parameters": "warn",
      "quality/no-unknown-type-aliases": "warn",
      "typescript/no-unnecessary-type-assertion": "warn",
      "typescript/no-unsafe-type-assertion": "warn",
      "typescript/no-non-null-assertion": "warn",
      "typescript/no-duplicate-type-constituents": "warn",
      "typescript/no-unsafe-member-access": "warn",
      "typescript/use-unknown-in-catch-callback-variable": "warn",
      "typescript/no-unsafe-assignment": "warn",
      "typescript/no-unsafe-call": "warn",
      "typescript/no-explicit-any": "warn",
      "typescript/no-unsafe-return": "warn",
      "typescript/no-misused-promises": "warn",
      "typescript/no-unsafe-argument": "warn",
      "typescript/only-throw-error": "warn",
      "typescript/no-empty-object-type": "warn",
      "typescript/await-thenable": "warn",
      "typescript/no-require-imports": "warn",
      "typescript/no-floating-promises": "warn",
      "typescript/return-await": "warn",
      "typescript/no-confusing-non-null-assertion": "warn",
      "typescript/switch-exhaustiveness-check": "warn",
      "typescript/require-array-sort-compare": "warn",
      "eslint/no-promise-executor-return": "warn",
      "eslint/no-useless-assignment": "warn",
      "eslint/prefer-object-has-own": "warn",
      "eslint/eqeqeq": "warn",
      "eslint/no-control-regex": "warn",
      "eslint/prefer-const": "warn",
      "eslint/require-yield": "warn",
      "eslint/preserve-caught-error": "warn",
      "eslint/no-unused-vars": "warn",
      "eslint/no-unsafe-optional-chaining": "warn",
      "eslint/no-useless-escape": "warn",
      "eslint/array-callback-return": "warn",
      "eslint/no-extra-boolean-cast": "warn",
      "eslint/no-misleading-character-class": "warn",
      "eslint/no-empty": "warn",
      "eslint/no-unused-expressions": "warn",
      "eslint/prefer-arrow-callback": "warn",
      "eslint/no-regex-spaces": "warn",
      "oxc/no-accumulating-spread": "warn",
      "oxc/bad-bitwise-operator": "warn",
      "oxc/approx-constant": "warn",

      // Vendored dmmulroy/anti-slop Effect-specific rules:
      "anti-slop-effect/no-manual-effect-error-tag": "warn",
      "anti-slop-effect/no-manual-tag-comparison": "warn",
      "anti-slop-effect/no-manual-tagged-construction": "warn",
      "anti-slop-effect/no-service-constructor-imports": "warn",
      "anti-slop-effect/prefer-effect-match": "warn"
    },
    overrides: [
      {
        files: ["**/*.{ts,tsx,mts,cts}"],
        rules: {
          "typescript/only-throw-error": "warn",
          "typescript/no-floating-promises": "warn"
        }
      }
    ]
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
        command: "effect-tsgo --tsrs-lint=7.1.0-rc.2 vp lint packages apps/desktop/src apps/gamebuilder/src apps/web/src"
      }
    }
  }
})
