import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirElevation,
  noirRadii,
  noirSpace,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import type { ToastContractProps, ToastTone } from "../contracts/index.ts";
import { Button, IconButton } from "./Button.tsx";
import { useDialogLayer } from "./Menu.tsx";

export type { ToastContractProps, ToastTone };
export type ToastProps = ToastContractProps;

const sx = stylex.create({
  toast: {
    position: "relative",
    width: "384px",
    maxWidth: "calc(100vw - 32px)",
    display: "flex",
    alignItems: "flex-start",
    gap: noirSpace.sm,
    padding: noirSpace.md,
    borderRadius: noirRadii.lg,
    backgroundColor: noirColors.raised,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderAlphaThin,
    boxShadow: noirElevation.shadowMedium,
    color: noirColors.ink,
    fontFamily: noirType.sans,
  },
  zToast: {
    zIndex: noirZIndex.toast,
  },
  zToastAboveDialog: {
    zIndex: noirZIndex.toastAboveDialog,
  },
  iconWrap: {
    width: "16px",
    height: "16px",
    marginTop: "2px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  toneNeutral: {
    color: noirColors.inkSecondary,
  },
  toneInfo: {
    color: noirColors.blue,
  },
  toneSuccess: {
    color: noirColors.success,
  },
  toneWarning: {
    color: noirColors.warning,
  },
  toneDanger: {
    color: noirColors.danger,
  },
  body: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
  },
  title: {
    fontSize: noirType.md,
    fontWeight: 600,
    lineHeight: 1.35,
    color: noirColors.ink,
  },
  description: {
    fontSize: noirType.sm,
    lineHeight: 1.4,
    color: noirColors.inkSecondary,
  },
  actionRow: {
    paddingTop: "2px",
  },
  closeSlot: {
    marginTop: "-4px",
    marginRight: "-4px",
    marginBottom: "-4px",
    flexShrink: 0,
  },
});

function resolveToneColor(tone: ToastTone) {
  switch (tone) {
    case "info":
      return sx.toneInfo;
    case "success":
      return sx.toneSuccess;
    case "warning":
      return sx.toneWarning;
    case "danger":
      return sx.toneDanger;
    default:
      return sx.toneNeutral;
  }
}

function ToastStatusIcon({ tone }: { readonly tone: ToastTone }) {
  switch (tone) {
    case "success":
      return (
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M5.4 8.2L7.2 10L10.8 6.2"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "warning":
      return (
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path
            d="M8 2.4L14 13.2H2L8 2.4Z"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path d="M8 6.2V9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="11.2" r="0.75" fill="currentColor" />
        </svg>
      );
    case "danger":
      return (
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M5.75 5.75L10.25 10.25M10.25 5.75L5.75 10.25"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return (
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
          <path d="M8 7.2V11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="5.1" r="0.75" fill="currentColor" />
        </svg>
      );
  }
}

/**
 * `384px` Coder Noir notification `Toast` (`12px` radius, `12px` padding,
 * `16px` status icon, `24×24px` negative-margin close button) that elevates
 * from `noirZIndex.toast` (`580`) to `noirZIndex.toastAboveDialog` (`702`)
 * when rendered inside a `Dialog` or when `aboveDialog` is set.
 */
export function Toast({
  title,
  description,
  tone = "neutral",
  actionLabel,
  onAction,
  dismissible = true,
  closeAriaLabel = "Dismiss notification",
  onClose,
  aboveDialog,
}: ToastProps) {
  const inDialog = useDialogLayer();
  const elevated = aboveDialog ?? inDialog;

  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      data-toast-tone={tone}
      data-above-dialog={elevated ? "true" : undefined}
      {...stylex.props(
        sx.toast,
        elevated ? sx.zToastAboveDialog : sx.zToast,
      )}
    >
      <span {...stylex.props(sx.iconWrap, resolveToneColor(tone))}>
        <ToastStatusIcon tone={tone} />
      </span>

      <div {...stylex.props(sx.body)}>
        <div {...stylex.props(sx.title)}>{title}</div>
        {description ? <div {...stylex.props(sx.description)}>{description}</div> : null}
        {actionLabel ? (
          <div {...stylex.props(sx.actionRow)}>
            <Button size="small" kind="secondary" onPress={onAction}>
              {actionLabel}
            </Button>
          </div>
        ) : null}
      </div>

      {dismissible ? (
        <span {...stylex.props(sx.closeSlot)}>
          <IconButton
            size="small"
            kind="borderless"
            ariaLabel={closeAriaLabel}
            onPress={onClose}
            icon={
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path
                  d="M3 3L9 9M9 3L3 9"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            }
          />
        </span>
      ) : null}
    </div>
  );
}
