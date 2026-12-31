import { useMemo, useState } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import {
  BrowserPreviewChromeCard,
  PendingReviewCommentsCard,
  SourceCodeCard,
  TerminalSurfaceCard,
} from "../components/CodeAndTerminal.tsx";
import { ComposerInput, type ComposerChip } from "../components/ComposerInput.tsx";
import { DiffFileCard, DiffSummaryStrip, type DiffFileModel } from "../components/DiffView.tsx";
import {
  AssistantMessageBubble,
  ChoiceQuestionCard,
  ConnectorAuthCard,
  NewUnreadDivider,
  UserMessageBubble,
} from "../components/MessageBubble.tsx";
import {
  AttachmentAndVoiceStrip,
  HomeWidgetCard,
  ProviderSubagentBar,
  QueueFollowUpCard,
  ReadOnlyGuestBar,
  ThreadHandoffCard,
  ThreadLifecycleRow,
  UsageLimitRecoveryCard,
  WorktreeSetupCard,
} from "../components/ThreadExtras.tsx";
import {
  CommandPaletteCard,
  HostPressurePill,
  PendingTaskRow,
  ThreadListRow,
  ThreadListSelectionBar,
  type ThreadRowModel,
} from "../components/ThreadListComponents.tsx";
import {
  LiveToolActivityRow,
  ToolApprovalCard,
  ToolWorkGroupCard,
  type ToolStep,
} from "../components/ToolCallCard.tsx";
import {
  IssueAndReactionsCard,
  ModelPickerCard,
  PullRequestCard,
  StoreUpdatePill,
  UsageChartAndLimitsCard,
  WorkflowTimelineCard,
} from "../components/WorkspaceComponents.tsx";
import { BackButton } from "../ui/BackButton.tsx";
import { DiffStatBadge, PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import {
  ColorSwatchRow,
  ContextMenuDemo,
  EnvironmentConnectionNotice,
  FileTreeCard,
  MenuChipRow,
  SecureSecretField,
  SegmentedControl,
  ShimmerSkeletonCard,
  SwipeActionDemoRow,
} from "../ui/Controls.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { FileIcon, Icon, OpenAIIcon, SourceControlIcon } from "../ui/Icon.tsx";
import { ALL_OPENAI_ICON_NAMES } from "../ui/icons/openai.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

const CATEGORIES = [
  "All",
  "Icons",
  "OpenAI Icons",
  "Diffs & Code",
  "Input",
  "Messages",
  "Tool Calls",
  "Threads",
  "PRs & Workflows",
  "Usage & Models",
  "Controls",
] as const;

const SHOWCASE_PIERRE_SYMBOLS: ReadonlyArray<string> = [
  "sparkles",
  "brain",
  "terminal",
  "arrow.up",
  "stop.fill",
  "gearshape",
  "laptopcomputer",
  "bubble.left",
  "folder",
  "doc.text",
  "magnifyingglass",
  "pencil",
  "arrow.triangle.branch",
  "arrow.triangle.pull",
  "arrow.triangle.merge",
  "git.commit",
  "checkmark.circle.fill",
  "exclamationmark.shield.fill",
  "mic",
  "waveform",
  "qrcode.viewfinder",
  "wifi",
  "cpu",
  "wrench",
];

const SHOWCASE_FILE_PATHS: ReadonlyArray<string> = [
  "App.tsx",
  "hostClient.ts",
  "OABridge.swift",
  "Main.kt",
  "kernel.rs",
  "train.py",
  "server.go",
  "Dockerfile",
  "package.json",
  "deploy.sh",
  "README.md",
  "schema.sql",
  "main.zig",
  "module.wasm",
  ".gitignore",
  "AGENTS.md",
];

const SHOWCASE_SCM_MARKS: ReadonlyArray<string> = [
  "github",
  "gitlab",
  "bitbucket",
  "tracker-linear",
  "tracker-jira",
  "forgejo",
  "azure-devops",
];
type Category = (typeof CATEGORIES)[number];

const SAMPLE_DIFF_FILES: ReadonlyArray<DiffFileModel> = [
  {
    path: "src/ui/fonts.ts",
    status: "M",
    additions: 14,
    deletions: 3,
    lines: [
      { kind: "hunk", text: "@@ -12,9 +12,15 @@ export function installPsionicFonts(): void {" },
      { kind: "context", oldLine: 12, newLine: 12, text: "  if (installed) return;" },
      { kind: "del", oldLine: 13, text: "  // Legacy system fallback removed" },
      { kind: "del", oldLine: 14, text: "  setDefaultTextFonts({});" },
      { kind: "add", newLine: 13, text: "  setDefaultTextFonts({" },
      { kind: "add", newLine: 14, text: "    regular: PSIONIC_FONTS.sans.regular," },
      { kind: "add", newLine: 15, text: "    medium: PSIONIC_FONTS.sans.medium," },
      { kind: "add", newLine: 16, text: "    bold: PSIONIC_FONTS.sans.bold," },
      { kind: "add", newLine: 17, text: "  });" },
      { kind: "context", oldLine: 15, newLine: 18, text: "}" },
    ],
  },
  {
    path: "src/components/DiffView.tsx",
    status: "A",
    additions: 186,
    deletions: 0,
    lines: [
      { kind: "hunk", text: "@@ -0,0 +1,5 @@" },
      { kind: "add", newLine: 1, text: 'import { useState } from "react";' },
      { kind: "add", newLine: 2, text: "export function DiffFileCard(props: DiffFileCardProps) {" },
      { kind: "add", newLine: 3, text: "  const [activeLine, setActiveLine] = useState<number | null>(null);" },
      { kind: "add", newLine: 4, text: "  return <View>{/* Interactive line review */}</View>;" },
      { kind: "add", newLine: 5, text: "}" },
    ],
  },
];

const SAMPLE_TOOL_STEPS: ReadonlyArray<ToolStep> = [
  {
    id: "s1",
    kind: "search",
    title: "Search open PRs & issues",
    target: "OpenAgentsInc/app · state:open",
    duration: "0.6s",
    outputPreview: "Found 3 open issues (#14, #19, #22) and 1 PR (#412).",
  },
  {
    id: "s2",
    kind: "read",
    title: "Read typography config",
    target: "src/ui/fonts.ts (L1–L44)",
    duration: "0.2s",
    outputPreview: "PsionicSans-{Regular,Medium,SemiBold,Bold}.ttf\nPsionicMono-{Regular,Medium,Bold}.ttf",
  },
  {
    id: "s3",
    kind: "edit",
    title: "Update DiffView review notes",
    target: "src/components/DiffView.tsx",
    duration: "1.1s",
    additions: 42,
    deletions: 7,
  },
  {
    id: "s4",
    kind: "run",
    title: "Type-check Nitro bundle",
    target: "pnpm run check",
    duration: "2.3s",
    outputPreview: "$ tsc --noEmit -p tsconfig.json\nEXIT=0 (0 errors)",
  },
];

const SAMPLE_THREADS: ReadonlyArray<ThreadRowModel> = [
  {
    id: "t1",
    project: "app",
    title: "Zero-code Tailscale auto-pair & Bonjour discovery",
    branch: "main",
    additions: 1195,
    deletions: 80,
    status: "running",
    updatedAgo: "now",
  },
  {
    id: "t2",
    project: "openagents",
    title: "Fix TAILSCALE_BE_CLI=1 under macOS LaunchAgent",
    branch: "fix/tailnet-cli",
    additions: 8,
    deletions: 1,
    status: "approval",
    updatedAgo: "4m",
  },
  {
    id: "t3",
    project: "psionic",
    title: "Zealot-96M dictation-clean cartridge verify",
    branch: "zealot/v1",
    additions: 64,
    deletions: 12,
    status: "settled",
    updatedAgo: "1h",
  },
];

const INITIAL_CHIPS: ReadonlyArray<ComposerChip> = [
  { id: "c1", label: "Paired: MacBook Pro", kind: "host" },
  { id: "c2", label: "@DiffView.tsx", kind: "file" },
  { id: "c3", label: "main", kind: "branch" },
];

function SectionHeader(props: { readonly title: string; readonly subtitle: string }) {
  return (
    <View layout={{ gap: 3, paddingTop: 8 }}>
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={18}>
        {props.title}
      </Text>
      <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
        {props.subtitle}
      </Text>
    </View>
  );
}

export function ComponentLibraryScreen(props: { readonly onBack: () => void }) {
  const [category, setCategory] = useState<Category>("All");
  const [selectedDiffPath, setSelectedDiffPath] = useState(SAMPLE_DIFF_FILES[0]!.path);
  const [chips, setChips] = useState<ReadonlyArray<ComposerChip>>(INITIAL_CHIPS);
  const [sentLog, setSentLog] = useState<string | null>(null);
  const [citationToast, setCitationToast] = useState<string | null>(null);
  const [streamingDemo, setStreamingDemo] = useState(false);
  const [selectedThreads, setSelectedThreads] = useState<ReadonlyArray<string>>(["t1"]);
  const [segmentVal, setSegmentVal] = useState<"Inbox" | "Active" | "Archived">("Inbox");
  const [chipFilter, setChipFilter] = useState("all");
  const [openaiQuery, setOpenaiQuery] = useState("");
  const [openaiLimit, setOpenaiLimit] = useState(48);
  const [selectedOpenAIIcon, setSelectedOpenAIIcon] = useState<string>("sparkles");

  const filteredOpenAIIcons = useMemo(() => {
    const q = openaiQuery.trim().toLowerCase();
    if (!q) return ALL_OPENAI_ICON_NAMES;
    return ALL_OPENAI_ICON_NAMES.filter((name) => name.includes(q));
  }, [openaiQuery]);

  const visibleOpenAIIcons = useMemo(
    () => filteredOpenAIIcons.slice(0, openaiLimit),
    [filteredOpenAIIcons, openaiLimit],
  );

  const selectedDiff =
    SAMPLE_DIFF_FILES.find((f) => f.path === selectedDiffPath) ?? SAMPLE_DIFF_FILES[0]!;

  const show = (cat: Category) => category === "All" || category === cat;

  const toggleThreadSelect = (id: string) => {
    setSelectedThreads((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Top Bar */}
      <View
        layout={{
          paddingTop: 58,
          paddingBottom: 12,
          paddingHorizontal: 16,
          gap: 12,
        }}
        style={{ background: THEME.bg }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <BackButton onPress={props.onBack} />

          <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={17}>
            Component Library
          </Text>

          <PillBadge label="42 UI" tone="accent" mono={true} />
        </View>

        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          layout={{ flex: 0, height: 34 }}
        >
          <ScrollViewContent layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            {CATEGORIES.map((item) => {
              const active = category === item;
              return (
                <Pressable
                  key={item}
                  onPress={() => setCategory(item)}
                  layout={{
                    paddingHorizontal: 13,
                    paddingVertical: 6,
                    borderWidth: 1,
                  }}
                  style={{
                    background: active ? "#FFFFFF" : THEME.surface1,
                    borderColor: active ? "#FFFFFF" : THEME.border,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    color={active ? "#000000" : THEME.inkSecondary}
                    font={PSIONIC_FONTS.sans.semibold}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {item}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollViewContent>
        </ScrollView>
      </View>
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ padding: 16, gap: 18, paddingBottom: 64 }}>
          {/* 0. T3 ICON SYSTEM SHOWCASE (272 SVGs) */}
          {show("Icons") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="T3 Icon System (272 Vector SVGs)"
                subtitle="177 Pierre v2 + custom UI symbols (215 names), 63 full-color file-type icons, 11 Tabler Git glyphs, 10 tab icons, 11 SCM marks"
              />

              <View
                layout={{ padding: 14, gap: 10, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                  PIERRE V2 + CUSTOM UI SYMBOLS (GPU TINTED)
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                  {SHOWCASE_PIERRE_SYMBOLS.map((sym) => (
                    <View
                      key={sym}
                      layout={{
                        width: 40,
                        height: 40,
                        alignItems: "center",
                        justifyContent: "center",
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.surface0,
                        borderColor: THEME.separator,
                        cornerRadius: 10,
                      }}
                    >
                      <Icon name={sym} size={18} color={THEME.inkPrimary} />
                    </View>
                  ))}
                </View>
              </View>

              <View
                layout={{ padding: 14, gap: 10, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                  FULL-COLOR PIERRE FILE-TYPE ICONS (63)
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {SHOWCASE_FILE_PATHS.map((p) => (
                    <View
                      key={p}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.surface0,
                        borderColor: THEME.separator,
                        cornerRadius: 10,
                      }}
                    >
                      <FileIcon path={p} size={15} />
                      <Text
                        color={THEME.inkSecondary}
                        font={PSIONIC_FONTS.mono.regular}
                        fontSize={11}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {p}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <View
                layout={{ padding: 14, gap: 10, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                  SOURCE CONTROL & ISSUE TRACKER MARKS (11)
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                  {SHOWCASE_SCM_MARKS.map((mark) => (
                    <View
                      key={mark}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 7,
                        paddingHorizontal: 10,
                        paddingVertical: 7,
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.surface0,
                        borderColor: THEME.separator,
                        cornerRadius: 10,
                      }}
                    >
                      <SourceControlIcon name={mark} size={16} color={THEME.inkPrimary} />
                      <Text
                        color={THEME.inkSecondary}
                        font={PSIONIC_FONTS.mono.regular}
                        fontSize={11}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {mark}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          ) : null}

          {/* 0B. OPENAI APPS SDK UI ICONS (755 SVGs) */}
          {show("Icons") || show("OpenAI Icons") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title={`OpenAI Apps SDK UI Icons (${ALL_OPENAI_ICON_NAMES.length} SVGs)`}
                subtitle="@openai/apps-sdk-ui@0.2.2 (MIT) — searchable 24×24 vector library (750 GPU-tinted + 5 brand)"
              />

              <View
                layout={{ padding: 14, gap: 12, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderWidth: 1,
                  }}
                  style={{
                    background: THEME.surface0,
                    borderColor: THEME.borderStrong,
                    cornerRadius: 12,
                  }}
                >
                  <OpenAIIcon name="search" size={15} color={THEME.inkMuted} />
                  <TextInput
                    placeholder="Search 755 OpenAI icons (e.g. agent, mic, calendar)..."
                    verbatim={true}
                    defaultValue=""
                    onTextChanged={(ev) => {
                      setOpenaiQuery(ev.text);
                      setOpenaiLimit(48);
                    }}
                    layout={{ flex: 1, height: 30 }}
                  />
                  <PillBadge
                    label={`${filteredOpenAIIcons.length}`}
                    tone="accent"
                    mono={true}
                  />
                </View>

                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderWidth: 1,
                  }}
                  style={{
                    background: THEME.surface0,
                    borderColor: THEME.accentBorder,
                    cornerRadius: 10,
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <OpenAIIcon name={selectedOpenAIIcon} size={18} color={THEME.accent} />
                    <Text
                      color={THEME.accent}
                      font={PSIONIC_FONTS.mono.medium}
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                      layout={{ flex: 1 }}
                    >
                      {`<OpenAIIcon name="${selectedOpenAIIcon}" />`}
                    </Text>
                  </View>
                </View>

                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {visibleOpenAIIcons.map((iconName) => {
                    const active = iconName === selectedOpenAIIcon;
                    return (
                      <Pressable
                        key={iconName}
                        onPress={() => setSelectedOpenAIIcon(iconName)}
                        accessibilityTitle={`openai ${iconName}`}
                        layout={{
                          width: 42,
                          height: 42,
                          alignItems: "center",
                          justifyContent: "center",
                          borderWidth: 1,
                        }}
                        style={{
                          background: active ? THEME.accentBg : THEME.surface0,
                          borderColor: active ? THEME.accent : THEME.separator,
                          cornerRadius: 10,
                        }}
                      >
                        <OpenAIIcon
                          name={iconName}
                          size={19}
                          color={active ? THEME.accent : THEME.inkPrimary}
                        />
                      </Pressable>
                    );
                  })}
                </View>

                {filteredOpenAIIcons.length > visibleOpenAIIcons.length ? (
                  <Button
                    label={`Show more (${visibleOpenAIIcons.length} of ${filteredOpenAIIcons.length})`}
                    variant="secondary"
                    size="sm"
                    fullWidth={true}
                    onPress={() => setOpenaiLimit((n) => n + 64)}
                  />
                ) : null}
              </View>
            </View>
          ) : null}

          {/* 1. DIFFS, CODE, TERMINAL & PREVIEW */}
          {show("Diffs & Code") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Diffs, Review, Terminal & Browser"
                subtitle="File-jump strip, tap-a-line diff comments, pending comments, remote VT terminal, source viewer, preview chrome"
              />
              <DiffSummaryStrip
                files={SAMPLE_DIFF_FILES}
                selectedPath={selectedDiff.path}
                onSelect={setSelectedDiffPath}
              />
              <DiffFileCard file={selectedDiff} defaultExpanded={true} />
              <PendingReviewCommentsCard />
              <TerminalSurfaceCard />
              <SourceCodeCard />
              <BrowserPreviewChromeCard />
            </View>
          ) : null}

          {/* 2. INPUT / COMPOSER / QUEUE / ATTACHMENTS */}
          {show("Input") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Composer Input, Queue & Attachments"
                subtitle="Floating glass composer, context chips, mic dictation, send/stop, queued steer/follow-ups, voice & media strips"
              />
              <ComposerInput
                chips={chips}
                onRemoveChip={(id) => setChips((prev) => prev.filter((c) => c.id !== id))}
                onAttach={() => setSentLog("Attach sheet tapped (+)")}
                streaming={streamingDemo}
                onStop={() => {
                  setStreamingDemo(false);
                  setSentLog("Stopped active stream");
                }}
                onSend={(msg) => setSentLog(`Sent: "${msg}"`)}
              />
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Button
                  label={streamingDemo ? "Exit streaming state" : "Preview streaming stop ■"}
                  variant="secondary"
                  size="sm"
                  onPress={() => setStreamingDemo((v) => !v)}
                />
                {chips.length < INITIAL_CHIPS.length ? (
                  <Button
                    label="Restore chips"
                    variant="ghost"
                    size="sm"
                    onPress={() => setChips(INITIAL_CHIPS)}
                  />
                ) : null}
              </View>
              {sentLog ? (
                <Text color={THEME.accent} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
                  {sentLog}
                </Text>
              ) : null}
              <QueueFollowUpCard />
              <AttachmentAndVoiceStrip />
              <ReadOnlyGuestBar />
            </View>
          ) : null}

          {/* 3. MESSAGES & INTERACTIVE THREAD CARDS */}
          {show("Messages") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Messages, Connectors, Pickers & Widgets"
                subtitle="Unread divider, reactions, citations, inline OAuth cards, A/B pickers, handoffs, worktrees, interactive Home Widgets"
              />
              <NewUnreadDivider timestamp="Today 10:15 PM" />
              <UserMessageBubble
                text="Connect GitHub and summarize open mobile PRs."
                reaction="👍"
                timestamp="10:15 PM"
              />
              <AssistantMessageBubble
                text="GitHub is connected. Here is what needs your review on the mobile build:"
                bullets={[
                  "Psionic Sans & Mono static font weights verified on iOS 26.5 Simulator.",
                  "Build 1503 includes all 42 OpenAgents Nitro UI components.",
                ]}
                codeSnippet="com.openagents.app · v1.0.0 (1503)"
                citations={[
                  { provider: "GH", label: "#15071" },
                  { provider: "FILE", label: "NEEDS_OWNER.md" },
                  { provider: "GH", label: "OpenAgentsInc/app" },
                ]}
                onCitationPress={(c) => setCitationToast(`Opened ${c.provider} citation: ${c.label}`)}
              />
              {citationToast ? (
                <Text color={THEME.accent} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
                  {citationToast}
                </Text>
              ) : null}
              <ThreadLifecycleRow label="COMPACTED" detail="128k → 14k tokens · Gemini 4 Neon" />
              <ConnectorAuthCard
                appName="Gmail"
                iconGlyph="M"
                iconBg="#DC2626"
                description="Find who's waiting on you about the mobile launch. Nothing is sent without approval."
              />
              <ChoiceQuestionCard
                question="Want a morning rundown of new mobile commits and open PRs?"
                dismissible={true}
                options={[
                  { key: "A", label: "Yes, every morning at 8:00 AM" },
                  { key: "B", label: "Not now" },
                ]}
              />
              <ThreadHandoffCard
                fromTarget="MacBook Pro"
                toTarget="Cloud Agent"
                summary="Continue overnight benchmark sweep on OpenAgents Cloud ($0 idle) while laptop sleeps."
              />
              <WorktreeSetupCard
                branch="feat/nitro-components"
                path="~/work/app-worktrees/nitro-components"
                status="READY"
              />
              <HomeWidgetCard />
              <UsageLimitRecoveryCard />
            </View>
          ) : null}

          {/* 4. TOOL CALLS & SUBAGENTS */}
          {show("Tool Calls") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Tool Calls, Subagents & Approvals"
                subtitle="Live activity row, parallel subagent bar, collapsible turn work-log fold, interactive approval card"
              />
              <LiveToolActivityRow status="Searching OpenAgentsInc/app repositories" elapsed="1.4s" />
              <ProviderSubagentBar
                agents={[
                  { id: "a1", role: "iOS Build", status: "done" },
                  { id: "a2", role: "Diff Audit", status: "running" },
                  { id: "a3", role: "TestFlight", status: "running" },
                ]}
              />
              <ToolWorkGroupCard
                summary="Worked 4.2s · Read, Edit, Run"
                totalDuration="4.2s"
                steps={SAMPLE_TOOL_STEPS}
                defaultExpanded={true}
              />
              <ToolApprovalCard
                hostLabel="Paired · MacBook Pro"
                title="Run release archive on paired workstation?"
                command="bash ios/release.sh /tmp/openagents-app-release-1503"
              />
            </View>
          ) : null}

          {/* 5. THREAD LIST, TRIAGE, PRESSURE & COMMAND PALETTE */}
          {show("Threads") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Inbox Threads, Triage & Command Palette"
                subtitle="Elevated thread cards, multi-select bar, host memory pressure pill, scheduled task rows, ⌘K command palette"
              />
              <HostPressurePill hostName="MacBook Pro M5" memoryGb="6.4 GB" level="warn" />
              <EnvironmentConnectionNotice hostName="Christophers-MacBook-Pro" state="connected" />
              {selectedThreads.length > 0 ? (
                <ThreadListSelectionBar
                  count={selectedThreads.length}
                  onArchive={() => setSelectedThreads([])}
                  onClear={() => setSelectedThreads([])}
                />
              ) : null}
              <View layout={{ gap: 8 }}>
                {SAMPLE_THREADS.map((t) => (
                  <ThreadListRow
                    key={t.id}
                    item={t}
                    selected={selectedThreads.includes(t.id)}
                    onPress={() => toggleThreadSelect(t.id)}
                  />
                ))}
              </View>
              <PendingTaskRow
                title="Morning Mobile Commit & PR Digest"
                schedule="0 8 * * * · Runs when needed"
                nextRun="Tomorrow 8:00 AM"
              />
              <CommandPaletteCard />
            </View>
          ) : null}

          {/* 6. PRS, ISSUES & WORKFLOWS */}
          {show("PRs & Workflows") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Pull Requests, Issues & Workflows"
                subtitle="PR status & diff cards, issue rows with interactive reaction pills, CI workflow timelines, update banner"
              />
              <PullRequestCard />
              <IssueAndReactionsCard />
              <WorkflowTimelineCard />
              <StoreUpdatePill />
            </View>
          ) : null}

          {/* 7. USAGE CHARTS & MODEL PICKER */}
          {show("Usage & Models") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Usage Charts & Model Picker"
                subtitle="USD credit daily spend bar charts, quota tabs, and interactive model + reasoning effort picker"
              />
              <UsageChartAndLimitsCard />
              <ModelPickerCard />
            </View>
          ) : null}

          {/* 8. CORE UI CONTROLS & TYPOGRAPHY */}
          {show("Controls") ? (
            <View layout={{ gap: 12 }}>
              <SectionHeader
                title="Core Controls, Trees, Swipes & Typography"
                subtitle="Segmented controls, filter chips, file trees, color swatches, secret inputs, shimmers, swipe actions, context menus"
              />
              <SegmentedControl
                options={["Inbox", "Active", "Archived"]}
                value={segmentVal}
                onChange={setSegmentVal}
              />
              <MenuChipRow
                selectedId={chipFilter}
                onSelect={setChipFilter}
                items={[
                  { id: "all", label: "All", count: 42 },
                  { id: "running", label: "Running", count: 3 },
                  { id: "approval", label: "Needs review", count: 1 },
                  { id: "scheduled", label: "Scheduled", count: 4 },
                ]}
              />
              <FileTreeCard
                nodes={[
                  { id: "n1", name: "src", kind: "folder", depth: 0 },
                  { id: "n2", name: "components", kind: "folder", depth: 1 },
                  { id: "n3", name: "DiffView.tsx", kind: "file", depth: 2, badge: "+186" },
                  { id: "n4", name: "ComposerInput.tsx", kind: "file", depth: 2, badge: "+179" },
                  { id: "n5", name: "hostClient.ts", kind: "file", depth: 1, badge: "LIVE" },
                ]}
              />
              <ColorSwatchRow
                label="Accent Swatch"
                colors={[
                  { name: "Psionic Cyan", hex: "#22D3EE" },
                  { name: "Signal Green", hex: "#4ADE80" },
                  { name: "Verified Blue", hex: "#3B82F6" },
                  { name: "Alert Amber", hex: "#F59E0B" },
                  { name: "Coral Red", hex: "#F87171" },
                ]}
              />
              <SecureSecretField
                label="Paired Host Token"
                placeholder="Enter secret token"
              />
              <SwipeActionDemoRow
                title="Swipe / Tap Triage Row"
                subtitle="Tap row to reveal Pin & Archive actions"
              />
              <ContextMenuDemo />
              <ShimmerSkeletonCard />

              {/* Buttons & Badges */}
              <View
                layout={{ padding: 15, gap: 12, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
                  Buttons & Badges
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <Button label="Primary" variant="primary" size="sm" onPress={() => {}} />
                  <Button label="Secondary" variant="secondary" size="sm" onPress={() => {}} />
                  <Button label="Accent" variant="accent" size="sm" onPress={() => {}} />
                  <Button label="Danger" variant="danger" size="sm" onPress={() => {}} />
                </View>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  <PillBadge label="Connected" tone="ok" />
                  <PillBadge label="Needs approval" tone="warn" />
                  <PillBadge label="Strict TLS" tone="accent" mono={true} />
                  <DiffStatBadge additions={1195} deletions={80} />
                </View>
              </View>

              {/* Typography Specimen */}
              <View
                layout={{ padding: 15, gap: 8, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 18,
                }}
              >
                <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                  EXCLUSIVE TYPEFACE SPECIMEN
                </Text>
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={22}>
                  Psionic Sans Bold 700
                </Text>
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
                  Psionic Sans SemiBold 600
                </Text>
                <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={15}>
                  Psionic Sans Regular 400 — calm, high-legibility darklit prose.
                </Text>
                <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={13}>
                  Psionic Mono 0123456789 · com.openagents.app
                </Text>
              </View>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
