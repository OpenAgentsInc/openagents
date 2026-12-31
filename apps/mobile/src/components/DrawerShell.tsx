import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type Animator,
  GestureRecognizerState,
  PanGestureRecognizer,
  TapGestureRecognizer,
  useRootContext,
  View,
  type ViewRef,
} from "nitro-ui-renderer";
import {
  computeDrawerWidth,
  isSplitSidebarLayout,
  SPLIT_SIDEBAR_WIDTH,
} from "../host/drawerState.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { THEME } from "../ui/theme.ts";

const VEIL_COLOR = "rgba(0, 0, 0, 0.58)";
const SPRING_OPEN_DURATION_SEC = 0.34;
const SPRING_OPEN_DAMPING = 0.88;
const SPRING_CLOSE_DURATION_SEC = 0.26;
const SPRING_CLOSE_DAMPING = 0.94;
const CLOSE_UNMOUNT_MS = 280;
const CLOSE_DRAG_DISTANCE_RATIO = 0.28;
const CLOSE_DRAG_VELOCITY_THRESHOLD = -520;

const fireDrawerHaptic = () => triggerHaptic("light");

/**
 * Observes the host ViewController viewport width in points, updating live on
 * orientation changes, iPad Split View resizing, and foldable transitions.
 */
export function useViewportWidth(overrideWidth?: number): number {
  const controller = useRootContext();
  const store = useMemo(() => {
    const view = controller.view;
    let width = view.getFrame().width;
    return {
      getSnapshot: () => {
        const nextWidth = view.getFrame().width;
        if (nextWidth === width) return width;
        width = nextWidth;
        return width;
      },
      subscribe: (onChange: () => void) => {
        const sub = controller.addOnSizeChangedListener(onChange);
        return sub.remove;
      },
    };
  }, [controller]);

  const measured = useSyncExternalStore(store.subscribe, store.getSnapshot);
  if (overrideWidth !== undefined && Number.isFinite(overrideWidth) && overrideWidth > 0) {
    return overrideWidth;
  }
  return measured > 0 ? measured : 390;
}

export interface DrawerShellProps {
  /** Whether the slide-over drawer is open (phone layout). Ignored on split-sidebar (`>= 840pt`). */
  readonly isOpen: boolean;
  /** Called when the user taps the dimming veil or swipes the open drawer shut. */
  readonly onClose: () => void;
  /** Drawer panel content (typically `<LeftDrawerContent />`). */
  readonly drawer: ReactNode;
  /** Primary active chat/main surface. */
  readonly children: ReactNode;
  /** Respects user reduced-motion preference by snapping without spring oscillation. */
  readonly reducedMotion?: boolean;
  /** Optional width override for deterministic previews or tests. */
  readonly viewportWidthOverride?: number;
}

/**
 * Responsive slide-over drawer & persistent split-sidebar container:
 * - Phone (`viewportWidth < 840`): active chat renders full-width; opening slides
 *   a ~78% left drawer panel with spring physics over a subtle `rgba(0,0,0,0.58)` veil,
 *   supports tap-veil and drag-left close, fires a light haptic on open/close, and mounts
 *   zero overlays when closed so `nitro-ui-navigation` stack pop-swipe is 100% unobstructed.
 * - iPad / foldable (`viewportWidth >= 840`): renders a persistent 320pt left sidebar
 *   column beside the active chat surface.
 */
