import { type FontAsset, setDefaultTextFonts } from "nitro-ui-renderer";

import psionicMonoBold from "../assets/fonts/PsionicMono-Bold.ttf";
import psionicMonoMedium from "../assets/fonts/PsionicMono-Medium.ttf";
import psionicMonoRegular from "../assets/fonts/PsionicMono-Regular.ttf";
import psionicSansBold from "../assets/fonts/PsionicSans-Bold.ttf";
import psionicSansMedium from "../assets/fonts/PsionicSans-Medium.ttf";
import psionicSansRegular from "../assets/fonts/PsionicSans-Regular.ttf";
import psionicSansSemiBold from "../assets/fonts/PsionicSans-SemiBold.ttf";

/**
 * Exclusive OpenAgents typeface registry: Psionic Sans (UI chrome & prose)
 * and Psionic Mono (code, identifiers, paths, and numeric telemetry).
 * System fonts (SF Pro / Roboto) are never used.
 */
export const PSIONIC_FONTS = {
  sans: {
    regular: psionicSansRegular as FontAsset,
    medium: psionicSansMedium as FontAsset,
    semibold: psionicSansSemiBold as FontAsset,
    bold: psionicSansBold as FontAsset,
  },
  mono: {
    regular: psionicMonoRegular as FontAsset,
    medium: psionicMonoMedium as FontAsset,
    bold: psionicMonoBold as FontAsset,
  },
} as const;

let installed = false;

/**
 * Installs Psionic Sans as the mandatory default text font family across
 * all Nitro UI `<Text>` components for every font weight.
 */
export function installPsionicFonts(): void {
  if (installed) return;
  installed = true;
  setDefaultTextFonts({
    regular: PSIONIC_FONTS.sans.regular,
    medium: PSIONIC_FONTS.sans.medium,
    bold: PSIONIC_FONTS.sans.bold,
  });
}
