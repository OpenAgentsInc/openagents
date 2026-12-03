#!/usr/bin/env python3
# Firm reason: 2 (book metadata, structure, and example verification oracle; no product runtime)
"""Book tooling: closed example inventory, exact source listings, links and runs.

One checker serves all nine OpenAgents books (`--book coax|psionic|aethyr|metaverse-engine|nostr|coder|bitcoin|openagents|everglade|claude-code|cc|all`).
`coax` delegates to `books/coax/check-structure.py`, `metaverse-engine` aliases `aethyr`, and `cc` aliases `claude-code`. Each non-Coax book keeps chapters as
chNNN-slug.md, an examples.json inventory of its examples/*.coax programs, and
a status marker on every design draft.
Native-only library examples have a separate closed inventory with their
host consumer and retained evidence; --coax replays runnable examples only.
"""
import argparse
import importlib.util
from concurrent.futures import ThreadPoolExecutor
import os
import json
from pathlib import Path
import re
import resource
import signal
import subprocess
import sys
import threading
import time
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parents[1]
# A run's budget (#12690) is met when either its wall time or its CPU time is
# within it. A loaded machine stretches the clock a run sees, not the work it
# does; an idle one runs forked checks in parallel, so CPU time can pass wall
# time. CPU time counts the compiler and every process it waits for (forked
# checks, the C compiler, the program). An example's "timeout" raises the
# budget, with its "timeout_reason". The clock stops a stalled run at
# WALL_FACTOR times its budget.
CPU_BUDGET = 60
WALL_FACTOR = 10
# A number in a transcript, for fixtures that differ by platform.
NUMBER = re.compile(r"-?(?:\d+\.\d*|\.\d+|\d+)(?:e[-+]?\d+)?")
# vendor/coax/coax/src/main.cpp capacity_text: the one stderr line a clean run may print.
# Only the source-graph note (E0603) is accepted: its limits are fixed, so a
# deep load chain can only be restructured. A compile-time step note (E0400)
# fails, because the entry file can declare its budget with #run_steps N;.
NEAR_LIMIT = re.compile(r"coax: note\[E0603\]: [a-z -]+: [0-9]+ of [0-9]+ used \([0-9]+%\), above three quarters of the limit; more than [0-9]+ fails with E0603")
BOOKS = {
    # book directory, example programs, project README, least source listings
    "psionic": ("books/psionic", "vendor/psionic/psionic/examples", "vendor/psionic/psionic/README.md", 3),
    "aethyr": ("books/metaverse-engine", "metaverse/engine/examples", "metaverse/engine/README.md", 0),
    "nostr": ("docs/books/nostr", "protocols/nostr/examples", "protocols/nostr/README.md", 0),
    "coder": ("docs/books/coder", "docs/books/coder/examples", None, 1),
    "bitcoin": ("docs/books/bitcoin", "protocols/bitcoin/examples", "protocols/bitcoin/README.md", 0),
    "everglade": ("books/everglade", "metaverse/everglade/examples", "metaverse/everglade/README.md", 0),
    "claude-code": ("docs/books/claude-code", None, None, 0),
}
ALIASES = {"metaverse-engine": "aethyr", "cc": "claude-code"}
ALL_BOOKS = ("coax", "psionic", "aethyr", "nostr", "coder", "bitcoin", "everglade", "claude-code")
# Books whose example programs are inventoried by another book (currently none).
BORROWED = {}
# Fences a book may use besides jai, shell and text.
FENCES = {
    "coder": ("```json", "```sh"),
    "everglade": ("```json", "```sh", "```python"),
    "claude-code": ("```ts", "```tsx", "```js", "```json", "```sh", "```bash", "```markdown", "```mermaid"),
}
# The Metaverse Engine's engine-core tasks each own one chapter, named in its status block.
TASKS = {"aethyr": "metaverse/web/projects/verse/work/engine-core.json"}
DRAFT = "> **Status: unimplemented — design draft.**"
# The OpenAgents book's contract (openagents/book/CONTRACT.md): its provenance
# file, and planned paths that must not duplicate a current owner.
PROVENANCE = {}
SUPERSEDED = {
    "openagents/agent/journal": "coax-libs/agent/journal.coax",
    "openagents/agent/session": "coax-libs/agent/session/",
    "openagents/agent/members/engines": "coax-libs/agent/engine/",
    "openagents/agent/fleet": "coax-libs/agent/observe/",
    "openagents/agent/surfaces": "apps/",
    "openagents/wallet": "coax-libs/pay/ and apps/ios/OpenAgents/Wallet",
    "openagents/pay": "coax-libs/pay/",
    "openagents/api": "coax/web/api/",
    "openagents/release": "vendor/coax/coax/remote/ and vendor/coax/coax/native-updates.md",
    "openagents/registry/identity": "coax/web/api/ and vendor/coax/coax/lib/nostr/",
}
# Kinds a book's library must never build (Nostr chapter 74: Cashu and
# Fedimint, excluded by AGENTS.md's Bitcoin-only rule). The table file holds
# the kinds; the pinned README and NIP texts must agree with it; and only the
# files below may name a kind or an ecash word, each for its stated reason.
# A file is added here only with an owner decision recorded in NEEDS_OWNER.md.
EXCLUDED = {
    "nostr": {
        "table": "vendor/coax/coax/lib/nostr/ecash.coax",
        "readme": "protocols/nostr/nips/official/README.md",
        "nips": ("60", "61", "87"),
        "other": {0: "NIP-01 metadata", 5: "NIP-09 deletion"},
        "scan": ("vendor/coax/coax/lib/nostr", "protocols/nostr/examples"),
        "allowed": {
            "vendor/coax/coax/lib/nostr/ecash.coax": "chapter 74: recognizes the kinds, builds nothing",
            "vendor/coax/coax/lib/nostr/nip15.coax": "chapter 66: refuses cashu payment options",
            "protocols/nostr/examples/ecash-excluded.coax": "chapter 74's example",
            "protocols/nostr/examples/checks/ecash-excluded.coax": "chapter 74's checks",
            "protocols/nostr/examples/markets-orders.coax": "chapter 66's example: shows the cashu refusal",
        },
    },
}


