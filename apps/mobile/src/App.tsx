import { type ComponentType, useEffect, useMemo, useState } from "react";
import { OABridge } from "app-oabridge";
import { OAPush } from "app-oapush";
import { Platform } from "nitro-ui-core";
import {
  createStackNavigator,
  NavigationContainer,
  useNavigation,
  useRoute,
  type StackNavigationProp,
} from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import type { DiffFileModel } from "./components/DiffView.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { NotificationPrimingSheet } from "./components/NotificationPrimingSheet.tsx";
import { AppSessionProvider, useAppSessions } from "./host/appSessionContext.tsx";
import { setCloudLocalOnlyMode } from "./host/cloudAccount.ts";
import { loadHostCatalog, togglePsionicPlugin } from "./host/hostClient.ts";
import {
  enableNotificationsAndRegisterHosts,
  normalizePermissionStatus,
  parseNotificationDeepLink,
  type PushPermissionStatus,
} from "./host/pushNotifications.ts";
import { AccountCreditsSheet } from "./screens/AccountCreditsSheet.tsx";
import { AntigravityScreen } from "./screens/AntigravityScreen.tsx";
import { AntigravityThreadScreen } from "./screens/AntigravityThreadScreen.tsx";
import { ChatThreadScreen } from "./screens/ChatThreadScreen.tsx";
import { CloudAgentThreadScreen } from "./screens/CloudAgentThreadScreen.tsx";
import { ComponentLibraryScreen } from "./screens/ComponentLibraryScreen.tsx";
import { ConnectAppsSheet } from "./screens/ConnectAppsSheet.tsx";
import { CreateAgentSheet } from "./screens/CreateAgentSheet.tsx";
import { DeveloperSettingsScreen } from "./screens/DeveloperSettingsScreen.tsx";
import { HomeScreen } from "./screens/HomeScreen.tsx";
import { NewChatScreen, type NewChatRunMode } from "./screens/NewChatScreen.tsx";
import {
  PsionicSettingsScreen,
  type PsionicSettingsTab,
} from "./screens/PsionicSettingsScreen.tsx";
import { RoutinesScreen } from "./screens/RoutinesScreen.tsx";
import { SessionDiffsScreen } from "./screens/SessionDiffsScreen.tsx";
import { WalletScreen } from "./screens/WalletScreen.tsx";
import type { AntigravityExecutionMode, AntigravityTransportKind } from "./host/antigravityClient.ts";
import { sendSessionPrompt } from "./host/hostClient.ts";
import { Button } from "./ui/Button.tsx";
import { THEME } from "./ui/theme.ts";

type AppRoutes = {
  Home: undefined;
  NewChat: { readonly initialMode?: NewChatRunMode } | undefined;
  Chat: { readonly sessionId: string; readonly initialPrompt?: string };
  Diffs: { readonly title: string; readonly files: ReadonlyArray<DiffFileModel> };
  PsionicSettings: { readonly sessionId?: string; readonly initialTab?: PsionicSettingsTab };
  DevSettings: undefined;
  ComponentLibrary: undefined;
  ConnectApps: undefined;
  Account: undefined;
  Welcome: undefined;
  Notifications: undefined;
  CreateAgent: undefined;
  Routines: undefined;
  Wallet: undefined;
  CloudAgentThread: { readonly agentId: string; readonly name?: string };
  Antigravity: undefined;
  AntigravityThread: {
    readonly sessionId: string;
    readonly title?: string;
    readonly cwd?: string;
    readonly model?: string;
    readonly mode?: AntigravityExecutionMode;
    readonly bridgeUrl?: string;
    readonly transport?: AntigravityTransportKind;
    readonly initialPrompt?: string;
  };
};

const Stack = createStackNavigator<AppRoutes>();

function HomeRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Home">>();

  useEffect(() => {
    const consumeDeepLink = () => {
      let raw: string | undefined;
      try {
        raw = OABridge.readDocumentFileSync("oa-pending-deep-link.txt")?.trim();
      } catch {
        return;
      }
      if (!raw) return;
      try {
        OABridge.writeDocumentFile("oa-pending-deep-link.txt", "");
      } catch {
        // ignore clear error
      }
      const sessionRoute = parseNotificationDeepLink(raw);
      if (sessionRoute) {
        navigation.navigate("Chat", { sessionId: sessionRoute.sessionId });
        return;
      }
      const lower = raw.toLowerCase();
      if (lower.startsWith("openagents://new")) {
        const mode: NewChatRunMode | undefined = lower.includes("mode=cloud")
          ? "cloud"
          : lower.includes("mode=local")
            ? "local"
            : undefined;
        navigation.navigate("NewChat", mode ? { initialMode: mode } : undefined);
        return;
      }
      if (lower.startsWith("openagents://antigravity")) {
        navigation.navigate("Antigravity");
      }
    };

    consumeDeepLink();
    const timer = setInterval(consumeDeepLink, 600);
    return () => clearInterval(timer);
  }, [navigation]);

  return (
    <HomeScreen
      onOpenChat={(sessionId) => navigation.navigate("Chat", { sessionId })}
      onNewChat={(initialMode) => navigation.navigate("NewChat", { initialMode })}
      onOpenDevSettings={() => navigation.navigate("DevSettings")}
      onOpenPsionicSettings={(initialTab) =>
        navigation.navigate("PsionicSettings", { initialTab: initialTab ?? "Session" })
      }
      onOpenAccount={() => navigation.navigate("Account")}
      onOpenConnectApps={() => navigation.navigate("ConnectApps")}
      onOpenCreateAgent={() => navigation.navigate("CreateAgent")}
      onOpenRoutines={() => navigation.navigate("Routines")}
      onOpenWallet={() => navigation.navigate("Wallet")}
      onOpenCloudAgent={(agentId, name) =>
        navigation.navigate("CloudAgentThread", { agentId, name })
      }
      onOpenAntigravity={() => navigation.navigate("Antigravity")}
    />
  );
}

function NewChatRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "NewChat">>();
  const route = useRoute();
  const params = route.params as AppRoutes["NewChat"];
  const [activeCloud, setActiveCloud] = useState<{ readonly id: string; readonly name: string } | null>(
    null,
  );

  if (activeCloud) {
    return (
      <CloudAgentThreadScreen
        agentId={activeCloud.id}
        initialName={activeCloud.name}
        onBack={() => navigation.goBack()}
      />
    );
  }

  return (
    <NewChatScreen
      initialMode={params?.initialMode}
      onBack={() => navigation.goBack()}
      onCreatedLocalChat={(sessionId) => {
        navigation.goBack();
        navigation.navigate("Chat", { sessionId });
      }}
      onCreatedCloudAgent={(agentId, name) => {
        setActiveCloud({ id: agentId, name });
      }}
      onOpenAccount={() => navigation.navigate("Account")}
    />
  );
}

function ChatRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Chat">>();
  const route = useRoute();
  const app = useAppSessions();
  const sessionId = (route.params as AppRoutes["Chat"] | undefined)?.sessionId ?? "";

  const session = useMemo(
    () =>
      app.sessions.find((s) => s.id === sessionId) ?? {
        id: sessionId,
        title: "Chat",
        status: "idle",
        cwd: "~",
        model: "psionic/zeratul",
        turns: 0,
        updatedAt: new Date().toISOString(),
      },
    [app.sessions, sessionId],
  );

  if (!app.host) {
    return (
      <View
        layout={{ flexGrow: 1, padding: 24, justifyContent: "center" }}
        style={{ background: THEME.bg }}
      >
        <Button
          label="Back to Home"
          variant="primary"
          size="md"
          onPress={() => navigation.goBack()}
        />
      </View>
    );
  }

  return (
    <ChatThreadScreen
      host={app.host}
      session={session}
      capabilities={app.capabilities}
      prefs={app.prefs}
      onBack={() => {
        navigation.goBack();
        void app.runRefresh();
      }}
      onDelete={(id) => {
        navigation.goBack();
        void app.deleteSession(id);
      }}
      onOpenDiffs={(title, files) => {
        navigation.navigate("Diffs", { title, files });
      }}
      onOpenSettings={(initialTab) => {
        navigation.navigate("PsionicSettings", {
          sessionId: session.id,
          initialTab: initialTab ?? "Session",
        });
      }}
      onOpenConnectApps={() => navigation.navigate("ConnectApps")}
      onOpenRoutines={() => navigation.navigate("Routines")}
      onContinueInCloud={() => navigation.navigate("Account")}
      onReconnectHost={async () => {
        await app.runConnect();
        return loadHostCatalog().hosts.length > 0;
      }}
      onCapabilitiesRefreshed={app.refreshCapabilities}
      onSessionUpdated={(updated) => {
        app.upsertSession(updated);
      }}
    />
  );
}

function PsionicSettingsRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "PsionicSettings">>();
  const route = useRoute();
  const app = useAppSessions();
  const params = (route.params as AppRoutes["PsionicSettings"] | undefined) ?? {};
  const activeSession = params.sessionId
    ? (app.sessions.find((s) => s.id === params.sessionId) ?? null)
    : null;
  const recentCwds = useMemo(() => {
    const uniq = new Set<string>();
    for (const s of app.sessions) {
      if (s.cwd) uniq.add(s.cwd);
      if (uniq.size >= 6) break;
    }
    return Array.from(uniq);
  }, [app.sessions]);

  if (!app.host) {
    return (
      <View
        layout={{ flexGrow: 1, padding: 24, justifyContent: "center" }}
        style={{ background: THEME.bg }}
      >
        <Button
          label="Back to Home"
          variant="primary"
          size="md"
          onPress={() => navigation.goBack()}
        />
      </View>
    );
  }

  return (
    <PsionicSettingsScreen
      host={app.host}
      health={app.health}
      capabilities={app.capabilities}
      prefs={app.prefs}
      recentCwds={recentCwds}
      activeSession={activeSession}
      initialTab={params.initialTab}
      onUpdatePrefs={app.updatePrefs}
      onSessionUpdated={app.upsertSession}
      onRefreshCapabilities={app.refreshCapabilities}
      onOpenConnectApps={() => navigation.navigate("ConnectApps")}
      onBack={() => navigation.goBack()}
    />
  );
}

function DiffsRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Diffs">>();
  const route = useRoute();
  const params = (route.params as AppRoutes["Diffs"] | undefined) ?? { title: "Session", files: [] };
  return (
    <SessionDiffsScreen
      title={params.title}
      files={params.files}
      onBack={() => navigation.goBack()}
    />
  );
}

function DevSettingsRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "DevSettings">>();
  const app = useAppSessions();
  return (
    <DeveloperSettingsScreen
      host={app.host}
      onBack={() => navigation.goBack()}
      onOpenComponentLibrary={() => navigation.navigate("ComponentLibrary")}
      onOpenNotifications={() => navigation.navigate("Notifications")}
    />
  );
}

function ComponentLibraryRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "ComponentLibrary">>();
  return <ComponentLibraryScreen onBack={() => navigation.goBack()} />;
}

function ConnectAppsRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "ConnectApps">>();
  const app = useAppSessions();
  return (
    <ConnectAppsSheet
      accessToken={app.cloudAccount?.accessToken ?? null}
      daemonPlugins={app.capabilities?.plugins ?? null}
      onToggleDaemonPlugin={async (pluginId, enabled) => {
        if (!app.host) return;
        await togglePsionicPlugin(app.host, pluginId, enabled);
        await app.refreshCapabilities();
      }}
      onClose={() => navigation.goBack()}
    />
  );
}

function AccountRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Account">>();
  const app = useAppSessions();
  return (
    <AccountCreditsSheet
      account={app.cloudAccount}
      pairedHostName={app.host?.hostName ?? null}
      onClose={() => navigation.goBack()}
      onRefreshAccount={app.refreshCloudAccount}
      onToggleLocalOnlyMode={(localOnly) => {
        const updated = setCloudLocalOnlyMode(localOnly);
        app.updateCloudAccount(updated);
      }}
      onLoggedIn={(session) => {
        app.updateCloudAccount(session);
      }}
      onSignOut={() => {
        app.updateCloudAccount(null);
      }}
    />
  );
}

function WelcomeRouteScreen() {
  return <AccountRouteScreen />;
}

function NotificationsRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Notifications">>();
  const app = useAppSessions();
  const [permStatus, setPermStatus] = useState<PushPermissionStatus>("not_determined");

  useEffect(() => {
    try {
      void OAPush.getPermissionStatus().then((raw) => {
        setPermStatus(normalizePermissionStatus(raw));
      });
    } catch {
      // ignore
    }
  }, []);

  return (
    <NotificationPrimingSheet
      permissionStatus={permStatus}
      onTurnOn={async () => {
        const pushPlatform = Platform.OS === "android" ? "fcm" : "apns";
        const res = await enableNotificationsAndRegisterHosts({
          hosts: app.savedHosts,
          platform: pushPlatform,
          storage: {
            getItem: (k) => {
              try {
                return OABridge.getSecureItem(k);
              } catch {
                return undefined;
              }
            },
            setItem: (k, v) => {
              try {
                OABridge.setSecureItem(k, v);
              } catch {
                // ignore
              }
            },
          },
        });
        setPermStatus(res.status);
        if (res.granted) navigation.goBack();
        return res.granted;
      }}
      onNotNow={() => navigation.goBack()}
    />
  );
}

function CreateAgentRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "CreateAgent">>();
  const app = useAppSessions();
  return (
    <CreateAgentSheet
      onClose={() => navigation.goBack()}
      onLaunchAgent={(persona) => {
        void app.createAndOpenChat(
          {
            title: persona.name,
            model: app.prefs.defaultModel,
            ...(app.prefs.defaultCwd ? { cwd: app.prefs.defaultCwd } : {}),
            permissionMode: app.prefs.defaultPermissionMode,
            reasoningEffort: app.prefs.defaultReasoningEffort,
          },
          (created) => {
            if (app.host && persona.instructions.trim().length > 0) {
              void sendSessionPrompt(
                app.host,
                created.id,
                `You are acting as ${persona.name} (${persona.role}). ${persona.instructions}\n\nIntroduce yourself briefly in 1–2 sentences and ask how you can help.`,
              );
            }
            navigation.navigate("Chat", { sessionId: created.id });
          },
        );
      }}
    />
  );
}

function RoutinesRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Routines">>();
  const app = useAppSessions();
  return (
    <RoutinesScreen
      host={app.host}
      onBack={() => navigation.goBack()}
      onOpenThread={(sessionId) => navigation.navigate("Chat", { sessionId })}
    />
  );
}

function WalletRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Wallet">>();
  return <WalletScreen onBack={() => navigation.goBack()} />;
}

function CloudAgentThreadRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "CloudAgentThread">>();
  const route = useRoute();
  const params = (route.params as AppRoutes["CloudAgentThread"] | undefined) ?? { agentId: "" };
  return (
    <CloudAgentThreadScreen
      agentId={params.agentId}
      initialName={params.name}
      onBack={() => navigation.goBack()}
    />
  );
}

function AntigravityRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "Antigravity">>();
  const app = useAppSessions();
  return (
    <AntigravityScreen
      host={app.host}
      onBack={() => navigation.goBack()}
      onOpenThread={(params) => navigation.navigate("AntigravityThread", params)}
    />
  );
}

function AntigravityThreadRouteScreen() {
  const navigation = useNavigation<StackNavigationProp<AppRoutes, "AntigravityThread">>();
  const route = useRoute();
  const app = useAppSessions();
  const params = (route.params as AppRoutes["AntigravityThread"] | undefined) ?? {
    sessionId: "",
  };
  return (
    <AntigravityThreadScreen
      host={app.host}
      sessionId={params.sessionId}
      initialTitle={params.title}
      initialCwd={params.cwd}
      initialModel={params.model}
      initialMode={params.mode}
      directBridgeUrl={params.bridgeUrl}
      initialTransport={params.transport}
      initialPrompt={params.initialPrompt}
      onBack={() => navigation.goBack()}
    />
  );
}

function getRouteEntityResetKey(params: unknown): unknown {
  if (params === null || typeof params !== "object") {
    return null;
  }
  const record = params as Record<string, unknown>;
  return (
    record.sessionId ??
    record.agentId ??
    record.initialTab ??
    record.initialMode ??
    record.title ??
    null
  );
}

function withScreenErrorBoundary(scope: string, ScreenComponent: ComponentType): ComponentType {
  function ScreenWithErrorBoundary() {
    const navigation = useNavigation<StackNavigationProp<AppRoutes>>();
    const route = useRoute();
    const activeScreen = route.name;
    const activeThreadId = getRouteEntityResetKey(route.params);
    const canGoHome = activeScreen !== "Home";

    return (
      <ErrorBoundary
        scope={scope}
        resetKeys={[activeScreen, route.key, activeThreadId]}
        onGoHome={
          canGoHome
            ? () => {
                if (navigation.canGoBack()) {
                  navigation.popToTop();
                } else {
                  navigation.navigate("Home");
                }
              }
            : undefined
        }
      >
        <ScreenComponent />
      </ErrorBoundary>
    );
  }

  ScreenWithErrorBoundary.displayName = `ScreenErrorBoundary(${scope})`;
  return ScreenWithErrorBoundary;
}

