import { useCallback, useEffect, useMemo, useRef } from "react";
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
import type {
  DaemonSessionSummary,
  SessionAttentionShelf,
} from "../../runtime/daemonApi.ts";
import {
  outboxItemsAtom,
  pairedHostsAtom,
  pushStatusAtom,
  waveN2Registry,
} from "../../state/atoms.ts";
import {
  activeSessionIdAtom,
  createNewSession,
  inboxHarnessFilterAtom,
  inboxSearchQueryAtom,
  openSession,
  previewModeAtom,
  refreshInbox,
  sessionsAtom,
  workbenchErrorAtom,
  workbenchLoadingAtom,
} from "../../state/workbenchAtoms.ts";

export interface InboxScreenProps {
  readonly onOpenSession: (sessionId: string) => void;
  readonly onOpenHosts: () => void;
}

interface HarnessChipOption {
  readonly id: string;
  readonly label: string;
}

const HARNESS_FILTERS: ReadonlyArray<HarnessChipOption> = [
  { id: "all", label: "All" },
  { id: "psionic", label: "Psionic" },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "cursor", label: "Cursor" },
  { id: "opencode", label: "OpenCode" },
  { id: "gemini", label: "Gemini" },
  { id: "amp", label: "Amp" },
  { id: "droid", label: "Droid" },
];

interface ShelfMeta {
  readonly key: SessionAttentionShelf;
  readonly title: string;
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
}

const SHELF_META: ReadonlyArray<ShelfMeta> = [
  {
    key: "needs_input",
    title: "Needs Input",
    fg: "#FBBF24",
    bg: "#271E08",
    border: "#B45309",
  },
  {
    key: "active",
    title: "Active",
    fg: "#22D3EE",
    bg: "#0E2936",
    border: "#0891B2",
  },
  {
    key: "settled",
    title: "Settled",
    fg: "#94A3B8",
    bg: "#141820",
    border: "#1E242D",
  },
];

function harnessBadgePalette(harness: string): {
  readonly label: string;
  readonly fg: string;
  readonly bg: string;
  readonly border: string;
} {
  const key = harness.toLowerCase();
  if (key.includes("psionic")) {
    return { label: "PSIONIC", fg: "#22D3EE", bg: "#0A1E28", border: "#164E63" };
  }
  if (key.includes("claude")) {
    return { label: "CLAUDE", fg: "#FBBF24", bg: "#261B0A", border: "#78350F" };
  }
  if (key.includes("codex")) {
    return { label: "CODEX", fg: "#34D399", bg: "#0A2821", border: "#065F46" };
  }
  if (key.includes("cursor")) {
    return { label: "CURSOR", fg: "#93C5FD", bg: "#0D1B2E", border: "#1E3A5F" };
  }
  if (key.includes("opencode")) {
    return { label: "OPENCODE", fg: "#C4B5FD", bg: "#1A1330", border: "#4C1D95" };
  }
  if (key.includes("gemini")) {
    return { label: "GEMINI", fg: "#67E8F9", bg: "#0A2229", border: "#155E75" };
  }
  if (key.includes("amp")) {
    return { label: "AMP", fg: "#F9A8D4", bg: "#261020", border: "#831843" };
  }
  if (key.includes("droid")) {
    return { label: "DROID", fg: "#A7F3D0", bg: "#0B241E", border: "#047857" };
  }
  return {
    label: harness.toUpperCase() || "AGENT",
    fg: "#CBD5E1",
    bg: "#141820",
    border: "#1E242D",
  };
}

