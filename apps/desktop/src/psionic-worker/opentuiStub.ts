/**
 * Headless no-op stub for `@opentui/core` used ONLY when bundling the headless
 * Electron Psionic Code ACP worker (`dist/psionic-acp/index.mjs`).
 *
 * The ACP worker never renders a terminal TUI; stubbing `@opentui/core` removes
 * native terminal FFI dependencies and eliminates esbuild top-level-await cycles
 * that otherwise deadlock `session/new` when running in-process on cold start.
 */
export class RGBA {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  constructor(r = 0, g = 0, b = 0, a = 1) {
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }
  static fromHex(_hex: string): RGBA {
    return new RGBA();
  }
  static fromInts(r: number, g: number, b: number, a = 255): RGBA {
    return new RGBA(r / 255, g / 255, b / 255, a / 255);
  }
  static fromValues(r: number, g: number, b: number, a = 1): RGBA {
    return new RGBA(r, g, b, a);
  }
}

export class StyledText {
  readonly chunks: readonly unknown[];
  constructor(chunks: readonly unknown[] = []) {
    this.chunks = chunks;
  }
}

export class SyntaxStyle {
  static create(): SyntaxStyle {
    return new SyntaxStyle();
  }
  static fromStyles(_styles: Record<string, unknown>): SyntaxStyle {
    return new SyntaxStyle();
  }
  registerStyle(_name: string, _style: unknown): number {
    return 0;
  }
  getStyle(_name: string): unknown {
    return undefined;
  }
}

class StubRenderable {
  constructor(..._args: unknown[]) {}
  add(..._args: unknown[]): this {
    return this;
  }
  remove(..._args: unknown[]): this {
    return this;
  }
  destroy(): void {}
}

export class BoxRenderable extends StubRenderable {}
export class KeyEvent {}
export const defaultTextareaKeyBindings: readonly unknown[] = [];
export class TextRenderable extends StubRenderable {}
export class CodeRenderable extends StubRenderable {}
export class DiffRenderable extends StubRenderable {}
export class InputRenderable extends StubRenderable {}
export class LineNumberRenderable extends StubRenderable {}
export class MarkdownRenderable extends StubRenderable {}
export class ScrollBoxRenderable extends StubRenderable {}
export class TextareaRenderable extends StubRenderable {}

const EMPTY_BORDER_CHARS = {
  topLeft: "┌",
  topRight: "┐",
  bottomLeft: "└",
  bottomRight: "┘",
  horizontal: "─",
  vertical: "│",
  topT: "┬",
  bottomT: "┴",
  leftT: "├",
  rightT: "┤",
  cross: "┼",
};
export const BorderChars: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  single: EMPTY_BORDER_CHARS,
  double: EMPTY_BORDER_CHARS,
  rounded: EMPTY_BORDER_CHARS,
  heavy: EMPTY_BORDER_CHARS,
};
export const CliRenderEvents: Readonly<Record<string, string>> = {};
export const ClipboardTarget: Readonly<Record<string, string>> = {};
export const MouseButton: Readonly<Record<string, number>> = {};
export const RenderableEvents: Readonly<Record<string, string>> = {};
export const TextAttributes: Readonly<Record<string, number>> = {
  NONE: 0,
  BOLD: 1,
  DIM: 2,
  ITALIC: 4,
  UNDERLINE: 8,
  BLINK: 16,
  INVERSE: 32,
  HIDDEN: 64,
  STRIKETHROUGH: 128,
};

const identityText = (value: unknown): string => (typeof value === "string" ? value : String(value ?? ""));
const styleWrapper =
  (..._args: unknown[]) =>
  (value: unknown): string =>
    identityText(value);

export const bold = identityText;
export const dim = identityText;
export const italic = identityText;
export const underline = identityText;
export const reverse = identityText;
export const strikethrough = identityText;
export const fg = styleWrapper;
export const bg = styleWrapper;
export const link = styleWrapper;
export const t = (strings: TemplateStringsArray, ...values: unknown[]): StyledText =>
  new StyledText([strings.reduce((acc, part, idx) => acc + part + (idx < values.length ? identityText(values[idx]) : ""), "")]);

export const parseColor = (): RGBA => new RGBA();
export const rgbToHex = (): string => "#000000";
export const createTextAttributes = (): number => 0;
export const decodePasteBytes = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
export const stripAnsiSequences = (input: string): string =>
  input.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
export const addDefaultParsers = (): void => {};
export const setRenderLibPath = (): void => {};
export const getTreeSitterClient = (): null => null;
export const createClipboard = (): null => null;
export const createHostClipboard = (): null => null;
export const createRendererClipboardAdapter = (): null => null;
export const createMarkdownCodeBlockRenderer = (): null => null;
export const createCliRenderer = async (): Promise<never> => {
  throw new Error("TUI renderer is unavailable inside headless Psionic Code ACP worker.");
};
