import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/OAMarkdownView";

/**
 * Native attributed Markdown view backed by CoreText/TextKit `UITextView` (iOS)
 * and `SpannableStringBuilder` `TextView` (Android). Renders inline **bold**, *italic*,
 * ~~strikethrough~~, `` `code` ``, clickable URLs, and `[#123]` citation pills in a single
 * attributed text run using Psionic Sans & Psionic Mono exclusively, with zero orphan
 * punctuation and native long-press text selection.
 */
@iOS({ language: "swift", implementation: { className: "HybridOAMarkdownView" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAMarkdownView" } })
export declare class OAMarkdownView extends View {
  public constructor();
  /** Raw inline or paragraph Markdown source. */
  markdown: string;
  /** Primary body font size in points / sp (default 15). */
  fontSize: number;
  /** Minimum line height in points / sp (default 22). */
  lineHeight: number;
  /** Primary text color as `#RRGGBB` or `#RRGGBBAA`. */
  textColor: string;
  /** Inline code, link, and citation accent color as `#RRGGBB` or `#RRGGBBAA`. */
  accentColor: string;
  /** Inline code pill background color as `#RRGGBB` or `#RRGGBBAA`. */
  codeBackgroundColor: string;
  /** Secondary / italic / strikethrough ink color as `#RRGGBB` or `#RRGGBBAA`. */
  mutedColor: string;
  /** Text alignment: `"left"` | `"center"` | `"right"`. */
  textAlign: string;
  /** Enables native long-press text selection & partial copy. */
  selectable: boolean;
  /** Bundled Nitro UI FontAsset names for Psionic Sans & Psionic Mono. */
  sansRegularFont: string;
  sansMediumFont: string;
  sansBoldFont: string;
  monoRegularFont: string;
  /** Invoked when a Markdown or bare URL link is tapped; defaults to opening in system browser. */
  setOnLinkPress(listener?: (url: string) => void): void;
  /** Invoked when an inline citation pill `[#123]` is tapped. */
  setOnCitationPress(listener?: (citation: string) => void): void;
}
