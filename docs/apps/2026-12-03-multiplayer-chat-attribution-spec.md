# Multiplayer Chat Speaker Attribution & AI Awareness Spec

- **Date:** 2026-12-03
- **Issue:** `#14335` (https://github.com/OpenAgentsInc/openagents/issues/14335)
- **Status:** Implementing
- **Scope:** `packages/shared`, `packages/ui`, `apps/web` (`SessionHub`, `sessionStartTurn`, `sessionControlRoutes`, `SessionChatViewSlice`, `ProjectWorkspacePage`)

---

## 1. Problem & Goal

OpenAgents supports shared team and project conversations where multiple team members can view and post into the same thread (e.g. a Graphene Grotto / SPLICEBOTS project chat). Today, however, user messages carry **no speaker identity**:

1. **UI gap:** Every user message renders as an anonymous bubble with no avatar or display name, so teammates cannot tell who said which message.
2. **AI gap:** Both the current turn prompt and `buildRecallHistory(cur.messages)` strip speaker identity, so the AI has no idea who is talking now or who asked earlier questions in the thread.

This spec defines end-to-end **multiplayer speaker attribution** so:
- Every user message (and live steer) in a conversation durably records its authenticated `MessageAuthor` (`accountId`, `name`, optional `email`, optional `avatarUrl`) in Convex `turnEvents`.
- The shared UI (`@openagentsinc/ui` `MessageRow` + `Transcript`) displays each speaker's avatar/initials and display name on user messages in multiplayer chats (team threads, shared threads, or any thread with multiple distinct authors), while keeping solo personal chats visually clean and uncluttered.
- The AI receives explicit speaker attribution on both the current turn (`[Speaker: <Name>]`) and every prior user turn in `buildRecallHistory` (`[<Name>]: <message>`), plus a concise multiplayer participant roster in the pinned context so the assistant always knows who is talking and who said what.

---

## 2. Data Model & Wire Compatibility

### 2.1 `MessageAuthor` (`packages/shared/src/wire.ts`)
```ts
export const MessageAuthor = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  email: Schema.optional(Schema.String),
  avatarUrl: Schema.optional(Schema.String)
})
export type MessageAuthor = typeof MessageAuthor.Type
```
- Added as `author: Schema.optional(MessageAuthor)` on `ChatMessage`.

### 2.2 Zero-Migration Durable Persistence in Convex `turnEvents`
- `encodeComposerContextToolArgs` / `decodeComposerContextToolArgs` in `packages/shared/src/composer.ts` already serialize rich per-message metadata inside `turnEvents.toolArgs` (`toolName: "__oa_composer_context__"`).
- Adding optional `author?: MessageAuthor` to `ComposerContextPayload` persists speaker identity durably in Convex `turnEvents` immediately with **zero schema-migration lag or backward-compatibility breaks** on live deployments.
- `foldCloudEventsToSnapshot` (`packages/shared/src/cloud-wire.ts`) decodes `composerCtx.author` on both `case "user_message"` and `case "approval"` (`approvalStatus === "steered"`) and attaches `author` to the folded `ChatMessage`.
- Legacy events without `author` fold cleanly with `author: undefined`.

---

## 3. Server Attribution & AI Speaker Awareness

### 3.1 Capturing Authenticated Speaker (`sessionControlRoutes.ts` → `SessionHub.ts` → `sessionStartTurn.ts`)
- Extend `SessionContext` in `SessionHub.ts` with optional:
  - `authorName?: string`
  - `authorEmail?: string`
  - `authorAvatarUrl?: string`
- `sessionControlRoutes.ts` populates `authorName: principal.label` and `authorEmail: principal.email` on `POST /api/sessions/:id/turn` and `POST /api/sessions/:id/steer`.
- `sessionStartTurn.ts` builds `speakerAuthor: MessageAuthor` (using `authorName` → email local-part → `"Member"`) and persists it in `__oa_composer_context__` on `user_message` (and in `steer` events via `SessionHub.steer`).

### 3.2 Making the AI Know Who Is Talking
- Determine `isMultiplayer` for a turn:
  - `Boolean(activeTeamId || conv?.teamId || conv?.isShared || hasMultipleDistinctAuthors(cur.messages, accountId))`
- When `isMultiplayer` is `true`:
  1. **Prior turns (`buildRecallHistory`):** Pass `{ includeAuthors: true }` so every prior user message with an `author.name` is formatted as `[<author.name>]: <text>` (instead of anonymous `<text>`).
  2. **Current turn (`effectiveTask` sent to worker/LLM):** Prefix the prompt delivered to the agent with `[Speaker: <Name>]` (or `[Speaker: <Name> (<email>)]` when helpful), while keeping the persisted `user_message.text` **clean and unprefixed** for human UI display and copy/edit actions!
  3. **Multiplayer system/pinned context:** Append a concise `## Multiplayer Conversation` note to `pinned` context listing the known participants in the thread and the current speaker (`Current speaker: <Name>`), instructing the AI to address the current speaker appropriately and distinguish each participant's messages.
- When `isMultiplayer` is `false` (solo personal chat): zero extra prefix or prompt overhead.

---

## 4. Shared UI Rendering (`@openagentsinc/ui` + `apps/web/src/client`)

### 4.1 When to Display Author Badges
- Compute `showUserAuthors = Boolean(multiplayer || distinctAuthorCount > 1)` in `Transcript` / `SessionChatViewSlice` / `ProjectWorkspacePage` (where `multiplayer = Boolean(snapshot.teamId || snapshot.isShared)`).
- Solo personal chats remain visually identical (no noisy self-avatar on every message).

### 4.2 Author Header in `MessageRow.ts`
- When `msg.role === "user"` and `options?.showUserAuthor` is true and `msg.author` is present:
  - Render a compact, right-aligned author header (`data-testid="user-message-author"`) directly above the user `Bubble`:
    - **Avatar:** 20×20 circular `<img>` if `msg.author.avatarUrl` is present, otherwise a deterministic hue-hashed initials badge (2 uppercase letters, e.g. `CD`, `KK`) with accessible `aria-hidden="true"`.
    - **Display Name:** `msg.author.name` (`text-[11px] font-medium text-secondary`), with a subtle `You` pill when `options?.currentAccountId === msg.author.accountId`.
- Also update `Transcript.ts` landmark labels and Markdown export in `App.ts` (`CloudIdeTypes.ts`) to use `msg.author.name` when present.

---

## 5. Verification Plan

1. **Shared unit tests (`packages/shared/tests/multiplayer-chat.test.ts`):**
   - `encodeComposerContextToolArgs` / `decodeComposerContextToolArgs` round-trips `MessageAuthor`.
   - `foldCloudEventsToSnapshot` preserves `author` across `user_message` and `steered` events for multiple users (`Christopher David`, `Kiki`).
   - `buildRecallHistory(messages, { includeAuthors: true })` attributes each prior user turn (`[Christopher David]: ...`, `[Kiki]: ...`) while leaving solo `{ includeAuthors: false }` unprefixed.
   - `formatMultiplayerSpeakerPrompt` & `buildMultiplayerPinnedContext` attribute the current speaker and list participants cleanly.
2. **Server integration test (`apps/web/src/tests/MultiplayerChat.test.ts`):**
   - Two distinct authenticated accounts (`acct_chris`, `acct_kiki`) post turns into the same team conversation via `SessionHub.startTurn`.
   - Verify Convex/SessionEventStore events store each user's `MessageAuthor`, folded `SessionSnapshot.messages` carry distinct `author` records, and the worker receives `[Speaker: Kiki]` + `[Christopher David]: ...` recall history on Kiki's turn!
3. **UI Play test (`apps/web/src/tests/MultiplayerChatUi.play.test.ts`):**
   - Render a team `SessionSnapshot` with messages from `Christopher David` and `Kiki`.
   - Verify `[data-testid="user-message-author"]` renders both names and initials badges (`CD`, `KK`), and verify a solo personal chat does NOT clutter user bubbles with author headers.
4. **Full checks:** `pnpm check:packages && pnpm test:packages`, `pnpm --dir apps/web check`, `check:ui`, `check:arch`, `check:public-boundary`, `build`.
