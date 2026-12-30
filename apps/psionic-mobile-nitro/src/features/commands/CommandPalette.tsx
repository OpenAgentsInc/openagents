import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type ListenerSubscription,
  type TextInputRef,
  type ViewController,
} from "nitro-ui-renderer";
import { PsiUIKit } from "psi-uikit";
import { scanLanAndTailnet } from "../../state/atoms.ts";
import {
  checkDefaultModelAdmission,
  runDrainStressBenchmark,
} from "../../state/localAiAtoms.ts";
import { createNewSession, sessionsAtom } from "../../state/workbenchAtoms.ts";

export type CommandPaletteTab = "Inbox" | "Thread" | "Hosts" | "Gym";

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onNavigateTab: (tab: CommandPaletteTab) => void;
  readonly onOpenSession: (sessionId: string) => void;
  readonly onOpenPreview: () => void;
}

export interface HardwareKeyboardShortcutCallbacks {
  readonly onCommandPalette: () => void;
  readonly onNewSession: () => void;
  readonly onSelectTab: (tab: CommandPaletteTab) => void;
  readonly onOpenPreview: () => void;
  readonly onDismissPalette?: () => void;
  /**
   * Optional Nitro UI root `ViewController` (from `useRootContext()` / `ViewControllerContext`).
   * When provided, binds `⌘P` via `addOnKeyPressedListener` in addition to `PsiUIKit` commands.
   */
  readonly viewController?: ViewController;
}

interface PaletteEntry {
  readonly id: string;
  readonly kind: "action" | "session";
  readonly title: string;
  readonly subtitle: string;
  readonly shortcut?: string;
  readonly badge?: string;
  readonly badgeTone?: "cyan" | "emerald" | "amber" | "neutral";
  readonly searchBlob: string;
  readonly run: () => void;
}

let sharedUiKit: PsiUIKit | undefined;

function getSharedPsiUIKit(): PsiUIKit | undefined {
  if (sharedUiKit !== undefined) return sharedUiKit;
  try {
    sharedUiKit = new PsiUIKit();
    return sharedUiKit;
  } catch {
    return undefined;
  }
}

const HARDWARE_ENABLED_COMMANDS: string[] = [
  "commandPalette",
  "newTask",
  "paletteDismiss",
  "thread.jump.1",
  "thread.jump.2",
  "thread.jump.3",
  "thread.jump.4",
  "preview",
];

/**
 * Installs global hardware keyboard shortcuts on iPad / foldable / external keyboards:
 * - `⌘K` (`commandPalette`): open/toggle Command Palette
 * - `⌘N` (`newTask`): create a new Psionic thread
 * - `⌘1`..`⌘4` (`thread.jump.1`..`thread.jump.4`): jump to `Inbox` / `Thread` / `Hosts` / `Gym`
 * - `⌘P`: open authenticated `Preview :port` sheet
 * - `Esc` (`paletteDismiss`): dismiss open palette
 *
 * Returns a disposer function that cleanly unregisters all native keyboard hooks.
 */
