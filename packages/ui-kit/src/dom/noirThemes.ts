import * as stylex from "@stylexjs/stylex";
import { noirColors } from "@openagentsinc/design-tokens/tokens.stylex";

/**
 * Coder Noir High-Contrast StyleX theme override (`Settings → General → High Contrast`
 * and Storybook theme switcher).
 * Compiled to a single hashed CSS class scoping elevated neutral borders & inks.
 */
export const noirHighContrastTheme = stylex.createTheme(noirColors, {
  borderSubtle: "#2A2A2A",
  border: "#3D3D3D",
  borderStrong: "#595959",
  cardEdge: "rgba(237, 237, 237, 0.24)",
  cardEdgeStrong: "rgba(237, 237, 237, 0.36)",
  specular: "rgba(237, 237, 237, 0.14)",
  hover: "rgba(237, 237, 237, 0.12)",
  rowSelected: "#242424",
  inkSecondary: "#B3B3B3",
  inkMuted: "#8F8F8F",
});