def path(name):
    result = (ROOT / name).resolve()
    result.relative_to(ROOT)
    assert result.is_file(), f"missing file: {name}"
    return result


def example_inventory(manifest, actual):
    examples = manifest["examples"]
    libraries = manifest.get("libraries", [])
    assert isinstance(examples, list) and isinstance(libraries, list), "example inventories must be lists"
    sources = [item["source"] for item in examples + libraries]
    assert len(sources) == len(set(sources)), "duplicate example"
    assert set(sources) == actual, "example inventory does not cover every program"
    for item in libraries:
        assert item.get("kind") == "native-library", "library requires native-library kind"
        assert all(isinstance(item.get(key), str) and item[key] for key in ("chapter", "consumer")), "library requires chapter and host consumer"
        assert isinstance(item.get("evidence"), list) and item["evidence"] and all(isinstance(p, str) and p for p in item["evidence"]), "library requires retained evidence paths"
        assert not {"stdout", "exit_status", "modes"}.intersection(item), "native library is not an evaluator transcript"
    return examples, libraries


def check(name="psionic"):
    name = ALIASES.get(name, name)
    if name == "all":
        examples = []
        for book_name in ALL_BOOKS:
            examples.extend(check(book_name))
        return examples
    if name == "coax":
        spec = importlib.util.spec_from_file_location("coax_book_structure", ROOT / "vendor/coax/books/coax/check-structure.py")
        structure = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(structure)
        errors = structure.problems(ROOT / "vendor/coax/books/coax")
        assert not errors, "coax book structure: " + "; ".join(errors)
        print("coax book structure: navigation, local links, checked excerpts and chapter registry pass")
        return []
    book, programs, readme, least = BOOKS[name]
    spec = importlib.util.spec_from_file_location("coax_book_claims", ROOT / "vendor/coax/books/coax/capability-claims.py")
    claims = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(claims)
    errors = claims.problems(ROOT / "vendor/coax")
    assert not errors, "reviewed capability claims: " + "; ".join(errors)
    spec = importlib.util.spec_from_file_location("coax_book_structure", ROOT / "vendor/coax/books/coax/check-structure.py")
    registry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(registry)
    if not (ROOT / "books/coax/chapters.json").is_file() and (ROOT / "vendor/coax/books/coax/chapters.json").is_file():
        registry.BOOKS["coax"] = "vendor/coax/books/coax"
    if not (ROOT / "books/psionic/chapters.json").is_file() and (ROOT / "vendor/psionic/books/psionic/chapters.json").is_file():
        registry.BOOKS["psionic"] = "vendor/psionic/books/psionic"
    for _b in ("nostr", "coder", "bitcoin", "claude-code"):
        if not (ROOT / f"books/{_b}/chapters.json").is_file() and (ROOT / f"docs/books/{_b}/chapters.json").is_file():
            registry.BOOKS[_b] = f"docs/books/{_b}"
    errors = registry.registry_problems(name, ROOT)
    assert not errors, f"chapter registry ({book}/chapters.json): " + "; ".join(errors)
    if name == "psionic":
        # Chapter 250's capability matrix is generated from the registry; its prose claims are bound to it.
        spec = importlib.util.spec_from_file_location("psionic_pytorch_matrix", ROOT / "vendor/psionic/psionic/tests/pytorch_matrix.py")
        matrix = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(matrix)
        errors = matrix.problems()
        assert not errors, "chapter 250 capability matrix: " + "; ".join(errors)
    if name in BORROWED:
        owner = BORROWED[name]
        manifest = json.loads(path(f"{BOOKS[owner][0]}/examples.json").read_text())
        examples = [item for item in manifest["examples"] if item["chapter"].startswith(book + "/")]
        libraries = [item for item in manifest.get("libraries", []) if item["chapter"].startswith(book + "/")]
    else:
        manifest = json.loads(path(f"{book}/examples.json").read_text())
        assert manifest["schema"] == 1
        actual = {str(p.relative_to(ROOT)) for p in (ROOT / programs).glob("*.coax")} if programs else set()
        examples, libraries = example_inventory(manifest, actual)
        assert examples or least == 0, "empty example inventory"
    linked = set()
    listings = 0
    docs = ([ROOT / readme] if readme else []) + sorted((ROOT / book).glob("*.md"))
    # Chapters that moved to another book (the harness, now Coder chapters
    # 1-22) keep their examples here until their code moves; check them too.
    docs += sorted({ROOT / item["chapter"] for item in examples
                    if not item["chapter"].startswith(book + "/")})
    chapters(name, book)
    pattern = r"<!-- source: ([^ ]+) ([^ ]+) -->\n```jai\n(.*?)\n```"
    for doc in docs:
        text = doc.read_text()
        assert text.endswith("\n") and text.count("```") % 2 == 0, f"bad structure: {doc}"
        in_block = False
        for line in text.splitlines():
            if line.startswith("```"):
                if not in_block:
                    # A project README may also use plain sh fences.
                    fences = ("```jai", "```shell", "```text") + (("```sh",) if doc.name == "README.md" and doc.parent.name != "book" else ())
                    fences += FENCES.get(name, ()) if doc.is_relative_to(ROOT / book) else ()
                    assert line in fences, f"book fence must be jai, shell or text: {doc}: {line}"
                else:
                    assert line == "```", f"bad closing fence: {doc}: {line}"
                in_block = not in_block
        for label, href in re.findall(r"\[([^\]]+)\]\(([^)]+)\)", text):
            parsed = urlparse(href)
            if not parsed.scheme and parsed.path:
                target = (doc.parent / unquote(parsed.path)).resolve()
                target.relative_to(ROOT)
                assert target.exists(), f"broken link in {doc}: {href}"
                linked.add(target)
        found = list(re.finditer(pattern, text, re.DOTALL))
        assert len(found) == text.count("<!-- source:"), f"malformed listing: {doc}"
        for match in found:
            source, tag, listing = match.groups()
            data = path(source).read_text()
            begin, end = f"// book:begin {tag}\n", f"// book:end {tag}"
            assert data.count(begin) == data.count(end) == 1, f"bad source markers: {source} {tag}"
            expected = data.split(begin)[1].split(end)[0].rstrip("\n")
            assert listing == expected, f"listing drift: {doc.name} -> {source} {tag}"
            listings += 1
    assert listings >= least, "required library/example listings missing"
    if name in EXCLUDED:
        excluded(EXCLUDED[name])
    if name in PROVENANCE:
        provenance(name, book)
    for item in examples:
        source = path(item["source"])
        chapter = path(item["chapter"])
        path(item["stdout"])
        assert source in linked and chapter in linked, f"unlinked example/chapter: {source}"
        assert type(item["exit_status"]) is int and 0 <= item["exit_status"] <= 255
        assert item["modes"] == ["debug", "release"], "both build modes are required"
        steps = item.get("run_steps")
        assert steps is None or (type(steps) is int and 1 <= steps <= 250000000), f"run_steps is 1 to 250000000: {source}"
        limit = item.get("timeout")
        assert limit is None or (type(limit) is int and 60 <= limit <= 600), f"timeout is 60 to 600 CPU seconds: {source}"
        reason = item.get("timeout_reason")
        assert reason is None or (limit and isinstance(reason, str) and reason), f"timeout_reason needs a timeout: {source}"
        platform_fixtures(item)
        # Guard against silent inline prose-transcript drift right after `coax run <source>`.
        chapter_text = chapter.read_text()
        expected_lines = path(item["stdout"]).read_text().strip().splitlines()
        run_pat = re.compile(
            r"```(?:shell|sh)\n[^\n]*" + re.escape(item["source"]) + r"[^\n]*\n```\s*\n```text\n(.*?)\n```",
            re.S,
        )
        for match in run_pat.finditer(chapter_text):
            shown = match.group(1).strip()
            if "..." in shown or "…" in shown:
                continue
            shown_lines = shown.splitlines()
            assert shown_lines == expected_lines[:len(shown_lines)], (
                f"inline transcript drift: {chapter.name} -> {item['source']} vs {item['stdout']}"
            )
    for item in libraries:
        source, chapter = path(item["source"]), path(item["chapter"])
        assert source in linked and chapter in linked, f"unlinked library/chapter: {source}"
        path(item["consumer"])
        for evidence in item["evidence"]:
            path(evidence)
    print(f"{name} book structure: {len(examples)} programs, {len(libraries)} native libraries, {listings} source-linked listings, local links pass")
    return examples


