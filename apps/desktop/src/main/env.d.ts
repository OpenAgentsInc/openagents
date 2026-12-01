// Firm reason: 6 (Electron Vite ImportMeta environment type declarations).
/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly OA_CHANNEL?: string
  readonly OA_VERSION?: string
  readonly OA_COMMIT?: string
  readonly OA_SHORT_COMMIT?: string
  readonly OA_BUILD?: string
  readonly OA_IS_DEV_BUILD?: string
  readonly VITE_OA_CHANNEL?: string
  readonly VITE_OA_BUILD_VERSION?: string
  readonly VITE_OA_BUILD_COMMIT?: string
  readonly VITE_OA_BUILD_CHANNEL?: string
  readonly VITE_OA_IS_DEV_BUILD?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
