import { useContext, useEffect, useState, type ReactNode } from "react";
import { View, ViewControllerContext, type ViewController } from "nitro-ui-renderer";

/** Default viewport width breakpoint (in points) for iPad / unfolded foldable multi-column layout. */
export const DEFAULT_WIDE_BREAKPOINT_PT = 840;

/** Fixed sidebar column width on wide viewports, in points. */
export const SIDEBAR_WIDTH_PT = 320;

/** Fixed optional inspector column width on wide viewports, in points. */
export const INSPECTOR_WIDTH_PT = 340;

function readViewportWidth(viewController: ViewController | undefined): number {
  if (viewController === undefined) return 0;
  try {
    const frame = viewController.view.getFrame();
    if (typeof frame?.width === "number" && Number.isFinite(frame.width) && frame.width > 0) {
      return frame.width;
    }
  } catch {
    // Native root view may not have completed its first layout pass yet.
  }
  return 0;
}

/**
 * Reactively reports whether the current Nitro UI root viewport width is at least
 * `breakpointPt` (default `840pt`, matching iPad and unfolded foldable postures).
 *
 * Reads initial bounds from `ViewControllerContext` (`viewController.view.getFrame()`) and
 * subscribes to live `addOnSizeChangedListener` updates for rotation, Split View, Stage Manager,
 * and foldable posture changes. Safely returns `false` if rendered outside a Nitro UI root.
 */
export function useIsWideViewport(breakpointPt: number = DEFAULT_WIDE_BREAKPOINT_PT): boolean {
  const viewController = useContext(ViewControllerContext);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readViewportWidth(viewController),
  );

  useEffect(() => {
    if (viewController === undefined) {
      setViewportWidth(0);
      return;
    }

    const initialWidth = readViewportWidth(viewController);
    if (initialWidth > 0) {
      setViewportWidth(initialWidth);
    }

    let subscription: { remove: () => void } | undefined;
    try {
      subscription = viewController.addOnSizeChangedListener((size) => {
        if (typeof size?.width === "number" && Number.isFinite(size.width)) {
          setViewportWidth(size.width);
        }
      });
    } catch {
      // Non-fatal in headless or test environments without native size observers.
    }

    return () => {
      try {
        subscription?.remove();
      } catch {
        // Ignore teardown errors when native controller is already deallocated.
      }
    };
  }, [viewController]);

  return viewportWidth >= breakpointPt;
}

export interface SplitLayoutProps {
  /** Left sidebar column rendered at `320pt` when `wide` is true. */
  readonly sidebar: ReactNode;
  /** Primary content column (`flexGrow: 1`), rendered full-width when `wide` is false. */
  readonly main: ReactNode;
  /** Optional right inspector column rendered at `340pt` when `wide` and `showInspector` are true. */
  readonly inspector?: ReactNode;
  /** Controls visibility of the optional right inspector column on wide viewports. */
  readonly showInspector?: boolean;
  /**
   * Explicit wide-viewport flag (e.g. from `useIsWideViewport()`). When omitted, automatically
   * derives from `useIsWideViewport(840)`.
   */
  readonly wide?: boolean;
}

/**
 * Pure-OLED (`#000000`) adaptive iPad / foldable multi-column split layout.
 *
 * - Wide (`>= 840pt`): `sidebar` (`320pt`) | `1px #1E242D` | `main` (`flexGrow: 1`) | optional
 *   `1px #1E242D` | `inspector` (`340pt`).
 * - Compact (iPhone / folded): renders `main` directly at `flexGrow: 1`.
 */
export function SplitLayout({
  sidebar,
  main,
  inspector,
  showInspector = false,
  wide,
}: SplitLayoutProps) {
  const autoWide = useIsWideViewport();
  const isWide = wide ?? autoWide;

  if (!isWide) {
    return (
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          flexDirection: "column",
        }}
        style={{ background: "#000000" }}
      >
        {main}
      </View>
    );
  }

  const renderInspector = showInspector && inspector !== undefined && inspector !== null;

  return (
    <View
      layout={{
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: "row",
      }}
      style={{ background: "#000000" }}
    >
      {/* Sidebar column (320pt) */}
      <View
        layout={{
          width: SIDEBAR_WIDTH_PT,
          flexShrink: 0,
          flexDirection: "column",
        }}
        style={{ background: "#000000" }}
      >
        {sidebar}
      </View>

      {/* 1px right divider */}
      <View
        layout={{
          width: 1,
          flexShrink: 0,
        }}
        style={{ background: "#1E242D" }}
      />

      {/* Primary main column */}
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          flexDirection: "column",
        }}
        style={{ background: "#000000" }}
      >
        {main}
      </View>

      {/* Optional right inspector column (340pt) */}
      {renderInspector ? (
        <>
          <View
            layout={{
              width: 1,
              flexShrink: 0,
            }}
            style={{ background: "#1E242D" }}
          />
          <View
            layout={{
              width: INSPECTOR_WIDTH_PT,
              flexShrink: 0,
              flexDirection: "column",
            }}
            style={{ background: "#000000" }}
          >
            {inspector}
          </View>
        </>
      ) : null}
    </View>
  );
}
