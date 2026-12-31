import { useState } from "react";
import { OABridge } from "app-oabridge";
import {
  containsSecret,
  redactSecrets,
  type SecretKind,
  type SecretTextSegment,
  splitTextWithSecrets,
} from "@openagentsinc/shared/app";
import { Text, View, type TextProps } from "nitro-ui-renderer";
import { tokenizeCode, type SyntaxToken } from "../host/syntaxHighlight.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export function formatRedactedSecretLabel(label: string): string {
  return `Redacted ${label}`;
}

export function formatSecretToggleLabel(revealed: boolean): "Show" | "Hide" {
  return revealed ? "Hide" : "Show";
}

export function formatSecretAccessibilityTitle(label: string, revealed: boolean): string {
  return revealed ? `Hide ${label}` : `Show ${label}`;
}

export function toggleSecretIndex(
  current: ReadonlySet<number>,
  secretIndex: number,
): ReadonlySet<number> {
  const next = new Set(current);
  if (next.has(secretIndex)) {
    next.delete(secretIndex);
  } else {
    next.add(secretIndex);
  }
  return next;
}

/**
 * Resolves the clipboard text for a prose message or code block containing secrets.
 * Unrevealed secrets are always replaced with `[Redacted <kind>]`; once a secret's
 * ordinal index is present in `revealedSecretIndices`, its raw value is included.
 */
export function resolveMaskedCopyText(
  text: string,
  revealedSecretIndices?: ReadonlySet<number>,
): string {
  if (!text || !containsSecret(text)) {
    return text;
  }
  if (!revealedSecretIndices || revealedSecretIndices.size === 0) {
    return redactSecrets(text);
  }

  const segments = splitTextWithSecrets(text);
  let out = "";
  let secretIndex = 0;
  for (const seg of segments) {
    if (seg.kind === "text") {
      out += seg.text;
    } else {
      out += revealedSecretIndices.has(secretIndex)
        ? seg.value
        : `[Redacted ${seg.label}]`;
      secretIndex += 1;
    }
  }
  return out;
}

/**
 * Splits prose into plain-text and secret segments while cleaning up matching
 * single inline-code backticks that wrapped a secret (e.g. `` `sk-ant-...` ``)
 * so surrounding prose does not render stray orphan backticks.
 */
export function splitProseSegmentsForSecrets(
  text: string,
): ReadonlyArray<SecretTextSegment> {
  const raw = splitTextWithSecrets(text);
  if (raw.length <= 1) {
    return raw;
  }

  const mutable: Array<SecretTextSegment> = [...raw];
  for (let i = 0; i < mutable.length; i += 1) {
    const seg = mutable[i];
    if (!seg || seg.kind !== "secret") continue;

    const prev = i > 0 ? mutable[i - 1] : undefined;
    const next = i + 1 < mutable.length ? mutable[i + 1] : undefined;
    if (
      prev &&
      prev.kind === "text" &&
      next &&
      next.kind === "text" &&
      prev.text.endsWith("`") &&
      next.text.startsWith("`")
    ) {
      mutable[i - 1] = { kind: "text", text: prev.text.slice(0, -1) };
      mutable[i + 1] = { kind: "text", text: next.text.slice(1) };
    }
  }

  return mutable.filter((seg) => seg.kind === "secret" || seg.text.length > 0);
}

export type MaskedCodeLinePart =
  | { readonly kind: "tokens"; readonly tokens: ReadonlyArray<SyntaxToken> }
  | {
      readonly kind: "secret";
      readonly secretIndex: number;
      readonly secretKind: SecretKind;
      readonly label: string;
      readonly value: string;
    };

export interface MaskedCodeLine {
  readonly lineNumber: number;
  readonly parts: ReadonlyArray<MaskedCodeLinePart>;
}

export interface MaskedCodeResult {
  readonly displayLanguage: string;
  readonly lines: ReadonlyArray<MaskedCodeLine>;
  readonly secretCount: number;
}

/**
 * Builds line-indexed syntax tokens interleaved with masked secret placeholders
 * so raw secret text is never passed through syntax tokenization or rendered
 * unless explicitly revealed.
 */
export function buildMaskedCodeLines(
  code: string,
  language?: string,
): MaskedCodeResult {
  const displayLanguage = tokenizeCode("", language).displayLanguage;
  const segments = splitTextWithSecrets(code);
  const lines: MaskedCodeLine[] = [];

  let currentLineNumber = 1;
  let currentParts: MaskedCodeLinePart[] = [];
  let secretIndex = 0;

  const flushLine = () => {
    lines.push({ lineNumber: currentLineNumber, parts: currentParts });
    currentLineNumber += 1;
    currentParts = [];
  };

  for (const seg of segments) {
    if (seg.kind === "secret") {
      currentParts.push({
        kind: "secret",
        secretIndex,
        secretKind: seg.secretKind,
        label: seg.label,
        value: seg.value,
      });
      secretIndex += 1;
      continue;
    }

    const textLines = seg.text.split("\n");
    for (let i = 0; i < textLines.length; i += 1) {
      if (i > 0) {
        flushLine();
      }
      const chunk = textLines[i] ?? "";
      if (chunk.length > 0) {
        const tokenized = tokenizeCode(chunk, language);
        const tokens = tokenized.lines[0]?.tokens ?? [];
        if (tokens.length > 0) {
          currentParts.push({ kind: "tokens", tokens });
        }
      }
    }
  }

  flushLine();

  return {
    displayLanguage,
    lines,
    secretCount: secretIndex,
  };
}

