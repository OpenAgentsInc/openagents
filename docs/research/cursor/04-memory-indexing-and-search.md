# 04 — Memory, Codebase Indexing & Search

Cursor `3.31.15` does **not** rely on a single monolithic RAG or memory store. Instead, it composes **five distinct memory layers** with **two local/hybrid search & indexing pipelines** (`anysphere.cursor-retrieval` for codebases and `conversation-search.db` for past conversations).

---

## 1. The Five Layers of Agent Memory

| Layer | Where It Lives | How the Agent Accesses It | Scope & Cap |
|---|---|---|---|
| **1. Persistent `AgentStores`** | `~/Library/Application Support/Cursor/AgentStores/cursor_agent_stores/` | Normal `Read`, `Write`, `StrReplace`, `Glob`, `Grep` on paths injected in `<user_info>` | Per-session (`<cid>`), per-user (`u<uid>`), team (`t<tid>`), automation, peer/shared (`100 MiB` live cap) |
| **2. Rules & Project Brain** | `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`, `brain` context cards, user/team rules | Injected in `blob[1]` `<rules>` (`28,960` tokens in `f8a2ab8d`) or loaded lazily (`request-context-lazy-rule-bodies.js`) | Workspace, user, and team |
| **3. Skills Catalog** | `~/.cursor/skills/`, `~/.cursor/skills-cursor/`, `.cursor/skills/`, plugin skills | Ranked & budgeted catalog in `blob[1]` `<agent_skills>` (`6,216` tokens); full `SKILL.md` read on demand | Global + workspace |
| **4. Episodic Chat Memory** | `conversation-search.db` (FTS5) + `~/.cursor/projects/<slug>/agent-transcripts/<uuid>.jsonl` | `SearchConversations` dynamic tool + `Read`/`Grep` on `.jsonl` paths in `<agent_transcripts>` | Local + cached cloud chats |
| **5. Server Knowledge Base** | `aiserver.v1.AiService/{PotentiallyGenerateMemory, FetchRelevantKnowledgeForConversation}` | Server-extracted background memories (disabled under strict private-inference lockdown) | Account / repo |

### Deep Dive: `AgentStores` (`cursor_agent_stores`)

The standout memory addition in Cursor 3.x is **`AgentStores`**, managed by `cursor-agent-host` and `molten/dist/engine/user-store-sync-worker.cjs`.

At turn 0, `blob[1]` (`<user_info>`) mounts real local directories directly into the prompt:

```text
Available persistent agent stores:
- Current agent's store: /Users/<user>/Library/Application Support/Cursor/AgentStores/cursor_agent_stores/f8a2ab8d-52e7-4749-a8f6-76131eca37cf/files
- User's personal store: /Users/<user>/Library/Application Support/Cursor/AgentStores/cursor_agent_stores/u<userId>/files
Use normal file tools with these absolute paths to read or write store contents. When the user says "my user store" or "my personal store," use .../u<userId>/files. Only use stores listed here; omitted stores are unavailable.
```

 Code in `agent-harness.cjs` reveals seven mount kinds:
- `self` (`<composerId>`) — scratch/persistent filesystem for the current agent session
- `user` (`u<userId>` or `t<teamId>-u<userId>`) — cross-session, cross-repo personal store synced across machines/cloud agents
- `team` (`t<teamId>`) — shared team store (`AgentStoreShareVisibility.TEAM`)
- `automation` — shared store across runs of a recurring automation
- `bot` — a bot's own persistent store
- `home` — a named agent's shared home store
- `PEER` / `SHARE` — mounted peer or public/team shared stores (optionally `(read-only)`)

#### Sync, Quota & Eviction Mechanics on Disk

