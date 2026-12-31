import { HIT_TARGET, RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { useRef, useState } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import type {
  NativeSecretStoreWriter,
  SaveSecretResult,
  SecretRequestCardProps,
  SecretStoreWriter,
} from "../contracts/index.ts";
import {
  applyMaskedSecretEdit,
  saveNativeSecretToKeychain,
} from "../models/secretRequestLogic.ts";
import { NativePressable } from "./NativePressable.tsx";

export { applyMaskedSecretEdit, saveNativeSecretToKeychain };
export type {
  NativeSecretStoreWriter,
  SaveSecretResult,
  SecretRequestCardProps,
  SecretStoreWriter,
};

const CARD_LAYOUT = {
  padding: SPACING.md,
  gap: SPACING.sm,
  borderWidth: 1,
} as const;

const CARD_STYLE = {
  background: THEME.surface0,
  borderColor: THEME.border,
  cornerRadius: RADIUS.container,
} as const;

const PRIMARY_CTA_LAYOUT = {
  alignItems: "center" as const,
  justifyContent: "center" as const,
  minHeight: HIT_TARGET,
  paddingHorizontal: SPACING.md,
  paddingVertical: SPACING.sm,
};

const INPUT_ROW_LAYOUT = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: SPACING.xs,
  paddingHorizontal: SPACING.sm,
  minHeight: HIT_TARGET,
  borderWidth: 1,
};

const INPUT_ROW_STYLE = {
  background: THEME.bg,
  borderColor: THEME.borderStrong,
  cornerRadius: RADIUS.container,
} as const;

export function SecretRequestCard({
  directive,
  onProvided,
  desktopApi,
  writer,
  initialSaved = false,
  initialError,
}: SecretRequestCardProps) {
  const inputRef = useRef<TextInputRef | null>(null);
  const secretRef = useRef("");
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(initialSaved);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const effectiveWriter = writer !== undefined ? writer : desktopApi;

  const handleSave = () => {
    const result = saveNativeSecretToKeychain(directive.key, secretRef.current, effectiveWriter);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    secretRef.current = "";
    inputRef.current?.setText("");
    inputRef.current?.blur();
    setRevealed(false);
    setError(null);
    setSaved(true);
    onProvided?.(result.key);
  };

  return (
    <View layout={CARD_LAYOUT} style={CARD_STYLE}>
      <View layout={{ gap: SPACING.xxs }}>
        <Text color={THEME.inkPrimary} fontWeight="bold" fontSize={15}>
          {directive.label}
        </Text>
        <Text color={THEME.inkMuted} fontWeight="regular" fontSize={12}>
          {directive.key}
        </Text>
      </View>

      {directive.description ? (
        <Text color={THEME.inkSecondary} fontWeight="regular" fontSize={13} lineHeight={19}>
          {directive.description}
        </Text>
      ) : null}

      {saved ? (
        <View layout={{ gap: SPACING.xxs }}>
          <Text color={THEME.ok} fontWeight="bold" fontSize={14}>
            Saved to Keychain
          </Text>
          <Text color={THEME.inkMuted} fontWeight="regular" fontSize={12}>
            Stored locally · never added to chat transcript.
          </Text>
        </View>
      ) : (
        <View layout={{ gap: SPACING.sm }}>
          <View layout={INPUT_ROW_LAYOUT} style={INPUT_ROW_STYLE}>
            <TextInput
              ref={inputRef}
              verbatim={true}
              placeholder={directive.placeholder ?? "Enter secret…"}
              onBeforeTextChange={(edit) => {
                const nextRaw = revealed
                  ? edit.proposedText
                  : applyMaskedSecretEdit(secretRef.current, edit.text, edit.proposedText);
                secretRef.current = nextRaw;
                if (error) setError(null);
                return revealed ? nextRaw : "•".repeat(nextRaw.length);
              }}
              layout={{ flex: 1, minHeight: 36 }}
            />
            <NativePressable
              onPress={() => {
                const next = !revealed;
                setRevealed(next);
                inputRef.current?.setText(
                  next ? secretRef.current : "•".repeat(secretRef.current.length),
                );
              }}
              accessibilityTitle={revealed ? "Hide secret" : "Show secret"}
              layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xs }}
            >
              <Text
                color={THEME.inkSecondary}
                fontWeight="medium"
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {revealed ? "Hide" : "Show"}
              </Text>
            </NativePressable>
          </View>

          <NativePressable
            onPress={handleSave}
            accessibilityTitle="Save to Keychain"
            layout={PRIMARY_CTA_LAYOUT}
            style={{ background: THEME.inkPrimary, cornerRadius: RADIUS.pill }}
          >
            <Text
              color={THEME.bg}
              fontWeight="bold"
              fontSize={14}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Save to Keychain
            </Text>
          </NativePressable>

          <Text color={error ? THEME.danger : THEME.inkMuted} fontWeight="regular" fontSize={12}>
            {error ?? "Stored directly in Keychain — never enters chat history."}
          </Text>
        </View>
      )}
    </View>
  );
}
