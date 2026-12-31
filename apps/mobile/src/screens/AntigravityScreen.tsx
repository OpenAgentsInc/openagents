import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { AntigravityOAuthCard } from "../components/AntigravityCards.tsx";
import {
  discoverAntigravityEndpoint,
  listAntigravitySessions,
  startAntigravityOAuthLogin,
  submitAntigravityOAuthCode,
  type AntigravityEndpoint,
  type AntigravityExecutionMode,
  type AntigravitySessionSummary,
  type AntigravityStatus,
  type AntigravityTransportKind,
} from "../host/antigravityClient.ts";
import type { PairedHostRecord } from "../host/hostClient.ts";
import { formatShortCwd, formatShortModel } from "../host/shared.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { DiffStatBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface AntigravityScreenProps {
  readonly host: PairedHostRecord | null;
  readonly directBridgeUrl?: string;
  readonly onBack: () => void;
  readonly onOpenThread: (params: {
    readonly sessionId: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly model?: string;
    readonly mode?: AntigravityExecutionMode;
    readonly bridgeUrl?: string;
    readonly transport?: AntigravityTransportKind;
    readonly initialPrompt?: string;
  }) => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

/**
 * Calm, flat Antigravity thread list matching `HomeScreen` (`docs/DESIGN_GUIDE.md` Blueprint B):
 * - 3-slot header ONLY: `[<]` | `Antigravity` | `[+]`
 * - Tapping `+` opens a bare, calm new chat screen immediately (zero New Task form!)
 * - Flat hairline-separated 2-line rows (`ScrollView` ONLY)
 */
