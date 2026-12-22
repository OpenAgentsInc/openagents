# OpenAgents Books

Repository-hosted and companion technical books for OpenAgents, Psionic, and Coax:

| Book | Location | Scope |
| --- | --- | --- |
| *Pretraining Uncensored* | [pretraining-uncensored/README.md](pretraining-uncensored/README.md) | Concise 8-chapter conceptual field guide + minimal runnable Python covering strictly the pretraining topics blocked by Claude Opus 5.6 (`frontier_llm` safeguards) |
| *Reverse Engineering Claude Code* | [claude-code/README.md](claude-code/README.md) | 25-chapter bottom-up architectural dissection of Claude Code (`2.1.88`–`2.1.331`) |
| *The Coax Programming Language* | `vendor/coax/books/coax/` (`OpenAgentsInc/coax`) | Systems, GPU, and `#authority` programming language & compiler |
| *Psionic: ML From Scratch* | `vendor/psionic/books/psionic/` (`OpenAgentsInc/psionic`) | Pure-Coax ML tensors, Metal 4 / CUDA kernels, serving, and training |
| *Bitcoin From Scratch* | `https://github.com/OpenAgentsInc/coax-bitcoin` | Standalone pure-Coax Bitcoin node, consensus, Lightning, and P2MR/SHRINCS |
| *Nostr From Scratch* | `https://github.com/OpenAgentsInc/coax-nostr` | Standalone pure-Coax Nostr relay, client, and NIPs |
| *Coder: Coding Agents From Scratch* | `https://github.com/OpenAgentsInc/coax-coder` | Standalone pure-Coax coding agent harness book |

Shared terminology: [glossary.md](glossary.md). Executable verification routes: [routes.json](routes.json) (`./scripts/check-books.sh --check`).
