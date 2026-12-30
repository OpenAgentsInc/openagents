import { type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type TextInputRef,
} from "nitro-ui-renderer";
import type { DaemonLogItem, DaemonSessionSummary } from "../../runtime/daemonApi.ts";
import { outboxItemsAtom, waveN2Registry } from "../../state/atoms.ts";
import {
  abortActiveTurn,
  activeLogAtom,
  activeSessionIdAtom,
  activeThreadSubTabAtom,
  composerDraftAtom,
  previewModeAtom,
  refreshInbox,
  respondToApproval,
  sendThreadPrompt,
  sessionsAtom,
  type ThreadSubTab,
  workbenchErrorAtom,
} from "../../state/workbenchAtoms.ts";
import {
  KeyboardInset,
  NativeMarkdownView,
  PSIONIC_MARKDOWN_STYLE_JSON,
} from "../../ui/nativeViews.tsx";
import { ToolBatchCard } from "./ToolBatchCard.tsx";

export interface ThreadScreenProps {
  readonly renderSubTab?: (subTab: Exclude<ThreadSubTab, "chat">) => ReactNode;
  readonly onBackToInbox?: () => void;
}

const SUB_TABS: ReadonlyArray<{ readonly id: ThreadSubTab; readonly label: string }> = [
  { id: "chat", label: "Chat" },
  { id: "review", label: "Review" },
  { id: "files", label: "Files" },
  { id: "git", label: "Git" },
  { id: "terminal", label: "Terminal" },
];

type TimelineSegment =
  | { readonly kind: "tool_batch"; readonly key: string; readonly items: ReadonlyArray<DaemonLogItem> }
  | { readonly kind: "item"; readonly key: string; readonly item: DaemonLogItem };

function groupTimelineLog(log: ReadonlyArray<DaemonLogItem>): ReadonlyArray<TimelineSegment> {
  const segments: TimelineSegment[] = [];
  let toolBuffer: DaemonLogItem[] = [];

  const flushTools = () => {
    if (toolBuffer.length === 0) return;
    segments.push({
      kind: "tool_batch",
      key: `tools:${toolBuffer[0]!.id}:${toolBuffer.length}`,
      items: toolBuffer,
    });
    toolBuffer = [];
  };

  for (const item of log) {
    if (item.role === "tool") {
      toolBuffer.push(item);
      continue;
    }
    flushTools();
    segments.push({
      kind: "item",
      key: item.id,
      item,
    });
  }
  flushTools();
  return segments;
}

function isSessionRunning(session: DaemonSessionSummary | undefined): boolean {
  if (!session) return false;
  if (session.shelf === "active") return true;
  const s = session.status.toLowerCase();
  return (
    s.includes("run") ||
    s.includes("stream") ||
    s.includes("busy") ||
    s.includes("active") ||
    s.includes("think")
  );
}

function buildSessionSubtitle(session: DaemonSessionSummary | undefined): string {
  if (!session) return "psionic · bypassPermissions";
  const parts: string[] = [];
  if (session.harness) parts.push(session.harness);
  if (session.model) parts.push(session.model);
  if (session.branch) parts.push(session.branch);
  return parts.length > 0 ? parts.join(" · ") : "psionic";
}

function sessionStatusBadge(session: DaemonSessionSummary | undefined): {
  readonly label: string;
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
} {
  if (!session) {
    return { label: "READY", fg: "#34D399", bg: "#0A2821", border: "#065F46" };
  }
  if (session.shelf === "needs_input" || session.pendingApprovalCount > 0) {
    return { label: "APPROVAL", fg: "#FBBF24", bg: "#2B2110", border: "#B45309" };
  }
  if (isSessionRunning(session)) {
    return { label: "ACTIVE", fg: "#22D3EE", bg: "#0E2936", border: "#0891B2" };
  }
  return { label: "IDLE", fg: "#34D399", bg: "#0A2821", border: "#065F46" };
}