export function AntigravityScreen(props: AntigravityScreenProps) {
  const safeArea = useSafeAreaInsets();
  const [endpoint, setEndpoint] = useState<AntigravityEndpoint | null>(null);
  const [status, setStatus] = useState<AntigravityStatus | null>(null);
  const [sessions, setSessions] = useState<ReadonlyArray<AntigravitySessionSummary>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Remote Google OAuth state (shown only if unauthenticated)
  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [oauthFlowId, setOauthFlowId] = useState<string | null>(null);
  const [oauthRequiresCode, setOauthRequiresCode] = useState(false);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const disc = await discoverAntigravityEndpoint({
      host: props.host,
      directBridgeUrl: props.directBridgeUrl || null,
    });
    if (!disc.ok || !disc.endpoint) {
      setEndpoint(null);
      setStatus(null);
      setSessions([]);
      setError(disc.error ?? "No Antigravity host found.");
      setLoading(false);
      return;
    }

    setEndpoint(disc.endpoint);
    setStatus(disc.status);
    try {
      const list = await listAntigravitySessions(disc.endpoint, { limit: 80 });
      setSessions(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to list Antigravity conversations.");
    }
    setLoading(false);
  }, [props.directBridgeUrl, props.host]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleStartOAuth = useCallback(async () => {
    if (!endpoint) return;
    setOauthBusy(true);
    const res = await startAntigravityOAuthLogin(endpoint);
    setOauthUrl(res.authorizationUrl);
    setOauthFlowId(res.flowId);
    setOauthRequiresCode(res.requiresCodePaste);
    setOauthNotice(res.message);
    setOauthBusy(false);
  }, [endpoint]);

  const handleSubmitOAuthCode = useCallback(
    async (code: string) => {
      if (!endpoint) return;
      setOauthBusy(true);
      const res = await submitAntigravityOAuthCode(endpoint, code, oauthFlowId);
      setOauthBusy(false);
      if (res.ok) {
        setOauthUrl(null);
        setOauthNotice("Google log-in verified.");
        await loadAll();
      } else {
        setOauthNotice(res.error ?? "Code verification failed.");
      }
    },
    [endpoint, oauthFlowId, loadAll],
  );

  const handleNewChat = useCallback(() => {
    triggerHaptic("light");
    const defaultCwd = sessions[0]?.cwd ?? "";
    props.onOpenThread({
      sessionId: "__new__",
      title: "",
      cwd: defaultCwd,
      model: status?.defaultModel ?? "gemini-4-neon",
      mode: status?.defaultMode ?? "auto",
      bridgeUrl: endpoint?.baseUrl,
      transport: endpoint?.transport,
    });
  }, [endpoint, props, sessions, status]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q),
    );
  }, [sessions, searchQuery]);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Clean 3-Slot Header: [<]  Antigravity  [+] */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(54, safeArea.top + SPACING.xs),
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
      >
        <BackButton onPress={props.onBack} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Antigravity
        </Text>
        <Pressable
          onPress={handleNewChat}
          accessibilityTitle="New Antigravity chat"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="plus" size={22} color={THEME.inkPrimary} />
        </Pressable>
      </View>

      {/* Quiet Search Input */}
      {sessions.length > 0 ? (
        <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.sm }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: SPACING.xs,
              height: 40,
              paddingHorizontal: SPACING.sm,
            }}
            style={{
              background: THEME.surface1,
              cornerRadius: RADIUS.container,
            }}
          >
            <Icon name="magnifyingglass" size={14} color={THEME.inkMuted} />
            <TextInput
              placeholder="Search chats"
              verbatim={true}
              defaultValue=""
              onTextChanged={(ev) => setSearchQuery(ev.text)}
              layout={{ flex: 1, height: 32 }}
            />
          </View>
        </View>
      ) : null}

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingBottom: Math.max(SPACING.xxl, safeArea.bottom + SPACING.lg),
          }}
        >
          {/* OAuth card only when actually unauthenticated */}
          {endpoint && status && status.authStatus === "unauthenticated" ? (
            <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.md }}>
              <AntigravityOAuthCard
                authorizationUrl={oauthUrl}
                requiresCodePaste={oauthRequiresCode}
                busy={oauthBusy}
                notice={oauthNotice}
                onStartLogin={() => void handleStartOAuth()}
                onSubmitCode={(code) => void handleSubmitOAuthCode(code)}
              />
            </View>
          ) : null}

          {error && sessions.length === 0 ? (
            <View
              layout={{
                paddingHorizontal: SCREEN_MARGIN.entry,
                paddingTop: SPACING.xxxl,
                alignItems: "center",
                gap: SPACING.md,
              }}
            >
              <Text
                color={THEME.inkPrimary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={18}
                textAlign="center"
              >
                Antigravity offline
              </Text>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={14}
                lineHeight={21}
                textAlign="center"
              >
                {error}
              </Text>
              <Button
                label="Retry"
                variant="primary"
                size="md"
                onPress={() => void loadAll()}
              />
            </View>
          ) : filteredSessions.length === 0 ? (
            <View
              layout={{
                paddingHorizontal: SCREEN_MARGIN.entry,
                paddingTop: SPACING.xxxl,
                alignItems: "center",
                gap: SPACING.md,
              }}
            >
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={15}
                textAlign="center"
              >
                {loading ? "Loading…" : "No chats yet."}
              </Text>
              {!loading ? (
                <Button
                  label="Start a chat"
                  variant="primary"
                  size="md"
                  onPress={handleNewChat}
                />
              ) : null}
            </View>
          ) : (
            <View>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              {filteredSessions.map((session) => {
                const needsAction =
                  session.pendingApprovalCount > 0 ||
                  session.status === "waiting_approval" ||
                  session.status === "waiting_input";
                const isRunning = session.status === "running";
                return (
                  <View key={session.sessionId}>
                    <Pressable
                      onPress={() => {
                        triggerHaptic("light");
                        props.onOpenThread({
                          sessionId: session.sessionId,
                          title: session.title,
                          cwd: session.cwd,
                          model: session.model,
                          mode: session.mode,
                          bridgeUrl: endpoint?.baseUrl,
                          transport: endpoint?.transport,
                        });
                      }}
                      layout={{
                        paddingHorizontal: SCREEN_MARGIN.feed,
                        paddingVertical: SPACING.sm,
                        gap: SPACING.xxs,
                      }}
                    >
                      <View
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACING.sm,
                        }}
                      >
                        <View
                          layout={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: SPACING.xs,
                            flex: 1,
                          }}
                        >
                          {needsAction || isRunning ? (
                            <View
                              layout={{ width: 6, height: 6 }}
                              style={{
                                background: needsAction ? THEME.warn : THEME.accent,
                                cornerRadius: RADIUS.pill,
                              }}
                            />
                          ) : null}
                          <Text
                            color={THEME.inkPrimary}
                            font={PSIONIC_FONTS.sans.medium}
                            fontSize={16}
                            numberOfLines={1}
                            iosRenderer="core-text"
                            layout={{ flex: 1 }}
                          >
                            {session.title}
                          </Text>
                        </View>
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.sans.regular}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {formatRelativeTime(session.updatedAt)}
                        </Text>
                      </View>

                      <View
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: SPACING.sm,
                        }}
                      >
                        <Text
                          color={THEME.inkSecondary}
                          font={PSIONIC_FONTS.sans.regular}
                          fontSize={14}
                          numberOfLines={1}
                          iosRenderer="core-text"
                          layout={{ flex: 1 }}
                        >
                          {`${formatShortCwd(session.cwd)} · ${formatShortModel(session.model)}`}
                        </Text>
                        {session.totalAdditions !== undefined &&
                        session.totalDeletions !== undefined ? (
                          <DiffStatBadge
                            additions={session.totalAdditions}
                            deletions={session.totalDeletions}
                          />
                        ) : null}
                      </View>
                    </Pressable>
                    <View
                      layout={{ height: 1, marginLeft: SCREEN_MARGIN.feed }}
                      style={{ background: THEME.separator }}
                    />
                  </View>
                );
              })}
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