def platform_fixtures(item):
    """A transcript recorded per platform (#12689), only for a program whose numbers
    come from the host's C library (sin, exp, log), which glibc and macOS's libm round
    differently: each transcript is exact on its platform, the default is the one
    for every platform not named, and every number in one is within the stated
    relative tolerance of the default's, with the same text around them."""
    hosts, rule = item.get("platform_stdout"), item.get("platform_tolerance")
    source = item["source"]
    if hosts is None:
        assert rule is None, f"platform_tolerance without platform_stdout: {source}"
        return
    assert isinstance(hosts, dict) and hosts and set(hosts) <= {"linux", "darwin"}, f"platform_stdout names linux or darwin: {source}"
    assert isinstance(rule, dict) and set(rule) == {"relative", "reason"}, f"platform_tolerance is a relative bound and a reason: {source}"
    assert type(rule["relative"]) is float and 0 < rule["relative"] <= 1e-9, f"platform tolerance is above 0 and at most 1e-9: {source}"
    assert isinstance(rule["reason"], str) and rule["reason"], f"platform tolerance needs a reason: {source}"
    base = path(item["stdout"]).read_text()
    for name in hosts.values():
        text = path(name).read_text()
        assert text != base, f"{name} equals the default transcript"
        assert NUMBER.sub("#", text) == NUMBER.sub("#", base), f"{name} differs from {item['stdout']} in more than numbers"
        for a, b in zip(NUMBER.findall(base), NUMBER.findall(text)):
            x, y = float(a), float(b)
            assert abs(x - y) <= rule["relative"] * max(abs(x), abs(y)), f"{name}: {b} is not within {rule['relative']} of {a}"