function ActionButton({
  label,
  tone,
  disabled = false,
  flexGrow,
  onPress,
}: {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "red" | "neutral";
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
        : tone === "red"
          ? { bg: "#2A1215", border: "#F87171", fg: "#F87171" }
          : { bg: "#12161D", border: "#1E242D", fg: "#CBD5E1" };

  return (
    <View
      layout={{
        ...(flexGrow !== undefined ? { flexGrow } : {}),
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderWidth: 1,
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 9,
        opacity: disabled ? 0.45 : 1,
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

function SubTabPill({
  label,
  selected,
  onSelect,
}: {
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onSelect();
    return [tap];
  }, [onSelect]);

  return (
    <View
      layout={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 6,
        paddingVertical: 7,
        borderWidth: 1,
      }}
      style={{
        background: selected ? "#0E2936" : "#0B0D10",
        borderColor: selected ? "#22D3EE" : "#1E242D",
        cornerRadius: 999,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={selected ? "#22D3EE" : "#94A3B8"}
        fontSize={11}
        fontWeight={selected ? "bold" : "semibold"}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function UserMessageBubble({ item }: { readonly item: DaemonLogItem }) {
  return (
    <View
      layout={{
        flexDirection: "row",
        justifyContent: "flex-end",
      }}
    >
      <View
        layout={{
          maxWidth: "88%",
          paddingHorizontal: 13,
          paddingVertical: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#0E1A24",
          borderColor: "#1F3B4D",
          cornerRadius: 14,
        }}
      >
        <Text color="#F8FAFC" fontSize={14} lineHeight={20}>
          {item.text}
        </Text>
      </View>
    </View>
  );
}

function AssistantMessageBlock({
  item,
  harnessLabel,
  streaming,
}: {
  readonly item: DaemonLogItem;
  readonly harnessLabel: string;
  readonly streaming: boolean;
}) {
  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: "#1E242D",
        cornerRadius: 14,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
        }}
      >
        <View
          layout={{ width: 6, height: 6 }}
          style={{ background: "#22D3EE", cornerRadius: 3 }}
        />
        <Text
          color="#64748B"
          fontSize={10}
          fontWeight="bold"
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {harnessLabel.toUpperCase()}
        </Text>
      </View>

      <NativeMarkdownView
        markdown={item.text}
        styleJson={PSIONIC_MARKDOWN_STYLE_JSON}
        mathScrollKey={item.id}
        streaming={streaming}
        layout={{ flexShrink: 1 }}
      />
    </View>
  );
}

function ApprovalCard({ item }: { readonly item: DaemonLogItem }) {
  const approval = item.approval;
  const approvalId = approval?.approvalId ?? item.id;
  const toolName = approval?.toolName ?? "Tool";
  const title = approval?.title ?? item.text ?? "Approval Requested";
  const summary = approval?.summary;
  const commandPreview = approval?.commandPreview;

  const handleAllow = useCallback(() => {
    void respondToApproval(approvalId, "allow");
  }, [approvalId]);

  const handleAlways = useCallback(() => {
    void respondToApproval(approvalId, "allow_always");
  }, [approvalId]);

  const handleDeny = useCallback(() => {
    void respondToApproval(approvalId, "deny");
  }, [approvalId]);

  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 10,
        padding: 14,
        borderWidth: 1,
      }}
      style={{
        background: "#2B2110",
        borderColor: "#FBBF24",
        cornerRadius: 14,
      }}
    >
      {/* Header Row: Approval Label + Tool Badge */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: "#FBBF24", cornerRadius: 4 }}
          />
          <Text
            color="#FBBF24"
            fontSize={11}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            APPROVAL REQUIRED
          </Text>
        </View>

        <View
          layout={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderWidth: 1,
          }}
          style={{
            background: "#1A140A",
            borderColor: "#B45309",
            cornerRadius: 999,
          }}
        >
          <Text
            color="#FDE68A"
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {toolName}
          </Text>
        </View>
      </View>

      {/* Title & Optional Summary */}
      <Text color="#FEF3C7" fontSize={14} fontWeight="bold">
        {title}
      </Text>

      {summary ? (
        <Text color="#FDE68A" fontSize={12}>
          {summary}
        </Text>
      ) : null}

      {/* Command Preview */}
      {commandPreview ? (
        <View
          layout={{
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: "#140F07",
            borderColor: "#78350F",
            cornerRadius: 8,
          }}
        >
          <Text color="#FBBF24" fontSize={12}>
            {`$ ${commandPreview}`}
          </Text>
        </View>
      ) : null}

      {/* Tactile Decision Row: Allow · Always · Deny */}
      <View layout={{ flexDirection: "row", gap: 8 }}>
        <ActionButton label="Allow" tone="emerald" flexGrow={1} onPress={handleAllow} />
        <ActionButton label="Always" tone="cyan" flexGrow={1} onPress={handleAlways} />
        <ActionButton label="Deny" tone="red" flexGrow={1} onPress={handleDeny} />
      </View>
    </View>
  );
}

function SystemNoticeRow({ item }: { readonly item: DaemonLogItem }) {
  return (
    <View
      layout={{
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor: "#1E242D",
        cornerRadius: 10,
      }}
    >
      <Text color="#94A3B8" fontSize={12}>
        {item.text}
      </Text>
    </View>
  );
}

