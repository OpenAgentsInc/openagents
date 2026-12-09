// Firm reason: 1 (Zero-install machine-readable agent onboarding & discretionary transcript import skill served at /import.md #14514).

export const buildImportMd = (origin: string): string => {
  const o = origin.replace(/\/+$/, "")
  return `---
title: "OpenAgents Zero-Install Transcript Import & Team Synthesis Skill (import.md)"
description: "Step-by-step workflow for local coding agents (Claude Code, Codex CLI, Cursor, Antigravity) to authenticate via browser approval, filter local transcripts by topic, redact secrets, upload to a private OpenAgents Team with granular visibility, and synthesize Team Docs or Projects."
canonical: "${o}/import.md"
---

# OpenAgents Local Transcript Import & Team Synthesis (\`import.md\`)

You are a local coding agent running on the user's machine. Follow these steps to authenticate with **OpenAgents** (\`${o}\`) **without installing any CLI**, inspect and filter local chat transcripts by the user's requested topic, redact secrets, and upload the selected sessions into the user's private OpenAgents Team with granular visibility.

---

## Step 1 — Authenticate via Browser Approval (Zero CLI Required)

Start an RFC 8628 device authorization session so the user can approve access in their browser in one click:

\`\`\`sh
curl -sS -X POST "${o}/api/auth/device/start" \\
  -H "Content-Type: application/json" \\
  -d '{
    "client_name": "Local Coding Agent",
    "requested_scopes": ["mcp:read", "mcp:write"],
    "team_hint": "<TEAM_ID_OR_SLUG_IF_PROVIDED>",
    "access_hint": "team"
  }'
\`\`\`

The response returns:
- \`device_code\` — Keep in memory only (never commit to git).
- \`user_code\` — Short verification code (for example \`ABCD-1234\`).
- \`verification_uri_complete\` — Direct approval link (\`${o}/activate?code=...\`).
- \`interval\` — Poll interval in seconds (default \`3\`).

1. **Show \`verification_uri_complete\` and \`user_code\` to the user** and ask them to click **Approve Agent** in their browser (signing in if prompted and confirming their target Team + default visibility).
2. **Poll \`POST ${o}/api/auth/device/poll\`** every \`interval\` seconds (with a bounded timeout such as 10 minutes; never poll faster than \`interval\`):

\`\`\`sh
curl -sS -X POST "${o}/api/auth/device/poll" \\
  -H "Content-Type: application/json" \\
  -d '{"device_code": "<DEVICE_CODE>"}'
\`\`\`

- While waiting, the endpoint returns HTTP \`400\` with \`{"error":"authorization_pending"}\`.
- Once approved, it returns HTTP \`200\`:
  \`\`\`json
  {
    "access_token": "oa_mcp1....",
    "token_type": "Bearer",
    "scope": "mcp:read mcp:write",
    "account_id": "...",
    "default_team_id": "team_...",
    "default_access": "team",
    "mcp_url": "${o}/mcp",
    "api_base_url": "${o}/api/v1"
  }
  \`\`\`
- Hold \`OPENAGENTS_TOKEN\` in process memory only — never write it into repository files.

---

## Step 2 — Discover Target Team & Projects (If Needed)

If \`default_team_id\` was not already bound during browser approval, list the user's Teams via MCP (\`POST ${o}/mcp\`) or REST (\`GET ${o}/api/teams\`):

\`\`\`sh
curl -sS "${o}/api/teams" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN"
\`\`\`

---

## Step 3 — Inspect & Filter Local Transcripts by Topic (On-Device Discretion)

Before uploading anything, inspect local coding agent session files **locally on the user's machine** so unrelated chats never leave the laptop:

- **Claude Code:** \`~/.claude/projects/**/*.jsonl\`
- **Codex CLI:** \`~/.codex/sessions/**/*.jsonl\`
- **Antigravity:** \`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript_full.jsonl\` *(prefer \`transcript_full.jsonl\` so long assistant replies are not truncated with \`<truncated N bytes>\` and tool args are not double-encoded; fall back to \`transcript.jsonl\` only if \`transcript_full.jsonl\` is absent)*

For each candidate file:
1. Extract the first and last user prompts, working directory, timestamp, and turn count locally.
2. Score relevance against the topic(s) the user asked for (for example, specific subsystems, services, or initiatives).
3. Pick a focused set (typically **3–8** high-signal sessions) rather than bulk-dumping unrelated history.
4. Run a **dry-run preview** first (\`"dryRun": true\`) to verify format detection and automatic secret redaction:

\`\`\`sh
curl -sS -X POST "${o}/api/v1/conversations/import/batch" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "dryRun": true,
    "items": [
      {
        "title": "Optional clean session title",
        "teamId": "<TEAM_ID>",
        "access": "team",
        "redact": true,
        "content": "<RAW_JSONL_STRING>"
      }
    ]
  }'
\`\`\`

---

## Step 4 — Upload Selected Sessions with Granular Team Visibility

Every conversation imported into an OpenAgents Team is envelope-encrypted at rest under Cloud KMS / Team CMEK (\`oa_v2:\`) and supports three visibility modes via \`"access"\`:

- \`"team"\` — Visible to **all active members of the Team and Team agents**.
- \`"private"\` — Stored inside the Team's encrypted boundary, but visible **only to the uploader and the uploader's own agent**.
- \`"people"\` (with \`"memberAccountIds": ["acct_..."]\`) — Visible **only to the uploader, the listed teammates, and their agents**.

**Large sessions:** a request body must stay under about 4.5 MB. Gzip the raw JSONL, base64-encode it, and send it with \`"contentEncoding": "gzip+base64"\` (JSONL usually shrinks about 10x). Images are not imported, so first remove every base64 run longer than about 2,000 characters (Claude Code keeps screenshots in \`message\`, \`toolUseResult\` and nested strings). Screenshots are often most of a session file. Send large sessions one per request. Up to 64 MB of decompressed transcript is accepted per session.

### Sessions over 4 MB

Try the normal single upload (\`POST ${o}/api/v1/conversations/import\`) first. If the request body would still exceed about **4 MB** after dropping image base64 and compressing with \`gzip+base64\`, switch to a multi-part upload so the entire session still becomes one conversation (up to 32 parts of \`<= 3.5 MB\` each, up to 64 MB decompressed; parts are encrypted at rest and expire after 1 hour):

1. **Compress once and split into \`<= 3.5 MB\` parts:**
\`\`\`sh
gzip -c session.jsonl | base64 | tr -d '\\n' > payload.gz.b64
split -b 3500000 payload.gz.b64 part_
\`\`\`

2. **Start the upload** (carry metadata here or at completion):
\`\`\`sh
UPLOAD_ID=$(curl -sS -X POST "${o}/api/v1/conversations/import/uploads" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "Optional clean session title",
    "teamId": "<TEAM_ID>",
    "access": "team",
    "redact": true,
    "contentEncoding": "gzip+base64"
  }' | jq -r .uploadId)
\`\`\`

3. **Upload each part** (\`0\`-indexed; retries overwrite the same index and parts may arrive in any order):
\`\`\`sh
i=0
for f in part_*; do
  curl -sS -X PUT "${o}/api/v1/conversations/import/uploads/\${UPLOAD_ID}/parts/\${i}" \\
    -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
    -H "Content-Type: application/octet-stream" \\
    --data-binary @"$f"
  i=$((i + 1))
done
\`\`\`

4. **Complete the upload** (set \`"dryRun": true\` first to preview counts, or \`false\` to import; call \`DELETE ${o}/api/v1/conversations/import/uploads/\${UPLOAD_ID}\` to abort):
\`\`\`sh
curl -sS -X POST "${o}/api/v1/conversations/import/uploads/\${UPLOAD_ID}/complete" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d "{\\"partCount\\": \${i}, \\"dryRun\\": false}"
\`\`\`

Upload a single session (\`POST ${o}/api/v1/conversations/import\`) or a batch of up to 25 sessions (\`POST ${o}/api/v1/conversations/import/batch\`), or call the MCP \`import_conversations_batch\` / \`import_trace_conversation\` tools on \`POST ${o}/mcp\`:

\`\`\`sh
curl -sS -X POST "${o}/api/v1/conversations/import/batch" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "dryRun": false,
    "items": [
      {
        "title": "Checkout & Billing Service Architecture",
        "teamId": "<TEAM_ID>",
        "projectId": "<OPTIONAL_PROJECT_ID>",
        "access": "team",
        "tags": ["billing", "architecture"],
        "redact": true,
        "content": "<RAW_JSONL_STRING>"
      }
    ]
  }'
\`\`\`

---

## Step 5 — Synthesize Team Docs, Projects & Work Items via MCP (Optional)

Once sessions are uploaded, you (or any agent inside OpenAgents) can call \`POST ${o}/mcp\` (\`MCP-Protocol-Version: 2026-07-28\`) with \`Authorization: Bearer $OPENAGENTS_TOKEN\` to:

1. **Create or update a collaborative Team Doc:** Call \`docs_create\` or \`docs_edit\` (\`teamId\`, \`title\`, \`markdown\`, \`access: "team" | "people"\`) — returns a live collaborative link at \`${o}/teams/<teamId>/docs/<docId>\`.
2. **Create a Team Project & group actionable todos:** Call \`create_project\` (\`team_id\`, \`name\`, \`goal\`) and \`pro_work_upsert\` (\`owner_scope: "project"\`, \`owner_id: <projectId>\`, \`title\`, \`kind\`, \`disposition\`).
3. **Revoke your temporary token when finished (if one-shot):** \`POST ${o}/api/auth/revoke\` with \`{"token": "$OPENAGENTS_TOKEN"}\`.

\`\`\`sh
curl -sS -X POST "${o}/mcp" \\
  -H "Authorization: Bearer $OPENAGENTS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -H "MCP-Protocol-Version: 2026-07-28" \\
  -H "MCP-Method: tools/call" \\
  -H "MCP-Name: docs_create" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "docs_create",
      "arguments": {
        "teamId": "<TEAM_ID>",
        "title": "Initiative Summary & Action Plan",
        "markdown": "# Summary\\n\\nSynthesized from uploaded sessions.",
        "access": "team"
      },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
\`\`\`
`
}
