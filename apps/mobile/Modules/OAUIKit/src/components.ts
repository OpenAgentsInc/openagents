import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";
import { ModalScreen } from "./ModalScreen.nitro.ts";
import { type SwipeAction, SwipeActionsView } from "./SwipeActionsView.nitro.ts";

export interface SwipeActionsRowProps extends SharedViewProps {
  /** Trailing actions revealed by swiping left (e.g. Archive, Delete). */
  readonly actions?: ReadonlyArray<SwipeAction>;
  /** Leading actions revealed by swiping right (e.g. Pin / Unpin). */
  readonly leadingActions?: ReadonlyArray<SwipeAction>;
  /** Enables swipe recognition when actions are supplied lazily via `actionProvider`. */
  readonly hasActions?: boolean;
  readonly compact?: boolean;
  readonly actionsBackground?: string;
  readonly labelColor?: string;
  /** Changing `resetKey` snaps the row closed immediately (e.g. recycled row). */
  readonly resetKey?: string;
  readonly actionProvider?: () => SwipeAction[];
  readonly onAction?: (id: string) => void;
}

export interface ModalSheetProps extends SharedViewProps {
  /** `formSheet` (default), `pageSheet`, or `fullScreenModal`. */
  readonly presentation?: "formSheet" | "pageSheet" | "fullScreenModal" | string;
  /** Sheet heights as fractions of max detent (e.g. `[0.5, 1]` for medium + large). */
  readonly detents?: ReadonlyArray<number>;
  /** Invoked when the user drags the sheet down or taps the close button. */
  readonly onDismiss?: () => void;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    OASwipeActionsView: { view: SwipeActionsView; props: SwipeActionsRowProps };
    OAModalScreen: { view: ModalScreen; props: ModalSheetProps };
  }
}

export const SwipeActionsRow = registerView("OASwipeActionsView", () => new SwipeActionsView(), {
  ...viewPropsSetters,
  actions: (view, value) => {
    view.actions = value ? [...value] : [];
  },
  leadingActions: (view, value) => {
    view.leadingActions = value ? [...value] : [];
  },
  hasActions: (view, value) => {
    view.hasActions = value ?? false;
  },
  compact: (view, value) => {
    view.compact = value ?? false;
  },
  actionsBackground: (view, value) => {
    view.actionsBackground = value ?? "";
  },
  labelColor: (view, value) => {
    view.labelColor = value ?? "";
  },
  resetKey: (view, value) => {
    view.resetKey = value ?? "";
  },
  actionProvider: (view, value) => {
    view.setActionProvider(value);
  },
  onAction: (view, value) => {
    view.setOnAction(value);
  },
});

export const ModalSheet = registerView("OAModalScreen", () => new ModalScreen(), {
  ...viewPropsSetters,
  presentation: (view, value) => {
    view.presentation = value ?? "formSheet";
  },
  detents: (view, value) => {
    view.detents = value ? [...value] : [];
  },
  onDismiss: (view, value) => {
    view.setOnDismiss(value);
  },
});