export function DrawerShell(props: DrawerShellProps) {
  const viewportWidth = useViewportWidth(props.viewportWidthOverride);
  const splitSidebar = isSplitSidebarLayout(viewportWidth);
  const drawerWidth = computeDrawerWidth(viewportWidth);
  const reducedMotion = props.reducedMotion === true;

  const [overlayMounted, setOverlayMounted] = useState(props.isOpen && !splitSidebar);

  const panelRef = useRef<ViewRef | null>(null);
  const veilRef = useRef<ViewRef | null>(null);
  const activeAnimatorRef = useRef<Animator | null>(null);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevOpenRef = useRef<boolean>(props.isOpen);
  const hasMountedOverlayRef = useRef<boolean>(false);
  const onCloseRef = useRef(props.onClose);
  const drawerWidthRef = useRef(drawerWidth);

  useLayoutEffect(() => {
    onCloseRef.current = props.onClose;
    drawerWidthRef.current = drawerWidth;
  });

  // Trigger a subtle haptic tick on open/close state transitions on phone layouts.
  useEffect(() => {
    if (splitSidebar) {
      prevOpenRef.current = props.isOpen;
      return;
    }
    if (prevOpenRef.current !== props.isOpen) {
      prevOpenRef.current = props.isOpen;
      fireDrawerHaptic();
    }
  }, [props.isOpen, splitSidebar]);

  // Keep overlay mounted while open or finishing its close spring.
  useEffect(() => {
    if (unmountTimerRef.current !== null) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }

    if (splitSidebar) {
      setOverlayMounted(false);
      hasMountedOverlayRef.current = false;
      return;
    }

    if (props.isOpen) {
      setOverlayMounted(true);
      return;
    }

    if (!overlayMounted) return;

    if (reducedMotion) {
      setOverlayMounted(false);
      hasMountedOverlayRef.current = false;
      return;
    }

    unmountTimerRef.current = setTimeout(() => {
      unmountTimerRef.current = null;
      setOverlayMounted(false);
      hasMountedOverlayRef.current = false;
    }, CLOSE_UNMOUNT_MS);

    return () => {
      if (unmountTimerRef.current !== null) {
        clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }
    };
  }, [props.isOpen, splitSidebar, overlayMounted, reducedMotion]);

  // Drive native spring animation on the drawer panel and dimming veil.
  useLayoutEffect(() => {
    if (splitSidebar || !overlayMounted) return;
    const panel = panelRef.current;
    const veil = veilRef.current;
    if (!panel || !veil) return;

    try {
      activeAnimatorRef.current?.stopAnimation(true);
    } catch {
      // Ignore animator stop race.
    }
    activeAnimatorRef.current = null;

    if (props.isOpen) {
      if (!hasMountedOverlayRef.current) {
        hasMountedOverlayRef.current = true;
        if (!reducedMotion) {
          panel.setTranslation(-drawerWidth, 0, 0);
          veil.opacity = 0;
        }
      }

      if (reducedMotion) {
        panel.setTranslation(0, 0, 0);
        veil.opacity = 1;
        return;
      }

      try {
        const anim = panel.animateSpring(SPRING_OPEN_DURATION_SEC, SPRING_OPEN_DAMPING, () => {
          panel.setTranslation(0, 0, 0);
          veil.opacity = 1;
        });
        activeAnimatorRef.current = anim;
        anim.startAnimation();
      } catch {
        panel.setTranslation(0, 0, 0);
        veil.opacity = 1;
      }
      return;
    }

    if (reducedMotion) {
      panel.setTranslation(-drawerWidth, 0, 0);
      veil.opacity = 0;
      return;
    }

    try {
      const anim = panel.animateSpring(SPRING_CLOSE_DURATION_SEC, SPRING_CLOSE_DAMPING, () => {
        panel.setTranslation(-drawerWidth, 0, 0);
        veil.opacity = 0;
      });
      activeAnimatorRef.current = anim;
      anim.startAnimation();
    } catch {
      panel.setTranslation(-drawerWidth, 0, 0);
      veil.opacity = 0;
    }
  }, [props.isOpen, overlayMounted, splitSidebar, drawerWidth, reducedMotion]);

  // Tap-veil-to-close gesture (active only while overlay is mounted).
  const veilGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      onCloseRef.current();
    };
    return [tap];
  }, []);

  // Leftward swipe-to-close gesture attached ONLY to the open drawer panel
  // (never on the main content view, so nitro-ui-navigation stack pop-swipe is untouched).
  const panelGestures = useMemo(() => {
    const pan = new PanGestureRecognizer();
    pan.gestureRecognizerShouldBegin = (recognizer, view) => {
      const vel = recognizer.velocity(view);
      const tr = recognizer.translation(view);
      const horizontalLeft = vel.x < -12 || tr.x < -4;
      const mostlyHorizontal =
        Math.abs(vel.x) + Math.abs(vel.y) > 0
          ? Math.abs(vel.x) > Math.abs(vel.y) * 1.35
          : Math.abs(tr.x) > Math.abs(tr.y) * 1.35;
      return horizontalLeft && mostlyHorizontal;
    };
    pan.onPan = (recognizer, view) => {
      const panel = panelRef.current;
      const veil = veilRef.current;
      if (!panel || !veil) return;

      const width = Math.max(1, drawerWidthRef.current);
      const tx = Math.min(0, recognizer.translation(view).x);

      if (recognizer.state === GestureRecognizerState.Changed) {
        panel.setTranslation(tx, 0, 0);
        veil.opacity = Math.max(0, Math.min(1, 1 + tx / width));
        return;
      }

      if (
        recognizer.state === GestureRecognizerState.Ended ||
        recognizer.state === GestureRecognizerState.Cancelled
      ) {
        const vx = recognizer.velocity(view).x;
        const shouldClose =
          tx < -width * CLOSE_DRAG_DISTANCE_RATIO || vx < CLOSE_DRAG_VELOCITY_THRESHOLD;
        if (shouldClose) {
          onCloseRef.current();
        } else {
          try {
            const anim = panel.animateSpring(0.28, 0.9, () => {
              panel.setTranslation(0, 0, 0);
              veil.opacity = 1;
            });
            activeAnimatorRef.current = anim;
            anim.startAnimation();
          } catch {
            panel.setTranslation(0, 0, 0);
            veil.opacity = 1;
          }
        }
      }
    };
    return [pan];
  }, []);

  useEffect(() => {
    return () => {
      for (const g of veilGestures) {
        try {
          g.dispose();
        } catch {
          // ignore
        }
      }
      for (const g of panelGestures) {
        try {
          g.dispose();
        } catch {
          // ignore
        }
      }
    };
  }, [veilGestures, panelGestures]);

  if (splitSidebar) {
    return (
      <View
        layout={{ flex: 1, flexDirection: "row" }}
        style={{ background: THEME.bg }}
      >
        <View
          layout={{ width: SPLIT_SIDEBAR_WIDTH, flexShrink: 0, overflow: "hidden" }}
          style={{ background: THEME.bg }}
        >
          {props.drawer}
        </View>
        <View
          layout={{ width: 1, flexShrink: 0 }}
          style={{ background: THEME.separator }}
        />
        <View layout={{ flex: 1, overflow: "hidden" }} style={{ background: THEME.bg }}>
          {props.children}
        </View>
      </View>
    );
  }

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      {/* Main full-width chat surface — zero gesture overlays when drawer is closed */}
      <View layout={{ flex: 1 }} style={{ background: THEME.bg }}>
        {props.children}
      </View>

      {overlayMounted ? (
        <View
          isUserInteractionEnabled={props.isOpen}
          layout={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
          }}
        >
          {/* Subtle dimming veil — tap to close */}
          <View
            ref={veilRef}
            gestureRecognizers={veilGestures}
            layout={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
            }}
            style={{ background: VEIL_COLOR }}
          />

          {/* Slide-over left drawer panel (~78% viewport width) */}
          <View
            ref={panelRef}
            gestureRecognizers={panelGestures}
            layout={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              width: drawerWidth,
              flexDirection: "row",
              overflow: "hidden",
            }}
            style={{
              background: THEME.bg,
              boxShadow: [
                {
                  offsetX: 8,
                  offsetY: 0,
                  blurRadius: 24,
                  color: "rgba(0, 0, 0, 0.72)",
                },
              ],
            }}
          >
            <View layout={{ flex: 1, overflow: "hidden" }} style={{ background: THEME.bg }}>
              {props.drawer}
            </View>
            <View
              layout={{ width: 1, flexShrink: 0 }}
              style={{ background: THEME.border }}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
