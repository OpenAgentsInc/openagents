import "./preview.css";
import * as stylex from "@stylexjs/stylex";
import type { NoirThemePresetId } from "@openagentsinc/design-tokens";
import { noirColors, noirSpace, noirType } from "@openagentsinc/design-tokens/tokens.stylex";
import { ThemeScope } from "@openagentsinc/ui-kit/dom";
import type { Preview } from "@storybook/react-vite";

type StageSurface = "canvas" | "shell" | "oled";
type StageLayoutFrame = "centered" | "full";

const stageSx = stylex.create({
  stage: {
    minHeight: "100vh",
    padding: noirSpace.xl,
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  stageFullBleed: {
    padding: noirSpace.lg,
  },
  surfaceCanvas: {
    backgroundColor: noirColors.bg,
  },
  surfaceShell: {
    backgroundColor: noirColors.shell,
  },
  surfaceOled: {
    backgroundColor: noirColors.shell,
  },
  frameCentered: {
    maxWidth: "760px",
    marginInline: "auto",
  },
  frameFull: {
    width: "100%",
    maxWidth: "none",
  },
});

function resolveThemePreset(raw: unknown): NoirThemePresetId {
  switch (raw) {
    case "dark":
    case "dark-hc":
    case "light":
    case "light-hc":
      return raw;
    case "high-contrast":
      return "dark-hc";
    default:
      return "dark";
  }
}

function resolveStageSurface(raw: unknown): StageSurface {
  switch (raw) {
    case "canvas":
    case "shell":
    case "oled":
      return raw;
    default:
      return "canvas";
  }
}

function resolveLayoutFrame(globalRaw: unknown, paramRaw: unknown): StageLayoutFrame {
  if (globalRaw === "full" || globalRaw === "centered") {
    return globalRaw;
  }
  return paramRaw === "full" ? "full" : "centered";
}

function resolveSurfaceStyle(surface: StageSurface) {
  switch (surface) {
    case "shell":
      return stageSx.surfaceShell;
    case "oled":
      return stageSx.surfaceOled;
    case "canvas":
    default:
      return stageSx.surfaceCanvas;
  }
}

const preview: Preview = {
  globalTypes: {
    theme: {
      name: "Theme",
      description: "Coder Noir perceptual CIE LCH theme preset",
      toolbar: {
        icon: "contrast",
        items: [
          { value: "dark", title: "Coder Noir Dark" },
          { value: "dark-hc", title: "Coder Noir Dark (High Contrast)" },
          { value: "light", title: "Coder Noir Light" },
          { value: "light-hc", title: "Coder Noir Light (High Contrast)" },
        ],
        dynamicTitle: true,
      },
    },
    surface: {
      name: "Surface",
      description: "Backdrop surface elevation (Canvas #0A0A0A, Shell #050505, OLED)",
      toolbar: {
        icon: "mirror",
        items: [
          { value: "canvas", title: "Canvas (#0A0A0A)" },
          { value: "shell", title: "Shell (#050505)" },
          { value: "oled", title: "OLED (#000000)" },
        ],
        dynamicTitle: true,
      },
    },
    layoutFrame: {
      name: "Layout Frame",
      description: "Centered 760px card stage vs full-bleed 100% shell/diff stage",
      toolbar: {
        icon: "expand",
        items: [
          { value: "centered", title: "Centered (760px)" },
          { value: "full", title: "Full-Bleed (100%)" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: "dark",
    surface: "canvas",
    layoutFrame: "centered",
  },
  parameters: {
    layout: "fullscreen",
    backgrounds: {
      options: {
        oled: { name: "OLED Black", value: "#000000" },
        shell: { name: "Coder Noir Shell", value: "#050505" },
        obsidian: { name: "Coder Noir Canvas", value: "#0A0A0A" },
        paper: { name: "Coder Noir Light", value: "#FAFAFB" },
      },
    },
    viewport: {
      options: {
        desktop: {
          name: "Desktop (1280×800)",
          styles: { width: "1280px", height: "800px" },
          type: "desktop",
        },
        compact: {
          name: "Compact (768×720)",
          styles: { width: "768px", height: "720px" },
          type: "tablet",
        },
        narrow: {
          name: "Narrow (390×844)",
          styles: { width: "390px", height: "844px" },
          type: "mobile",
        },
      },
    },
  },
  decorators: [
    (Story, context) => {
      const preset = resolveThemePreset(context.globals["theme"]);
      const surface = resolveStageSurface(
        context.globals["surface"] ?? context.parameters["surface"],
      );
      const layoutFrame = resolveLayoutFrame(
        context.globals["layoutFrame"],
        context.parameters["layoutFrame"],
      );
      const isFull = layoutFrame === "full";
      return (
        <ThemeScope preset={preset}>
          <div
            data-stage-surface={surface}
            data-stage-layout-frame={layoutFrame}
            {...stylex.props(
              stageSx.stage,
              isFull && stageSx.stageFullBleed,
              resolveSurfaceStyle(surface),
            )}
          >
            <div
              {...stylex.props(
                isFull ? stageSx.frameFull : stageSx.frameCentered,
              )}
            >
              <Story />
            </div>
          </div>
        </ThemeScope>
      );
    },
  ],
};

export default preview;
