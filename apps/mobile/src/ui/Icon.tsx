import { memo } from "react";
import { type ColorValue, Image, type ImageStyleProps } from "nitro-ui-renderer";
import {
  fileIcons,
  glyphIcons,
  openaiIcons,
  PIERRE_ICON_PAD,
  resolveFileIconKey,
  sourceControlMarks,
  symbolIcons,
  tabIcons,
} from "./icons/index.ts";
import { THEME } from "./theme.ts";

const layoutByKey = new Map<string, { readonly width: number; readonly height: number }>();
const pierreLayoutByKey = new Map<
  string,
  {
    readonly width: number;
    readonly height: number;
    readonly marginTop: number;
    readonly marginBottom: number;
    readonly marginLeft: number;
    readonly marginRight: number;
  }
>();
const styleByKey = new Map<string, ImageStyleProps>();

function boxLayout(size: number) {
  const key = `${size}`;
  let hit = layoutByKey.get(key);
  if (!hit) {
    hit = { width: size, height: size };
    layoutByKey.set(key, hit);
  }
  return hit;
}

/**
 * Pierre v2 SVGs include a 3-unit margin around their 24-unit optical grid so slashes
 * and badges never clip. Negative margins restore the exact `size × size` layout box.
 */
function pierreBoxLayout(size: number) {
  const key = `${size}`;
  let hit = pierreLayoutByKey.get(key);
  if (!hit) {
    const pad = (size * PIERRE_ICON_PAD) / 24;
    hit = {
      width: size + 2 * pad,
      height: size + 2 * pad,
      marginTop: -pad,
      marginBottom: -pad,
      marginLeft: -pad,
      marginRight: -pad,
    };
    pierreLayoutByKey.set(key, hit);
  }
  return hit;
}

function tintedStyle(color: ColorValue, opacity?: number): ImageStyleProps {
  const key = opacity === undefined || opacity === 1 ? `${color}` : `${color}@${opacity}`;
  let hit = styleByKey.get(key);
  if (!hit) {
    if (styleByKey.size > 256) styleByKey.clear();
    hit =
      opacity === undefined || opacity === 1 ? { tintColor: color } : { tintColor: color, opacity };
    styleByKey.set(key, hit);
  }
  return hit;
}

/**
 * Renders bundled OpenAgents UI icons natively via Nitro UI `<Image>` with native GPU `tintColor`:
 * - 215+ Pierre v2 + custom UI symbols (`"arrow.up"`, `"stop.fill"`, `"gearshape"`, `"terminal"`, etc.)
 * - 10 Pierre tab bar icons (`"tab.comment"`, `"tab.gear-fill"`, `"tab.pull-request"`, etc.)
 * - 11 Tabler Git/browser glyphs (`"git.branch"`, `"git.pull-request"`, `"file.diff"`, etc.)
 * - 63 full-color Pierre file-type icons (`"filetype.typescript"`, `"filetype.swift"`, etc.)
 * - 11 Source Control & Issue Tracker marks (`"sourcecontrol.github"`, `"sourcecontrol.tracker-linear"`, etc.)
 */
function IconImpl(props: {
  readonly name: string;
  readonly size?: number;
  readonly color?: ColorValue;
  readonly opacity?: number;
}) {
  const size = props.size ?? 16;
  const color = props.color ?? THEME.inkPrimary;

  if (props.name.startsWith("openai.")) {
    const key = props.name.slice("openai.".length);
    const entry = openaiIcons[key];
    if (entry) {
      return (
        <Image
          image={entry.image}
          resizeMode="contain"
          layout={boxLayout(size)}
          {...(entry.tinted
            ? { style: tintedStyle(color, props.opacity) }
            : props.opacity !== undefined && props.opacity !== 1
              ? { style: { opacity: props.opacity } }
              : {})}
        />
      );
    }
  }

  if (props.name.startsWith("filetype.")) {
    const key = props.name.slice("filetype.".length);
    const img = fileIcons[key] ?? fileIcons.default!;
    return (
      <Image
        image={img}
        resizeMode="contain"
        layout={boxLayout(size)}
        {...(props.opacity !== undefined && props.opacity !== 1
          ? { style: { opacity: props.opacity } }
          : {})}
      />
    );
  }

  if (props.name.startsWith("sourcecontrol.")) {
    const key = props.name.slice("sourcecontrol.".length);
    const mark = sourceControlMarks[key];
    if (mark) {
      return (
        <Image
          image={mark.image}
          resizeMode="contain"
          layout={boxLayout(size)}
          {...(mark.tinted
            ? { style: tintedStyle(color, props.opacity) }
            : props.opacity !== undefined && props.opacity !== 1
              ? { style: { opacity: props.opacity } }
              : {})}
        />
      );
    }
  }

  if (props.name.startsWith("tab.")) {
    const key = props.name.slice("tab.".length);
    const img = tabIcons[key];
    if (img) {
      return (
        <Image
          image={img}
          resizeMode="contain"
          layout={boxLayout(size)}
          style={tintedStyle(color, props.opacity)}
        />
      );
    }
  }

  const pierre = symbolIcons[props.name];
  if (pierre) {
    return (
      <Image
        image={pierre}
        resizeMode="contain"
        layout={pierreBoxLayout(size)}
        style={tintedStyle(color, props.opacity)}
      />
    );
  }

  const glyph = glyphIcons[props.name];
  if (glyph) {
    return (
      <Image
        image={glyph}
        resizeMode="contain"
        layout={boxLayout(size)}
        style={tintedStyle(color, props.opacity)}
      />
    );
  }

  return (
    <Image
      image={symbolIcons["questionmark.circle"]!}
      resizeMode="contain"
      layout={pierreBoxLayout(size)}
      style={tintedStyle(color, props.opacity)}
    />
  );
}

export const Icon = memo(IconImpl);

export function FileIcon(props: { readonly path: string; readonly size?: number }) {
  const key = resolveFileIconKey(props.path);
  return <Icon name={`filetype.${key}`} size={props.size ?? 16} />;
}

export function SourceControlIcon(props: {
  readonly name: string;
  readonly size?: number;
  readonly color?: ColorValue;
}) {
  return <Icon name={`sourcecontrol.${props.name}`} size={props.size ?? 16} color={props.color} />;
}

export function OpenAIIcon(props: {
  readonly name: string;
  readonly size?: number;
  readonly color?: ColorValue;
  readonly opacity?: number;
}) {
  return (
    <Icon
      name={`openai.${props.name}`}
      size={props.size ?? 18}
      color={props.color}
      opacity={props.opacity}
    />
  );
}
