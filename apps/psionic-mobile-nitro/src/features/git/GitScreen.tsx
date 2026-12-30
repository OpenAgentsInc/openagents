import { useCallback, useMemo, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type TextInputRef,
} from "nitro-ui-renderer";
import type { DaemonGitAction, DaemonGitFileChange } from "../../runtime/daemonApi.ts";
import {
  activeGitStatusAtom,
  gitOutputAtom,
  runGitWriteback,
} from "../../state/workbenchAtoms.ts";

function GitActionButton({
  label,
  tone,
  disabled = false,
  flexGrow,
  onPress,
}: {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "amber" | "neutral";
  readonly disabled?: boolean;
  readonly flexGrow?: number;
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (!disabled) onPress();
    };
    return [tap];
  }, [disabled, onPress]);

  const palette =
    tone === "cyan"
      ? { bg: "#0E2936", border: "#22D3EE", fg: "#22D3EE" }
      : tone === "emerald"
        ? { bg: "#0A2821", border: "#34D399", fg: "#34D399" }
        : tone === "amber"
          ? { bg: "#271E08", border: "#FBBF24", fg: "#FBBF24" }
          : { bg: "#12161D", border: "#1E242D", fg: "#CBD5E1" };

  return (
    <View
      layout={{
        ...(flexGrow !== undefined ? { flexGrow } : {}),
        paddingHorizontal: 10,
        paddingVertical: 9,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 9,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={palette.fg}
        fontSize={12}
        fontWeight="semibold"
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function changeStatusColors(status: string): { fg: string; bg: string; border: string; code: string } {
  const code = status.trim().toUpperCase().slice(0, 2) || "M";
  if (code.startsWith("A") || code === "??") {
    return { fg: "#34D399", bg: "#0A2821", border: "#10B981", code: code === "??" ? "A" : code };
  }
  if (code.startsWith("D")) {
    return { fg: "#F87171", bg: "#2A1215", border: "#7F1D1D", code };
  }
  if (code.startsWith("M")) {
    return { fg: "#22D3EE", bg: "#0E2936", border: "#164E63", code };
  }
  return { fg: "#FBBF24", bg: "#271E08", border: "#B45309", code };
}

function GitChangeRow({ change }: { readonly change: DaemonGitFileChange }) {
  const badge = changeStatusColors(change.status);

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 9,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: "#1E242D",
        cornerRadius: 10,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
        <View
          layout={{
            width: 24,
            paddingVertical: 2,
            borderWidth: 1,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: badge.bg,
            borderColor: badge.border,
            cornerRadius: 6,
          }}
        >
          <Text
            color={badge.fg}
            fontSize={11}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {badge.code}
          </Text>
        </View>

        <Text
          color="#E2E8F0"
          fontSize={12}
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
          layout={{ flexShrink: 1 }}
        >
          {change.path}
        </Text>
      </View>

      <View
        layout={{ paddingHorizontal: 7, paddingVertical: 2, borderWidth: 1 }}
        style={{
          background: change.staged ? "#0A2821" : "#12161D",
          borderColor: change.staged ? "#10B981" : "#1E242D",
          cornerRadius: 999,
        }}
      >
        <Text
          color={change.staged ? "#34D399" : "#94A3B8"}
          fontSize={10}
          fontWeight="bold"
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {change.staged ? "STAGED" : "UNSTAGED"}
        </Text>
      </View>
    </View>
  );
}

export function GitScreen() {
  const status = useAtomValue(activeGitStatusAtom);
  const gitOutput = useAtomValue(gitOutputAtom);

  const [commitMessage, setCommitMessage] = useState("");
  const [busyAction, setBusyAction] = useState<DaemonGitAction | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const commitInputRef = useRef<TextInputRef | null>(null);

  const runAction = useCallback(
    async (action: DaemonGitAction, payload?: Record<string, unknown>) => {
      setBusyAction(action);
      setErrorText(null);
      try {
        await runGitWriteback(action, payload);
        if (action === "commit") {
          setCommitMessage("");
          commitInputRef.current?.setText("");
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [],
  );

  const handlePull = useCallback(() => {
    void runAction("pull");
  }, [runAction]);

  const handleStageAll = useCallback(() => {
    void runAction("stage");
  }, [runAction]);

  const handlePush = useCallback(() => {
    void runAction("push");
  }, [runAction]);

  const handleCommit = useCallback(() => {
    const trimmed = commitMessage.trim();
    if (!trimmed) return;
    void runAction("commit", { message: trimmed });
  }, [commitMessage, runAction]);

  const branch = status?.branch ?? "main";
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;
  const changes = status?.changes ?? [];
  const isClean = status ? status.clean && changes.length === 0 : true;
  const isBusy = busyAction !== null;

  return (
    <ScrollView
      showsVerticalScrollIndicator={true}
      contentInsetAdjustmentBehavior="never"
      layout={{ flexGrow: 1, flexShrink: 1 }}
      style={{ background: "#000000" }}
    >
      <ScrollViewContent
        layout={{
          flexDirection: "column",
          gap: 12,
          paddingBottom: 20,
        }}
        style={{ background: "#000000" }}
      >
        {/* Branch, Ahead/Behind, Clean/Dirty, Last Commit Card */}
        <View
          layout={{
            flexDirection: "column",
            gap: 10,
            padding: 14,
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
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
              <View
                layout={{ paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1 }}
                style={{
                  background: "#0E2936",
                  borderColor: "#22D3EE",
                  cornerRadius: 999,
                }}
              >
                <Text
                  color="#22D3EE"
                  fontSize={12}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {branch}
                </Text>
              </View>

              <View
                layout={{ paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 }}
                style={{
                  background: "#12161D",
                  borderColor: "#1E242D",
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={ahead > 0 ? "#34D399" : behind > 0 ? "#FBBF24" : "#94A3B8"}
                  fontSize={11}
                  fontWeight="semibold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`↑${ahead} ↓${behind}`}
                </Text>
              </View>
            </View>

            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 }}
              style={{
                background: isClean ? "#0A2821" : "#271E08",
                borderColor: isClean ? "#10B981" : "#FBBF24",
                cornerRadius: 999,
              }}
            >
              <Text
                color={isClean ? "#34D399" : "#FBBF24"}
                fontSize={10}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {isClean ? "CLEAN" : `DIRTY · ${changes.length}`}
              </Text>
            </View>
          </View>

          {status?.lastCommitSubject ? (
            <Text color="#94A3B8" fontSize={12} numberOfLines={2}>
              {`HEAD: ${status.lastCommitSubject}`}
            </Text>
          ) : (
            <Text color="#64748B" fontSize={12}>
              No recent commit summary reported by host.
            </Text>
          )}
        </View>

        {/* Action Bar: Pull --ff-only, Stage All, Push */}
        <View layout={{ flexDirection: "row", gap: 8 }}>
          <GitActionButton
            label={busyAction === "pull" ? "Pulling…" : "Pull --ff-only"}
            tone="neutral"
            flexGrow={1}
            disabled={isBusy}
            onPress={handlePull}
          />
          <GitActionButton
            label={busyAction === "stage" ? "Staging…" : "Stage All"}
            tone="cyan"
            flexGrow={1}
            disabled={isBusy}
            onPress={handleStageAll}
          />
          <GitActionButton
            label={busyAction === "push" ? "Pushing…" : "Push"}
            tone="emerald"
            flexGrow={1}
            disabled={isBusy}
            onPress={handlePush}
          />
        </View>

        {/* Commit Card */}
        <View
          layout={{
            flexDirection: "column",
            gap: 10,
            padding: 14,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 12,
          }}
        >
          <Text color="#F8FAFC" fontSize={13} fontWeight="semibold">
            Commit Changes
          </Text>

          <TextInput
            ref={commitInputRef}
            defaultValue=""
            placeholder="feat: commit message..."
            verbatim={false}
            multiline={false}
            onTextChanged={(change) => {
              setCommitMessage(change.text);
            }}
            layout={{
              minHeight: 42,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderWidth: 1,
            }}
            style={{
              background: "#050709",
              borderColor: "#1E242D",
              cornerRadius: 8,
            }}
          />

          <GitActionButton
            label={busyAction === "commit" ? "Committing…" : "Commit"}
            tone="emerald"
            disabled={isBusy || commitMessage.trim().length === 0}
            onPress={handleCommit}
          />
        </View>

        {/* Feedback / Error Banner */}
        {errorText !== null ? (
          <View
            layout={{ padding: 10, borderWidth: 1 }}
            style={{
              background: "#2A1215",
              borderColor: "#F87171",
              cornerRadius: 10,
            }}
          >
            <Text color="#FECACA" fontSize={12}>
              {errorText}
            </Text>
          </View>
        ) : null}

        {gitOutput ? (
          <View
            layout={{ padding: 10, borderWidth: 1 }}
            style={{
              background: "#071A19",
              borderColor: "#10B981",
              cornerRadius: 10,
            }}
          >
            <Text color="#A7F3D0" fontSize={12}>
              {gitOutput}
            </Text>
          </View>
        ) : null}

        {/* Changed Files List */}
        <View layout={{ flexDirection: "column", gap: 8 }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text color="#E2E8F0" fontSize={13} fontWeight="semibold">
              Changed Files
            </Text>
            <Text color="#64748B" fontSize={11} numberOfLines={1} iosRenderer="core-text">
              {`${changes.length} ${changes.length === 1 ? "path" : "paths"}`}
            </Text>
          </View>

          {changes.length === 0 ? (
            <View
              layout={{ padding: 12, borderWidth: 1 }}
              style={{
                background: "#0B0D10",
                borderColor: "#1E242D",
                cornerRadius: 10,
              }}
            >
              <Text color="#94A3B8" fontSize={12}>
                Working tree is clean. No modified or staged paths.
              </Text>
            </View>
          ) : (
            changes.map((change) => (
              <GitChangeRow
                key={`${change.staged ? "s" : "u"}:${change.status}:${change.path}`}
                change={change}
              />
            ))
          )}
        </View>
      </ScrollViewContent>
    </ScrollView>
  );
}
