import { useCallback, useEffect, useMemo, useRef } from "react";
import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  View,
} from "nitro-ui-renderer";
import type { PsiTerminalView } from "psi-terminal";
import {
  activePtyIdAtom,
  activePtysAtom,
  ensureActivePty,
  previewModeAtom,
  ptyOutputByIdAtom,
  resizeActivePty,
  sendActivePtyInput,
} from "../../state/workbenchAtoms.ts";
import {
  NativeTerminalView,
  PSIONIC_GHOSTTY_THEME,
  PSIONIC_TERMINAL_ACCESSORY_JSON,
} from "../../ui/nativeViews.tsx";

const ACCESSORY_SEQUENCES: Readonly<Record<string, string>> = {
  esc: "\x1b",
  tab: "\t",
  "ctrl-c": "\x03",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
};

function PtyPill({
  label,
  active,
  tone = "cyan",
  onPress,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly tone?: "cyan" | "emerald";
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onPress();
    return [tap];
  }, [onPress]);

  const activeBg = tone === "emerald" ? "#0A2821" : "#0E2936";
  const activeBorder = tone === "emerald" ? "#34D399" : "#22D3EE";
  const activeFg = tone === "emerald" ? "#34D399" : "#22D3EE";

  return (
    <View
      layout={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        background: active ? activeBg : "#0B0D10",
        borderColor: active ? activeBorder : "#1E242D",
        cornerRadius: 8,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={active ? activeFg : "#94A3B8"}
        fontSize={12}
        fontWeight={active ? "semibold" : "regular"}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

export function TerminalScreen() {
  const [ptys, setPtys] = useAtom(activePtysAtom);
  const [activePtyId, setActivePtyId] = useAtom(activePtyIdAtom);
  const [ptyOutputs, setPtyOutputs] = useAtom(ptyOutputByIdAtom);
  const isPreview = useAtomValue(previewModeAtom);

  const termRef = useRef<PsiTerminalView | null>(null);
  const writtenLenRef = useRef<number>(0);
  const renderedPtyIdRef = useRef<string | undefined>(undefined);
  const ctrlLatchedRef = useRef<boolean>(false);

  const ptyId = activePtyId ?? ptys[0]?.ptyId ?? "psi-pty";
  const currentOutput = ptyOutputs[ptyId] ?? "";

  // Ensure an active PTY exists when the terminal tab mounts.
  useEffect(() => {
    if (!activePtyId) {
      void ensureActivePty();
    }
  }, [activePtyId]);

  // Wire native libghostty-vt input, resize, and keyboard accessory listeners.
  useEffect(() => {
    const view = termRef.current;
    if (!view) return;

    view.setOnInput((data) => {
      if (ctrlLatchedRef.current && data.length === 1) {
        ctrlLatchedRef.current = false;
        const code = data.toUpperCase().charCodeAt(0);
        if (code >= 64 && code <= 95) {
          void sendActivePtyInput(String.fromCharCode(code - 64));
          return;
        }
      }
      void sendActivePtyInput(data);
    });

    view.setOnResize((cols, rows) => {
      void resizeActivePty(cols, rows);
    });

    view.setOnAccessoryAction((key) => {
      if (key === "dismiss") {
        termRef.current?.dismissKeyboard();
        return;
      }
      if (key === "ctrl") {
        ctrlLatchedRef.current = !ctrlLatchedRef.current;
        return;
      }
      const seq = ACCESSORY_SEQUENCES[key];
      if (seq !== undefined) {
        ctrlLatchedRef.current = false;
        void sendActivePtyInput(seq);
      }
    });

    return () => {
      view.setOnInput(undefined);
      view.setOnResize(undefined);
      view.setOnAccessoryAction(undefined);
    };
  }, [ptyId]);

  // Feed incremental output deltas (or full reset on PTY switch) into the native terminal surface.
  useEffect(() => {
    const view = termRef.current;
    if (!view) return;

    if (renderedPtyIdRef.current !== ptyId) {
      renderedPtyIdRef.current = ptyId;
      writtenLenRef.current = 0;
      if (currentOutput.length > 0) {
        view.writeOutput(currentOutput, true);
        writtenLenRef.current = currentOutput.length;
      } else {
        view.writeOutput("", true);
      }
      return;
    }

    if (currentOutput.length > writtenLenRef.current) {
      const delta = currentOutput.slice(writtenLenRef.current);
      view.writeOutput(delta, false);
      writtenLenRef.current = currentOutput.length;
    } else if (currentOutput.length < writtenLenRef.current) {
      view.writeOutput(currentOutput, true);
      writtenLenRef.current = currentOutput.length;
    }
  }, [ptyId, currentOutput]);

  const handleSelectPty = useCallback(
    (id: string) => {
      setActivePtyId(id);
    },
    [setActivePtyId],
  );

  const handleNewPty = useCallback(() => {
    if (isPreview) {
      const nextNum = ptys.length + 1;
      const nextId = `pty_preview_${nextNum}`;
      const banner = `\x1b[1;36mpsi@studio-mac\x1b[0m \x1b[32m~/work/openagents/apps/psionic-mobile-nitro\x1b[0m \x1b[33m(tty ${nextNum})\x1b[0m\r\n$ `;
      setPtys([
        ...ptys,
        {
          ptyId: nextId,
          title: `zsh · #${nextNum}`,
          cols: 80,
          rows: 24,
          running: true,
          scrollback: banner,
        },
      ]);
      setPtyOutputs({
        ...ptyOutputs,
        [nextId]: banner,
      });
      setActivePtyId(nextId);
      void ensureActivePty();
      return;
    }

    setActivePtyId(undefined);
    void ensureActivePty();
  }, [isPreview, ptys, ptyOutputs, setActivePtyId, setPtys, setPtyOutputs]);

  return (
    <View
      layout={{
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: "column",
        gap: 8,
      }}
      style={{ background: "#000000" }}
    >
      {/* Top Multi-PTY Selector Bar + New PTY + Ghostty Status Pill */}
      <View
        layout={{
          flexDirection: "column",
          gap: 8,
          padding: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View
            layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
            style={{
              background: "#0A2821",
              borderColor: "#10B981",
              cornerRadius: 999,
            }}
          >
            <Text
              color="#34D399"
              fontSize={10}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              libghostty-vt 1.0.2
            </Text>
          </View>

          <PtyPill
            label="+ New PTY"
            active={true}
            tone="emerald"
            onPress={handleNewPty}
          />
        </View>

        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          layout={{ height: 34 }}
          style={{ background: "#0B0D10" }}
        >
          <ScrollViewContent
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
            style={{ background: "#0B0D10" }}
          >
            {ptys.length === 0 ? (
              <Text color="#64748B" fontSize={12} numberOfLines={1} iosRenderer="core-text">
                Starting PTY…
              </Text>
            ) : (
              ptys.map((item) => (
                <PtyPill
                  key={item.ptyId}
                  label={item.title}
                  active={item.ptyId === ptyId}
                  onPress={() => handleSelectPty(item.ptyId)}
                />
              ))
            )}
          </ScrollViewContent>
        </ScrollView>
      </View>

      {/* Native libghostty-vt Terminal Surface */}
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: "#000000",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <NativeTerminalView
          ref={termRef}
          layout={{ flexGrow: 1 }}
          terminalKey={ptyId}
          fontSize={12}
          fontFamily="ui-monospace"
          appearanceScheme="dark"
          themeConfig={PSIONIC_GHOSTTY_THEME}
          terminalBackground="#000000"
          accessoryJson={PSIONIC_TERMINAL_ACCESSORY_JSON}
        />
      </View>
    </View>
  );
}
