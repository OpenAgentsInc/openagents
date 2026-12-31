import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import {
  ConnectAppsHeader,
  ConnectAppsSearchBar,
} from "../components/connectors/ConnectAppsHeader.tsx";
import {
  CardGroup,
  ConnectorCardRow,
  PhoneConnectorRow,
  SectionHeading,
} from "../components/connectors/ConnectorRowPrimitives.tsx";
import { ExecutorMcpAddCard } from "../components/connectors/ExecutorMcpAddCard.tsx";
import {
  PHONE_CONNECTOR_PRIVACY_SUBTITLE,
  type ConnectorCatalogItem,
  type ConnectorCategory,
} from "../host/connectors.ts";
import type { PsionicPluginSnapshot } from "../host/hostClient.ts";
import { useConnectAppsController } from "../host/useConnectAppsController.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface ConnectAppsSheetProps {
  readonly onClose: () => void;
  readonly accessToken?: string | null;
  readonly role?: string | null;
  readonly daemonPlugins?: PsionicPluginSnapshot | null;
  readonly initialCategory?: ConnectorCategory;
  readonly onToggleDaemonPlugin?: (pluginId: string, enabled: boolean) => Promise<void> | void;
  readonly onConnectorsChanged?: (catalog: ReadonlyArray<ConnectorCatalogItem>) => void;
}

export function ConnectAppsSheet(props: ConnectAppsSheetProps) {
  const safeArea = useSafeAreaInsets();
  const ctrl = useConnectAppsController(props);

  return (
    <View layout={{ flex: 1, paddingTop: safeArea.top }} style={{ background: THEME.bg }}>
      <ConnectAppsHeader
        totalConnected={ctrl.totalConnected}
        connectedOnly={ctrl.connectedOnly}
        selectedCategory={ctrl.selectedCategory}
        statusMessage={ctrl.statusMessage}
        onClose={props.onClose}
        onToggleConnectedOnly={() => ctrl.setConnectedOnly((prev) => !prev)}
        onSelectCategory={ctrl.setSelectedCategory}
        onDismissStatus={() => ctrl.setStatusMessage(null)}
      />

      <ScrollView showsVerticalScrollIndicator={false} layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: safeArea.bottom + 92,
            gap: 22,
          }}
        >
          {ctrl.showExecutorAddCard ? (
            <ExecutorMcpAddCard
              expanded={ctrl.addPanelExpanded}
              mode={ctrl.addPanelMode}
              executorTargetMode={ctrl.executorTargetMode}
              executorSelfHostUrl={ctrl.executorSelfHostUrl}
              mcpUrlInput={ctrl.mcpUrlInput}
              executorBusy={ctrl.executorBusy}
              mcpBusy={ctrl.mcpBusy}
              executorGrants={ctrl.executorGrants}
              executorUrlInputRef={ctrl.executorUrlInputRef}
              mcpUrlInputRef={ctrl.mcpUrlInputRef}
              onToggleExpanded={() => ctrl.setAddPanelExpanded((prev) => !prev)}
              onChangeMode={ctrl.setAddPanelMode}
              onChangeExecutorTargetMode={ctrl.setExecutorTargetMode}
              onChangeExecutorSelfHostUrl={ctrl.setExecutorSelfHostUrl}
              onChangeMcpUrlInput={ctrl.setMcpUrlInput}
              onConnectExecutor={() => void ctrl.handleConnectExecutor()}
              onDisconnectExecutorGrant={(grant) => void ctrl.handleDisconnectExecutorGrant(grant)}
              onProbeAndSaveMcp={() => void ctrl.handleProbeAndSaveMcp()}
            />
          ) : null}

          {ctrl.executorMcpItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="Executor & MCP"
                subtitle="Hydrated Executor org apps & saved remote MCP servers"
                showChevron={ctrl.selectedCategory === "All"}
                onPress={
                  ctrl.selectedCategory === "All"
                    ? () => ctrl.setSelectedCategory("Executor & MCP")
                    : undefined
                }
              />
              <CardGroup>
                {ctrl.executorMcpItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={ctrl.busyId === item.id}
                    actionLabelOverride={item.kind === "executor_app" ? "Open" : "Remove"}
                    onAction={(target) => void ctrl.handleConnectorAction(target)}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {ctrl.recommendedItems.length > 0 && (ctrl.isAllMode || ctrl.selectedCategory === "All") ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading title="For you" showChevron={true} />
              <CardGroup>
                {ctrl.recommendedItems.map((item) => (
                  <ConnectorCardRow
                    key={`rec-${item.id}`}
                    item={item}
                    busy={ctrl.busyId === item.id}
                    showReason={true}
                    onAction={(target) => void ctrl.handleConnectorAction(target)}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {ctrl.phoneItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="On this phone"
                subtitle={PHONE_CONNECTOR_PRIVACY_SUBTITLE}
                showChevron={ctrl.selectedCategory === "All"}
                onPress={
                  ctrl.selectedCategory === "All"
                    ? () => ctrl.setSelectedCategory("On this phone")
                    : undefined
                }
              />
              <CardGroup>
                {ctrl.phoneItems.map((item) => (
                  <PhoneConnectorRow
                    key={item.id}
                    item={item}
                    busy={ctrl.busyId === item.id}
                    onToggle={(kind, next) => void ctrl.handlePhoneToggle(kind, next)}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {ctrl.teamPluginItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="Team plugins"
                showChevron={ctrl.selectedCategory === "All"}
                onPress={
                  ctrl.selectedCategory === "All"
                    ? () => ctrl.setSelectedCategory("Team plugins")
                    : undefined
                }
              />
              <CardGroup>
                {ctrl.teamPluginItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={ctrl.busyId === item.id}
                    onAction={(target) => void ctrl.handleConnectorAction(target)}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {ctrl.featuredAppItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title={ctrl.selectedCategory === "All" ? "Featured apps" : ctrl.selectedCategory}
                showChevron={ctrl.selectedCategory === "All"}
              />
              <CardGroup>
                {ctrl.featuredAppItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={ctrl.busyId === item.id}
                    onAction={(target) => void ctrl.handleConnectorAction(target)}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {!ctrl.hasAnyResults ? (
            <View
              layout={{
                alignItems: "center",
                justifyContent: "center",
                paddingVertical: 44,
                paddingHorizontal: 24,
                gap: 10,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.border,
                cornerRadius: 18,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
                No matching apps
              </Text>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                textAlign="center"
              >
                {ctrl.connectedOnly
                  ? "No apps are connected in this filter yet."
                  : "Try another category or clear your search."}
              </Text>
              <Pressable
                onPress={ctrl.clearFilters}
                layout={{ paddingHorizontal: 14, paddingVertical: 8, marginTop: 4 }}
                style={{ background: "#FFFFFF", cornerRadius: 999 }}
              >
                <Text
                  color={THEME.inkInverse}
                  font={PSIONIC_FONTS.sans.semibold}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  Reset filters
                </Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>

      <ConnectAppsSearchBar
        searchInputRef={ctrl.searchInputRef}
        searchQuery={ctrl.searchQuery}
        safeAreaBottom={safeArea.bottom}
        onChangeQuery={ctrl.setSearchQuery}
        onClearQuery={ctrl.clearSearch}
      />
    </View>
  );
}
