import type { RefObject } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import {
  DEFAULT_EXECUTOR_BASE_URL,
  type ExecutorGrantRecord,
} from "../../host/executorAuth.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic as safeHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { THEME } from "../../ui/theme.ts";

export function ExecutorMcpAddCard(props: {
  readonly expanded: boolean;
  readonly mode: "executor" | "mcp";
  readonly executorTargetMode: "cloud" | "self_host";
  readonly executorSelfHostUrl: string;
  readonly mcpUrlInput: string;
  readonly executorBusy: boolean;
  readonly mcpBusy: boolean;
  readonly executorGrants: ReadonlyArray<ExecutorGrantRecord>;
  readonly executorUrlInputRef: RefObject<TextInputRef | null>;
  readonly mcpUrlInputRef: RefObject<TextInputRef | null>;
  readonly onToggleExpanded: () => void;
  readonly onChangeMode: (mode: "executor" | "mcp") => void;
  readonly onChangeExecutorTargetMode: (mode: "cloud" | "self_host") => void;
  readonly onChangeExecutorSelfHostUrl: (url: string) => void;
  readonly onChangeMcpUrlInput: (url: string) => void;
  readonly onConnectExecutor: () => void;
  readonly onDisconnectExecutorGrant: (grant: ExecutorGrantRecord) => void;
  readonly onProbeAndSaveMcp: () => void;
}) {
  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: props.expanded ? THEME.accentBorder : THEME.border,
        cornerRadius: 18,
      }}
    >
      <Pressable
        onPress={() => {
          safeHaptic("light");
          props.onToggleExpanded();
        }}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 13,
          gap: 10,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
          <View
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
            }}
            style={{
              background: THEME.accentBg,
              borderColor: THEME.accentBorder,
              cornerRadius: 10,
            }}
          >
            <Icon name="plus" size={16} color={THEME.accent} />
          </View>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={14}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Connect Executor / Add MCP URL
            </Text>
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Executor Cloud, self-host, or remote MCP server
            </Text>
          </View>
        </View>
        <Icon
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={12}
          color={THEME.inkMuted}
        />
      </Pressable>

      {props.expanded ? (
        <View layout={{ paddingHorizontal: 14, paddingBottom: 14, gap: 12 }}>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              onPress={() => {
                safeHaptic("light");
                props.onChangeMode("executor");
              }}
              layout={{
                flex: 1,
                alignItems: "center",
                paddingVertical: 8,
                borderWidth: 1,
              }}
              style={{
                background: props.mode === "executor" ? "#FFFFFF" : THEME.surface2,
                borderColor: props.mode === "executor" ? "#FFFFFF" : THEME.border,
                cornerRadius: 10,
              }}
            >
              <Text
                color={props.mode === "executor" ? THEME.inkInverse : THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Executor
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                safeHaptic("light");
                props.onChangeMode("mcp");
              }}
              layout={{
                flex: 1,
                alignItems: "center",
                paddingVertical: 8,
                borderWidth: 1,
              }}
              style={{
                background: props.mode === "mcp" ? "#FFFFFF" : THEME.surface2,
                borderColor: props.mode === "mcp" ? "#FFFFFF" : THEME.border,
                cornerRadius: 10,
              }}
            >
              <Text
                color={props.mode === "mcp" ? THEME.inkInverse : THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Remote MCP URL
              </Text>
            </Pressable>
          </View>

          {props.mode === "executor" ? (
            <View layout={{ gap: 10 }}>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  onPress={() => props.onChangeExecutorTargetMode("cloud")}
                  layout={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderWidth: 1,
                  }}
                  style={{
                    background:
                      props.executorTargetMode === "cloud" ? THEME.accentBg : THEME.surface2,
                    borderColor:
                      props.executorTargetMode === "cloud" ? THEME.accent : THEME.border,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    color={
                      props.executorTargetMode === "cloud" ? THEME.accent : THEME.inkSecondary
                    }
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    Executor Cloud
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => props.onChangeExecutorTargetMode("self_host")}
                  layout={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderWidth: 1,
                  }}
                  style={{
                    background:
                      props.executorTargetMode === "self_host" ? THEME.accentBg : THEME.surface2,
                    borderColor:
                      props.executorTargetMode === "self_host" ? THEME.accent : THEME.border,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    color={
                      props.executorTargetMode === "self_host" ? THEME.accent : THEME.inkSecondary
                    }
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={12}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    Self-Host URL
                  </Text>
                </Pressable>
              </View>

              {props.executorTargetMode === "cloud" ? (
                <Text
                  color={THEME.inkMuted}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {DEFAULT_EXECUTOR_BASE_URL}
                </Text>
              ) : (
                <View
                  layout={{ paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1 }}
                  style={{
                    background: THEME.bg,
                    borderColor: THEME.borderStrong,
                    cornerRadius: 12,
                  }}
                >
                  <TextInput
                    ref={props.executorUrlInputRef}
                    placeholder="https://executor.example.com"
                    defaultValue={props.executorSelfHostUrl}
                    onTextChanged={(ev) => props.onChangeExecutorSelfHostUrl(ev.text)}
                    layout={{ height: 32, paddingVertical: 4 }}
                  />
                </View>
              )}

              <Pressable
                disabled={props.executorBusy}
                onPress={props.onConnectExecutor}
                layout={{
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                }}
                style={{
                  background: "#FFFFFF",
                  cornerRadius: 999,
                  opacity: props.executorBusy ? 0.55 : 1,
                }}
              >
                <Text
                  color={THEME.inkInverse}
                  font={PSIONIC_FONTS.sans.semibold}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {props.executorBusy ? "Connecting..." : "Connect Executor"}
                </Text>
              </Pressable>

              {props.executorGrants.length > 0 ? (
                <View layout={{ gap: 6, paddingTop: 4 }}>
                  {props.executorGrants.map((grant) => (
                    <View
                      key={grant.key}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderWidth: 1,
                        gap: 8,
                      }}
                      style={{
                        background: THEME.surface2,
                        borderColor: THEME.border,
                        cornerRadius: 10,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text
                          color={THEME.inkPrimary}
                          font={PSIONIC_FONTS.sans.medium}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {grant.orgName ?? grant.orgId}
                        </Text>
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.mono.regular}
                          fontSize={11}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {grant.serverOrigin}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => props.onDisconnectExecutorGrant(grant)}
                        layout={{ paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
                        style={{
                          background: THEME.surface1,
                          borderColor: THEME.borderStrong,
                          cornerRadius: 999,
                        }}
                      >
                        <Text
                          color={THEME.inkSecondary}
                          font={PSIONIC_FONTS.sans.medium}
                          fontSize={12}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          Remove
                        </Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          ) : (
            <View layout={{ gap: 10 }}>
              <View
                layout={{ paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1 }}
                style={{
                  background: THEME.bg,
                  borderColor: THEME.borderStrong,
                  cornerRadius: 12,
                }}
              >
                <TextInput
                  ref={props.mcpUrlInputRef}
                  placeholder="https://mcp.example.com/mcp"
                  defaultValue={props.mcpUrlInput}
                  onTextChanged={(ev) => props.onChangeMcpUrlInput(ev.text)}
                  layout={{ height: 32, paddingVertical: 4 }}
                />
              </View>
              <Pressable
                disabled={props.mcpBusy}
                onPress={props.onProbeAndSaveMcp}
                layout={{
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                }}
                style={{
                  background: "#FFFFFF",
                  cornerRadius: 999,
                  opacity: props.mcpBusy ? 0.55 : 1,
                }}
              >
                <Text
                  color={THEME.inkInverse}
                  font={PSIONIC_FONTS.sans.semibold}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {props.mcpBusy ? "Probing server..." : "Probe & Save MCP"}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