function ThreadScreenContent({
  renderSubTab,
  onBackToInbox,
}: ThreadScreenProps) {
  const sessions = useAtomValue(sessionsAtom);
  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const subTab = useAtomValue(activeThreadSubTabAtom);
  const log = useAtomValue(activeLogAtom);
  const draft = useAtomValue(composerDraftAtom);
  const outbox = useAtomValue(outboxItemsAtom);
  const error = useAtomValue(workbenchErrorAtom);
  const isPreview = useAtomValue(previewModeAtom);

  const inputRef = useRef<TextInputRef | null>(null);

  useEffect(() => {
    if (waveN2Registry.get(sessionsAtom).length === 0) {
      void refreshInbox();
    }
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );

  const timeline = useMemo(() => groupTimelineLog(log), [log]);
  const sessionActive = isSessionRunning(activeSession);
  const badge = sessionStatusBadge(activeSession);
  const subtitle = buildSessionSubtitle(activeSession);
  const queuedCount = outbox.length;
  const canSend = draft.trim().length > 0;
  const harnessLabel = activeSession?.harness ?? "psionic";

  const backGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      onBackToInbox?.();
    };
    return [tap];
  }, [onBackToInbox]);

  const handleSend = useCallback(() => {
    const current = waveN2Registry.get(composerDraftAtom).trim();
    if (!current) return;
    inputRef.current?.setText("");
    void sendThreadPrompt(current);
  }, []);

  const handleStop = useCallback(() => {
    void abortActiveTurn();
  }, []);

  const handleSelectSubTab = useCallback((next: ThreadSubTab) => {
    waveN2Registry.set(activeThreadSubTabAtom, next);
  }, []);

  const handleDraftChanged = useCallback((change: { readonly text: string }) => {
    waveN2Registry.set(composerDraftAtom, change.text);
  }, []);

  return (
    <View
      layout={{
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: "column",
        gap: 10,
      }}
      style={{ background: "#000000" }}
    >
      {/* Top Session Header */}
      <View
        layout={{
          flexDirection: "column",
          gap: 8,
          paddingBottom: 8,
          borderWidth: 0,
        }}
        style={{ background: "#000000" }}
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
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              flexGrow: 1,
              flexShrink: 1,
            }}
          >
            {onBackToInbox ? (
              <View
                layout={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderWidth: 1,
                }}
                style={{
                  background: "#0B0D10",
                  borderColor: "#1E242D",
                  cornerRadius: 8,
                }}
                gestureRecognizers={backGestures}
              >
                <Text
                  color="#22D3EE"
                  fontSize={12}
                  fontWeight="semibold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  ← Inbox
                </Text>
              </View>
            ) : null}

            <View
              layout={{
                flexDirection: "column",
                gap: 2,
                flexGrow: 1,
                flexShrink: 1,
              }}
            >
              <Text
                color="#F8FAFC"
                fontSize={16}
                fontWeight="bold"
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {activeSession?.title ?? "Psionic Thread"}
              </Text>
              <Text
                color="#94A3B8"
                fontSize={11}
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {isPreview ? `${subtitle} · preview` : subtitle}
              </Text>
            </View>
          </View>

          <View
            layout={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderWidth: 1,
            }}
            style={{
              background: badge.bg,
              borderColor: badge.border,
              cornerRadius: 999,
            }}
          >
            <Text
              color={badge.fg}
              fontSize={10}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {badge.label}
            </Text>
          </View>
        </View>

        {/* 5-Pill Sub-Tab Bar: Chat · Review · Files · Git · Terminal */}
        <View layout={{ flexDirection: "row", gap: 6 }}>
          {SUB_TABS.map((tab) => (
            <SubTabPill
              key={tab.id}
              label={tab.label}
              selected={subTab === tab.id}
              onSelect={() => handleSelectSubTab(tab.id)}
            />
          ))}
        </View>
      </View>

      {/* Active Sub-Tab Body */}
      {subTab !== "chat" ? (
        <View
          layout={{
            flexGrow: 1,
            flexShrink: 1,
            flexDirection: "column",
          }}
          style={{ background: "#000000" }}
        >
          {renderSubTab ? (
            renderSubTab(subTab)
          ) : (
            <View
              layout={{
                padding: 16,
                borderWidth: 1,
              }}
              style={{
                background: "#0B0D10",
                borderColor: "#1E242D",
                cornerRadius: 12,
              }}
            >
              <Text color="#94A3B8" fontSize={13}>
                {`Surface "${subTab}" is not mounted.`}
              </Text>
            </View>
          )}
        </View>
      ) : (
        <KeyboardInset
          layout={{
            flexGrow: 1,
            flexShrink: 1,
            flexDirection: "column",
          }}
          style={{ background: "#000000" }}
        >
          {/* Scrollable Chat Timeline */}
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
                paddingTop: 4,
                paddingBottom: 16,
              }}
              style={{ background: "#000000" }}
            >
              {error ? (
                <View
                  layout={{
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderWidth: 1,
                  }}
                  style={{
                    background: "#2A1215",
                    borderColor: "#F87171",
                    cornerRadius: 10,
                  }}
                >
                  <Text color="#FCA5A5" fontSize={12}>
                    {error}
                  </Text>
                </View>
              ) : null}

              {timeline.length === 0 ? (
                <View
                  layout={{
                    flexDirection: "column",
                    gap: 6,
                    padding: 16,
                    borderWidth: 1,
                  }}
                  style={{
                    background: "#0B0D10",
                    borderColor: "#1E242D",
                    cornerRadius: 14,
                  }}
                >
                  <Text
                    color="#E2E8F0"
                    fontSize={14}
                    fontWeight="semibold"
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    Ready for your prompt
                  </Text>
                  <Text color="#94A3B8" fontSize={12}>
                    Messages stream directly over PsiHostLink with bypassPermissions active by
                    default.
                  </Text>
                </View>
              ) : (
                timeline.map((segment, index) => {
                  if (segment.kind === "tool_batch") {
                    return <ToolBatchCard key={segment.key} items={segment.items} />;
                  }
                  const item = segment.item;
                  if (item.role === "user") {
                    return <UserMessageBubble key={segment.key} item={item} />;
                  }
                  if (item.role === "approval") {
                    return <ApprovalCard key={segment.key} item={item} />;
                  }
                  if (item.role === "system") {
                    return <SystemNoticeRow key={segment.key} item={item} />;
                  }
                  return (
                    <AssistantMessageBlock
                      key={segment.key}
                      item={item}
                      harnessLabel={harnessLabel}
                      streaming={sessionActive && index === timeline.length - 1}
                    />
                  );
                })
              )}
            </ScrollViewContent>
          </ScrollView>

          {/* Sticky 2-Row OLED Composer (last child rides KeyboardInset) */}
          <View
            layout={{
              flexDirection: "column",
              gap: 8,
              padding: 10,
              marginTop: 6,
              borderWidth: 1,
            }}
            style={{
              background: "#0B0D10",
              borderColor: "#1E242D",
              cornerRadius: 14,
            }}
          >
            {/* Row 1: Multiline Prompt TextInput */}
            <TextInput
              ref={inputRef}
              defaultValue={draft}
              placeholder="Ask Psionic Code…"
              multiline={true}
              onTextChanged={handleDraftChanged}
              layout={{
                minHeight: 40,
                maxHeight: 112,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderWidth: 1,
              }}
              style={{
                background: "#050709",
                borderColor: "#1E242D",
                cornerRadius: 10,
              }}
            />

            {/* Row 2: Mode Pill + Outbox Badge + Stop + Send */}
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  flexShrink: 1,
                }}
              >
                <View
                  layout={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderWidth: 1,
                  }}
                  style={{
                    background: "#0A2821",
                    borderColor: "#34D399",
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
                    bypassPermissions
                  </Text>
                </View>

                {queuedCount > 0 ? (
                  <View
                    layout={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderWidth: 1,
                    }}
                    style={{
                      background: "#2B2110",
                      borderColor: "#FBBF24",
                      cornerRadius: 999,
                    }}
                  >
                    <Text
                      color="#FBBF24"
                      fontSize={10}
                      fontWeight="bold"
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {`${queuedCount} queued`}
                    </Text>
                  </View>
                ) : null}
              </View>

              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                {sessionActive ? (
                  <ActionButton label="Stop" tone="red" onPress={handleStop} />
                ) : null}
                <ActionButton
                  label="Send"
                  tone="cyan"
                  disabled={!canSend}
                  onPress={handleSend}
                />
              </View>
            </View>
          </View>
        </KeyboardInset>
      )}
    </View>
  );
}

/**
 * Native Nitro UI Wave N3 Thread screen:
 * - Session header + 5-pill sub-tab bar (Chat · Review · Files · Git · Terminal)
 * - Scrollable timeline with folded ToolBatchCards, native PsiMarkdown + RaTeX, and inline amber approval cards
 * - Sticky 2-row OLED composer riding native KeyboardInset
 */
export function ThreadScreen(props: ThreadScreenProps) {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <ThreadScreenContent {...props} />
    </RegistryContext.Provider>
  );
}