Each store directory `<storeId>/` contains `files/` (the working tree) and `.sync/`:
- **`.sync/mount.json` & `.sync/root-id`:** Identifies mount kind (`"self"`, `"principal"`), `mountKey`, `readOnly` flag, and remote root UUID.
- **`.sync/index.sqlite` (WAL):** Tracks synced files, sizes, `base_etag` optimistic concurrency tokens, `mutation_id`, and `pending_rmdirs`. Three SQLite triggers (`files_tlb_ai`, `files_tlb_au`, `files_tlb_ad`) maintain `meta.total_live_bytes` atomically on every insert/update/delete to enforce the **`100 MiB` (`100 * 1024 * 1024`) per-store quota**.
- **Conflict notices (`agent-store-conflict-notice.js`):** When concurrent local/cloud agents edit the same store file (`base_etag` mismatch), `enableAgentStoreConflictNotices` injects a structured conflict notice into the agent's next turn.
- **Pin leases & LRU eviction:** Active windows write lease files to `.control/<storeId>/pins/<pid>-<uuid>.json` (`{"pid": 9046, "purpose": "foreground", ...}`). Unpinned session stores are periodically swept into `.evicted/` (`.store-eviction-cursor`) so inactive stores do not accumulate disk usage indefinitely.

---

## 2. Conversation Indexing (`conversation-search.db` + `SearchConversations`)

`molten/dist/engine/search-worker.cjs` maintains `globalStorage/conversation-search.db` using SQLite's **FTS5** engine:

```sql
CREATE TABLE conversations (
  fts_rowid INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('local', 'cloud-cache')),
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  branches TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  is_archived INTEGER NOT NULL,
  root_fingerprint TEXT,
  cache_fingerprint TEXT,
  UNIQUE(source, scope, id)
);

CREATE VIRTUAL TABLE conversation_fts USING fts5(
  title,
  body,
  branches,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
```

- **Incremental reconciliation:** `conversation_search_candidates` and `conversation_search_reconciliation` track dirty `composerId`s and compare `root_fingerprint` against `state.vscdb` so unchanged chats are never re-tokenized.
- **Unified local + cloud recall:** Indexes both `'local'` IDE sessions and `'cloud-cache'` background/web agents, bounded by `conversation_search_settings.effective_conversation_cap`.
- **Agent guidance (`SearchConversations` description):** Explicitly warns the model that FTS5 requires **every** unquoted keyword to match (`AND` semantics), instructing it to *"run several searches with 1-2 keywords each instead"* rather than one long natural-language query.

---

## 3. Codebase Indexing (`anysphere.cursor-retrieval`)

Codebase semantic indexing lives in `/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-retrieval/` (`dist/main.js` + `worker/dist/main.js`), backed by native Rust/N-API modules `@anysphere/file-service`, `@anysphere/tree-chunk-napi`, and `tree-sitter`.

```mermaid
sequenceDiagram
    participant FS as Workspace + Rust Merkle/Chunker
    participant CR as cursor-retrieval Extension
    participant RS as aiserver.v1.RepositoryService

    CR->>FS: Scan .gitignore/.cursorignore -> write embeddable_files.txt
    FS-->>CR: Root SHA-256 Merkle hash + 256-dim SimHash (796 ms for 28.6k files)
    CR->>FS: getImportantPaths(100) -> write high_level_folder_description.txt
    CR->>RS: FastRepoInitHandshakeV2(rootHash, simhash[256], pathKeyHash, doCopy=true)
    alt Server has matching rootHash or close SimHash index (fork / worktree / teammate)
        RS-->>CR: Copy/reuse server index + delta mismatch roots
    else Mismatched subtrees
        loop Recursive Merkle walk (maxSyncMerkleBatchSize)
            CR->>RS: SyncMerkleSubtreeV2(local_partial_path)
            RS-->>CR: match | mismatch(children[])
        end
        CR->>FS: AST chunk changed files (@anysphere/tree-chunk-napi + tree-sitter)
        CR->>CR: Encrypt relative paths (AES pathEncryptionScheme)
        CR->>RS: FastUpdateFileV2(chunks, encryptedPaths)
    end
    CR->>RS: FastRepoSyncComplete + EnsureIndexCreated
```

