import { useCallback, useMemo, useRef, useState } from "react";
import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type TextInputRef,
} from "nitro-ui-renderer";
import { PsiHighlights } from "psi-highlights";
import type { DaemonFileEntry } from "../../runtime/daemonApi.ts";
import {
  activeFileContentAtom,
  activeFilePathAtom,
  activeThreadSubTabAtom,
  browseWorkspaceDir,
  composerDraftAtom,
  openWorkspaceFile,
  workspaceDirAtom,
  workspaceFilesAtom,
} from "../../state/workbenchAtoms.ts";

const EXT_LANGUAGE_IDS: Readonly<Record<string, { readonly id: number; readonly label: string }>> = {
  sh: { id: 11, label: "Shell" },
  bash: { id: 11, label: "Bash" },
  zsh: { id: 11, label: "Zsh" },
  c: { id: 16, label: "C" },
  h: { id: 16, label: "C Header" },
  cmake: { id: 19, label: "CMake" },
  cc: { id: 25, label: "C++" },
  cpp: { id: 25, label: "C++" },
  cxx: { id: 25, label: "C++" },
  hpp: { id: 25, label: "C++" },
  cs: { id: 26, label: "C#" },
  css: { id: 27, label: "CSS" },
  dart: { id: 32, label: "Dart" },
  diff: { id: 34, label: "Diff" },
  patch: { id: 34, label: "Diff" },
  dockerfile: { id: 35, label: "Docker" },
  env: { id: 36, label: "Env" },
  ex: { id: 37, label: "Elixir" },
  go: { id: 52, label: "Go" },
  graphql: { id: 53, label: "GraphQL" },
  gradle: { id: 55, label: "Gradle" },
  html: { id: 62, label: "HTML" },
  ini: { id: 64, label: "INI" },
  java: { id: 65, label: "Java" },
  js: { id: 67, label: "JS" },
  mjs: { id: 67, label: "JS" },
  cjs: { id: 67, label: "JS" },
  json: { id: 68, label: "JSON" },
  jsonc: { id: 68, label: "JSONC" },
  jsx: { id: 72, label: "JSX" },
  kt: { id: 76, label: "Kotlin" },
  kts: { id: 76, label: "Kotlin" },
  lua: { id: 84, label: "Lua" },
  md: { id: 87, label: "Markdown" },
  nix: { id: 94, label: "Nix" },
  proto: { id: 109, label: "Proto" },
  py: { id: 112, label: "Python" },
  rb: { id: 119, label: "Ruby" },
  rs: { id: 120, label: "Rust" },
  scss: { id: 124, label: "SCSS" },
  sql: { id: 128, label: "SQL" },
  swift: { id: 132, label: "Swift" },
  toml: { id: 135, label: "TOML" },
  ts: { id: 136, label: "TypeScript" },
  mts: { id: 136, label: "TypeScript" },
  tsx: { id: 139, label: "TSX" },
  xml: { id: 150, label: "XML" },
  yaml: { id: 151, label: "YAML" },
  yml: { id: 151, label: "YAML" },
  zig: { id: 152, label: "Zig" },
};

function detectLanguage(filePath: string | undefined): { id: number; label: string } {
  if (!filePath) return { id: 136, label: "Text" };
  const base = filePath.split("/").pop() ?? filePath;
  const lowerBase = base.toLowerCase();
  if (lowerBase === "dockerfile") return { id: 35, label: "Docker" };
  if (lowerBase === "makefile") return { id: 86, label: "Makefile" };
  const dot = lowerBase.lastIndexOf(".");
  if (dot >= 0) {
    const ext = lowerBase.slice(dot + 1);
    const hit = EXT_LANGUAGE_IDS[ext];
    if (hit) return hit;
  }
  return { id: 1, label: "Code" };
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fuzzyMatches(query: string, target: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const t = target.toLowerCase();
  if (t.includes(q)) return true;
  let qi = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi += 1;
  }
  return qi === q.length;
}

function parentDirectory(dirPath: string): string {
  const trimmed = dirPath.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "";
  return trimmed.slice(0, slash);
}