export function installHardwareKeyboardShortcuts(
  callbacks: HardwareKeyboardShortcutCallbacks,
): () => void {
  const uiKit = getSharedPsiUIKit();
  if (uiKit !== undefined) {
    try {
      uiKit.setHardwareKeyboardCommands(HARDWARE_ENABLED_COMMANDS, (command) => {
        switch (command) {
          case "commandPalette":
            callbacks.onCommandPalette();
            break;
          case "newTask":
            callbacks.onNewSession();
            break;
          case "thread.jump.1":
            callbacks.onSelectTab("Inbox");
            break;
          case "thread.jump.2":
            callbacks.onSelectTab("Thread");
            break;
          case "thread.jump.3":
            callbacks.onSelectTab("Hosts");
            break;
          case "thread.jump.4":
            callbacks.onSelectTab("Gym");
            break;
          case "preview":
            callbacks.onOpenPreview();
            break;
          case "paletteDismiss":
            callbacks.onDismissPalette?.();
            break;
          default:
            break;
        }
      });
    } catch {
      // Non-fatal if native PsiUIKit hardware keyboard manager is unavailable.
    }
  }

  const keySubscriptions: ListenerSubscription[] = [];
  if (callbacks.viewController !== undefined) {
    try {
      keySubscriptions.push(
        callbacks.viewController.addOnKeyPressedListener("p", ["command"], () => {
          callbacks.onOpenPreview();
        }),
      );
    } catch {
      // Ignore if ViewController key listener is unavailable on current host.
    }
  }

  return () => {
    if (uiKit !== undefined) {
      try {
        uiKit.setHardwareKeyboardCommands([], undefined);
      } catch {
        // Ignore teardown errors when native host is shutting down.
      }
    }
    for (const sub of keySubscriptions) {
      try {
        sub.remove();
      } catch {
        // Ignore already-removed subscription errors.
      }
    }
  };
}

/**
 * Lightweight fuzzy scorer: returns a positive score for substring or ordered subsequence
 * matches, or `-1` when the query does not match.
 */
function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 1;
  const target = candidate.toLowerCase();

  const exactIdx = target.indexOf(q);
  if (exactIdx === 0) return 1000 - target.length;
  if (exactIdx > 0) return 750 - exactIdx;

  // Tokenized multi-word match: every whitespace-separated token must fuzzy-match.
  const tokens = q.split(/\s+/).filter((t) => t.length > 0);
  let totalScore = 0;
  for (const token of tokens) {
    const tokenIdx = target.indexOf(token);
    if (tokenIdx >= 0) {
      totalScore += tokenIdx === 0 ? 300 : 180 - Math.min(tokenIdx, 120);
      continue;
    }
    // Ordered subsequence fallback
    let qi = 0;
    let consecutive = 0;
    let subseqScore = 0;
    for (let ti = 0; ti < target.length && qi < token.length; ti++) {
      if (target[ti] === token[qi]) {
        consecutive += 1;
        subseqScore += 10 + consecutive * 6;
        qi += 1;
      } else {
        consecutive = 0;
      }
    }
    if (qi < token.length) {
      return -1;
    }
    totalScore += subseqScore;
  }
  return totalScore;
}

