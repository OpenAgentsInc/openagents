import { useCallback, useMemo } from "react";
import { containsSecret } from "@openagentsinc/shared/app";
import { OABridge } from "app-oabridge";
import { OAMarkdownView } from "app-oamarkdown";
import {
  registerView,
  Text,
  View,
  viewPropsSetters,
  type SharedViewProps,
} from "nitro-ui-renderer";
import {
  RedactedSecretControl,
  splitProseSegmentsForSecrets,
} from "../components/RedactedSecretControl.tsx";
import {
  flattenRichInlinePlainText,
  hasRichBlockSyntax,
  parseRichInlineMarkdown,
} from "../host/richMarkdown.ts";
import { PSIONIC_FONTS } from "./fonts.ts";
import { RichMarkdownDocument } from "./MarkdownBlocks.tsx";
import { THEME } from "./theme.ts";

export { MarkdownTable } from "./MarkdownTable.tsx";
export { RichMarkdownBlockView, RichMarkdownDocument } from "./MarkdownBlocks.tsx";

export interface NativeOAMarkdownProps extends SharedViewProps {
  markdown?: string;
  fontSize?: number;
  lineHeight?: number;
  textColor?: string;
  accentColor?: string;
  codeBackgroundColor?: string;
  mutedColor?: string;
  textAlign?: "left" | "center" | "right";
  selectable?: boolean;
  sansRegularFont?: string;
  sansMediumFont?: string;
  sansBoldFont?: string;
  monoRegularFont?: string;
  onLinkPress?: (url: string) => void;
  onCitationPress?: (citation: string) => void;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    OAMarkdownView: { view: OAMarkdownView; props: NativeOAMarkdownProps };
  }
}

const NativeOAMarkdownHostView = registerView(
  "OAMarkdownView",
  () => new OAMarkdownView(),
  {
    ...viewPropsSetters,
    markdown: (view, value) => {
      view.markdown = value ?? "";
    },
    fontSize: (view, value) => {
      view.fontSize = value ?? 15;
    },
    lineHeight: (view, value) => {
      view.lineHeight = value ?? 22;
    },
    textColor: (view, value) => {
      view.textColor = value ?? THEME.inkPrimary;
    },
    accentColor: (view, value) => {
      view.accentColor = value ?? THEME.accent;
    },
    codeBackgroundColor: (view, value) => {
      view.codeBackgroundColor = value ?? THEME.surface1;
    },
    mutedColor: (view, value) => {
      view.mutedColor = value ?? THEME.inkSecondary;
    },
    textAlign: (view, value) => {
      view.textAlign = value ?? "left";
    },
    selectable: (view, value) => {
      view.selectable = value ?? true;
    },
    sansRegularFont: (view, value) => {
      view.sansRegularFont = value ?? "";
    },
    sansMediumFont: (view, value) => {
      view.sansMediumFont = value ?? "";
    },
    sansBoldFont: (view, value) => {
      view.sansBoldFont = value ?? "";
    },
    monoRegularFont: (view, value) => {
      view.monoRegularFont = value ?? "";
    },
    onLinkPress: (view, value) => {
      view.setOnLinkPress(value);
    },
    onCitationPress: (view, value) => {
      view.setOnCitationPress(value);
    },
  },
);

let cachedNativeAvailability: boolean | null = null;

/**
 * Checks whether the native `OAMarkdownView` Nitro HybridView is registered in the
 * current runtime (returns `false` in Node/Vitest environments so JS fallback activates).
 */
export function isNativeOAMarkdownAvailable(): boolean {
  if (cachedNativeAvailability !== null) return cachedNativeAvailability;
  try {
    cachedNativeAvailability = typeof OAMarkdownView === "function";
  } catch {
    cachedNativeAvailability = false;
  }
  return cachedNativeAvailability;
}

export interface NativeMarkdownTextProps {
  readonly text: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly color?: string;
  readonly textAlign?: "left" | "center" | "right";
  readonly selectable?: boolean;
  readonly onLinkPress?: (url: string) => void;
  readonly onCitationPress?: (citation: string) => void;
}