function FileChipButton({
  label,
  tone,
  onPress,
}: {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "neutral";
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onPress();
    return [tap];
  }, [onPress]);

  const palette =
    tone === "cyan"
      ? { bg: "#0E2936", border: "#22D3EE", fg: "#22D3EE" }
      : tone === "emerald"
        ? { bg: "#0A2821", border: "#34D399", fg: "#34D399" }
        : { bg: "#12161D", border: "#1E242D", fg: "#CBD5E1" };

  return (
    <View
      layout={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 8,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={palette.fg}
        fontSize={11}
        fontWeight="semibold"
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function FileEntryRow({
  entry,
  selected,
  onPress,
}: {
  readonly entry: DaemonFileEntry;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onPress();
    return [tap];
  }, [onPress]);

  const isDir = entry.kind === "dir";

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderWidth: 1,
      }}
      style={{
        background: selected ? "#0E1D27" : "#0B0D10",
        borderColor: selected ? "#22D3EE" : "#1E242D",
        cornerRadius: 8,
      }}
      gestureRecognizers={gestures}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
        <View
          layout={{ paddingHorizontal: 6, paddingVertical: 2, borderWidth: 1 }}
          style={{
            background: isDir ? "#0A1E28" : "#12161D",
            borderColor: isDir ? "#164E63" : "#1E242D",
            cornerRadius: 6,
          }}
        >
          <Text
            color={isDir ? "#22D3EE" : "#94A3B8"}
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {isDir ? "[DIR]" : "FILE"}
          </Text>
        </View>

        <Text
          color={isDir ? "#22D3EE" : "#E2E8F0"}
          fontSize={13}
          fontWeight={selected || isDir ? "semibold" : "regular"}
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
          layout={{ flexShrink: 1 }}
        >
          {entry.name}
        </Text>
      </View>

      {!isDir && entry.sizeBytes !== undefined ? (
        <Text
          color="#64748B"
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {formatBytes(entry.sizeBytes)}
        </Text>
      ) : null}
    </View>
  );
}

