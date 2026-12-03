# Coax changelog

The compiler's recorded releases, newest first, including patch releases.
Each commit identifies the version's introduction on `main`; explicitly labelled
follow-ups landed while that version was still current. Dates use the repository's
America/Chicago calendar.

Reconstructed from the version transitions in `src/main.cpp` (through 0.13.0)
and [`release.coax`](release.coax) (from 0.14.0), reviewed against their changes
and retained evidence. The initial reconstruction covers **0.37.0 to 0.1.0** through
[`99f0d403f2b335654a54e1a60611f8c8251b3776`](https://github.com/OpenAgentsInc/openagents/commit/99f0d403f2b335654a54e1a60611f8c8251b3776).
These are compiler versions, separate from inventory, wire and protocol schema
versions. [`STATUS.md`](STATUS.md) describes current support;
[`RELEASE.md`](RELEASE.md) describes the release workflow.

## 0.53.0 — Standalone Coax Repository — 2026-12-02

Commit: [`856a4f04131929dbcca3bbe73e2fc987db82f0cf`](https://github.com/OpenAgentsInc/coax/commit/856a4f04131929dbcca3bbe73e2fc987db82f0cf)

- Extract the Coax compiler, core standard libraries, generic Web/WebGPU host,
  and Coax Book into standalone public repository `OpenAgentsInc/coax` (from
  `OpenAgentsInc/openagents@9e2bb6d3aa`).
- Add package-root `#load "@pkg/..."` and `#import_proto "@pkg/..."` resolution
  via repeatable `--pkg NAME=DIR` flags and ancestor `coax.toml` `[packages]`.
- Publish compiler release tarballs to `OpenAgentsInc/coax` GitHub Releases and
  resolve physical root paths when vendored via symlink or submodule.

## 0.52.0 — Checked State Changes — 2026-11-06

Commit: [`09101c58f972b76c8fcdd6f9315d1026b6a95837`](https://github.com/OpenAgentsInc/openagents/commit/09101c58f972b76c8fcdd6f9315d1026b6a95837)

- Add nominal `Handle(T)` and caller-backed `Store(T)` with optional stale
  lookups and generation retirement. Adopt typed lifetimes in Aethyr and in
  Everglade's seats, casts, fire attribution and shouts.
- Enforce declared procedure effects through calls and deferred cleanup. Require
  declarations on authority procedures, C exports and foreign declarations;
  Everglade's shared rules exclude clock, I/O and foreign effects.
- Add `#transaction` rollback for escaping errors and optional absence, with
  transitive effect restrictions and owned refusal payloads. Use it for room
  actions, repairs, fire batches and the in-memory ledger.
- Add owned `#persisted` records and `coax compat` for concrete published
  signatures, native LP64 C ABI, effects and saved defaults. Page and room
  release gates compare production and block new incompatibilities. See
  [checked-state.md](checked-state.md) for bounds and remaining lifetime work.
- Follow-up 2026-11-13 (#13450): `#inline` on a procedure makes native C copy
  its body into each caller (`static inline` with `always_inline`); wasm32, GPU
  output and `--split` units keep the call. It is refused with `#export_c` or
  `#foreign` and on `main` and recursive procedures (E0210), and each instance
  of a generic procedure carries its template's note. `secp_fe.coax` uses it
  for the field product and square, which makes signature verification about
  a quarter faster.
- Follow-up 2026-11-13 (#13467): `#script "name";` marks a unit a realm
  script and `#script_api;` marks the unit that declares the script API's
  imports. A script's procedures may only read, write and trap through their
  whole call graph (E0981), reach native code only through the API (E0982),
  never recurse (E0983), export only the seven typed handlers (E0984) and
  keep one fixed-size `#persisted` state record (E0985). `coax script FILE`
  prints the script's manifest, and `--face` the C that gives its module flat
  exports. The policy is `lib/compiler/script-profile.coax`; the contract is
  [script-profile.md](script-profile.md). The compiler is still not a
  sandbox: a server checks the module it is handed.
- Follow-up 2026-11-14 (#13581): `coax mutate` takes several `--unit` in one
  run. The unmutated checks run once, then each unit's mutants, and each unit
  prints the report its own run prints; the exit status is 1 if any unit has
  a survivor. `--killers` keeps every unit's killers in one file; `--shard`,
  `--merge`, `--mutation-trace` and `--evidence` take one unit and are
  refused with several. Four units under `metaverse/rules/srd/battle.coax` take one
  baseline instead of four. `--mutation-stats` prints the baseline's wall
  time and steps, and why every mutant runs the full schedule when it does.
- Follow-up 2026-11-14 (#13583): `coax mutate --changed [REF]` mutates only
  the procedures whose text differs from `REF` (default `origin/main`),
  ignoring comments and layout; every check still runs, and a change with
  nothing to mutate passes. `coax/remote/check.sh` gates touched `#authority`
  suites with it (`suites --mutate-changed BASE`), and
  `coax/remote/mutation-sweep.sh` sweeps every `#authority` file nightly on
  the build pool into one tracking issue, blocking nothing.
- Follow-up 2026-11-14 (#13582): `coax mutate --native` runs each mutant's
  checks as native code before the evaluator. The checks and what they reach
  are written to C once with every mutation site behind a run-time switch,
  compiled once, and run as one process a mutant, each check within ten times
  its unmutated ticks. Native code never decides a verdict: the evaluator
  confirms each native kill with the one check it names and runs its whole
  schedule for the rest, so the report is byte for byte the one without the
  flag. Without a C compiler, or for checks that can't be written as C, the
  run says so and continues as before. `coax checks-c` now lists every
  refusal the selected checks reach, with a count by kind, instead of
  stopping at the first. See [docs/native-mutants.md](docs/native-mutants.md).
- Follow-up 2026-11-14 (#13602): `coax mutate` runs its baseline checks as
  native code first, as `coax test` does. A check that passes there and runs
  past the evaluator's 20,000,000 steps gets a baseline budget of a thousand
  times that, so the evaluator measures its real steps, and each of its mutants
  gets ten times those steps. A check that passes under `coax test` no longer
  fails the gate's baseline for its step count alone, and a mutant that loops
  forever still runs out. `--mutation-stats` counts such checks.
- Follow-up 2026-11-14 (#13587): with `--native`, a mutant native code ran
  without a kill has its evaluator schedule cut into chunks of checks that the
  mutation workers share, so a few survivors take about as long as the
  heaviest check. It survives only when every chunk passes, and its killer is
  the failing check earliest in its order, so the report and
  `--mutation-trace` are the same for every `--jobs`. Native code tries first
  the checks that killed the same procedure's other mutants, and with
  `--killers` the native kills are written when the native pass ends, so an
  interrupted run doesn't search again. The nightly sweep runs with
  `--native --mutation-stats` and reports the `limits` and `disagree` counts.
- Follow-up 2026-11-14 (#13605): a check that passes as native code but fails
  in `coax mutate`'s baseline evaluator, over its traversal or value-slot
  limit or on a NaN bit pattern (`E0412`), no longer fails the baseline. It is
  left out of the evaluator's schedules, native code runs it last for each
  mutant, and a native kill there is the verdict; a loop still runs out of
  ticks. The report names each such check and why, and counts a mutant native
  code could not run it for as "not decided". `coax mutate` takes `--slots N`.
- Follow-up 2026-11-14 (#13609): the evaluator passes a struct or array
  argument without copying it when no program can tell: the callee and its
  other parameters hold no writable view, the callee takes no slice of the
  parameter and has no `#transaction`, and no later argument can write.
  Results, steps, traversal work, value slots and every refusal are the same
  as with the copy, which is still made in every other case. Checks on large
  records run faster: the rules' battle baseline under `coax mutate` went
  from 148 s to 87 s on the same 1,291,611,592 steps. See
  [evaluator arguments](docs/evaluator-arguments.md).
- Follow-up 2026-11-14 (#13614): `coax mutate --changed REF` no longer counts
  every procedure `#import_proto` generates as changed. One is changed when its
  directive, comments and layout aside, is not in `REF`'s copy of the unit, or
  when the descriptor it reads differs from `REF`'s or is not in `REF`.
- Follow-up 2026-11-20 (#13610): `coax mutate --changed REF` with no mutation
  site in scope skips the baseline and reports "nothing to mutate" at once.
  The after-landing report's `metaverse/web/slab.coax` ran past 60
  minutes, and `metaverse/worlds/slab-shelter.coax` took 47, on baselines for changes
  that were only check bodies. Failing checks are `coax test`'s to report.

## 0.51.2 — Phase Storage Accounting — 2026-11-05

Commit: [`eae6049b87d31768a341397296a9a085c9db14ab`](https://github.com/OpenAgentsInc/openagents/commit/eae6049b87d31768a341397296a9a085c9db14ab)

- Measure storage peaks against the limits that govern each evaluation
  phase. Clear earlier transient peaks and holder snapshots when entering
  checks, and retain live constants in the new phase's baseline.
- Keep real compile and check pressure visible, with matching sequential,
  parallel and cached diagnostics. Restore measurements with compile limits
  after authority checks, including failures.

## 0.51.1 — Preserved Capacity Diagnostics — 2026-11-05

Commit: [`b08d3a16a467d0f6c84a9c60ac885a2f65dc6394`](https://github.com/OpenAgentsInc/openagents/commit/b08d3a16a467d0f6c84a9c60ac885a2f65dc6394)

- Preserve near-limit capacity facts in whole-program authority cache records
  and render the same text or JSON notes on a cache hit. The near-limit
  threshold participates in cache identity.
- Rerun checks that produce notes after source edits so consumers and source
  locations stay current. Quiet checks still use per-check reuse. Corrupt or
  incomplete private diagnostic records fall back to fresh checks.

## 0.51.0 — Nominal integer identities — 2026-11-05

Commit: [`0265cd16df9f86dc8ca9bcbc670f51d782e3eec6`](https://github.com/OpenAgentsInc/openagents/commit/0265cd16df9f86dc8ca9bcbc670f51d782e3eec6)

- Add `struct @id { value: INTEGER; }` for nominal integer domains and
  `@id(ordered)` for explicit ordering. Construction and extraction stay
  explicit; generic keys and read-only views preserve the declaration.
- Keep arithmetic on extracted integers. The evaluator and C backend use
  checked field projections; C headers preserve distinct wrapper types and
  ordering metadata. Device output refuses with E0962. Shape and operation
  refusals use E0960 and E0961. Aethyr retains liveness and generation checks.


## 0.50.0 — Observable Secret Erasure — 2026-11-05

Commit: [`3266aa2d5c9a14a43ab478a28be4c889a55415f7`](https://github.com/OpenAgentsInc/openagents/commit/3266aa2d5c9a14a43ab478a28be4c889a55415f7)

- Add `secure_zero(view)` for writable borrowed numeric/bool storage. Emit volatile byte
  stores on native C and Wasm, retaining cleanup even for dead local buffers;
  compile-time evaluation performs the same selected-view mutation.
- Refuse read-only views, strings, descriptors, aggregates and wrong arity. Count the operation
  as a borrowed write in effect inspection and reject it from device compute.
- Use lexical `defer` to make explicit secret-buffer cleanup cover normal and
  refused returns. Hidden register/spill and operating-system copies remain
  outside this primitive's contract.
- Follow-up (#12927): `add_checked`, `sub_checked`, `mul_checked` return `T?`
  and `add_sat`, `sub_sat`, `mul_sat` clamp, on every integer width, with
  `add_wrap`, `sub_wrap`, `mul_wrap` widened to all of them; one result in debug,
  release, `#run` and native C. A `#counter` field refuses plain `+ - *` (E0840).

## 0.49.0 — Read-only Borrowed Views — 2026-11-05

Commit: [`2cebf7d8fe9c8501525a14abf51204484be501da`](https://github.com/OpenAgentsInc/openagents/commit/2cebf7d8fe9c8501525a14abf51204484be501da)

- Add `[] const T` with one-way access restriction, immutable-array borrowing
  in read-only contexts, generic readers and preserved borrow lifetimes.
- Emit distinct const-element C descriptors without changing existing writable
  descriptor identities. Reject capability upgrades and writable descriptor
  containment; device outputs retain an explicit unqualified-profile refusal.
- Use immutable normalization tables directly and teach read-only borrowing
  through runnable chapter-6 examples. See [the contract](readonly-views.md).

## 0.48.0 — Tagged Results and Cleanup — 2026-11-02

Commit: [`1a11ccb6801a146741a7403e906489eeafb63ab1`](https://github.com/OpenAgentsInc/openagents/commit/1a11ccb6801a146741a7403e906489eeafb63ab1)

- Add compiler-owned `Result(T,E)`, nominal tagged unions, nested `T?`
  optionals and exhaustive selection. Keep valid active-tag construction and
  explicit payload binding; refuse hidden Result containment in this first
  handling profile.
- Check direct Result obligations through transfers, branch joins, normal
  exits and implicit propagation. Preserve left-to-right evaluation, lazy
  fallback, assignment-place order and reverse lexical cleanup on recoverable
  returns. Loop/defer restrictions remain explicit.
- Track active success/error payload borrows through construction, selection,
  propagation and checked helpers. Preserve B2's bounded raw helper-write
  composition, its manual fallback and all existing resource limits. Mutable
  view carriers in sums keep the same explicit manual boundary as aggregates.
- Emit checked LP64 tagged C layouts and composed sum-capable header identities;
  validate tags before selection/extraction. Preserve published legacy
  inspection schemas and refuse unsupported inventories explicitly.
- Use typed errors in a real bounded-file adapter and the WGSL tool, preserving
  POSIX codes and one close attempt on each ordinary acquired-descriptor exit.
  `#pure` and `#effects` remain refused until separate effect admission lands.
- Add a generation-fenced System One owner, typed asynchronous outcomes and
  real Lab adoption. Snapshots copy before wire reuse; stale tickets cannot
  cancel a newer request. This is a serialized canonical-owner protocol,
  not general linear ownership or remote exactly-once effects. Join chapters
  6, 7, 15, 20 and 24 through the actual adapters and offline native checks.
- Follow-up (`ax-job-budget`): every coax process on a machine shares one
  build-worker budget for parallel `#authority` checks, library checks and
  `coax mutate` workers, instead of each forking one worker per core. The
  budget defaults to the performance cores less a third left for the person
  at the machine (`COAX_JOBS_RESERVE`, `COAX_JOBS_BUDGET`). Workers are
  `flock` tokens in `~/.cache/coax/jobs/`, freed when a process dies. A
  process always runs one worker, adds more as tokens free up, starts none
  while the load average is at the budget (`COAX_JOBS_LOAD`), and says
  once on stderr when it waits. `--jobs N` and `COAX_JOBS` cap one process;
  `COAX_CHECK_JOBS` and `COAX_MUTATE_JOBS` still work. `coax status` shows
  the budget and who holds it; output is the same for every worker count.

## 0.47.0 — Versioned Shader Operations — 2026-11-01

Commit: [`aabbf0d5189a7b26002114733cff0de77c7d9283`](https://github.com/OpenAgentsInc/openagents/commit/aabbf0d5189a7b26002114733cff0de77c7d9283)

- Preserve checked shader tree2 and its GPU operation registry. Emit tree3
  when a reachable procedure uses explicit fine derivatives or helper
  conversion; both lowerers refuse those operations under tree2.
- Add `gpu_dpdx_fine`, `gpu_dpdy_fine`, `gpu_fwidth_fine` and
  `gpu_demote_helper`. Generic derivatives, legacy discard and scalar CPU
  compatibility bodies keep their meanings. Native helper conversion declares
  its SPIR-V extension and requires the matching enabled device feature.
- Append rich reflection2 for actual checked binding layouts, stage visibility,
  vertex inputs, fragment outputs and derivative/control requirements. Preserve
  the original binding report lines for trusted legacy tools.
- Add typed array-image dimension aliases `gpu_layer_width` and
  `gpu_layer_height` to the existing image-query operations10/11. Programs
  using these aliases select tree3 and query an array image's three-component
  size. Tree2 retains its existing array-query refusal.
- Declare and reuse an implicit float vec3 for array sample coordinates when
  the reachable source declares only vec2 and vec4. Preserve an existing
  declared vec3 and the existing sample operations in both tree versions.
- Follow-up 2026-11-01: a result or store holding more than 64 borrowed
  strings no longer stops with E0381. The returned-borrow leaves (0.46) and
  the retained-store leaves (#3696) gave every array element its own leaf,
  so `psionic/lib/mesh/totals.coax`, whose result holds 224 strings, ran
  past the 64-leaf budget and then past the shared work. An array whose
  elements would not all fit the remaining 64 leaves is now one leaf, the
  unknown element, whose origins are every element's. A record with more
  than 64 distinct borrowed fields is still E0381.
- Follow-up 2026-11-01: `cast(string)` borrows in the compile-time evaluator
  too, as the spec and emitted C have it, so `coax test` and `#run` see a
  later write through the array. Before, the evaluator copied the bytes and a
  check could pass that the native program fails. A string frozen into a
  constant still takes one owned snapshot, under the same live-byte and work
  limits; a cast copies nothing.

## 0.46.0 — Returned Borrow Summaries — 2026-10-31

Commit: [`9e29938427cba24fd4fa6778812c216f2f3ad1f5`](https://github.com/OpenAgentsInc/openagents/commit/9e29938427cba24fd4fa6778812c216f2f3ad1f5)

- Extend local-borrow diagnostics through resolved helper calls and aggregate return projections, preserving caller-owned descriptors and explicit manual scope for recursive/helper-store paths; qualify real caller-buffer return APIs.
- Visit each query expression once per owner, honor `--library`, and bind
  cached indexes to their complete payload and front-end profile/library mode.
  Damaged or old private indexes rebuild; the public `coax.query.v1` schema
  stays unchanged.
- Apply each check's `#steps` during ABI2 domain preparation; insufficient
  fuel refuses before emitting verification C.
- Follow-up (`ax-library-check-cache`): a compile checks each loaded unit
  once, on its own, and caches the result in `~/.cache/coax-check/` under
  the compiler's SHA-256, the checking options and every unit in the
  unit's closure. A unit that checks on its own is a library: its `#test`
  and `#forall` declarations leave the consumer's input, so the consumer
  doesn't check them again. A part that uses its loader's names, a unit
  whose closure has an `#authority` unit or `#import_proto`, and the entry
  file keep their checks. `--timings` reports `library_checks` (cached and
  checked). C now holds only the generic instances that emitted code calls
  and the print and enum-conversion helpers it uses, and the parser and
  checker no longer touch the capacity they reserve but don't use.
  `psionic/lib/shadow.coax --library` emits 89,083 bytes of C (was
  140,348), and compiling the Fairy Forest page peaks at 376 MB (was 630
  MB). The bootstrap seeds lose their unused helpers; `coax test` and
  `coax mutate` still run every check.
- Follow-up (#12611): a call reads a view argument for its storage when the
  helper's result is a slice of an array in that argument's pointee, so
  `ft(field(u))` compiles and `ft(field(a[..]))` on a local array is E0383.
  Before, the first was E0381, which stopped the myrealm, realm, Fairy and
  Everglade pages, and the second was accepted. A constant is one static
  origin, and static origins that alone overflow a set collapse to one per
  type.
- Follow-up (`ax-library-check-cache`): `coax mutate --diagnostics json`
  prints each surviving mutant as an `E0414` `coax.diagnostic.v1` object at
  the mutated token, and each procedure no check reaches as `E0415` at its
  name. The summary line stays on stdout, and the text output is unchanged.
- Follow-up 2026-11-01: check descriptor stores in concrete bodies, including
  void and uncalled procedures, and project helper outlives obligations at
  actual callers. Known callee-local backing retained in caller/static
  storage is E0383 at the original RHS or call; unknown and unsupported
  relations remain manual. Local-carrier return composition and request
  completion/cancellation ownership remain separate work.

## 0.45.0 — Bounded Storage Library — 2026-10-31

Commit: [`1f9d64a193fcd45d08ff775fbc7f034d2ead84ba`](https://github.com/OpenAgentsInc/openagents/commit/1f9d64a193fcd45d08ff775fbc7f034d2ead84ba)

- A generic struct's length argument may be a named integer constant as well
  as a literal: `Box(f64, CAP)`, `Box(u8, lib.CAP)`, `CAP :: 2 * 8`. The
  value is folded while checking, must be 1 to 1073741824 (E0357, also for a
  non-integer or not-yet-known constant), and names the same instance as the
  literal it equals. A name that is neither a constant nor a type is still
  E0368.
- `coax/lib/bounded.coax` (`coax.bounded`): `Bounded($T, $N)`, fixed-capacity
  storage the caller owns, with `bounded_push`, `bounded_pop`, `bounded_get`,
  `bounded_set`, `bounded_clear`, `bounded_view` and `bounded_full`. A full or
  empty store and a slot that isn't live are refused with `false` and no
  change. Psionic's model registry (`psionic/lib/shadow.coax`) and the fairy
  forest's blooms (`metaverse/worlds/fairy-forest/forest.coax`) use it, with their
  fixtures' outputs unchanged.
- Programs that compiled before emit identical C.
- Follow-up (build, `ax-build-cache`): a warm `coax/build.sh` installs the
  cached checked build before it validates the release documents, so it no
  longer compiles a temporary stage0 first. The bootstrap keeps each passing
  stage0 test and mutation gate in `~/.cache/coax-gates/`, keyed by stage0's
  inputs, the command and the gate's source closure, and reuses it on an exact
  match. The build log prints each gate's time or `reused`.
- Follow-up (build, `ax-release-gate`): a bootstrap mutation gate stops on
  a surviving mutant only when it is on a line changed since a base:
  `origin/main` for `coax/build.sh`, production's release commit for
  `coax/web/release.sh`. Other survivors are listed in
  `coax/bin/mutation-survivors` and `releases/<time>/MUTATION`.
  `COAX_MUTATION_FULL=1 coax/build.sh` is the full check, which gates on
  every survivor. A survivor also stops the build when the change removed or
  edited a check in its file or in the file its gate mutates, and untracked
  `.coax` files count as changed.
- Follow-up (`ax-stale-compiler`): `coax source-digest ROOT` prints one hash
  of the compiler sources under `ROOT/coax`, and `coax/build.sh` writes it to
  `coax/bin/source-digest`. A failing command run from `ROOT/coax/bin/coax`
  whose checkout's sources differ from that digest adds a note that the
  compiler is out of date and that `ROOT/coax/build.sh` rebuilds it.
- Follow-up (`ax-state-construction`): a `--library` unit defines, and its
  header declares, `void coax_default_T(T *p)` for each header struct or fixed
  array with a declared default. It writes zeros and then the defaults in
  place, so a host's state gets the same bytes as `s: [1] T` natively. The
  definition is weak, because every unit that uses the type defines it.
  Browser faces call it from `coaxial_state_init` and for their globals, and
  `coax/web/defaults.py`, which patched the generated C, is deleted. Library
  C and headers gain only these functions; programs emit identical C.
- Follow-up (`ax-diagnostics-json`): `--diagnostics json` prints each
  diagnostic as one `coax.diagnostic.v1` JSON object a line on stderr, with
  its code, severity, message, span (file, line, column, byte offset and
  length), notes (a failing check's name and counterexample) and fixes, with
  replacement edits for "add 'X'" fixes. `coax c`, `check`, `test` and
  `mutate` take it. Without it the text output is byte-identical. `coax
  explain` now explains E0706.
- Follow-up (`ax-code-index`): `coax query FILE defines NAME`, `uses NAME`
  and `exports [MODULE]` answer from the checked program through every
  `#load`, with file, line and column, as text or with `--json` as one
  `coax.query.v1` object. Uses include untyped constants (also where the
  checker folded them), checks, top-level asserts and generic bodies, and
  never a comment or a string. The index is cached in `~/.cache/coax-query/`
  and used only while every source unit's SHA-256 matches: a warm query over
  the compiler's sources takes under 0.1 s, a cold one about 6 s.
- Follow-up (`ax-step-budgets`): `#steps N` after a check's name or
  bindings gives that check its own step budget, which replaces the file's
  in `coax test`, `#authority` compiles and `coax mutate` (a mutant never
  gets more than its check's own budget). A check out of steps says so on
  its `FAIL` line with its steps and budget, and its E0400 message names the
  budget and whether it is the check's own or the file's. `coax test FILE
  --profile steps` lists, after each check, the eight procedures that used
  the most of its steps, with own steps, share, steps with calls and calls.
  The Fairy Forest page's 36 checks that ran out of steps each rebuild the
  whole world (about 114 million steps in `fairy_start`); they now carry
  their own budgets, and all 156 of its checks pass.

## 0.44.0 — Native Semantic Checks — 2026-10-31

Commit: [`d93b9cbcefc22c83c061438fc078ec23c8d0a060`](https://github.com/OpenAgentsInc/openagents/commit/d93b9cbcefc22c83c061438fc078ec23c8d0a060)

- Qualify original checked values, guarded writes and reverse cleanup against independent expectations; add verification-only structured trap observations and bounded artifact-only seeded-defect tuple replay, without promoting failed evaluator baselines.

## 0.43.0 — Generic Literal Inference — 2026-10-31

Commit: [`baca83b6844126d77059469177b16271b4a40ed7`](https://github.com/OpenAgentsInc/openagents/commit/baca83b6844126d77059469177b16271b4a40ed7)

- A generic call binds its typed arguments first, then gives an untyped
  literal for a bare `$T` the type they bound, or its `int`/`f64` default
  when none did, as generic struct literals already did. `clamp(x, 0, 1)`
  with `x: f32` now instantiates `clamp` at `f32` instead of failing with
  E0348; a literal that cannot take the bound type is E0350 (does not fit)
  or E0348 (non-numeric binding).
- E0348 says the binding came "from another argument" (or field), since the
  binding argument may now come later.
- Programs that compiled before emit identical C.

## 0.42.0 — Native Finite Properties — 2026-10-31

Commit: [`b9ed63a38faa74fee5557b506b2d2c042f77e4ef`](https://github.com/OpenAgentsInc/openagents/commit/b9ed63a38faa74fee5557b506b2d2c042f77e4ef)

- Finite-domain admission, products and tuple traversal now share one Coax
  kernel between the evaluator and native verification, preserving the
  original bound-evaluation budgets, case order and named witnesses.
- `coax checks-c --verification-abi 2` emits the original parameterized
  check procedures with immutable domain metadata. ABI 1 remains the default.
- The optional execution companion's ABI 2 mode records `execution.v2` evidence
  from one bounded process per property, with Coax-validated shared progress.
  Full original evaluator baselines remain mandatory; time/output exhaustion
  and malformed or incomplete observations cannot qualify native execution.

## 0.41.0 — Native Check Execution — 2026-10-31

Commit: [`b91aed93e2b4267ccdc117d6cab3f272f2a896db`](https://github.com/OpenAgentsInc/openagents/commit/b91aed93e2b4267ccdc117d6cab3f272f2a896db)

- The optional `tools/native_check_execution.py` maintenance driver uses the
  complete original evaluator baseline and one checked-AST C artifact at
  checked `-O0` and `-O2`, with a fresh bounded process for each selected check.
  `--only` scopes native execution and never filters the original baseline.
- Coax owns baseline, bounds, source/artifact binding, EP1 framing and verdict
  validation. Host tooling handles compilation, files, pipes, process groups
  and compiler/SDK observations; it never lifts or rewrites check source.
- The separate `coax.native-checks.execution.v1` record requires complete
  matching native observations. Exhaustion, unavailable phases and malformed
  completions cannot pass. Selected finite properties and broader trap,
  semantic and consumer qualification remain subsequent work.


## 0.40.0 — Generic Type Constraints — 2026-10-31

Commit: [`49e92d76ede39c1810c000f3878134243eebdcd8`](https://github.com/OpenAgentsInc/openagents/commit/49e92d76ede39c1810c000f3878134243eebdcd8)

- A type parameter may state the built-in constraint its body needs, where it
  is bound: `max :: (a: $T: ordered, b: $T) -> $T` or
  `Range :: struct($T: numeric)`. `equatable` allows `==` and `!=`; `ordered`
  adds `<` `<=` `>` `>=`; `numeric` adds `+ - * /`, compound assignment and
  integer literals; `copyable` is assignment and passing, which every coax0
  type allows. There is no operator overloading.
- Generic bodies are checked against their constraints, not against each
  instance; an unconstrained `$T` allows only assignment, passing and
  returning. A call or instance that binds a type outside the constraint is
  E0806 at the use, naming the declaration and the constraint; an instance
  whose body still fails reports its errors and an instantiation trace with
  its bindings (E0807). Unknown names are E0805 and a constraint written
  anywhere but where the parameter is bound is E0808.
- The parser and checker gates kill every mutant (parser 1260/1260, checker
  5042/5042 with the constraint mutants).

## 0.39.0 — Native Check Emission — 2026-10-31

Commit: [`26a9355c10e1471454f8c18b3da5cf788f70daef`](https://github.com/OpenAgentsInc/openagents/commit/26a9355c10e1471454f8c18b3da5cf788f70daef)

- `coax checks-c FILE [--only SUBSTR] [-o checks.c]` emits verification-only
  C11 from the compiler's checked zero-argument `#test` procedures and their
  admitted callees. A versioned C table preserves check ordinals, byte-length
  names and original physical locations. It emits no product `main`.
- Coax owns eligibility, selection and closure; ordinary authority admission
  remains mandatory. Check emission requires checked arithmetic and refuses
  selected `#forall`, host effects and unsupported representation/lifetime
  forms. Ordinary product C emission retains its existing behavior.
- This is C emission, not native execution evidence. Bounded execution,
  finite-domain properties and broader semantic/consumer qualification remain
  separate work.

## 0.38.0 — Foreign Borrowed Views — 2026-10-31

Commit: [`0b82a1587a56a4eed8ead255dd32300efe49fc30`](https://github.com/OpenAgentsInc/openagents/commit/0b82a1587a56a4eed8ead255dd32300efe49fc30)

- `#foreign` parameters may be borrowed views of integers, floats and `bool`
  (`[] u8`, `[] s16`, `[] f32`, `[] bool`, ...), passed as the `{data, count}`
  struct `#export_c` uses and declared in the generated header. The host reads
  and writes the view during the call only: no retention, ownership transfer or
  asynchronous use; views may overlap and an empty view may have a null `data`.
  Views of strings, structs or views, fixed arrays and view results stay E0376.
- The entropy bridge gains `cxrand_draw(out, n)`: one call writes the caller's
  view; `relay_conn.coax` and `cdp.coax` use it instead of n + 1 per-byte calls.
- Same-version follow-up: `place op= value` stages the place's address when the
  place's own indexes are sequenced through temporaries
  (`c[a[i-1]*256+a[i]] += 1`). Spelling it twice assigned those temporaries
  twice in one C expression, which C leaves undefined and clang rejects with
  `-Wunsequenced`. `tests/pass/compound_view` covers it.

## 0.37.0 — Generic Structs — 2026-10-31

Commit: [`6132cbaf0a0dddccbb1d3d9ae32a9659c5bf6644`](https://github.com/OpenAgentsInc/openagents/commit/6132cbaf0a0dddccbb1d3d9ae32a9659c5bf6644)

- Generic structs: `Pair :: struct($T)` and `Box :: struct($T, $N)`, explicit
  type applications, field-based literal deduction and generic-struct procedure
  parameters. Concrete instances receive their own layout, defaults, evaluation
  and C emission within the shared 256-instance budget.
- Bindings require fixed storage; views and aggregates containing views refuse.
- Same-version follow-ups:
  [`3ea326018c`](https://github.com/OpenAgentsInc/openagents/commit/3ea326018c652ec0b099607e94adccce6073830d)
  added selected authored Verse/Psionic plain `#test` comparisons between the
  evaluator and checked native `-O0`/`-O2` execution. This tooling subset does
  not qualify native `#forall` or replace authority gates.
  [`99f0d403f2`](https://github.com/OpenAgentsInc/openagents/commit/99f0d403f2b335654a54e1a60611f8c8251b3776)
  reconciled both books with delivered capabilities and added reviewed prose,
  feature and evidence drift checks.
- The [frozen four-task authoring corpus](https://github.com/OpenAgentsInc/openagents/commit/a56793efc76411986dc48d878208f2dbaec1f767)
  also landed under this version, with immutable oracle/start identities and
  recorded repair, elapsed-time and edit measurements.

## 0.36.0 — Array Length Parameters — 2026-10-31

Commit: [`03d153e89a947797c50330c13f48c1984fa53711`](https://github.com/OpenAgentsInc/openagents/commit/03d153e89a947797c50330c13f48c1984fa53711)

- `$N` value parameters deduce fixed-array lengths in `[$N] T`; generic element
  types work in `[4] $T` and `[$N] $T`.
- Repeated bindings must agree on length; wrong argument kinds and names used
  as both type and length parameters refuse. Corrected generated error-reference
  headings for E06xx/E07xx.

## 0.35.0 — Generic Procedure Instantiation — 2026-10-31

Commit: [`b75820e208a781453c41af45bf85ed95023e548a`](https://github.com/OpenAgentsInc/openagents/commit/b75820e208a781453c41af45bf85ed95023e548a)

- Callable generic procedures deduce `$T` from concrete argument types and
  borrowed-view element types. Each procedure/binding has one checked concrete
  instance, with a 256-instance cap.
- Instances participate in `#run`, authored checks, authority coverage, mutation
  and native emission; timing reports include instance counts and generated
  bytes. Constraints and value parameters were still pending.
- Same-version follow-up:
  [`ffdbded841`](https://github.com/OpenAgentsInc/openagents/commit/ffdbded84153007a41517dc50c5b6f0e0d5f221d)
  added `coax wgsl FILE --functions`, a Coax WGSL emitter using the checked tree.
  Web builds adopted it and removed the Python WGSL translator.

## 0.34.0 — Generic Type Parameters — 2026-10-31

Commit: [`1cc85cf74f0f85aad369aee59cd151950e0f2c84`](https://github.com/OpenAgentsInc/openagents/commit/1cc85cf74f0f85aad369aee59cd151950e0f2c84)

- `$T` procedure signatures gained lexing, parsing and placeholder type checking,
  with explicit refusals for unbound/result-only parameters, unsupported
  nesting, recursion, C exports and placeholder layout queries.
- Generic calls still refused with E0397 and templates were omitted from C
  emission. Callable instantiation arrived in 0.35.0.

## 0.33.0 — Verification Evidence Records — 2026-10-31

Commit: [`6da88715c00baaf7848942c1d074e953de6df01c`](https://github.com/OpenAgentsInc/openagents/commit/6da88715c00baaf7848942c1d074e953de6df01c)

- `coax test/mutate --evidence FILE` writes `coax.evidence.v1`, binding individual
  checks, quantified checks, authority coverage and mutation claims to sources,
  compiler identity, evaluator target, profile, selection and budgets.
- Outcomes distinguish passed, counterexample, inconclusive,
  infrastructure-error and not-checked; the worst outcome controls the verdict.
- Same-version follow-ups added
  [`#flat` GPU varyings](https://github.com/OpenAgentsInc/openagents/commit/e9ee646abffd0eb3dc1246967cd1c8b41ec8846b),
  [Coax DEFLATE/zlib/PNG decoding](https://github.com/OpenAgentsInc/openagents/commit/8f1456e4d96af7d858acacc3ee92006f8dc3fd9a)
  and [baseline JPEG decoding](https://github.com/OpenAgentsInc/openagents/commit/b5ce59b0bada23c1cea0ca704854745823541730).

## 0.32.0 — Lowering Inspection Records — 2026-10-31

Commit: [`e132ce1f3465d74e97ec3304e280e9713fd67e6a`](https://github.com/OpenAgentsInc/openagents/commit/e132ce1f3465d74e97ec3304e280e9713fd67e6a)

- `coax deps --lowering` exposes `coax.lowering.v1`: the checked-effect ordering
  decisions used by C emission, with declaration identities and source spans.
- The differential reducer minimizes a seeded reversed-order lowering defect.
  Added E0705 documentation and grammar coverage for delivered module syntax.
- Same-version follow-up
  [`950b375e38`](https://github.com/OpenAgentsInc/openagents/commit/950b375e38e9886ddf6f5cc3f329c997f578d0e2)
  fixed SPIR-V local arrays borrowed through views to use Private storage.

## 0.31.0 — Ordered Trap Evaluation — 2026-10-31

Commit: [`6d7af890ec90eed4b977b856e6de9a191670be9a`](https://github.com/OpenAgentsInc/openagents/commit/6d7af890ec90eed4b977b856e6de9a191670be9a)

- The checked graph classifies expression effects; native C stages two trapping
  operands and trapping destination/value evaluation in source order.
- Qualified first-trap order at `-O0` and `-O2`, caller-visible writes,
  exactly-once compound places and reverse cleanup for the supported subset.
  Lowering inspection followed in 0.32.0.

## 0.30.0 — Module Export Visibility — 2026-10-31

Commit: [`cbfe5dbc50530d91d4a1dd0520411815aad1bc40`](https://github.com/OpenAgentsInc/openagents/commit/cbfe5dbc50530d91d4a1dd0520411815aad1bc40)

- `#export NAME, ...;` seals a logical module: other modules can access only its
  listed declarations. Member source units share access while keeping their own
  checks and authority coverage. Module inventories report exports.
- Export lists name owned declarations only; reexports refuse. Verse HUD became
  the first sealed production module.

## 0.29.0 — Declaration Spans and Layout — 2026-10-31

Commit: [`105acc70f0abbb17d220fe36ada8c2d8ea1c5309`](https://github.com/OpenAgentsInc/openagents/commit/105acc70f0abbb17d220fe36ada8c2d8ea1c5309)

- Dependency inventories report exact authored declaration byte ranges, lines
  and content hashes, or generated protobuf-directive origins.
- Added the typed `native-lp64` layout record, checked against independent C
  size/alignment observations. `coax deps` and `coax layout` reject other target
  names rather than implying unsupported layouts.

## 0.28.0 — Qualified Module Lookup — 2026-10-31

Commit: [`e6437772c29b9554a47687fd3f78aaabf42b391d`](https://github.com/OpenAgentsInc/openagents/commit/e6437772c29b9554a47687fd3f78aaabf42b391d)

- `#load "FILE.coax" as NAME;` adds module-scoped lookup and qualified types,
  literals, procedures, constants and enum members. Ambiguity is diagnosed at
  use; C emission qualifies private collisions and refuses incompatible public
  symbol collisions.
- Same-version follow-up
  [`926cae2bfe`](https://github.com/OpenAgentsInc/openagents/commit/926cae2bfee9d25b6f8b8879813cef0e5cc02ea9)
  added checked-tree SPIR-V vertex/fragment lowering for the bounded graphics
  subset, including vectors, records, arrays, views, textures and samplers.

## 0.27.0 — Module Revision Records — 2026-10-31

Commit: [`427ce9d4bed6bb2a609db728f9d283becccd4ebc`](https://github.com/OpenAgentsInc/openagents/commit/427ce9d4bed6bb2a609db728f9d283becccd4ebc)

- `coax deps --modules` emits `coax.modules.v1`, with conservative module-content
  and dependency revisions separate from nominal identities and source hashes.
  These revisions do not constitute a complete cache key.
- Shared Everglade guard types became a production module consumer.

## 0.26.0 — Logical Module Identity — 2026-10-31

Commit: [`9150d202ad932fc4a94254114b6d032468ba1e41`](https://github.com/OpenAgentsInc/openagents/commit/9150d202ad932fc4a94254114b6d032468ba1e41)

- `#module "a.b";` establishes logical ownership across loaded member units.
  Declarations gain stable nominal `coax.decl.v1:MODULE:KIND:NAME` identities.
- `coax deps --declarations` reports owners, identities and checked references.
  This release established identity; lookup remained flat until 0.28.0.

## 0.25.0 — Independent Compiler Profiles — 2026-10-30

Commit: [`48fa03aa887cf6c30b9e4d8a28e0e50f0289d1c9`](https://github.com/OpenAgentsInc/openagents/commit/48fa03aa887cf6c30b9e4d8a28e0e50f0289d1c9)

- Independent `--arithmetic checked|wrapping`, `--opt 0|1|2|3`,
  `--build-profile development|release` and debug-information selections, while
  preserving legacy defaults and `--release` behavior.
- `--profile-report FILE` records the resolved profile; mutation receipts bind
  it. Compile-time arithmetic and authority checks retain their existing rules.
- Same-version follow-ups added
  [`coax test --only`, `--list`, per-check progress and separate check-storage limits](https://github.com/OpenAgentsInc/openagents/commit/03ffce741a36bb5ba5996907e8043f22ac1a3742),
  [checked Coax scalar-to-SPIR-V emission](https://github.com/OpenAgentsInc/openagents/commit/69eff0b430aad4551d35af4a6980533ab4d58ba8)
  and [SPIR-V fill/stroke passes](https://github.com/OpenAgentsInc/openagents/commit/d9804e9510a273002ce2e60a457d6fec90923744).
- A same-version [provenance-verified compiler cache](https://github.com/OpenAgentsInc/openagents/commit/6e8520ac0062dbce7e43b15c8a69e08f23f5d95c)
  added reusable release builds, builder locking and compiler-input snapshots;
  `COAX_BUILD_FRESH=1` retains a fresh-bootstrap path.

## 0.24.0 — CUDA Warp Kernels — 2026-10-29

Commit: [`3dbc6292fc7dd34237d84b142b00920ba4629a4d`](https://github.com/OpenAgentsInc/openagents/commit/3dbc6292fc7dd34237d84b142b00920ba4629a4d)

- CUDA warp kernels: `for lane: 0..<32`, per-lane register arrays and
  `cu_mma_bf16_16x8x16`, with a Coax CPU meaning and CUDA tensor-core lowering.
- Same-version follow-ups added
  [`coax metal-compute`](https://github.com/OpenAgentsInc/openagents/commit/c98e206bb6e00a05a62f3a8be2d3441630c6195a),
  including the `APPLE-FF-v1` float-float profile, and
  [bounded group kernels](https://github.com/OpenAgentsInc/openagents/commit/e23facf54abddd36a4ca55bf389b6b2f76774f52)
  with owned shared-memory writes, barriers and Apple matrix primitives.
  General atomics remained unsupported.
- Other same-version additions:
  [`coax mutate --root-only`](https://github.com/OpenAgentsInc/openagents/commit/9322269a89db5ae31cfa2ed05e869bd0f4cd350c)
  retains all baseline checks while limiting mutation sites to the entry source;
  [composable native headers](https://github.com/OpenAgentsInc/openagents/commit/789fb4909a1a6c86cbe84b63e2d63361128f7bae)
  share compatible ABI declarations and reject incompatible public C spellings.
- Shared-library/tooling follow-ups added
  [native relay/WebSocket support](https://github.com/OpenAgentsInc/openagents/commit/d7373bcc825985a284f15c9d3805ee64ca00652d),
  [TLS socket effects](https://github.com/OpenAgentsInc/openagents/commit/604767080e86383ea64285ea0e83117a646f8982),
  [JSON node parsing/writing](https://github.com/OpenAgentsInc/openagents/commit/a3829b63315b090b875443422eb6b76022a48581),
  base64, filesystem/process/argv adapters and a
  [headless Chrome DevTools client](https://github.com/OpenAgentsInc/openagents/commit/62778126aa080ca980f0015c1a608b6fd5293645).
  The [source-unit ceiling rose from 64 to 128](https://github.com/OpenAgentsInc/openagents/commit/cfe213bcfa0892aa7a7bf90c947b47af2116a4a1).

## 0.23.0 — CUDA Compute Emission — 2026-10-29

Commit: [`666bae043c9bd800d15ed0e7e60912fb8866fa7f`](https://github.com/OpenAgentsInc/openagents/commit/666bae043c9bd800d15ed0e7e60912fb8866fa7f)

- `coax cuda` emits the admitted compute subset as CUDA C for NVRTC: numeric
  views, fixed scalar arrays and reachable procedures rooted at exported
  item kernels. Admission policy is checked Coax; refusals use E0700/E0701.
- Psionic's BF16 projection exercised the emitted code on an RTX 4080. The
  catalogue also recorded tested Linux x86-64/GCC host support with explicit
  qualification limits.
- Same-version follow-up
  [`c5681dbb57`](https://github.com/OpenAgentsInc/openagents/commit/c5681dbb57a7fc2e3cd50df2c5bda1d008a7d1dc)
  added parallel mutation workers, `--jobs`, `--shard I/N` and `--merge`, preserving
  the serial report for the same scope.

## 0.22.0 — Compiler Build Provenance — 2026-10-29

Commit: [`041464193d180e49cd0e71bf9a14ff1b77d2c38a`](https://github.com/OpenAgentsInc/openagents/commit/041464193d180e49cd0e71bf9a14ff1b77d2c38a)

- Compiler provenance records bind declared build inputs, generated artifacts,
  toolchain/environment identity and the compiler binary. Bootstrap builds from
  a private input snapshot; site releases verify consistency before staging.
- Unrelated repository changes can reuse the verified compiler. The record is
  a consistency check, not a signature or compiler-correctness proof.

## 0.21.0 — Aggregate Traversal Bounds — 2026-10-29

Commit: [`73c6b07d1bf8c926d51a89dd3447dc7ff63e648a`](https://github.com/OpenAgentsInc/openagents/commit/73c6b07d1bf8c926d51a89dd3447dc7ff63e648a)

- An independent aggregate-traversal meter bounds copying, assignment, view
  detection and initialization at 134,217,728 visits per frontend evaluation
  or individual check, refusing with E0400.
- Dependency/timing reports expose the limit and consumed work. Existing
  expression-step budgets remain separate; this does not bound total process
  memory or wall time.

## 0.20.0 — Owned Interpreter Strings — 2026-10-28

Commit: [`59df8f79a361a1dde9c7d7f8448b3594895d2e81`](https://github.com/OpenAgentsInc/openagents/commit/59df8f79a361a1dde9c7d7f8448b3594895d2e81)

- Interpreted byte-view-to-string casts use owned immutable snapshots, releasing
  temporary owners while retaining frozen values and shared slices correctly.
- Separate live-byte and materialization-work budgets refuse exhaustion with
  E0400; timing reports expose owned-string peaks. Allocation failures recover
  cleanly during freezing and default evaluation.

## 0.19.0 — Conservative Mutation Scheduling — 2026-10-28

Commit: [`17c2656677d168bb4a0d037608dc425b7e531aad`](https://github.com/OpenAgentsInc/openagents/commit/17c2656677d168bb4a0d037608dc425b7e531aad)

- Conservative mutation scheduling records baseline procedure execution and
  runs affected isolated checks per mutant, while retaining the complete mutant
  set and falling back to all checks for shared or unknown state.
- `--mutation-reference`, `--mutation-stats` and `--mutation-trace` expose the
  reference runner and scheduling evidence. Bounded evaluation failures restore
  constant state before later checks.

## 0.18.2 — Aggregate Slot Increase — 2026-10-28

Commit: [`0c7ce1d9c26aa0105e4a16b460e35cb00ad87ef0`](https://github.com/OpenAgentsInc/openagents/commit/0c7ce1d9c26aa0105e4a16b460e35cb00ad87ef0)

- Raised the compile-time aggregate-slot ceiling from 1,048,576 to 1,572,864 to
  admit existing Nostr JSON boundary checks. Kept the work and container limits
  unchanged and retained boundary/refusal checks for the revised ceiling.

## 0.18.1 — Iterative Aggregate Cleanup — 2026-10-28

Commit: [`d5fc7e58328986e6e16a5b62609fc181d5c439b7`](https://github.com/OpenAgentsInc/openagents/commit/d5fc7e58328986e6e16a5b62609fc181d5c439b7)

- Iterative aggregate release prevents deep retained-view chains from exhausting
  the host stack during cleanup.
- Clarified that timing counters cover frontend evaluation before authority
  checks, and documented the traversal work still outside the initial meter.

## 0.18.0 — Compile Time Resource Bounds — 2026-10-28

Commit: [`bb65b83271523eaec0b015a2b5241a3d211e675a`](https://github.com/OpenAgentsInc/openagents/commit/bb65b83271523eaec0b015a2b5241a3d211e675a)

- `--run-steps N` configures bounded shared compile-time work, with a 100,000-step
  default and 250,000,000 maximum. Invalid inputs refuse before evaluation.
- Independent live aggregate-slot/container limits, last-owner accounting,
  cycle cleanup, dependency inventory fields and peak-storage timing counters.
  These frontend limits are separate from `coax test --steps`.

## 0.17.0 — Build Profile Selection — 2026-10-28

Commit: [`ed17d7cd26b591a4aa8cc2abcb50c2528ae72e37`](https://github.com/OpenAgentsInc/openagents/commit/ed17d7cd26b591a4aa8cc2abcb50c2528ae72e37)

- `#if BUILD_DEBUG { ... } else { ... }` selects struct fields and statement
  blocks. Both branches parse; only the selected nodes participate in checking,
  layout, reflection, compile-time execution, authority reachability and emission.
- The selector follows the build profile and can change native layout. General
  conditions, conditional imports and top-level conditional declarations remained
  unsupported.

## 0.16.0 — Wide Integer Products — 2026-10-28

Commit: [`6acc1f76936b09775d83d172ef48ca968d2de72b`](https://github.com/OpenAgentsInc/openagents/commit/6acc1f76936b09775d83d172ef48ca968d2de72b)

- `mul_wide(u64, u64)` returns the exact two-word product as
  `CoaxU64Product.{hi, lo}`.
- Matching checked frontend rules and compile-time evaluation, native 128-bit
  lowering and portable wasm32 lowering, with independent arithmetic evidence.

## 0.15.0 — Unsigned Modular Arithmetic — 2026-10-28

Commit: [`2c570ddb9718a3fcd51a75d1405d0e66c27e267d`](https://github.com/OpenAgentsInc/openagents/commit/2c570ddb9718a3fcd51a75d1405d0e66c27e267d)

- Explicit `u32`/`u64` modular arithmetic: `add_wrap`, `sub_wrap` and `mul_wrap`.
  `rotl` and `rotr` reduce the rotation count modulo the word width.
- Matching compile-time, checked native C and wasm32 semantics preserve argument
  order and refuse mismatched operand widths.

## 0.14.0 — Canonical Release Catalogue — 2026-10-28

Commit: [`3ea7287819c37b8a0c903f249f23f99a7ce831db`](https://github.com/OpenAgentsInc/openagents/commit/3ea7287819c37b8a0c903f249f23f99a7ce831db)

- A single checked Coax release catalogue generates CLI metadata, JSON inventory,
  feature tables and managed book/current-version regions.
- Compiler bootstrap, app generation and book publication refuse source,
  snapshot or binary drift. Release, inventory-schema and historical feature
  versions remain separate.

## 0.13.0 — Native Source Debugging — 2026-10-28

Commit: [`4830ad9c30ef749d12c75cb57e35ea7ecff2ff2f`](https://github.com/OpenAgentsInc/openagents/commit/4830ad9c30ef749d12c75cb57e35ea7ecff2ff2f)

- Original-source native line mapping, `--debug-info`, hashed `--source-map`
  artifacts and source-aware LLDB presentation. `--timings` reports compiler
  phases; real engine/Metal harnesses measure native execution cost.
- Same-version follow-ups added
  [E0383 local-array borrow-return diagnostics](https://github.com/OpenAgentsInc/openagents/commit/9d0f246ba1b95ae0a491cce8e6cb15f4a1de3d21)
  through local aliases, assignments, subranges, casts and conditionals, and
  [fixed C lvalues for indexed places containing calls](https://github.com/OpenAgentsInc/openagents/commit/e2f8432ea2c57e9fb4106fa79e44033e1f20e2fc).
  Interprocedural and aggregate-contained lifetimes remained unchecked.
- Further follow-ups added
  [`value_barrier(u32|u64)`](https://github.com/OpenAgentsInc/openagents/commit/b9a5f216f0c0ddcf898bfb3ef0261cc4f2788be8),
  an optimizer-opaque identity with scoped native/wasm evidence, and
  [bounded evaluator/native differential generation and reduction](https://github.com/OpenAgentsInc/openagents/commit/63c51caeaba313b07ca77fce34a91ab4291b900f).
  The latter landed before the 0.14.0 bump, although the later catalogue records
  its introduction as 0.14.0.

## 0.12.0 — CPU Layout Reflection — 2026-10-28

Commit: [`86ec81de01f0ebf540b070f078643d7e68c45d68`](https://github.com/OpenAgentsInc/openagents/commit/86ec81de01f0ebf540b070f078643d7e68c45d68)

- CPU layout reflection: schema-1 `type_info`, `field_info` and `enum_info`
  produce ordinary values, with compile-time tables and bounded selectors.
- Haunted House vertex admission consumed reflected layout. Support was scoped
  to the bootstrap LP64 CPU layout.

## 0.11.0 — Checked Source Composition — 2026-10-28

Commit: [`3837e89ed5948bc72fea70efdb713f00cdc051a4`](https://github.com/OpenAgentsInc/openagents/commit/3837e89ed5948bc72fea70efdb713f00cdc051a4)

- Checked `#load` source graphs: canonical once-only file identity, cycle/budget
  admission, physical-unit syntax validation and source-relative proto imports.
- Original-file diagnostics/traps, per-file authority and private-library
  verification. `coax deps` inventories source and descriptor inputs.

## 0.10.0 — Coax Semantic Checker — 2026-10-28

Commit: [`1e0ce7636caf5a97876fca98fc02472cd6bf328c`](https://github.com/OpenAgentsInc/openagents/commit/1e0ce7636caf5a97876fca98fc02472cd6bf328c)

- Semantic checking moved into checked Coax: names, scopes, types, layout,
  numeric folding/range/IEEE decisions, calls, control flow, checks and Metal
  admission.
- Added the explicit generated checker seed, bounded indexed graph and exact
  bootstrap regeneration. C++ remained the evaluator, emitter and storage bridge.

## 0.9.0 — Coax Syntax Parser — 2026-10-28

Commit: [`d7c3a1e9d3011dcd26f35c1930cf3dcb3dc3e4bd`](https://github.com/OpenAgentsInc/openagents/commit/d7c3a1e9d3011dcd26f35c1930cf3dcb3dc3e4bd)

- Parsing and source proto-import admission moved into checked Coax: grammar,
  precedence, diagnostics and a bounded indexed syntax tree.
- Explicit parser bootstrap seed and fixed-point regeneration; the native
  bridge transports tokens and reconstructs syntax-tree storage.

## 0.8.0 — Coax Lexer Implementation — 2026-10-27

Commit: [`b374c75fae5d131df3e30a9324e762f27d3c04c4`](https://github.com/OpenAgentsInc/openagents/commit/b374c75fae5d131df3e30a9324e762f27d3c04c4)

- Lexing, token recovery/diagnostics and exact decimal-to-binary64 conversion
  moved into checked Coax.
- Explicit generated lexer seed, authority/mutation checks and exact bootstrap
  regeneration replaced native lexical/numeric-conversion decisions.

## 0.7.1 — Coax Provenance Assembly — 2026-10-27

Commit: [`1e0e1390632653183dd4fbe6860c3bbcf2ee7bc6`](https://github.com/OpenAgentsInc/openagents/commit/1e0e1390632653183dd4fbe6860c3bbcf2ee7bc6)

- Streaming SHA-256, hexadecimal encoding, runtime-boundary extraction and
  importer provenance/source-envelope assembly moved into checked
  `fingerprint.coax`; native code supplies I/O, allocation and copying.
- Same-version follow-up
  [`03a379cad6`](https://github.com/OpenAgentsInc/openagents/commit/03a379cad69dddc34732b647b9619e1f3a5b2d15)
  guarded scalar-view typedefs so generated headers from two libraries coexist.

## 0.7.0 — Coax Descriptor Importer — 2026-10-27

Commit: [`76b0837c7ca9c45ec30e1155ad3e724000dffea7`](https://github.com/OpenAgentsInc/openagents/commit/76b0837c7ca9c45ec30e1155ad3e724000dffea7)

- Descriptor parsing, validation, option/name/dependency resolution and codec
  generation moved into authority-checked Coax.
- Generated C11 importer bootstrap and exact regeneration replaced the native
  importer implementation, with no old-importer fallback.

## 0.6.1 — Checked Wire Runtime — 2026-10-27

Commit: [`e190dc4ac18ba7e917b2589d7981632ea2ea6f36`](https://github.com/OpenAgentsInc/openagents/commit/e190dc4ac18ba7e917b2589d7981632ea2ea6f36)

- Restored authoritative checked Coax wire-runtime sources, separating the pure
  policy core from native address wrappers and gating publication on authority
  checks and mutation.
- Separated compatibility evidence from independent interoperability evidence;
  fixed evaluator field access after a failed struct expression.

## 0.6.0 — Native Descriptor Importer — 2026-10-27

Commit: [`9f5a2a87fcb1bc02026a089a1dd007f465f09dac`](https://github.com/OpenAgentsInc/openagents/commit/9f5a2a87fcb1bc02026a089a1dd007f465f09dac)

- Descriptor importing moved from an external Python helper into the native
  C++20 compiler, with an embedded wire runtime and provenance fingerprints.
  Ordinary compilation/imports became Python-free while preserving generated
  source bytes.
- Atomic compiler publication and an explicit Mac bootstrap target.

## 0.5.1 — Verification Gate Hardening — 2026-10-27

Commit: [`c103b0852d5846ccfdb2e3270e9e6c7b3ba9836b`](https://github.com/OpenAgentsInc/openagents/commit/c103b0852d5846ccfdb2e3270e9e6c7b3ba9836b)

- Authority coverage requires actual check-time procedure execution. Empty
  checks/domains, uncovered procedures and no reachable mutation sites can no
  longer silently pass.
- Tightened equivalent-marker parsing and expanded exhaustive wire-boundary
  checks and descriptor audit coverage.

## 0.5.0 — Check First Development — 2026-10-27

Commit: [`902a131bb38017f3f96ff234984cc048807c8865`](https://github.com/OpenAgentsInc/openagents/commit/902a131bb38017f3f96ff234984cc048807c8865)

- Check-first `#test`, finite `#forall`, `#authority`, `coax test` and
  `coax mutate`, with bounded check budgets and counterexamples.
- Always-on statement `#assert` and build-time authority checks.

## 0.4.0 — Bounded Protobuf Codecs — 2026-10-27

Commit: [`f9e377bad6eaf13697cdbe8e5b7bdfb5d8cdb863`](https://github.com/OpenAgentsInc/openagents/commit/f9e377bad6eaf13697cdbe8e5b7bdfb5d8cdb863)

- `#import_proto` accepts selected proto3 descriptor closures and generates
  borrowed typed views/accessors and caller-buffer codecs, including presence,
  oneof and repeated fields, validation and bounds checks.
- Import-time tooling still required Python; generated runtime code did not.
  This was the first descriptor-import release, preceding the later Coax-native
  frontend work recorded by the current catalogue.

## 0.3.0 — Aggregates and Native ABI — 2026-10-27

Commit: [`6d49ae58fc6590aaff6d3a770c6f554d741c6cd0`](https://github.com/OpenAgentsInc/openagents/commit/6d49ae58fc6590aaff6d3a770c6f554d741c6cd0)

- Fixed-width integers/floats, untyped constants/literals, character and bit
  operations, checked/truncating casts, defaulted structs/enums, fixed arrays
  and borrowed views.
- Collection loops, `break`/`continue`, `defer`, `ifx`, `size_of`, ordered operands,
  aggregate `#run`, C exports and `lib`/`header`/`layout`/`explain`/JSON tools,
  plus native-host demos and an expanded runnable book.
- The [native-home branch merge](https://github.com/OpenAgentsInc/openagents/commit/9c0ae696832013260cae86368e0237f0c272dbf7)
  reconciled a parallel 0.3.0 bump and added scalar `#foreign`, suffixed floats,
  numeric conversions, math/byte intrinsics, `c --library --header` and the
  restricted `coax metal` emitter.

## 0.2.0 — Bounded Compile Time Evaluation — 2026-10-27

Commit: [`85e7706684949f54a75f9094e8a5d6a99637ec02`](https://github.com/OpenAgentsInc/openagents/commit/85e7706684949f54a75f9094e8a5d6a99637ec02)

- Bounded scalar `#run`, compile-time `#assert`, immutable top-level constants
  with forward references, `type_name` and `coax check`.
- Formal bootstrap grammar and compile-time diagnostics/tests, imported from
  aethyr-cpp revision `040329b`, retaining the missing-semicolon location fix.

## 0.1.0 — Initial Compiler — 2026-10-27

Commit: [`6329f3e0b3cf6fb49c0ae0686241097235f6607b`](https://github.com/OpenAgentsInc/openagents/commit/6329f3e0b3cf6fb49c0ae0686241097235f6607b)

- Initial compiler imported into this repository: a C++20 frontend emitting
  self-contained C11, procedures, scalar `int`/`bool`/`string`, locals and control
  flow.
- Checked development arithmetic, wrapping release arithmetic, checked `print`,
  stable diagnostics, `run`/`build`/`c`/`version`, the language specification and
  first book chapters.