function PaletteRow({ entry }: { readonly entry: PaletteEntry }) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      entry.run();
    };
    return [tap];
  }, [entry]);

  const badgeColors =
    entry.badgeTone === "emerald"
      ? { bg: "#0A2821", border: "#34D399", fg: "#34D399" }
      : entry.badgeTone === "amber"
        ? { bg: "#271E08", border: "#FBBF24", fg: "#FBBF24" }
        : entry.badgeTone === "cyan"
          ? { bg: "#0E2936", border: "#22D3EE", fg: "#22D3EE" }
          : { bg: "#12161D", border: "#1E242D", fg: "#94A3B8" };

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderWidth: 1,
      }}
      style={{
        background: "#07090C",
        borderColor: "#1E242D",
        cornerRadius: 10,
      }}
      gestureRecognizers={gestures}
    >
      <View layout={{ flexGrow: 1, flexShrink: 1, flexDirection: "column", gap: 2 }}>
        <Text
          color="#F8FAFC"
          fontSize={13}
          fontWeight="semibold"
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
        >
          {entry.title}
        </Text>
        <Text
          color="#94A3B8"
          fontSize={11}
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
        >
          {entry.subtitle}
        </Text>
      </View>

      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        {entry.badge !== undefined ? (
          <View
            layout={{ paddingHorizontal: 7, paddingVertical: 3, borderWidth: 1 }}
            style={{
              background: badgeColors.bg,
              borderColor: badgeColors.border,
              cornerRadius: 999,
            }}
          >
            <Text
              color={badgeColors.fg}
              fontSize={10}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {entry.badge}
            </Text>
          </View>
        ) : null}

        {entry.shortcut !== undefined ? (
          <View
            layout={{ paddingHorizontal: 7, paddingVertical: 3, borderWidth: 1 }}
            style={{
              background: "#0E141B",
              borderColor: "#1E242D",
              cornerRadius: 6,
            }}
          >
            <Text
              color="#22D3EE"
              fontSize={10}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {entry.shortcut}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Pure-OLED darklit hardware-keyboard Command Palette overlay (`⌘K`).
 *
 * Fuzzy-filters built-in Psionic workbench actions and all live/preview sessions from
 * `sessionsAtom`. Returns `null` when `open` is `false`.
 */
export function CommandPalette({
  open,
  onClose,
  onNavigateTab,
  onOpenSession,
  onOpenPreview,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<TextInputRef | null>(null);
  const sessions = useAtomValue(sessionsAtom);

  useEffect(() => {
    if (!open) {
      setQuery("");
    }
  }, [open]);

  const handleClose = useCallback(() => {
    setQuery("");
    inputRef.current?.setText("");
    onClose();
  }, [onClose]);

  const backdropGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => handleClose();
    return [tap];
  }, [handleClose]);

  const closePillGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => handleClose();
    return [tap];
  }, [handleClose]);

  const allEntries = useMemo<ReadonlyArray<PaletteEntry>>(() => {
    const quickActions: PaletteEntry[] = [
      {
        id: "act:new-thread",
        kind: "action",
        title: "New Psionic Thread",
        subtitle: "Create a fresh session (bypassPermissions)",
        shortcut: "⌘N",
        badge: "ACTION",
        badgeTone: "cyan",
        searchBlob: "New Psionic Thread create session compose ⌘N",
        run: () => {
          handleClose();
          void createNewSession().then((id) => {
            if (id) onOpenSession(id);
          });
        },
      },
      {
        id: "act:scan-lan",
        kind: "action",
        title: "Scan LAN & Tailnet (_psionic._tcp)",
        subtitle: "Discover paired & nearby daemons over mDNS + Tailscale",
        badge: "HOSTS",
        badgeTone: "emerald",
        searchBlob: "Scan LAN Tailnet _psionic._tcp discover mDNS Tailscale hosts",
        run: () => {
          handleClose();
          onNavigateTab("Hosts");
          void scanLanAndTailnet();
        },
      },
      {
        id: "act:gpu-drain-stress",
        kind: "action",
        title: "Run 150 ms GPU Drain Stress",
        subtitle: "Benchmark Metal/NEON BG/FG GPU drain gate in Gym",
        badge: "GYM",
        badgeTone: "amber",
        searchBlob: "Run 150 ms GPU Drain Stress benchmark Metal NEON local AI gym",
        run: () => {
          handleClose();
          onNavigateTab("Gym");
          void runDrainStressBenchmark();
        },
      },
      {
        id: "act:model-admission",
        kind: "action",
        title: "Check Model Admission",
        subtitle: "Verify on-device jetsam working-set & KV cache admission",
        badge: "GYM",
        badgeTone: "emerald",
        searchBlob: "Check Model Admission jetsam working set KV cache local AI gym",
        run: () => {
          handleClose();
          onNavigateTab("Gym");
          checkDefaultModelAdmission();
        },
      },
      {
        id: "act:open-preview",
        kind: "action",
        title: "Open Authenticated Preview :port",
        subtitle: "Port-allowlisted signed-ticket HTTPS WebView (zero SOCKS5)",
        shortcut: "⌘P",
        badge: "PREVIEW",
        badgeTone: "cyan",
        searchBlob: "Open Authenticated Preview port webview signed ticket dev server ⌘P",
        run: () => {
          handleClose();
          onOpenPreview();
        },
      },
      {
        id: "act:tab-inbox",
        kind: "action",
        title: "Switch to Inbox",
        subtitle: "View active, needs-input, and settled sessions",
        shortcut: "⌘1",
        badge: "TAB",
        badgeTone: "neutral",
        searchBlob: "Switch to Inbox tab sessions home ⌘1",
        run: () => {
          handleClose();
          onNavigateTab("Inbox");
        },
      },
      {
        id: "act:tab-thread",
        kind: "action",
        title: "Switch to Thread",
        subtitle: "Chat, Review Diff, Files, Git, and libghostty-vt Terminal",
        shortcut: "⌘2",
        badge: "TAB",
        badgeTone: "neutral",
        searchBlob: "Switch to Thread tab chat review diff files git terminal ⌘2",
        run: () => {
          handleClose();
          onNavigateTab("Thread");
        },
      },
      {
        id: "act:tab-hosts",
        kind: "action",
        title: "Switch to Hosts",
        subtitle: "Zero-cloud pairing, LAN/Tailnet discovery, connection doctor",
        shortcut: "⌘3",
        badge: "TAB",
        badgeTone: "neutral",
        searchBlob: "Switch to Hosts tab pair machines doctor tailscale ⌘3",
        run: () => {
          handleClose();
          onNavigateTab("Hosts");
        },
      },
      {
        id: "act:tab-gym",
        kind: "action",
        title: "Switch to Gym",
        subtitle: "Local AI Metal/NEON, Fenix WASI cores, and Voice dictation",
        shortcut: "⌘4",
        badge: "TAB",
        badgeTone: "neutral",
        searchBlob: "Switch to Gym tab local ai fenix wasi voice dictation ⌘4",
        run: () => {
          handleClose();
          onNavigateTab("Gym");
        },
      },
    ];

    const sessionEntries: PaletteEntry[] = sessions.map((session) => {
      const shelfTone: "amber" | "emerald" | "neutral" =
        session.shelf === "needs_input"
          ? "amber"
          : session.shelf === "active"
            ? "emerald"
            : "neutral";
      const shelfBadge =
        session.shelf === "needs_input"
          ? "INPUT"
          : session.shelf === "active"
            ? "ACTIVE"
            : "SETTLED";
      const metaParts = [session.harness, session.branch, session.model].filter(
        (part): part is string => typeof part === "string" && part.length > 0,
      );
      return {
        id: `ses:${session.id}`,
        kind: "session",
        title: session.title,
        subtitle: metaParts.length > 0 ? metaParts.join(" · ") : session.id,
        badge: shelfBadge,
        badgeTone: shelfTone,
        searchBlob: [
          session.title,
          session.id,
          session.harness,
          session.model ?? "",
          session.branch ?? "",
          session.workspacePath ?? "",
          session.preview ?? "",
        ].join(" "),
        run: () => {
          handleClose();
          onOpenSession(session.id);
        },
      };
    });

    return [...quickActions, ...sessionEntries];
  }, [handleClose, onNavigateTab, onOpenPreview, onOpenSession, sessions]);

  const { filteredActions, filteredSessions } = useMemo(() => {
    const trimmed = query.trim();
    const scored = allEntries
      .map((entry, idx) => ({
        entry,
        idx,
        score:
          trimmed.length === 0
            ? 1
            : Math.max(
                fuzzyScore(trimmed, entry.title) * 1.4,
                fuzzyScore(trimmed, entry.searchBlob),
              ),
      }))
      .filter((item) => item.score > 0);

    if (trimmed.length > 0) {
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    }

    const actions: PaletteEntry[] = [];
    const matchedSessions: PaletteEntry[] = [];
    for (const item of scored) {
      if (item.entry.kind === "action") {
        actions.push(item.entry);
      } else {
        matchedSessions.push(item.entry);
      }
    }
    return { filteredActions: actions, filteredSessions: matchedSessions };
  }, [allEntries, query]);

  if (!open) {
    return null;
  }

  const totalMatches = filteredActions.length + filteredSessions.length;

  return (
    <View
      layout={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: "center",
        justifyContent: "flex-start",
        paddingTop: 64,
        paddingHorizontal: 14,
        paddingBottom: 24,
      }}
      style={{ background: "#000000D9" }}
    >
      {/* Tap-outside dismissal layer */}
      <View
        layout={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
        }}
        gestureRecognizers={backdropGestures}
      />

      {/* Darklit floating Command Palette card */}
      <View
        layout={{
          width: "100%",
          maxWidth: 560,
          maxHeight: "82%",
          flexDirection: "column",
          gap: 10,
          padding: 14,
          borderWidth: 1,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 16,
        }}
      >
        {/* Header */}
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 }}
              style={{
                background: "#0A1E28",
                borderColor: "#22D3EE",
                cornerRadius: 999,
              }}
            >
              <Text
                color="#22D3EE"
                fontSize={10}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                COMMAND PALETTE
              </Text>
            </View>
            <Text
              color="#64748B"
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              ⌘K · ESC
            </Text>
          </View>

          <View
            layout={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderWidth: 1,
            }}
            style={{
              background: "#12161D",
              borderColor: "#1E242D",
              cornerRadius: 8,
            }}
            gestureRecognizers={closePillGestures}
          >
            <Text
              color="#CBD5E1"
              fontSize={11}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Close
            </Text>
          </View>
        </View>

        {/* Fuzzy Search Input */}
        <TextInput
          ref={inputRef}
          defaultValue=""
          placeholder="Search commands, tabs, or threads…"
          verbatim={true}
          multiline={false}
          onTextChanged={(change) => {
            setQuery(change.text);
          }}
          layout={{
            minHeight: 42,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderWidth: 1,
          }}
          style={{
            background: "#050709",
            borderColor: "#22D3EE",
            cornerRadius: 10,
          }}
        />

        {/* Scrollable Fuzzy Results (ScrollView MUST wrap children in ScrollViewContent) */}
        <ScrollView layout={{ flexGrow: 1, flexShrink: 1, maxHeight: 420 }}>
          <ScrollViewContent
            layout={{
              flexDirection: "column",
              gap: 8,
              paddingBottom: 4,
            }}
          >
            {filteredActions.length > 0 ? (
              <View layout={{ flexDirection: "column", gap: 6 }}>
                <Text
                  color="#64748B"
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  QUICK ACTIONS
                </Text>
                {filteredActions.map((entry) => (
                  <PaletteRow key={entry.id} entry={entry} />
                ))}
              </View>
            ) : null}

            {filteredSessions.length > 0 ? (
              <View layout={{ flexDirection: "column", gap: 6, marginTop: 4 }}>
                <Text
                  color="#64748B"
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`SESSIONS (${filteredSessions.length})`}
                </Text>
                {filteredSessions.map((entry) => (
                  <PaletteRow key={entry.id} entry={entry} />
                ))}
              </View>
            ) : null}

            {totalMatches === 0 ? (
              <View
                layout={{
                  padding: 16,
                  alignItems: "center",
                  borderWidth: 1,
                }}
                style={{
                  background: "#07090C",
                  borderColor: "#1E242D",
                  cornerRadius: 10,
                }}
              >
                <Text color="#94A3B8" fontSize={12}>
                  {`No commands or threads matching "${query.trim()}".`}
                </Text>
              </View>
            ) : null}
          </ScrollViewContent>
        </ScrollView>

        {/* Footer Shortcut Strip */}
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingTop: 4,
          }}
        >
          <Text
            color="#64748B"
            fontSize={10}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ⌘N New · ⌘1–4 Tabs · ⌘P Preview :port
          </Text>
          <Text
            color="#94A3B8"
            fontSize={10}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {`${totalMatches} result${totalMatches === 1 ? "" : "s"}`}
          </Text>
        </View>
      </View>
    </View>
  );
}