const IsolatedHomeRouteScreen = withScreenErrorBoundary("Home", HomeRouteScreen);
const IsolatedNewChatRouteScreen = withScreenErrorBoundary("New Chat", NewChatRouteScreen);
const IsolatedChatRouteScreen = withScreenErrorBoundary("Chat", ChatRouteScreen);
const IsolatedDiffsRouteScreen = withScreenErrorBoundary("Diffs", DiffsRouteScreen);
const IsolatedPsionicSettingsRouteScreen = withScreenErrorBoundary(
  "Settings",
  PsionicSettingsRouteScreen,
);
const IsolatedDevSettingsRouteScreen = withScreenErrorBoundary(
  "Developer Settings",
  DevSettingsRouteScreen,
);
const IsolatedComponentLibraryRouteScreen = withScreenErrorBoundary(
  "Components",
  ComponentLibraryRouteScreen,
);
const IsolatedConnectAppsRouteScreen = withScreenErrorBoundary(
  "Connect Apps",
  ConnectAppsRouteScreen,
);
const IsolatedAccountRouteScreen = withScreenErrorBoundary("Account", AccountRouteScreen);
const IsolatedWelcomeRouteScreen = withScreenErrorBoundary("Welcome", WelcomeRouteScreen);
const IsolatedNotificationsRouteScreen = withScreenErrorBoundary(
  "Notifications",
  NotificationsRouteScreen,
);
const IsolatedCreateAgentRouteScreen = withScreenErrorBoundary(
  "Create Agent",
  CreateAgentRouteScreen,
);
const IsolatedRoutinesRouteScreen = withScreenErrorBoundary("Routines", RoutinesRouteScreen);
const IsolatedWalletRouteScreen = withScreenErrorBoundary("Wallet", WalletRouteScreen);
const IsolatedCloudAgentThreadRouteScreen = withScreenErrorBoundary(
  "Cloud Agent",
  CloudAgentThreadRouteScreen,
);
const IsolatedAntigravityRouteScreen = withScreenErrorBoundary(
  "Antigravity",
  AntigravityRouteScreen,
);
const IsolatedAntigravityThreadRouteScreen = withScreenErrorBoundary(
  "Antigravity",
  AntigravityThreadRouteScreen,
);

export function OpenAgentsApp() {
  return (
    <ErrorBoundary scope="Application">
      <AppSessionProvider>
        <NavigationContainer>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Home" component={IsolatedHomeRouteScreen} />
            <Stack.Screen name="NewChat" component={IsolatedNewChatRouteScreen} />
            <Stack.Screen name="Chat" component={IsolatedChatRouteScreen} />
            <Stack.Screen name="Diffs" component={IsolatedDiffsRouteScreen} />
            <Stack.Screen name="PsionicSettings" component={IsolatedPsionicSettingsRouteScreen} />
            <Stack.Screen name="DevSettings" component={IsolatedDevSettingsRouteScreen} />
            <Stack.Screen name="ComponentLibrary" component={IsolatedComponentLibraryRouteScreen} />
            <Stack.Screen name="ConnectApps" component={IsolatedConnectAppsRouteScreen} />
            <Stack.Screen name="Account" component={IsolatedAccountRouteScreen} />
            <Stack.Screen name="Welcome" component={IsolatedWelcomeRouteScreen} />
            <Stack.Screen name="Notifications" component={IsolatedNotificationsRouteScreen} />
            <Stack.Screen name="CreateAgent" component={IsolatedCreateAgentRouteScreen} />
            <Stack.Screen name="Routines" component={IsolatedRoutinesRouteScreen} />
            <Stack.Screen name="Wallet" component={IsolatedWalletRouteScreen} />
            <Stack.Screen name="CloudAgentThread" component={IsolatedCloudAgentThreadRouteScreen} />
            <Stack.Screen name="Antigravity" component={IsolatedAntigravityRouteScreen} />
            <Stack.Screen
              name="AntigravityThread"
              component={IsolatedAntigravityThreadRouteScreen}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </AppSessionProvider>
    </ErrorBoundary>
  );
}
