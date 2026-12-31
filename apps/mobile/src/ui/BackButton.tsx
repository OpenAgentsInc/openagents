import { OABridge } from "app-oabridge";
import { GlassSurface } from "./GlassSurface.tsx";
import { Icon } from "./Icon.tsx";
import { Pressable } from "./Pressable.tsx";
import { HIT_TARGET } from "./spacing.ts";
import { THEME } from "./theme.ts";

/**
 * Clean native icon-only Back button using the crisp 90° angular `openai.chevron-left-lg`
 * caret (no redundant "Back" text label), with a 44×44 tap target.
 */
export function BackButton(props: { readonly onPress: () => void; readonly glass?: boolean }) {
  const handlePress = () => {
    try {
      OABridge.haptic("light");
    } catch {
      // ignore
    }
    props.onPress();
  };

  if (props.glass === false) {
    return (
      <Pressable
        onPress={handlePress}
        accessibilityTitle="Back"
        layout={{
          width: HIT_TARGET,
          height: HIT_TARGET,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="openai.chevron-left-lg" size={22} color={THEME.inkPrimary} />
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={handlePress}
      accessibilityTitle="Back"
      layout={{
        width: HIT_TARGET,
        height: HIT_TARGET,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <GlassSurface
        cornerRadius={999}
        interactive={true}
        layout={{
          width: 36,
          height: 36,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="openai.chevron-left-lg" size={20} color={THEME.inkPrimary} />
      </GlassSurface>
    </Pressable>
  );
}
