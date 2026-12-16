import pkg from "../package.json" with { type: "json" }

export const PSIONIC_CODE_NAME = "Psionic Code" as const
export const PSIONIC_CODE_BIN = "psionic-code" as const
export const PSIONIC_CODE_VERSION: string = pkg.version
