import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { AntigravityOAuthCard } from "../components/AntigravityCards.tsx";
import { AntigravitySessionRow } from "../components/antigravity/AntigravitySessionRow.tsx";
import type {
  AntigravityExecutionMode,
  AntigravityTransportKind,
} from "../host/antigravityClient.ts";
import type { PairedHostRecord } from "../host/hostClient.ts";
import { useAntigravityScreenController } from "../host/useAntigravityScreenController.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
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

/**
 * Calm, flat Antigravity thread list matching `HomeScreen` (`docs/DESIGN_GUIDE.md` Blueprint B):
 * - 3-slot header ONLY: `[<]` | `Antigravity` | `[+]`
 * - Tapping `+` opens a bare, calm new chat screen immediately
 * - Flat hairline-separated 2-line rows (`ScrollView` ONLY)
 */
export function AntigravityScreen(props: AntigravityScreenProps) {
  const safeArea = useSafeAreaInsets();
  const ctrl = useAntigravityScreenController({
    host: props.host,
    directBridgeUrl: props.directBridgeUrl,
    onOpenThread: props.onOpenThread,
  });

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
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
          onPress={ctrl.handleNewChat}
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

      {ctrl.sessions.length > 0 ? (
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
              onTextChanged={(ev) => ctrl.setSearchQuery(ev.text)}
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
          {ctrl.endpoint && ctrl.status && ctrl.status.authStatus === "unauthenticated" ? (
            <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.md }}>
              <AntigravityOAuthCard
                authorizationUrl={ctrl.oauthUrl}
                requiresCodePaste={ctrl.oauthRequiresCode}
                busy={ctrl.oauthBusy}
                notice={ctrl.oauthNotice}
                onStartLogin={() => void ctrl.handleStartOAuth()}
                onSubmitCode={(code) => void ctrl.handleSubmitOAuthCode(code)}
              />
            </View>
          ) : null}

          {ctrl.error && ctrl.sessions.length === 0 ? (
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
                {ctrl.error}
              </Text>
              <Button
                label="Retry"
                variant="primary"
                size="md"
                onPress={() => void ctrl.loadAll()}
              />
            </View>
          ) : ctrl.filteredSessions.length === 0 ? (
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
                {ctrl.loading ? "Loading…" : "No chats yet."}
              </Text>
              {!ctrl.loading ? (
                <Button
                  label="Start a chat"
                  variant="primary"
                  size="md"
                  onPress={ctrl.handleNewChat}
                />
              ) : null}
            </View>
          ) : (
            <View>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              {ctrl.filteredSessions.map((session) => (
                <AntigravitySessionRow
                  key={session.sessionId}
                  session={session}
                  onPress={ctrl.handleSelectSession}
                />
              ))}
            </View>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
