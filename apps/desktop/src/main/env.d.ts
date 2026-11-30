// Firm reason: 6 (Electron Vite ImportMeta environment type declarations).
/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly OA_CHANNEL?: string
  readonly OA_VERSION?: string
  readonly VITE_OA_CHANNEL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
