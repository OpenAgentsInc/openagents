import { Android, iOS } from "nitro-core";
import type { View, ViewController } from "nitro-ui-renderer/hybrids";

export * from "#nitro/ModalScreen";

/**
 * Presents its children in `viewController` over the window's top view controller while mounted.
 * Supports iOS `UISheetPresentationController` (`medium`/`large` detents + grabber bar +
 * drag-to-dismiss) and Android `BottomSheetDialog` with drag-to-dismiss.
 */
@iOS({ language: "swift", implementation: { className: "HybridModalScreen" } })
@Android({ language: "kotlin", implementation: { className: "HybridModalScreen" } })
export declare class ModalScreen extends View {
  public constructor();
  /** The presented controller whose view holds the children. */
  readonly viewController: ViewController;
  /** `formSheet`, `pageSheet`, or `fullScreenModal`; read when it presents. Sheets show a grabber. */
  presentation: string;
  /** Sheet heights as fractions of the largest; 0.5 maps to medium detent, 1 maps to large detent. */
  detents: number[];
  /** Called when the user closes it (dragged down or tapped close). Stays up until unmounted. */
  setOnDismiss(listener: (() => void) | undefined): void;
  /** Dismisses it showing a snapshot of its content while React unmounts. */
  dismiss(): void;
}