export interface RedactedSecretControlProps {
  readonly label: string;
  readonly value: string;
  readonly revealed?: boolean;
  readonly onToggle?: (nextRevealed: boolean) => void;
  readonly compact?: boolean;
}

/**
 * Monochrome Coder Noir `SecretRedaction` tap-to-reveal credential control.
 * Masked by default as `Redacted <kind> | Show`, revealing raw value with `Hide` on tap.
 */
export function RedactedSecretControl(props: RedactedSecretControlProps) {
  const [uncontrolledRevealed, setUncontrolledRevealed] = useState(false);
  const isControlled = props.revealed !== undefined;
  const revealed = isControlled ? props.revealed : uncontrolledRevealed;
  const compact = props.compact ?? false;

  const handleToggle = () => {
    const next = !revealed;
    try {
      OABridge.haptic("light");
    } catch {
      // Safe no-op in non-native / test environments
    }
    if (!isControlled) {
      setUncontrolledRevealed(next);
    }
    props.onToggle?.(next);
  };

  const fontSize = compact ? 11 : 12;
  const lineHeight = compact ? 16 : 18;

  return (
    <Pressable
      onPress={handleToggle}
      accessibilityTitle={formatSecretAccessibilityTitle(props.label, revealed)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        gap: SPACING.xs,
        paddingHorizontal: SPACING.xs,
        paddingVertical: compact ? 2 : SPACING.xxs,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.borderStrong,
        cornerRadius: 8,
      }}
    >
      <Text
        color={revealed ? THEME.inkPrimary : THEME.inkSecondary}
        font={revealed ? PSIONIC_FONTS.mono.regular : PSIONIC_FONTS.mono.medium}
        fontSize={fontSize}
        lineHeight={lineHeight}
        layout={{ flexShrink: 1 }}
      >
        {revealed ? props.value : formatRedactedSecretLabel(props.label)}
      </Text>
      <View layout={{ width: 1, height: 12 }} style={{ background: THEME.border }} />
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.mono.medium}
        fontSize={fontSize}
        lineHeight={lineHeight}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {formatSecretToggleLabel(revealed)}
      </Text>
    </Pressable>
  );
}

export interface MaskedTextProps {
  readonly text: string;
  readonly color?: string;
  readonly font?: TextProps["font"];
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly revealedIndices?: ReadonlySet<number>;
  readonly onToggleSecret?: (secretIndex: number, nextRevealed: boolean) => void;
}

/**
 * Plain Nitro UI text wrapper that masks any 11-class credential with inline
 * monochrome `Redacted <kind>` tap-to-reveal controls while rendering benign
 * text as a single fast-path `<Text>` node.
 */
export function MaskedText(props: MaskedTextProps) {
  const color = props.color ?? THEME.inkPrimary;
  const font = props.font ?? PSIONIC_FONTS.sans.regular;
  const fontSize = props.fontSize ?? 15;
  const lineHeight = props.lineHeight ?? 21;

  if (!containsSecret(props.text)) {
    return (
      <Text color={color} font={font} fontSize={fontSize} lineHeight={lineHeight}>
        {props.text}
      </Text>
    );
  }

  const segments = splitTextWithSecrets(props.text);
  let secretOrdinal = 0;

  return (
    <View layout={{ gap: 6 }}>
      {segments.map((seg, idx) => {
        if (seg.kind === "secret") {
          const currentOrdinal = secretOrdinal;
          secretOrdinal += 1;
          return (
            <RedactedSecretControl
              key={`sec-${idx}-${currentOrdinal}`}
              label={seg.label}
              value={seg.value}
              revealed={
                props.revealedIndices
                  ? props.revealedIndices.has(currentOrdinal)
                  : undefined
              }
              onToggle={
                props.onToggleSecret
                  ? (next) => props.onToggleSecret?.(currentOrdinal, next)
                  : undefined
              }
            />
          );
        }

        if (seg.text.trim().length === 0) {
          return null;
        }

        return (
          <Text
            key={`txt-${idx}`}
            color={color}
            font={font}
            fontSize={fontSize}
            lineHeight={lineHeight}
          >
            {seg.text}
          </Text>
        );
      })}
    </View>
  );
}