def expected_stdout(item):
    return path(item.get("platform_stdout", {}).get(sys.platform, item["stdout"]))


def execute(cmd, budget):
    """Run cmd from the root; return its exit status, output, errors and CPU seconds.
    Fails a run over its budget on both the clock and in CPU time."""
    def limits():
        # A process over the whole run's budget fails it: stop it there.
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_CPU, (budget, budget + 5))   # lowering a limit works on macOS too
    # The shared build-worker pool (vendor/coax/coax/src/jobs.cpp) says on stderr when a
    # busy machine holds back its workers. That notice reports the machine,
    # not the program, and never changes a result, so a run is quiet about it.
    env = dict(os.environ, COAX_JOBS_QUIET="1")
    run = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, preexec_fn=limits, start_new_session=True)
    streams = {}
    readers = [threading.Thread(target=lambda k, f: streams.__setitem__(k, f.read()), args=(k, f)) for k, f in (("out", run.stdout), ("err", run.stderr))]
    for reader in readers:
        reader.start()
    stalled = []

    def stop():
        stalled.append(True)
        try:
            os.killpg(run.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    clock = threading.Timer(budget * WALL_FACTOR, stop)
    start = time.monotonic()
    clock.start()
    _, status, usage = os.wait4(run.pid, 0)   # the rusage counts every process it waited for
    clock.cancel()
    wall = time.monotonic() - start
    for reader in readers:
        reader.join()
    run.returncode = os.waitstatus_to_exitcode(status)
    cpu = usage.ru_utime + usage.ru_stime
    assert not stalled, f"stalled: {budget * WALL_FACTOR} s on the clock, {cpu:.1f} CPU s: {cmd}"
    assert min(cpu, wall) <= budget, f"over its {budget} s budget: {wall:.1f} s on the clock, {cpu:.1f} CPU s: {cmd}"
    return run.returncode, streams["out"], streams["err"], min(cpu, wall)


def excluded(rule):
    """The excluded kinds match the pinned texts, and no other file names them."""
    table = path(rule["table"]).read_text()

    def constant(label):
        found = re.search(label + r" :: \[[A-Z_0-9]+\] (?:int|string)\.\[(.*?)\];", table, re.DOTALL)
        assert found, f"{rule['table']}: no {label}"
        return re.findall(r'"([^"]*)"|(\d+)', found.group(1))

    kinds = [int(n) for _, n in constant("EC_KIND")]
    rows = list(zip(kinds, [t for t, _ in constant("EC_NAME")], [t for t, _ in constant("EC_NIP")]))
    words = [t for t, _ in constant("EC_WORDS")]
    readme = path(rule["readme"]).read_text()
    pinned = [(int(k), name, nip) for k, name, nip in re.findall(r"^\| `(\d+)` *\| (.+?) *\| \[(\w+)\]\(\3\.md\)", readme, re.M) if nip in rule["nips"]]
    assert pinned == rows, f"{rule['table']} differs from {rule['readme']}: {pinned} != {rows}"
    for nip in rule["nips"]:
        text = path(f"{Path(rule['readme']).parent}/{nip}.md").read_text()
        mentioned = {int(a or b) for a, b in re.findall(r'kind:(\d+)|"kind": (\d+)', text)}
        extra = mentioned - set(kinds) - set(rule["other"])
        assert not extra, f"NIP-{nip} names a kind in no table: {extra}"
        own = {k for k, _, n in rows if n == nip}
        assert own <= mentioned, f"NIP-{nip} never names {own - mentioned}"
    number = re.compile(r"(?<![0-9A-Za-z_])(?:" + "|".join(map(str, kinds)) + r")(?![0-9A-Za-z_])")
    naming = set()
    for top in rule["scan"]:
        for source in sorted((ROOT / top).rglob("*.coax")):
            text = source.read_text()
            if number.search(text) or any(w in text.lower() for w in words):
                naming.add(str(source.relative_to(ROOT)))
    allowed = set(rule["allowed"])
    assert naming <= allowed, f"files name an excluded kind or ecash with no owner decision: {sorted(naming - allowed)}"
    assert allowed <= naming, f"allowed files that no longer name ecash: {sorted(allowed - naming)}"


def provenance(name, book):
    """Each chapter depends only on earlier ones; its part, promises and planned
    paths agree with the provenance file and the current owners."""
    registry = json.loads(path(f"{book}/chapters.json").read_text())["chapters"]
    data = json.loads(path(PROVENANCE[name]).read_text())
    rows = {row["number"]: row for row in data["chapters"]}
    assert sorted(rows) == [c["number"] for c in registry], f"{PROVENANCE[name]}: one row per chapter"
    summary = path(f"{book}/SUMMARY.md").read_text()
    heads = list(re.finditer(r"^## ([IVX]+)\. ", summary, re.M))
    for i, head in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(summary)
        listed = [int(n) for n in re.findall(r"^- \[(\d+)\. ", summary[head.end():end], re.M)]
        low, high = data["parts"][head.group(1)]
        assert listed == list(range(low, high + 1)), f"SUMMARY part {head.group(1)} is not chapters {low}-{high}"
    covered = set()
    for c in registry:
        n, row = c["number"], rows[c["number"]]
        low, high = data["parts"][row["part"]]
        assert low <= n <= high, f"chapter {n}: part {row['part']} is chapters {low}-{high}"
        later = [d for d in c["depends_on"] if isinstance(d, int) and d >= n]
        assert not later, f"chapter {n} depends on later chapters {later}; the book is cumulative"
        text = path(f"{book}/{c['file']}").read_text()
        line = re.search(r"\*\*Promises covered\*\*[^:]*\):\s*(.+)", text)
        assert line and re.findall(r"P\d+", line.group(1)) == row["promises"], f"chapter {n}: promises differ from {PROVENANCE[name]}"
        covered |= set(row["promises"])
        if c["status"] in ("implemented", "partly implemented"):
            # A running chapter shows its four-part check (CONTRACT.md, "The chapter's check").
            check = text.split("### The chapter's check", 1)[1].split("\n#", 1)[0] if "### The chapter's check" in text else ""
            for part in ("**Source:**", "**Trace:**", "**Refusal:**", "**Independent check:**"):
                assert part in check, f"chapter {n}: a {c['status']} chapter's check lacks {part}"
        planned = re.search(r"^Planned paths: (.+?)(?:\n\n|\Z)", text, re.M | re.S)
        assert planned, f"chapter {n}: no 'Planned paths:' line"
        # "none" (or "none new") names owners that exist; anything else lists new paths.
        # A linked path is an existing owner the line cites, not a new path.
        plain = re.sub(r"\[[^\]]*\]\([^)]*\)", "", planned.group(1))
        new = [] if plain.startswith("none") else re.findall(r"`([^`]+)`", plain)
        for item in new:
            assert not (ROOT / item).exists(), f"chapter {n}: planned path {item} exists; cite it as built"
            for old, owner in SUPERSEDED.items():
                assert not item.startswith(old), f"chapter {n}: planned path {item} duplicates {owner}"
    assert covered == {f"P{i}" for i in range(1, 17)}, f"promises with no chapter: {sorted({f'P{i}' for i in range(1, 17)} - covered)}"


def chapters(name, book):
    """Chapter files, headings, contents and plan agree, and numbers have no gaps."""
    files = {}
    for doc in (ROOT / book).glob("ch*.md"):
        # Chapter files carry three-digit numbers so they list in reading order.
        assert re.fullmatch(r"ch\d{3}-[a-z0-9-]+\.md", doc.name), f"chapter file needs a three-digit number: {doc.name}"
        number = int(doc.name[2:5])
        assert number not in files, f"two chapter files numbered {number}"
        files[number] = doc
        lines = doc.read_text().splitlines()
        title = re.fullmatch(r"# (?:(\d+)\.|Chapter (\d+):) .+", lines[0])
        assert title and int(title.group(1) or title.group(2)) == number, f"heading does not match the file number: {doc.name}"
        draft = len(lines) > 2 and lines[2].startswith(DRAFT)
        assert draft or "<!-- source:" in doc.read_text() or DRAFT not in doc.read_text(), f"misplaced status marker: {doc.name}"
        if draft:
            assert "<!-- source:" not in doc.read_text(), f"a design draft has source-linked listings: {doc.name}"
    summary = (ROOT / book / "SUMMARY.md").read_text()
    listed = re.findall(r"^- \[(\d+)\. [^\]]+\]\((ch\d{3}-[a-z0-9-]+\.md)\)", summary, re.M)
    names = [f for _, f in listed]
    assert len(names) == len(set(names)), f"{book}/SUMMARY.md lists a chapter twice"
    for number, f in listed:
        assert int(number) == int(f[2:5]), f"SUMMARY number does not match {f}"
    assert set(names) == {p.name for p in files.values()}, f"{book}/SUMMARY.md does not list exactly the chapter files"
    assert [int(n) for n, _ in listed] == sorted(int(n) for n, _ in listed), f"{book}/SUMMARY.md is out of order"
    plan = ROOT / book / "PLAN.md"
    text = plan.read_text() if plan.is_file() else ""
    # A plan that tables its chapters, written or not, numbers them 1..N once each.
    planned = [int(n) for n in re.findall(r"^\| (?:\[|\*\*)?(\d+)\. ", text, re.M)]
    planned += [int(n) for n in re.findall(r"^\| \d+ \| (?:\[|\*\*)(\d+)\. ", text, re.M)]
    if planned:
        assert sorted(planned) == list(range(1, len(planned) + 1)), f"{book}/PLAN.md chapter numbers are not 1..N once each"
        assert set(files) <= set(planned), f"{book}/PLAN.md is missing a written chapter"
    else:
        assert sorted(files) == list(range(1, len(files) + 1)), f"{book} chapter numbers have a gap"
    if name in TASKS:
        tasks = [t["slug"] for t in json.loads(path(TASKS[name]).read_text())["tasks"]]
        status = {}
        for number, doc in files.items():
            block = []
            for line in doc.read_text().splitlines()[2:]:
                if not line.startswith(">"):
                    break
                block.append(line)
            status[number] = " ".join(block)
        for task in tasks:
            owners = [n for n, block in status.items() if f"`{task}`" in block]
            assert len(owners) == 1, f"engine-core task {task} needs exactly one chapter, has {owners}"


def run_one(compiler, item, mode):
    cmd = [compiler, "run", str(path(item["source"]))]
    if mode == "release":
        cmd.append("--release")
    # A program whose compile-time tables need more than the default budget.
    if "run_steps" in item:
        cmd += ["--run-steps", str(item["run_steps"])]
    # A program whose fixed state is larger than the default 8 MiB stack. The
    # main thread's stack is sized from RLIMIT_STACK at exec, so a small shell
    # raises the soft limit and then execs the run. Raising it in a preexec_fn
    # fails on macOS: the kernel must grow the calling process's own stack
    # region, cannot in a forked Python process, and setrlimit returns EINVAL.
    # macOS caps the hard limit at 65,520 KiB, just under a 64 MiB request; the
    # shell then asks for the hard limit (a real shortfall still overflows).
    stack = item.get("stack_kib")
    if stack:
        script = 'n=$1; shift; h=$(ulimit -H -s); if [ "$h" != unlimited ] && [ "$h" -lt "$n" ]; then n=$h; fi; ulimit -S -s "$n" && exec "$@"'
        cmd = ["/bin/sh", "-c", script, "sh", str(stack)] + cmd
    # A program that loads the whole signer compiles for longer than a minute.
    budget = item.get("timeout", CPU_BUDGET)
    status, stdout, stderr, used = execute(cmd, budget)
    assert status == item["exit_status"], f"exit status: {cmd}\n{stderr.decode()}"
    # The source-graph near-limit report is advisory, not a diagnostic; it is
    # collected and printed once. Any other stderr, including a step note, fails.
    lines = stderr.decode().splitlines()
    notes = [line for line in lines if NEAR_LIMIT.fullmatch(line)]
    assert len(notes) == len(lines), f"unexpected diagnostics: {cmd}\n{stderr.decode()}"
    assert stdout == expected_stdout(item).read_bytes(), f"transcript drift: {cmd}\n{stdout.decode()}"
    # A run past three quarters of its budget is named, so a budget is raised before it fails.
    close = [f"{item['source']} {mode}: {used:.0f} of {budget} s"] if used > budget * 3 / 4 else []
    return [f"{item['source']}: {note}" for note in notes], close


def run(compiler, examples, jobs=1):
    runs = [(item, mode) for item in examples for mode in item["modes"]]
    notes, close, failures = {}, [], []
    with ThreadPoolExecutor(max_workers=max(1, jobs)) as pool:
        for future in [pool.submit(run_one, compiler, item, mode) for item, mode in runs]:
            try:
                found, near = future.result()
            except AssertionError as failure:   # in inventory order; every failure is reported
                failures.append(str(failure))
                continue
            notes.update(dict.fromkeys(found))
            close += near
    for note in notes:
        print(f"near limit: {note}")
    for run in close:
        print(f"near its time budget: {run}")
    for failure in failures:
        print(f"FAIL {failure}")
    assert not failures, f"{len(failures)} of {len(runs)} runs failed"
    print(f"book execution: {len(examples) * 2} runs match output and exit status")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--book", choices=sorted(set(BOOKS) | set(ALIASES) | {"coax", "all"}), default="psionic")
    parser.add_argument("--coax", help="also compile and run every example")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 1, help="examples run at once")
    args = parser.parse_args()
    examples = check(args.book)
    if args.coax:
        run(str(Path(args.coax).resolve()), examples, args.jobs)


if __name__ == "__main__":
    main()