function NativeMarkdownTextRun(props: NativeMarkdownTextProps) {
  const fontSize = props.fontSize ?? 15;
  const lineHeight = props.lineHeight ?? 22;
  const color = props.color ?? THEME.inkPrimary;
  const textAlign = props.textAlign ?? "left";
  const selectable = props.selectable ?? true;

  const handleLinkPress = useCallback(
    (url: string) => {
      try {
        OABridge.haptic("light");
      } catch {
        // Ignore when running outside native host.
      }
      if (props.onLinkPress) {
        props.onLinkPress(url);
        return;
      }
      try {
        OABridge.openUrl(url);
      } catch {
        // Ignore when running outside native host.
      }
    },
    [props.onLinkPress],
  );

  const handleCitationPress = useCallback(
    (citation: string) => {
      try {
        OABridge.haptic("light");
      } catch {
        // Ignore when running outside native host.
      }
      props.onCitationPress?.(citation);
    },
    [props.onCitationPress],
  );

  const fallbackPlainText = useMemo(
    () =>
      isNativeOAMarkdownAvailable()
        ? ""
        : flattenRichInlinePlainText(parseRichInlineMarkdown(props.text)),
    [props.text],
  );

  if (!isNativeOAMarkdownAvailable()) {
    const labelAlign =
      textAlign === "center" ? "center" : textAlign === "right" ? "end" : "start";
    return (
      <Text
        color={color}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={fontSize}
        lineHeight={lineHeight}
        textAlign={labelAlign}
      >
        {fallbackPlainText}
      </Text>
    );
  }

  return (
    <NativeOAMarkdownHostView
      markdown={props.text}
      fontSize={fontSize}
      lineHeight={lineHeight}
      textColor={color}
      accentColor={THEME.accent}
      codeBackgroundColor={THEME.surface1}
      mutedColor={THEME.inkSecondary}
      textAlign={textAlign}
      selectable={selectable}
      sansRegularFont={PSIONIC_FONTS.sans.regular}
      sansMediumFont={PSIONIC_FONTS.sans.medium}
      sansBoldFont={PSIONIC_FONTS.sans.bold}
      monoRegularFont={PSIONIC_FONTS.mono.regular}
      onLinkPress={handleLinkPress}
      onCitationPress={props.onCitationPress ? handleCitationPress : undefined}
    />
  );
}

/**
 * Renders a single inline/paragraph Markdown run through the native CoreText/TextKit
 * (`UITextView`) / Android (`SpannableStringBuilder` `TextView`) `OAMarkdownView`.
 *
 * Guarantees:
 * - Zero flex-wrapped chunking & zero orphan punctuation (`git`).`, `**2026-12-30**.`)
 * - Exclusively Psionic Sans & Psionic Mono typefaces
 * - Native long-press text selection & partial copy
 * - Clickable links and `[#123]` inline citation pills
 * - 11-class client-side secret masking (`Redacted <kind>` tap-to-reveal)
 * - Safe single-`<Text>` fallback in Vitest / Node environments
 */
export function NativeMarkdownText(props: NativeMarkdownTextProps) {
  const hasSecrets = useMemo(() => containsSecret(props.text), [props.text]);
  const segments = useMemo(
    () => (hasSecrets ? splitProseSegmentsForSecrets(props.text) : null),
    [props.text, hasSecrets],
  );

  if (!segments) {
    return <NativeMarkdownTextRun {...props} />;
  }

  return (
    <View layout={{ gap: 6 }}>
      {segments.map((seg, idx) => {
        if (seg.kind === "secret") {
          return (
            <RedactedSecretControl
              key={`md-sec-${idx}`}
              label={seg.label}
              value={seg.value}
            />
          );
        }

        if (seg.text.trim().length === 0) {
          return null;
        }

        return (
          <NativeMarkdownTextRun
            key={`md-txt-${idx}`}
            text={seg.text}
            fontSize={props.fontSize}
            lineHeight={props.lineHeight}
            color={props.color}
            textAlign={props.textAlign}
            selectable={props.selectable}
            onLinkPress={props.onLinkPress}
            onCitationPress={props.onCitationPress}
          />
        );
      })}
    </View>
  );
}

export interface RichTextProps {
  readonly text: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly color?: string;
  readonly textAlign?: "left" | "center" | "right";
  readonly selectable?: boolean;
  readonly onLinkPress?: (url: string) => void;
  readonly onCitationPress?: (citation: string) => void;
}

/**
 * Backward-compatible rich Markdown component backed by native attributed `OAMarkdownView`.
 *
 * Automatically upgrades paragraphs containing GFM tables, blockquotes, thematic breaks,
 * or nested lists into structured `<RichMarkdownDocument />` blocks while rendering inline
 * prose as a single native CoreText/TextKit or Android Spannable text view.
 */
export function RichText(props: RichTextProps) {
  const isRichBlock = useMemo(() => hasRichBlockSyntax(props.text), [props.text]);

  if (isRichBlock) {
    return (
      <RichMarkdownDocument
        markdown={props.text}
        fontSize={props.fontSize}
        lineHeight={props.lineHeight}
        color={props.color}
        selectable={props.selectable}
        onLinkPress={props.onLinkPress}
        onCitationPress={props.onCitationPress}
      />
    );
  }

  return (
    <NativeMarkdownText
      text={props.text}
      fontSize={props.fontSize}
      lineHeight={props.lineHeight}
      color={props.color}
      textAlign={props.textAlign}
      selectable={props.selectable}
      onLinkPress={props.onLinkPress}
      onCitationPress={props.onCitationPress}
    />
  );
}
