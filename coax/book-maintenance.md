# Maintaining the Coax book

The book's source is `books/coax/`; `SUMMARY.md` defines its navigation.
Keep implemented features distinct from planned syntax. Fix the compiler
walkthrough when implementation ownership changes. Do not present old source
counts or timing samples as current app measurements.

## Verify

From the repository root:

```sh
books/coax/check-examples.sh
```

The script checks exact output and exit status in debug and release, runs
checks in authored runnable examples, exercises the Metal/library/native-host
examples, kills the request example's mutants, and checks navigation, local
links and opted-in source excerpts. Deliberate traps declare a `.status`;
mode-specific behavior uses `.release.out` and `.release.status`.

For native sanitizer and official protobuf evidence:

```sh
PROTOC=/absolute/path/to/pinned/protoc BOOK_SANITIZE=1 books/coax/check-examples.sh
```

`check-structure.py` is book-only Python tooling, not a build dependency.
An excerpt marked `<!-- checked-source: examples/file.coax -->` must occur
exactly in that source. This is opt-in: illustrative fragments, expected
errors and elided listings are not all standalone compilable programs.

## Keep chapter status in the registry

Each book keeps `chapters.json` beside its `SUMMARY.md`: one record per
chapter with its number, title, file, status (`implemented`, `partly
implemented`, `design draft`, `planned`, `moved`, or `written` for a survey
chapter that cites another project's files as `owner/repo:path`), profile, dependencies, implemented
source, qualified targets and adoption. The registry check in
`books/coax/check-structure.py` compares it with each chapter's heading and
status marker, the contents labels, the README's list or status table and, for
Psionic, the plan.
`check-structure.py` and `psionic/tests/book.py` run that comparison, so a
status change must update all of them in one commit. To check all nine
registries and print their status counts:

```sh
python3 books/coax/check-structure.py --registry
```

Each book's README states the four things a draft needs before it becomes a
teaching chapter: a worked calculation or trace, runnable source, a broken
case with its diagnostic, and an independent check.

`depends_on` records the minimum teaching prerequisites needed to follow the
chapter. Each complete book graph must be acyclic; validate all nine together.
An integration chapter's references back to a library or future consumer
belong in prose when they are not teaching prerequisites; do not create dependency cycles to
describe those relationships. The registry regression checks are:

```sh
python3 coax/tests/book_registry.py
```

Treat a chapter's status and `profile` as its named teaching scope. A chapter
may teach a working bounded implementation and discuss a planned extension;
its status does not certify the complete specification or a production
surface. Keep the remaining goal explicit in the chapter and completion route.

Record `adopted_by` only when a file outside that book directly loads, calls or
binds an identified source or generated interface taught by the chapter. Name
that source and the consumer's exact use in the chapter or README. Reusing a
concept, using Coax syntax or naming a future consumer is insufficient. Tests,
examples and fixtures exercise code and do not count as adoption. A product's
build or binding code can record a direct component use, with its scope stated.
Add the shared implementation to `source` when the chapter teaches it. These lists
are selected recorded relationships, so an empty list does not prove that no
consumer exists. A component's adoption does not qualify the whole chapter
profile or add a qualified target by implication.

When reconciling a book, review its README, registry, roadmap or plan, and
`docs/books/paths.md` together. A structural pass checks their authored
metadata and links; executable examples, native/device qualification, direct
adoption and production readiness retain their separate evidence. Preserve
dated measurements and retained failure records, and link newer qualified
evidence when an older stopping assessment has been superseded.

## Review capability claims

Coax and Psionic use `books/coax/capability-claims.json` for selected current-scope
statements. A `capability-claim` block is bound to its exact reviewed prose,
selected feature objects from the existing Coax catalogue, and retained
source/evidence files. The catalogue remains authored in `coax/release.coax`;
the ledger does not define another feature status or establish semantic proof.

The normal Coax and Psionic structure checks validate these bindings. A changed
capability, statement or evidence file requires reviewing the claim's scope
before updating its digest. Version-only changes and unrelated catalogue rows
do not invalidate it. Negative delivery claims also bind the relevant book
inventory so a new delivered chapter prompts review. Preserve dated hardware,
numerical and mutation limits when reviewing a claim.

```sh
python3 coax/tests/book_claims.py
python3 books/coax/check-structure.py
python3 psionic/tests/book.py
```

These are maintenance checks, not compiler/app runtime dependencies. They never
rewrite prose or bless new evidence automatically. The publisher runs the
book's structure/claim gate before reading credentials or contacting GitBook.

## Publish the books

All nine books publish natively via Coax Web static SSR (`apps/metaverse-web/demos/docs-starter/build.coax` → `/books/<slug>`), and six also have GitBook spaces under `openagents.gitbook.io` (`scripts/publish-coax-book.py` accepts `--book metaverse-engine` as an alias for the historical `aethyr` GitBook space):

| `--book` | Source | Space | Public book | Gate |
|---|---|---|---|---|
| `coax` (default) | `books/coax/` | `sZhQ0yptSOKMneBDWMti` | <https://openagents.gitbook.io/the-coax-programming-language> | `scripts/coax-release.sh --check` and `books/coax/check-structure.py` |
| `psionic` | `books/psionic/` | `Sha9csfX5lAIHvjiIheN` | <https://openagents.gitbook.io/psionic-ml-from-scratch> | `psionic/tests/book.py` |
| `metaverse-engine` (`aethyr`) | `books/metaverse-engine/` | `QxVdkZGgQYnLsXWZlkTh` | <https://openagents.gitbook.io/building-aethyr-world-engine> | `psionic/tests/book.py --book metaverse-engine` |
| `nostr` | `books/nostr/` | `FJJZf8YunJx2R1toVsuv` | <https://openagents.gitbook.io/nostr-from-scratch> | `psionic/tests/book.py --book nostr` |
| `coder` | `books/coder/` | `lS8V6TGnz1ifNhKVV3hN` | <https://openagents.gitbook.io/coder-coding-agents-from-scratch> | `psionic/tests/book.py --book coder` |
| `bitcoin` | `books/bitcoin/` | `wmf6C6tD4ovtQQqoeMmP` | <https://openagents.gitbook.io/bitcoin-from-scratch> | `psionic/tests/book.py --book bitcoin` |
| `everglade` (SSR) | `books/everglade/` | — (native Coax Web SSR) | `/books/everglade` | `psionic/tests/book.py --book everglade` |
| `openagents` (SSR) | `openagents/book/` | — (native Coax Web SSR) | `/books/openagents` | `psionic/tests/book.py --book openagents` |
| `claude-code` (`cc`, SSR) | `books/claude-code/` | — (native Coax Web SSR) | `/books/claude-code` | `psionic/tests/book.py --book claude-code` |

Commit the reviewed changes, rebase on `origin/main`, run any checks affected
by the rebase and push. The existing GitBook space can import the pushed
repository without setting up Git Sync or creating a second site:

```sh
python3 scripts/publish-coax-book.py --token-file /absolute/path/to/gitbook.env
python3 scripts/publish-coax-book.py --book psionic --token-file /absolute/path/to/gitbook.env
python3 scripts/publish-coax-book.py --book aethyr --token-file /absolute/path/to/gitbook.env
python3 scripts/publish-coax-book.py --book nostr --token-file /absolute/path/to/gitbook.env
python3 scripts/publish-coax-book.py --book coder --token-file /absolute/path/to/gitbook.env
python3 scripts/publish-coax-book.py --book bitcoin --token-file /absolute/path/to/gitbook.env
```

Alternatively set `GITBOOK_TOKEN` in the process environment. Never commit a
token, put it in the command line or paste it into logs. The env file needs
one `GITBOOK_TOKEN=...` assignment; the script does not execute the file.

The publisher checks that the worktree is clean and HEAD equals remote main,
checks the existing space's identity, creates a GitBook draft and publishes
the SUMMARY page inventory in one draft that is merged only after it checks.
Existing page IDs and URLs remain; new sections (`## X` or `**X**` lines)
become overview pages because the authoring API does not create Git Sync's
navigation-only groups. Missing pages are inserted first, so every relative
book link becomes a stable page reference; pages then move into SUMMARY
order. A section renamed only by dropping ` (planned)` keeps its page and
URL. For every book, the publisher then deletes each page that SUMMARY no
longer lists, including stale pages inside a current section, so a renamed
chapter gets a new URL. After the merge it adds a permanent site redirect from
each deleted page's URL to the current page with the same file name without
its number (`ch20-inside-coax0` reaches `ch27-inside-coax0`), or to the
book's first page when there is none. A link to another book's README goes to
that book's public URL. Any other repository link goes to the file at the
published commit on GitHub. The script verifies the draft inventory and the
merged revision, then reads the live page tree and fails if it has an extra,
missing, duplicate, retitled or out-of-order page compared with SUMMARY. It
does not change visibility, create a site or export content back into Git.

To run only the post-publication comparison, which changes nothing:

```sh
python3 scripts/publish-coax-book.py --book coax --check-live --token-file /absolute/path/to/gitbook.env
```

An API error or timeout is not success. Inspect the printed draft before
retrying; `--change-request ID` resumes that draft for the same source commit.
The legacy repository-import endpoint can accept a request without advancing
an unconnected space; the publisher therefore uses the draft API.

Finally inspect the public book and its new pages. A merged API revision
is useful evidence, but a public render and working crosslinks verify the
reader's path too. Existing page URLs should remain stable.
