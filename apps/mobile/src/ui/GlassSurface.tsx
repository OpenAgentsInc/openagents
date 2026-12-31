import type { ReactNode } from "react";
import { Platform } from "nitro-ui-core";
import { isLiquidGlassSupported, LiquidGlassView } from "nitro-ui-glass";
import { View, type ViewProps } from "nitro-ui-renderer";
import { THEME } from "./theme.ts";

export const glassSupported = Platform.OS === "ios" && isLiquidGlassSupported;

export function GlassSurface(props: {
  readonly cornerRadius: number;
  readonly interactive?: boolean;
  readonly layout?: ViewProps["layout"];
  readonly children?: ReactNode;
}) {
  if (glassSupported) {
    return (
      <LiquidGlassView
        interactive={props.interactive ?? false}
        style={{ cornerRadius: props.cornerRadius }}
        layout={props.layout}
      >
        {props.children}
      </LiquidGlassView>
    );
  }
  return (
    <View
      layout={{ ...props.layout, borderWidth: 1 }}
      style={{
        background: THEME.glassFallback,
        borderColor: THEME.border,
        cornerRadius: props.cornerRadius,
      }}
    >
      {props.children}
    </View>
  );
}
