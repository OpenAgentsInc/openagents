# Shared session

## Controls

| Control | data-testid | What it does | Where it sits |
|---|---|---|---|
| Brand home | `site-brand-home` | Returns to OpenAgents home (optional) | Public top navigation |
| Public nav & footer links | `site-link-*` | Navigates to Docs, Models, Status, Explorer, Log in, Terms, or Privacy (optional) | Public top navigation and footer |
| Copy permalink | `shared-session-copy-link` | Copies the read-only session permalink to clipboard (optional) | Shared session header |
| Advanced metadata toggle | `shared-session-advanced*` | Expands or collapses step, tool, and USD spend metadata (optional) | Shared session header |
| Reasoning disclosure row | `shared-reasoning-row-*` | Expands or collapses assistant reasoning markdown for a step (optional) | Conversation step stream |
| Tool call disclosure row | `shared-tool-row-*` | Expands or collapses tool arguments and output for a tool call (optional) | Conversation step stream |
| Code & diff copy button | `oa-codeblock-copy` | Copies fenced code or raw tool payload to clipboard (optional) | CodeBlock and MarkdownView blocks |

## Findings

- Added in `#15050`: Read-only Darklit v2 `/s/:shareId#<key>` session viewer decrypting URL-fragment `AES-256-GCM` ciphertext in-browser via WebCrypto (`0` key bytes sent over HTTP) and rendering `MarkdownView`, `CodeBlock`, collapsible tool `Row`s, and `DiffView`.
