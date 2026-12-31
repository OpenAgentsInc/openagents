import * as stylex from "@stylexjs/stylex";
import type { NoirThemePresetId, NoirThemeScope } from "@openagentsinc/design-tokens";
import {
  noirBorder,
  noirColors,
  noirElevation,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { Badge, Button, ThemeScope } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";

const meta: Meta<typeof ThemeScope> = {
  title: "Primitives/ThemeScope",
  component: ThemeScope,
};

export default meta;
type Story = StoryObj<typeof ThemeScope>;

const sx = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
    gap: noirSpace.lg,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: noirSpace.sm,
  },
  presetCard: {
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderThin,
    borderRadius: noirRadii.lg,
    padding: noirSpace.lg,
    boxShadow: noirElevation.shadowMedium,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.md,
  },
  surfaceCard: {
    backgroundColor: noirColors.card,
    color: noirColors.ink,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    borderRadius: noirRadii.md,
    padding: noirSpace.md,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
  },
  nestedPanel: {
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderThin,
    borderRadius: noirRadii.md,
    padding: noirSpace.md,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
  },
  title: {
    fontSize: noirType.base,
    fontWeight: 600,
    color: noirColors.ink,
    margin: 0,
  },
  subtitle: {
    fontSize: noirType.sm,
    color: noirColors.inkSecondary,
    margin: 0,
  },
  meta: {
    fontSize: noirType.xs,
    fontFamily: noirType.mono,
    color: noirColors.inkMuted,
    margin: 0,
  },
  swatchRow: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: noirSpace.xs,
  },
  swatchShell: {
    backgroundColor: noirColors.shell,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    borderRadius: noirRadii.xs,
    padding: noirSpace.xs,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    textAlign: "center",
  },
  swatchBg: {
    backgroundColor: noirColors.bg,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    borderRadius: noirRadii.xs,
    padding: noirSpace.xs,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    textAlign: "center",
  },
  swatchCard: {
    backgroundColor: noirColors.card,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    borderRadius: noirRadii.xs,
    padding: noirSpace.xs,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    textAlign: "center",
  },
  swatchRaised: {
    backgroundColor: noirColors.raised,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    borderRadius: noirRadii.xs,
    padding: noirSpace.xs,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    textAlign: "center",
  },
});

const PRESET_SHOWCASE: readonly (readonly [NoirThemePresetId, string, string])[] = [
  ["dark", "Coder Noir Dark", "base [3.6, 0, 0] · contrast 27"],
  ["dark-hc", "Coder Noir Dark (High Contrast)", "base [3.6, 0, 0] · contrast 90"],
  ["light", "Coder Noir Light", "base [97.9, 0.3, 270] · contrast 30"],
  ["light-hc", "Coder Noir Light (High Contrast)", "base [97.9, 0.3, 270] · contrast 90"],
];

const SCOPE_SHOWCASE: readonly (readonly [NoirThemeScope, string])[] = [
  ["elevated", "Elevated surface (+step)"],
  ["sub", "Sub surface (-step)"],
  ["sidebar", "Sidebar rail"],
  ["menu", "Floating menu"],
  ["selected", "Selected item"],
  ["focus", "Focused high-contrast surface"],
];

function PresetPreviewCard({
  preset,
  label,
  caption,
}: {
  readonly preset: NoirThemePresetId;
  readonly label: string;
  readonly caption: string;
}) {
  return (
    <ThemeScope preset={preset}>
      <div {...stylex.props(sx.presetCard)}>
        <div>
          <p {...stylex.props(sx.title)}>{label}</p>
          <p {...stylex.props(sx.meta)}>{caption}</p>
        </div>
        <div {...stylex.props(sx.swatchRow)}>
          <div {...stylex.props(sx.swatchShell)}>shell</div>
          <div {...stylex.props(sx.swatchBg)}>bg</div>
          <div {...stylex.props(sx.swatchCard)}>card</div>
          <div {...stylex.props(sx.swatchRaised)}>raised</div>
        </div>
        <div {...stylex.props(sx.surfaceCard)}>
          <p {...stylex.props(sx.subtitle)}>
            APCA &gt; 38 status surfaces and WCAG 4.5:1+ inks
          </p>
          <div {...stylex.props(sx.row)}>
            <Badge {...UI_KIT_FIXTURES["badge"].success} />
            <Badge {...UI_KIT_FIXTURES["badge"].warning} />
            <Badge {...UI_KIT_FIXTURES["badge"].danger} />
            <Badge {...UI_KIT_FIXTURES["badge"].info} />
          </div>
          <div {...stylex.props(sx.row)}>
            <Button {...UI_KIT_FIXTURES["button"].default} size="small" />
            <Button {...UI_KIT_FIXTURES["button"].secondary} size="small" />
          </div>
        </div>
      </div>
    </ThemeScope>
  );
}

