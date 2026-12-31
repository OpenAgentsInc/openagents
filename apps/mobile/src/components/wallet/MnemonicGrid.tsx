import { useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

/**
 * 2-column numbered recovery phrase grid:
 * - Displays words cleanly in 2 numbered columns (`1..6`, `7..12`)
 * - Auto-hides after 60 seconds to limit shoulder-surfing / forgotten screen exposure
 */
export function MnemonicGrid(props: {
  readonly words: ReadonlyArray<string>;
  readonly copied?: boolean;
  readonly onCopy: () => void;
  readonly onAutoHide: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(60);

  useEffect(() => {
    setSecondsLeft(60);
    const id = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          props.onAutoHide();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [props.onAutoHide, props.words]);

  const half = Math.ceil(props.words.length / 2);
  const leftCol = props.words.slice(0, half);
  const rightCol = props.words.slice(half);

  return (
    <View layout={{ gap: SPACING.md }}>
      <Text color={THEME.warn} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>
        {`Write these words offline. Never screenshot or share. Auto-hides in ${secondsLeft}s.`}
      </Text>

      <View layout={{ flexDirection: "row", gap: SPACING.sm }}>
        <View layout={{ flex: 1, gap: SPACING.xs }}>
          {leftCol.map((word, idx) => (
            <View
              key={idx}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACING.xs,
                paddingHorizontal: SPACING.sm,
                paddingVertical: SPACING.xs,
              }}
              style={{
                background: THEME.surface0,
                cornerRadius: RADIUS.container,
              }}
            >
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
                {`${idx + 1}.`}
              </Text>
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={14}>
                {word}
              </Text>
            </View>
          ))}
        </View>

        <View layout={{ flex: 1, gap: SPACING.xs }}>
          {rightCol.map((word, idx) => (
            <View
              key={idx + half}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: SPACING.xs,
                paddingHorizontal: SPACING.sm,
                paddingVertical: SPACING.xs,
              }}
              style={{
                background: THEME.surface0,
                cornerRadius: RADIUS.container,
              }}
            >
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
                {`${idx + half + 1}.`}
              </Text>
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={14}>
                {word}
              </Text>
            </View>
          ))}
        </View>
      </View>

      <Button
        label={props.copied ? "Copied Phrase" : "Copy Phrase"}
        variant="secondary"
        size="md"
        fullWidth={true}
        onPress={props.onCopy}
      />
    </View>
  );
}
