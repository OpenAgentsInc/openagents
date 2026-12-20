import { create } from "storybook/internal/theming/create"

export const darklitStorybookTheme = create({
  base: "dark",
  brandTitle: "OpenAgents UI",
  brandUrl: "/library",

  colorPrimary: "#f5f5f7",
  colorSecondary: "#1c1c21",

  appBg: "#000000",
  appContentBg: "#000000",
  appPreviewBg: "#000000",
  appBorderColor: "rgba(255, 255, 255, 0.08)",
  appBorderRadius: 8,

  fontBase: '"Psionic Sans", sans-serif',
  fontCode: '"Psionic Mono", monospace',

  textColor: "#f5f5f7",
  textInverseColor: "#000000",
  textMutedColor: "#78787e",

  barTextColor: "#78787e",
  barHoverColor: "#f5f5f7",
  barSelectedColor: "#f5f5f7",
  barBg: "#09090b",

  buttonBg: "#0e0e11",
  buttonBorder: "rgba(255, 255, 255, 0.08)",
  booleanBg: "#0e0e11",
  booleanSelectedBg: "#f5f5f7",

  inputBg: "#0e0e11",
  inputBorder: "rgba(255, 255, 255, 0.08)",
  inputTextColor: "#f5f5f7",
  inputBorderRadius: 8
})
