import "./preview.css";
import * as stylex from "@stylexjs/stylex";
import type { NoirThemePresetId } from "@openagentsinc/design-tokens";
import { noirColors, noirSpace, noirType } from "@openagentsinc/design-tokens/tokens.stylex";
import { ThemeScope } from "@openagentsinc/ui-kit/dom";
import type { Preview } from "@storybook/react-vite";

const stageSx = stylex.create({
  stage: {
    minHeight: "100vh",
    padding: noirSpace.xl,
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  frame: {
    maxWidth: "760px",
    marginInline: "auto",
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
  },
  initialGlobals: {
    theme: "dark",
  },
  parameters: {
    layout: "fullscreen",
    backgrounds: {
      options: {
        oled: { name: "OLED Black", value: "#000000" },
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
      return (
        <ThemeScope preset={preset}>
          <div {...stylex.props(stageSx.stage)}>
            <div {...stylex.props(stageSx.frame)}>
              <Story />
            </div>
          </div>
        </ThemeScope>
      );
    },
  ],
};

export default preview;
