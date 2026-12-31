import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { Platform } from "nitro-ui-core";
import {
  GestureRecognizerState,
  LongPressGestureRecognizer,
  TapGestureRecognizer,
  Text,
  View,
  type ViewProps,
} from "nitro-ui-renderer";

const LONG_PRESS_SECONDS = 0.45;
const FILL_LAYOUT = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

interface PressHandlers {
  readonly onPress: () => void;
  readonly onLongPress?: () => void;
  readonly enabled: boolean;
}

export function Pressable(
  props: Omit<ViewProps, "gestureRecognizers"> & {
    readonly onPress: () => void;
    readonly onLongPress?: () => void;
    readonly disabled?: boolean;
    readonly accessibilityTitle?: string;
    readonly children?: ReactNode;
  },
) {
  const { onPress, onLongPress, disabled, accessibilityTitle, children, ...viewProps } = props;
  const enabled = disabled !== true;
  const handlers = useRef<PressHandlers>({ onPress, onLongPress, enabled });
  useLayoutEffect(() => {
    handlers.current = { onPress, onLongPress, enabled };
  });

  const observesLongPress = onLongPress !== undefined;
  const recognizersEnabled = Platform.OS !== "android" || enabled;

  const gestureRecognizers = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.isEnabled = recognizersEnabled;
    tap.onTap = () => {
      if (handlers.current.enabled) handlers.current.onPress();
    };
    if (!observesLongPress) return [tap];
    const longPress = new LongPressGestureRecognizer();
    longPress.isEnabled = recognizersEnabled;
    longPress.minimumPressDuration = LONG_PRESS_SECONDS;
    longPress.onLongPress = (recognizer) => {
      if (recognizer.state === GestureRecognizerState.Began && handlers.current.enabled) {
        handlers.current.onLongPress?.();
      }
    };
    return [tap, longPress];
  }, [observesLongPress, recognizersEnabled]);

  return (
    <View {...viewProps} gestureRecognizers={gestureRecognizers}>
      {children}
      {accessibilityTitle === undefined ? null : (
        <Text
          fontSize={12}
          numberOfLines={1}
          iosRenderer="label"
          color="#00000000"
          layout={FILL_LAYOUT}
        >
          {accessibilityTitle}
        </Text>
      )}
    </View>
  );
}
