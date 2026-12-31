import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, useSafeAreaInsets, View } from "nitro-ui-renderer";
import { DiffFileCard, DiffSummaryStrip, type DiffFileModel } from "../components/DiffView.tsx";
import { BackButton } from "../ui/BackButton.tsx";
import { PillBadge } from "../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { THEME } from "../ui/theme.ts";

export function SessionDiffsScreen(props: {
  readonly title: string;
  readonly files: ReadonlyArray<DiffFileModel>;
  readonly onBack: () => void;
}) {
  const safeArea = useSafeAreaInsets();
  const [selectedPath, setSelectedPath] = useState(props.files[0]?.path ?? "");
  const selected = props.files.find((f) => f.path === selectedPath) ?? props.files[0];

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingTop: Math.max(54, safeArea.top + 8),
          paddingBottom: 12,
          paddingHorizontal: 14,
        }}
        style={{ background: THEME.bg }}
      >
        <BackButton onPress={props.onBack} />

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.bold}
          fontSize={16}
          textAlign="center"
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          {`Changes · ${props.title}`}
        </Text>

        <PillBadge
          label={`${props.files.length} ${props.files.length === 1 ? "file" : "files"}`}
          tone="accent"
          mono={true}
        />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ padding: 16, gap: 14, paddingBottom: 48 }}>
          {props.files.length === 0 ? (
            <View
              layout={{ padding: 20, gap: 8, borderWidth: 1 }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.border,
                cornerRadius: 16,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
                No file diffs recorded in this session
              </Text>
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                File edits performed by tools will appear here automatically with unified diffs.
              </Text>
            </View>
          ) : (
            <>
              <DiffSummaryStrip
                files={props.files}
                selectedPath={selected?.path ?? ""}
                onSelect={setSelectedPath}
              />
              {selected ? <DiffFileCard key={selected.path} file={selected} defaultExpanded={true} /> : null}
            </>
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
