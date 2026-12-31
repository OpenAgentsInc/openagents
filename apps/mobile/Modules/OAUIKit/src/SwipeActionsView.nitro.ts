import { Android, iOS } from "nitro-core";
import type { View } from "nitro-ui-renderer/hybrids";

export * from "#nitro/SwipeActionsView";

/**
 * A swipe action revealed by dragging a row left (`actions`) or right (`leadingActions`).
 * Colors are CSS strings (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`).
 */
export interface SwipeAction {
  readonly id: string;
  readonly title: string;
  readonly accessibilityLabel: string;
  readonly systemImage: string;
  readonly fill: string;
  readonly iconColor: string;
  /** "dismiss" slides the row away, "close" returns it, "none" only reveals the buttons. */
  readonly fullSwipe: string;
  /** Marks destructive actions (e.g. Delete) for stronger haptic & accessibility feedback. */
  readonly destructive: boolean;
}

/**
 * Native spring-physics row swipe container supporting both trailing (swipe-left: e.g. Archive /
 * Delete) and leading (swipe-right: e.g. Pin / Unpin) actions with zero gesture conflict with
 * vertical ScrollView scrolling or UINavigationController edge swipe-back.
 */
@iOS({ language: "swift", implementation: { className: "HybridSwipeActionsView" } })
@Android({ language: "kotlin", implementation: { className: "HybridSwipeActionsView" } })
export declare class SwipeActionsView extends View {
  public constructor();
  /** Trailing actions revealed by swiping left (e.g. Archive, Delete). */
  actions: SwipeAction[];
  /** Leading actions revealed by swiping right (e.g. Pin / Unpin). */
  leadingActions: SwipeAction[];
  /** Enables swipe recognition when actions are supplied lazily through `setActionProvider`. */
  hasActions: boolean;
  compact: boolean;
  actionsBackground: string;
  labelColor: string;
  /** A change snaps the row closed without animation, e.g. a recycled cell showing another item. */
  resetKey: string;
  close(): void;
  setActionProvider(provider: (() => SwipeAction[]) | undefined): void;
  setOnAction(listener: ((id: string) => void) | undefined): void;
}
