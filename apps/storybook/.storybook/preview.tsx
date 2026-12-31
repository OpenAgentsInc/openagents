import "./preview.css";
import * as stylex from "@stylexjs/stylex";
import { noirColors, noirSpace, noirType } from "@openagentsinc/design-tokens/tokens.stylex";
import { noirHighContrastTheme } from "@openagentsinc/ui-kit/dom";
import type { Preview } from "@storybook/react-vite";

const stageSx = stylex.create({
  stage: {
    minHeight: "100vh",
    padding: noirSpace.xl,
    backgroundColor: "#000000",
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  frame: {
    maxWidth: "760px",
    marginInline: "auto",
  },
});

const preview: Preview = {
  globalTypes: {
    theme: {
      name: "Theme",
      description: "Coder Noir surface contrast preset",
      toolbar: {
        icon: "contrast",
        items: [
          { value: "default", title: "Coder Noir (Default)" },
          { value: "high-contrast", title: "Coder Noir (High Contrast)" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: "default",
  },
  parameters: {
    layout: "fullscreen",
    backgrounds: {
      options: {
        oled: { name: "OLED Black", value: "#000000" },
        obsidian: { name: "Coder Noir Canvas", value: "#0A0A0A" },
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
      const highContrast = context.globals["theme"] === "high-contrast";
      return (
        <div
          {...stylex.props(
            highContrast ? noirHighContrastTheme : null,
            stageSx.stage,
          )}
        >
          <div {...stylex.props(stageSx.frame)}>
            <Story />
          </div>
        </div>
      );
    },
  ],
};

export default preview;