### Key Indexing Mechanisms Verified in Code & Logs

1. **Sub-second Rust Merkle + 256-dim SimHash (`796.4 ms` on `openagents`):**
   On workspace open, `cursor-retrieval` enumerated `embeddable_files.txt` (`263,707` bytes of paths), computed the full repo Merkle root (`1e701c22...`) in **796 ms**, and generated a **256-element SimHash vector** (`Computed simhash vector of length: 256`). Sending `SimilarityMetricType.SIMHASH` with `doCopy: true` in `FastRepoInitHandshakeV2` lets Cursor clone an existing vector index on the server when a developer opens a git worktree, branch, or fork—uploading only the small Merkle delta!
2. **Client-Side Path Encryption (`pathEncryptionScheme`):**
   File paths are encrypted client-side before upload using a per-repo `pathEncryptionKey` (identified to the server only by `pathKeyHash` SHA-256 `f152150e...`). When `cursor.getPrivacyMode()` is active, `pathKey` is sent as `""` so Cursor's servers never possess the persistent decryption key at rest.
3. **`high_level_folder_description.txt`:**
   `merkleClient.getImportantPaths(100)` ranks the top 100 structural files (`README.md`, `CONTRIBUTING.md`, `INVARIANTS.md`, key build/entry files) and caches them in `workspaceStorage/<wid>/anysphere.cursor-retrieval/high_level_folder_description.txt` for fast repository orientation.
4. **Dynamic Gating of `SemanticSearch`:**
   In our live `openagents` workspace log, `cursor-retrieval` logged `"Not creating an indexing watcher: this workspace does not require one"` (`status: "not-indexed"` under current `codebaseTelemetryV2` / `trainingOptIn` state). Because the workspace index was inactive, `enableSemanticSearch` evaluated to `false` in `model-session-profile.js`, and **`SemanticSearch` was cleanly omitted from both Tier 1 and Tier 2 tools** in `f8a2ab8d`—forcing `gemini-4-neon` onto fast local `Glob` + `Grep` instead of exposing a dead semantic search tool.

---

## 4. Bounding Rules, Skills & Project Brain Context (`daemon.cjs`)

1. **Usage-Ranked `2%` Skill Catalog Budget (`../agent/dist/prompts/skill-catalog-budget.js`):**
   Caps `<agent_skills>` at `INITIAL_SKILL_CATALOG_CONTEXT_FRACTION = 0.02` (`2%` of the model's context window), reserves `USAGE_PINNED_BUDGET_FRACTION = 0.5` (`50%`) for recently/frequently used skills (`skill-catalog-usage-rank.js`), truncates descriptions (`480` -> `24` chars), collapses skills below `80` chars (`BRIEF_DESCRIPTION_PATH_ONLY_THRESHOLD`) to `{name, path}` only, and caps omitted-directory notices at `5`.
2. **Lazy Rule Bodies & Actor Scoping (`../agent-client/dist/request-context-lazy-rule-bodies.js`, `../agent/dist/utils/scoped-rule-filtering.js`):**
   `LazyRuleBodiesGate` (`LAZY_RULE_BODIES_HEADER`) withholds full markdown bodies for non-`alwaysApply` rules until referenced, while `scoped-rule-filtering.js` filters monorepo rules by frontmatter `metadata.scopedTo` actor email identities so developers only pay tokens for rules relevant to their team/subtree.
3. **Bounded `4 KiB` Project Brain Card (`../agent-core/dist/project-brain/context-card.js`):**
   `BRAIN_CONTEXT_CARD_PATH` (`context-card.json`) enforces `BRAIN_CONTEXT_CARD_MAX_LENGTH = 4096` bytes (`~1,000` tokens) for high-signal repo commands, architecture boundaries, and pitfalls—avoiding the token tax of injecting raw directory listings into the system prompt.