export function FilesScreen() {
  const files = useAtomValue(workspaceFilesAtom);
  const workspaceDir = useAtomValue(workspaceDirAtom);
  const activeFilePath = useAtomValue(activeFilePathAtom);
  const activeFileContent = useAtomValue(activeFileContentAtom);
  const [composerDraft, setComposerDraft] = useAtom(composerDraftAtom);
  const setSubTab = useAtomSet(activeThreadSubTabAtom);

  const [filterQuery, setFilterQuery] = useState("");
  const filterInputRef = useRef<TextInputRef | null>(null);

  const filteredEntries = useMemo(
    () =>
      files.filter(
        (entry) => fuzzyMatches(filterQuery, entry.name) || fuzzyMatches(filterQuery, entry.path),
      ),
    [files, filterQuery],
  );

  const langInfo = useMemo(() => detectLanguage(activeFilePath), [activeFilePath]);

  const highlightStats = useMemo(() => {
    if (!activeFileContent) {
      return { tokenCount: 0, ok: true };
    }
    try {
      const lexer = new PsiHighlights();
      const buffer = lexer.tokenize(activeFileContent, langInfo.id);
      if (!buffer) {
        return { tokenCount: 0, ok: false };
      }
      const pairs = new Uint32Array(buffer);
      let count = 0;
      for (let i = 1; i < pairs.length; i += 2) {
        if (pairs[i] !== 0xffffffff) {
          count += 1;
        }
      }
      return { tokenCount: count, ok: true };
    } catch {
      return { tokenCount: 0, ok: false };
    }
  }, [activeFileContent, langInfo.id]);

  const sourceLines = useMemo(() => {
    if (!activeFileContent) return [];
    return activeFileContent.replace(/\r\n/g, "\n").split("\n");
  }, [activeFileContent]);

  const handleGoUp = useCallback(() => {
    void browseWorkspaceDir(parentDirectory(workspaceDir));
  }, [workspaceDir]);

  const handleOpenEntry = useCallback((entry: DaemonFileEntry) => {
    if (entry.kind === "dir") {
      void browseWorkspaceDir(entry.path);
    } else {
      void openWorkspaceFile(entry.path);
    }
  }, []);

  const handleReferenceInChat = useCallback(() => {
    if (!activeFilePath) return;
    const mention = `@${activeFilePath}`;
    const trimmed = composerDraft.trimEnd();
    const next = trimmed ? `${trimmed} ${mention} ` : `${mention} `;
    setComposerDraft(next);
    setSubTab("chat");
  }, [activeFilePath, composerDraft, setComposerDraft, setSubTab]);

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
      {/* Top Fuzzy Filter + Directory Breadcrumb + Up Button */}
      <View
        layout={{
          flexDirection: "column",
          gap: 8,
          padding: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <TextInput
          ref={filterInputRef}
          defaultValue=""
          placeholder="Fuzzy filter workspace files..."
          verbatim={true}
          multiline={false}
          onTextChanged={(change) => {
            setFilterQuery(change.text);
          }}
          layout={{
            minHeight: 38,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: "#050709",
            borderColor: "#1E242D",
            cornerRadius: 8,
          }}
        />

        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Text
            color="#94A3B8"
            fontSize={12}
            fontWeight="semibold"
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
            layout={{ flexShrink: 1 }}
          >
            {workspaceDir ? `workspace / ${workspaceDir}` : "workspace /"}
          </Text>

          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text color="#64748B" fontSize={11} numberOfLines={1} iosRenderer="core-text">
              {`${filteredEntries.length} items`}
            </Text>
            {workspaceDir !== "" ? (
              <FileChipButton label="↑ Up" tone="cyan" onPress={handleGoUp} />
            ) : null}
          </View>
        </View>
      </View>

      {/* Directory & File List */}
      <View
        layout={{
          height: 184,
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: "#000000",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <ScrollView
          showsVerticalScrollIndicator={true}
          contentInsetAdjustmentBehavior="never"
          layout={{ flexGrow: 1 }}
          style={{ background: "#000000" }}
        >
          <ScrollViewContent
            layout={{
              flexDirection: "column",
              gap: 6,
              padding: 8,
            }}
            style={{ background: "#000000" }}
          >
            {filteredEntries.length === 0 ? (
              <View layout={{ padding: 12 }}>
                <Text color="#64748B" fontSize={12}>
                  {filterQuery.trim()
                    ? `No entries match "${filterQuery.trim()}".`
                    : "No files in this directory."}
                </Text>
              </View>
            ) : (
              filteredEntries.map((entry) => (
                <FileEntryRow
                  key={`${entry.kind}:${entry.path}`}
                  entry={entry}
                  selected={entry.kind === "file" && entry.path === activeFilePath}
                  onPress={() => handleOpenEntry(entry)}
                />
              ))
            )}
          </ScrollViewContent>
        </ScrollView>
      </View>

      {/* Active File Viewer Pane */}
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          flexDirection: "column",
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        {/* File Viewer Header */}
        <View
          layout={{
            flexDirection: "column",
            gap: 8,
            padding: 10,
            borderWidth: 0,
          }}
          style={{ background: "#0B0D10" }}
        >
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
              fontSize={12}
              fontWeight="semibold"
              numberOfLines={1}
              ellipsizeMode="tail"
              iosRenderer="core-text"
              layout={{ flexShrink: 1 }}
            >
              {activeFilePath ?? "Select a file to inspect"}
            </Text>

            {activeFilePath ? (
              <FileChipButton
                label="Reference in Chat"
                tone="cyan"
                onPress={handleReferenceInChat}
              />
            ) : null}
          </View>

          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
              style={{
                background: "#0A2821",
                borderColor: "#10B981",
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
                {highlightStats.ok
                  ? `PsiHighlights · ${highlightStats.tokenCount} tok`
                  : "PsiHighlights · idle"}
              </Text>
            </View>

            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
              style={{
                background: "#0A1E28",
                borderColor: "#164E63",
                cornerRadius: 999,
              }}
            >
              <Text
                color="#22D3EE"
                fontSize={10}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {`${langInfo.label} · ${sourceLines.length} lines`}
              </Text>
            </View>
          </View>
        </View>

        {/* Scrollable Numbered Source Lines */}
        <ScrollView
          showsVerticalScrollIndicator={true}
          contentInsetAdjustmentBehavior="never"
          layout={{ flexGrow: 1, flexShrink: 1 }}
          style={{ background: "#000000" }}
        >
          <ScrollViewContent
            layout={{
              flexDirection: "column",
              gap: 2,
              paddingHorizontal: 10,
              paddingVertical: 10,
            }}
            style={{ background: "#000000" }}
          >
            {sourceLines.length === 0 ? (
              <Text color="#64748B" fontSize={12}>
                Tap a file above to load source lines and run native wasm2c syntax lexing.
              </Text>
            ) : (
              sourceLines.map((line, index) => (
                <View
                  key={`ln-${index}`}
                  layout={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 10,
                  }}
                >
                  <Text
                    color="#475569"
                    fontSize={11}
                    textAlign="end"
                    numberOfLines={1}
                    iosRenderer="core-text"
                    layout={{ width: 32 }}
                  >
                    {String(index + 1)}
                  </Text>
                  <Text
                    color="#E2E8F0"
                    fontSize={12}
                    layout={{ flexGrow: 1, flexShrink: 1 }}
                  >
                    {line.length > 0 ? line : " "}
                  </Text>
                </View>
              ))
            )}
          </ScrollViewContent>
        </ScrollView>
      </View>
    </View>
  );
}
