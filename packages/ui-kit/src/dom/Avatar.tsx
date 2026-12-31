import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirRadii,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useState } from "react";
import type {
  AvatarContractProps,
  AvatarShape,
  AvatarSize,
  AvatarStatus,
} from "../contracts/index.ts";
import {
  extractAvatarInitials,
  resolveAvatarDiameterPx,
  resolveAvatarInitialFontSize,
} from "../models/avatarLogic.ts";

export type { AvatarContractProps, AvatarShape, AvatarSize, AvatarStatus };
export type AvatarProps = AvatarContractProps;

const sx = stylex.create({
  root: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    backgroundColor: noirColors.raised,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    fontWeight: 600,
    lineHeight: 1,
    letterSpacing: "-0.02em",
    userSelect: "none",
    overflow: "visible",
  },
  circle: {
    borderRadius: noirRadii.pill,
  },
  rounded: {
    borderRadius: noirRadii.xs,
  },
  diameterPx: (diameter: number) => ({
    width: `${diameter}px`,
    height: `${diameter}px`,
  }),
  initialFontPx: (fontSize: number) => ({
    fontSize: `${fontSize}px`,
  }),
  img: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  imgCircle: {
    borderRadius: noirRadii.pill,
  },
  imgRounded: {
    borderRadius: noirRadii.xs,
  },
  statusDot: {
    position: "absolute",
    right: "-1px",
    bottom: "-1px",
    width: "8px",
    height: "8px",
    borderRadius: noirRadii.pill,
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: noirColors.bg,
  },
  statusOnline: {
    backgroundColor: noirColors.success,
  },
  statusBusy: {
    backgroundColor: noirColors.danger,
  },
  statusAway: {
    backgroundColor: noirColors.warning,
  },
  statusOffline: {
    backgroundColor: noirColors.inkMuted,
  },
});

function resolveStatusStyle(status: AvatarStatus) {
  switch (status) {
    case "online":
      return sx.statusOnline;
    case "busy":
      return sx.statusBusy;
    case "away":
      return sx.statusAway;
    default:
      return sx.statusOffline;
  }
}

/**
 * 7-size Coder Noir `Avatar` (`14/16/18/24/32/44/54px` with touch bump on
 * `micro`/`tiny`) and 4-column optical initial kerning (`1` char, `2` chars,
 * wide `"WW"` step-down, `3+` chars).
 */
export function Avatar({
  name,
  initials,
  src,
  alt,
  size = "regular",
  touch = false,
  shape = "circle",
  status,
}: AvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const diameterPx = resolveAvatarDiameterPx(size, touch);
  const displayInitials = (initials?.trim() || extractAvatarInitials(name)).toUpperCase();
  const fontSizePx = resolveAvatarInitialFontSize(size, displayInitials);
  const showImage = Boolean(src) && !imgFailed;

  return (
    <span
      role="img"
      aria-label={alt ?? name}
      data-avatar-size={size}
      data-avatar-diameter={diameterPx}
      data-initial-font-size={fontSizePx}
      {...stylex.props(
        sx.root,
        shape === "rounded" ? sx.rounded : sx.circle,
        sx.diameterPx(diameterPx),
        !showImage && sx.initialFontPx(fontSizePx),
      )}
    >
      {showImage ? (
        <img
          src={src}
          alt={alt ?? name}
          onError={() => setImgFailed(true)}
          {...stylex.props(
            sx.img,
            shape === "rounded" ? sx.imgRounded : sx.imgCircle,
          )}
        />
      ) : (
        <span aria-hidden="true">{displayInitials}</span>
      )}
      {status ? (
        <span
          aria-hidden="true"
          data-avatar-status={status}
          {...stylex.props(sx.statusDot, resolveStatusStyle(status))}
        />
      ) : null}
    </span>
  );
}
