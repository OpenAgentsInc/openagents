// Ambient fallback so `tsc --noEmit` passes on fresh checkouts before `nitro-ui prepare`
// generates `Modules/*/nitrogen/generated/shared/javascript/*.cjs`.
declare module "#nitro/*" {}
