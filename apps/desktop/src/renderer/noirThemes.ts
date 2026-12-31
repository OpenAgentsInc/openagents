import * as stylex from "@stylexjs/stylex";
import {
  noirColors,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
export {
  noirDarkTheme,
  noirHighContrastTheme,
  noirLightHighContrastTheme,
  noirLightTheme,
} from "@openagentsinc/ui-kit/dom";

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

/**
 * Shared StyleX Coder Noir surface primitives used across OpenAgents Desktop views.
 */
export const noirSurfaces = stylex.create({
  shellRoot: {
    backgroundColor: noirColors.shell,
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  sidebarRail: {
    backgroundColor: noirColors.shell,
    color: noirColors.ink,
  },
  mainColumn: {
    backgroundColor: noirColors.shell,
  },
  mainCard: {
    backgroundColor: noirColors.bg,
    borderRadius: noirRadii.lg,
  },
  sidePanelCard: {
    backgroundColor: noirColors.card,
  },
  composerFrame: {
    backgroundColor: noirColors.composerFrame,
    borderRadius: noirRadii.composerFrame,
  },
  composerInner: {
    backgroundColor: {
      default: noirColors.composerBg,
      ":focus-within": noirColors.composerBgFocus,
    },
    borderRadius: noirRadii.composerInner,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.borderSubtle,
      ":focus-within": noirColors.border,
    },
  },
  raisedPopover: {
    backgroundColor: noirColors.popover,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderStrong,
    borderRadius: noirRadii.lg,
    color: noirColors.ink,
  },
  modalSurface: {
    backgroundColor: noirColors.raised,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    borderRadius: noirRadii.xl,
    color: noirColors.ink,
  },
  userBubble: {
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
    borderRadius: noirRadii.xl,
  },
  codeBlock: {
    backgroundColor: noirColors.card,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    borderRadius: noirRadii.lg,
  },
  emptyState: {
    color: noirColors.ink,
    gap: noirSpace.sm,
  },
  splashRoot: {
    backgroundColor: noirColors.shell,
    color: noirColors.ink,
  },
  primaryPillButton: {
    backgroundColor: {
      default: noirColors.accent,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.accentHover,
      },
      ":active": noirColors.accentActive,
    },
    color: noirColors.onAccent,
    borderRadius: noirRadii.pill,
    transitionProperty: "background-color, transform, opacity",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  secondaryPillButton: {
    backgroundColor: {
      default: noirColors.raised,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.input,
      },
    },
    color: noirColors.ink,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    borderRadius: noirRadii.pill,
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  navRow: {
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    borderRadius: noirRadii.sm,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  sidebarNewBtn: {
    backgroundColor: {
      default: noirColors.card,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.raised,
      },
    },
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.borderStrong,
      },
    },
    color: noirColors.ink,
    borderRadius: noirRadii.md,
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  headerIconBtn: {
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    borderRadius: noirRadii.xs,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
});