function formatRelativeAge(updatedAtMs: number): string {
  const deltaSec = Math.max(0, Math.floor((Date.now() - updatedAtMs) / 1000));
  if (deltaSec < 60) return `${deltaSec}s`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m`;
  const deltaHr = Math.floor(deltaMin / 60);
  if (deltaHr < 24) return `${deltaHr}h`;
  return `${Math.floor(deltaHr / 24)}d`;
}

function resolveShelf(session: DaemonSessionSummary): SessionAttentionShelf {
  if (session.pendingApprovalCount > 0 || session.shelf === "needs_input") {
    return "needs_input";
  }
  if (session.shelf === "active") {
    return "active";
  }
  return "settled";
}

function matchesHarness(session: DaemonSessionSummary, filter: string): boolean {
  if (filter === "all") return true;
  const h = session.harness.toLowerCase();
  return h === filter || h.includes(filter);
}

function matchesQuery(session: DaemonSessionSummary, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (q.length === 0) return true;
  const haystack = [
    session.title,
    session.harness,
    session.model ?? "",
    session.branch ?? "",
    session.workspacePath ?? "",
    session.preview ?? "",
    session.id,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

interface ActionButtonProps {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "amber" | "neutral";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

function ActionButton({
  label,
  tone,
  disabled = false,
  onPress,
}: ActionButtonProps) {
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
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderWidth: 1,
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 8,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text color={palette.fg} fontSize={12} fontWeight="semibold" numberOfLines={1} iosRenderer="core-text">
        {label}
      </Text>
    </View>
  );
}

function HarnessChip({
  option,
  selected,
  onSelect,
}: {
  readonly option: HarnessChipOption;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onSelect(option.id);
    return [tap];
  }, [onSelect, option.id]);

  return (
    <View
      layout={{
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 12,
        paddingVertical: 6,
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
        fontSize={12}
        fontWeight={selected ? "semibold" : "medium"}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {option.label}
      </Text>
    </View>
  );
}

function SessionCard({
  session,
  isActive,
  onSelect,
}: {
  readonly session: DaemonSessionSummary;
  readonly isActive: boolean;
  readonly onSelect: (sessionId: string) => void;
}) {
  const harnessBadge = harnessBadgePalette(session.harness);
  const ageLabel = formatRelativeAge(session.updatedAtMs);
  const locationLine = [session.branch, session.workspacePath]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" · ");

  const cardGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      onSelect(session.id);
    };
    return [tap];
  }, [onSelect, session.id]);

  const borderColor = isActive
    ? "#22D3EE"
    : session.pendingApprovalCount > 0
      ? "#92400E"
      : "#1E242D";

  return (
    <View
      layout={{
        flexDirection: "column",
        gap: 8,
        padding: 13,
        borderWidth: 1,
      }}
      style={{
        background: "#0B0D10",
        borderColor,
        cornerRadius: 14,
      }}
      gestureRecognizers={cardGestures}
    >
      {/* Top Row: Title + Harness Pill + Age */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text
          color="#F8FAFC"
          fontSize={14}
          fontWeight="bold"
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
          layout={{ flexGrow: 1, flexShrink: 1 }}
        >
          {session.title}
        </Text>

        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            layout={{ paddingHorizontal: 7, paddingVertical: 2, borderWidth: 1 }}
            style={{
              background: harnessBadge.bg,
              borderColor: harnessBadge.border,
              cornerRadius: 999,
            }}
          >
            <Text color={harnessBadge.fg} fontSize={9} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
              {harnessBadge.label}
            </Text>
          </View>
          <Text color="#64748B" fontSize={11} numberOfLines={1} iosRenderer="core-text">
            {ageLabel}
          </Text>
        </View>
      </View>

      {/* Branch / Workspace Path */}
      {locationLine.length > 0 ? (
        <Text
          color="#94A3B8"
          fontSize={12}
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
        >
          {locationLine}
        </Text>
      ) : null}

      {/* Preview Snippet (2 lines — never core-text) */}
      {session.preview ? (
        <Text
          color="#CBD5E1"
          fontSize={12}
          lineHeight={17}
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {session.preview}
        </Text>
      ) : null}

      {/* Bottom Metadata: Pending Approval Amber Badge + Model / Active Indicator */}
      {session.pendingApprovalCount > 0 || session.model || isActive ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginTop: 2,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {session.pendingApprovalCount > 0 ? (
              <View
                layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
                style={{
                  background: "#271E08",
                  borderColor: "#B45309",
                  cornerRadius: 999,
                }}
              >
                <Text color="#FBBF24" fontSize={10} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
                  {`${session.pendingApprovalCount} PENDING APPROVAL${session.pendingApprovalCount === 1 ? "" : "S"}`}
                </Text>
              </View>
            ) : null}

            {isActive ? (
              <View
                layout={{ paddingHorizontal: 7, paddingVertical: 3, borderWidth: 1 }}
                style={{
                  background: "#0E2936",
                  borderColor: "#0891B2",
                  cornerRadius: 999,
                }}
              >
                <Text color="#22D3EE" fontSize={10} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
                  OPEN
                </Text>
              </View>
            ) : null}
          </View>

          {session.model ? (
            <Text
              color="#64748B"
              fontSize={11}
              numberOfLines={1}
              ellipsizeMode="tail"
              iosRenderer="core-text"
              layout={{ flexShrink: 1 }}
            >
              {session.model}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function InboxScreenContent({ onOpenSession, onOpenHosts }: InboxScreenProps) {
  const sessions = useAtomValue(sessionsAtom);
  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const harnessFilter = useAtomValue(inboxHarnessFilterAtom);
  const searchQuery = useAtomValue(inboxSearchQueryAtom);
  const isLoading = useAtomValue(workbenchLoadingAtom);
  const error = useAtomValue(workbenchErrorAtom);
  const isPreview = useAtomValue(previewModeAtom);
  const pairedHosts = useAtomValue(pairedHostsAtom);
  const outboxItems = useAtomValue(outboxItemsAtom);
  const pushStatus = useAtomValue(pushStatusAtom);

  const searchInputRef = useRef<TextInputRef | null>(null);

  useEffect(() => {
    void refreshInbox();
  }, []);

  const handleOpenSession = useCallback(
    (sessionId: string) => {
      void openSession(sessionId);
      onOpenSession(sessionId);
    },
    [onOpenSession],
  );

  const handleCreateSession = useCallback(() => {
    void createNewSession().then((id) => {
      if (id) {
        onOpenSession(id);
      }
    });
  }, [onOpenSession]);

  const handleRefresh = useCallback(() => {
    void refreshInbox();
  }, []);

  const handleSelectHarness = useCallback((id: string) => {
    waveN2Registry.set(inboxHarnessFilterAtom, id);
  }, []);

  const handleResetFilters = useCallback(() => {
    waveN2Registry.set(inboxHarnessFilterAtom, "all");
    waveN2Registry.set(inboxSearchQueryAtom, "");
    searchInputRef.current?.setText("");
  }, []);

  const groupedShelves = useMemo(() => {
    const filtered = sessions
      .filter((s) => matchesHarness(s, harnessFilter) && matchesQuery(s, searchQuery))
      .slice()
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

    const buckets: Record<SessionAttentionShelf, DaemonSessionSummary[]> = {
      needs_input: [],
      active: [],
      settled: [],
    };
    for (const session of filtered) {
      buckets[resolveShelf(session)].push(session);
    }
    return {
      totalFiltered: filtered.length,
      buckets,
    };
  }, [sessions, harnessFilter, searchQuery]);

  const statusLine = `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"} · ${isPreview ? "Preview" : "Live"} · ${pairedHosts.length} paired ${pairedHosts.length === 1 ? "host" : "hosts"}`;
  const fingerprint =
    pushStatus && pushStatus.keyFingerprint.length > 0
      ? pushStatus.keyFingerprint
      : "Pending P-256 key";
  const hasActiveFilters = harnessFilter !== "all" || searchQuery.trim().length > 0;

  return (
    <ScrollView
      showsVerticalScrollIndicator={true}
      contentInsetAdjustmentBehavior="never"
      layout={{ flexGrow: 1 }}
      style={{ background: "#000000" }}
    >
      <ScrollViewContent
        layout={{
          flexDirection: "column",
          gap: 14,
          paddingHorizontal: 4,
          paddingTop: 4,
          paddingBottom: 24,
        }}
        style={{ background: "#000000" }}
      >
        {/* Screen Header */}
        <View layout={{ flexDirection: "column", gap: 10 }}>
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "column", gap: 2, flexShrink: 1 }}>
              <Text color="#F8FAFC" fontSize={24} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
                Psionic Code
              </Text>
              <Text
                color="#94A3B8"
                fontSize={12}
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {statusLine}
              </Text>
            </View>

            <ActionButton
              label={`Hosts · ${pairedHosts.length}`}
              tone={pairedHosts.length > 0 ? "emerald" : "neutral"}
              onPress={onOpenHosts}
            />
          </View>

          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ActionButton
              label="+ New"
              tone="cyan"
              onPress={handleCreateSession}
            />
            <ActionButton
              label={isLoading ? "Refreshing…" : "Refresh"}
              tone="neutral"
              disabled={isLoading}
              onPress={handleRefresh}
            />
          </View>
        </View>

        {/* Instant Search Input */}
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TextInput
            ref={searchInputRef}
            defaultValue={searchQuery}
            placeholder="Search sessions, branches, workspaces…"
            verbatim={true}
            multiline={false}
            onTextChanged={(e) => {
              waveN2Registry.set(inboxSearchQueryAtom, e.text);
            }}
            layout={{
              flexGrow: 1,
              flexShrink: 1,
              minHeight: 42,
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderWidth: 1,
            }}
            style={{
              background: "#0B0D10",
              borderColor: "#1E242D",
              cornerRadius: 10,
            }}
          />
          {searchQuery.length > 0 ? (
            <ActionButton
              label="Clear"
              tone="neutral"
              onPress={() => {
                waveN2Registry.set(inboxSearchQueryAtom, "");
                searchInputRef.current?.setText("");
              }}
            />
          ) : null}
        </View>

        {/* Horizontal Harness Filter Chip Row */}
        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          layout={{ flex: 0, flexDirection: "row", height: 34 }}
          style={{ background: "#000000" }}
        >
          <ScrollViewContent
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
            }}
            style={{ background: "#000000" }}
          >
            {HARNESS_FILTERS.map((option) => (
              <HarnessChip
                key={option.id}
                option={option}
                selected={harnessFilter === option.id}
                onSelect={handleSelectHarness}
              />
            ))}
          </ScrollViewContent>
        </ScrollView>

        {/* Error Banner */}
        {error ? (
          <View
            layout={{
              padding: 11,
              borderWidth: 1,
            }}
            style={{
              background: "#1B0B0E",
              borderColor: "#7F1D1D",
              cornerRadius: 10,
            }}
          >
            <Text color="#FCA5A5" fontSize={12} numberOfLines={2}>
              {error}
            </Text>
          </View>
        ) : null}

        {/* 3 Attention Shelves (render only non-empty shelves) */}
        {groupedShelves.totalFiltered === 0 ? (
          <View
            layout={{
              flexDirection: "column",
              gap: 10,
              padding: 16,
              borderWidth: 1,
            }}
            style={{
              background: "#0B0D10",
              borderColor: "#1E242D",
              cornerRadius: 14,
            }}
          >
            <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
              {hasActiveFilters ? "No matching sessions" : "No sessions yet"}
            </Text>
            <Text color="#94A3B8" fontSize={12}>
              {hasActiveFilters
                ? "Try clearing your search query or switching the harness filter back to All."
                : "Start a new Psionic Code thread or pair a host to stream active sessions."}
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              {hasActiveFilters ? (
                <ActionButton
                  label="Reset Filters"
                  tone="cyan"
                  onPress={handleResetFilters}
                />
              ) : (
                <ActionButton
                  label="+ New Session"
                  tone="cyan"
                  onPress={handleCreateSession}
                />
              )}
            </View>
          </View>
        ) : (
          SHELF_META.map((shelf) => {
            const items = groupedShelves.buckets[shelf.key];
            if (items.length === 0) return null;
            return (
              <View key={shelf.key} layout={{ flexDirection: "column", gap: 10 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text color="#E2E8F0" fontSize={14} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
                      {shelf.title}
                    </Text>
                    <View
                      layout={{ paddingHorizontal: 8, paddingVertical: 2, borderWidth: 1 }}
                      style={{
                        background: shelf.bg,
                        borderColor: shelf.border,
                        cornerRadius: 999,
                      }}
                    >
                      <Text color={shelf.fg} fontSize={10} fontWeight="bold" numberOfLines={1} iosRenderer="core-text">
                        {String(items.length)}
                      </Text>
                    </View>
                  </View>
                </View>

                {items.map((session) => (
                  <SessionCard
                    key={session.id}
                    session={session}
                    isActive={activeSessionId === session.id}
                    onSelect={handleOpenSession}
                  />
                ))}
              </View>
            );
          })
        )}

        {/* Compact Bottom Footer Banner: E2EE Push + Durable Outbox + Preview/Live CTA */}
        <View
          layout={{
            flexDirection: "column",
            gap: 8,
            padding: 13,
            marginTop: 4,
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
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View
                layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
                style={{
                  background: isPreview ? "#271E08" : "#0A2821",
                  borderColor: isPreview ? "#B45309" : "#10B981",
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={isPreview ? "#FBBF24" : "#34D399"}
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {isPreview ? "PREVIEW" : "LIVE"}
                </Text>
              </View>

              <Text color="#CBD5E1" fontSize={12} fontWeight="medium" numberOfLines={1} iosRenderer="core-text">
                {`Outbox: ${outboxItems.length} queued`}
              </Text>
            </View>

            {isPreview ? (
              <ActionButton
                label="Pair a Host →"
                tone="cyan"
                onPress={onOpenHosts}
              />
            ) : null}
          </View>

          <Text
            color="#64748B"
            fontSize={11}
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
          >
            {`E2EE Push: ${fingerprint}`}
          </Text>
        </View>
      </ScrollViewContent>
    </ScrollView>
  );
}

/**
 * Wave N3 Native Nitro UI Inbox screen: attention shelves, 8-harness filter bar,
 * instant search, and E2EE Push / Durable Outbox status footer.
 */
export function InboxScreen(props: InboxScreenProps) {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <InboxScreenContent {...props} />
    </RegistryContext.Provider>
  );
}
