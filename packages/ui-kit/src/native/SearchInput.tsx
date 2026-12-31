import { RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { useEffect, useRef } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import type { SearchInputProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { SearchInputProps };

export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  clearAriaLabel = "Clear search",
  disabled = false,
}: SearchInputProps) {
  const inputRef = useRef<TextInputRef | null>(null);
  const lastTextRef = useRef(value);

  useEffect(() => {
    if (value !== lastTextRef.current) {
      lastTextRef.current = value;
      inputRef.current?.setText(value);
    }
  }, [value]);

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACING.xs,
        paddingHorizontal: SPACING.sm,
        minHeight: 38,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: RADIUS.container,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <TextInput
        ref={inputRef}
        verbatim={true}
        placeholder={placeholder}
        defaultValue={value}
        onTextChanged={(ev) => {
          if (disabled) return;
          lastTextRef.current = ev.text;
          onChange?.(ev.text);
        }}
        layout={{ flex: 1, minHeight: 34 }}
      />
      {value && !disabled ? (
        <NativePressable
          accessibilityTitle={clearAriaLabel}
          onPress={() => {
            lastTextRef.current = "";
            inputRef.current?.setText("");
            onChange?.("");
          }}
          layout={{
            paddingHorizontal: SPACING.xs,
            paddingVertical: SPACING.xxs,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            color={THEME.inkSecondary}
            fontWeight="medium"
            fontSize={16}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ×
          </Text>
        </NativePressable>
      ) : null}
    </View>
  );
}