export const Default: Story = {
  args: UI_KIT_FIXTURES["theme-scope"].default,
  render: (args) => (
    <ThemeScope {...args}>
      <div {...stylex.props(sx.presetCard)}>
        <p {...stylex.props(sx.title)}>Scoped Theme Boundary</p>
        <p {...stylex.props(sx.subtitle)}>
          Switch the Storybook toolbar between Dark, Dark HC, Light, and Light HC to inspect live tokens.
        </p>
        <div {...stylex.props(sx.row)}>
          <Badge {...UI_KIT_FIXTURES["badge"].success} />
          <Badge {...UI_KIT_FIXTURES["badge"].warning} />
          <Badge {...UI_KIT_FIXTURES["badge"].danger} />
          <Badge {...UI_KIT_FIXTURES["badge"].info} />
        </div>
      </div>
    </ThemeScope>
  ),
};

export const AllFourPresets: Story = {
  render: () => (
    <div {...stylex.props(sx.grid)}>
      {PRESET_SHOWCASE.map(([preset, label, caption]) => (
        <PresetPreviewCard
          key={preset}
          preset={preset}
          label={label}
          caption={caption}
        />
      ))}
    </div>
  ),
};

export const RecursiveSubThemeScopes: Story = {
  render: () => (
    <div {...stylex.props(sx.stack)}>
      <div {...stylex.props(sx.grid)}>
        {SCOPE_SHOWCASE.map(([scope, caption]) => (
          <ThemeScope key={scope} scope={scope}>
            <div {...stylex.props(sx.nestedPanel)}>
              <p {...stylex.props(sx.title)}>{scope}</p>
              <p {...stylex.props(sx.subtitle)}>{caption}</p>
              <div {...stylex.props(sx.row)}>
                <Badge {...UI_KIT_FIXTURES["badge"].default} />
                <Badge {...UI_KIT_FIXTURES["badge"].info} />
              </div>
            </div>
          </ThemeScope>
        ))}
      </div>
      <ThemeScope {...UI_KIT_FIXTURES["theme-scope"].sub}>
        <div {...stylex.props(sx.nestedPanel)}>
          <p {...stylex.props(sx.title)}>Round-Trip Nesting: sub -&gt; elevated</p>
          <p {...stylex.props(sx.subtitle)}>
            Outer surface uses scope=&quot;sub&quot;; inner surface uses scope=&quot;elevated&quot; and returns cleanly to the parent preset.
          </p>
          <ThemeScope {...UI_KIT_FIXTURES["theme-scope"].elevated}>
            <div {...stylex.props(sx.nestedPanel)}>
              <p {...stylex.props(sx.title)}>Restored Base Surface</p>
              <p {...stylex.props(sx.meta)}>elevated(sub(T)) === T</p>
            </div>
          </ThemeScope>
        </div>
      </ThemeScope>
    </div>
  ),
};

export const CustomDynamicSeed: Story = {
  render: () => (
    <ThemeScope {...UI_KIT_FIXTURES["theme-scope"].customSeed}>
      <div {...stylex.props(sx.presetCard)}>
        <p {...stylex.props(sx.title)}>Custom Dynamic CIE LCH Seed</p>
        <p {...stylex.props(sx.meta)}>
          base [8, 4, 245] · accent [76, 36, 198] · contrast 36
        </p>
        <div {...stylex.props(sx.row)}>
          <Badge {...UI_KIT_FIXTURES["badge"].accent} />
          <Badge {...UI_KIT_FIXTURES["badge"].success} />
          <Badge {...UI_KIT_FIXTURES["badge"].warning} />
          <Badge {...UI_KIT_FIXTURES["badge"].danger} />
        </div>
      </div>
    </ThemeScope>
  ),
};
