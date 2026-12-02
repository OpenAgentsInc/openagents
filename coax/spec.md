# Coax: language specification and implementation plan

<!-- coax-release:current:start -->
Current compiler: **coax0 0.52.0**. Status inventory schema: **1**.
<!-- coax-release:current:end -->
Updated: 2026-10-28. Status: **working bootstrap; broader language design**.
The compiler lives in [`coax/`](README.md) at the root of the openagents repo. Source files
end in `.coax`; the executable is `coax`; a future build entry is `build.coax`.

Coax is a systems language for the OpenAgents Metaverse and OpenAgents' real-time code. Its
purpose is to make data representation, compilation, allocation and engine
metadata visible and programmable without obscuring runtime behavior.
This is a Coax design, not a compatibility specification for another language.

**Implementation status matters.** The current bootstrap implements procedures;
sized integers, `f32`/`f64`, `bool` and counted byte strings; untyped
literals and constants; structs with defaults, enums with a declared width,
fixed arrays and views; `for` over half-open ranges and collections, `break`,
`continue`, `defer` and `ifx`; checked casts; left-to-right operand
evaluation; immutable top-level constants, bounded `#run` (including
aggregate results), `#assert` and `type_name(expression)`; checks (`#test`,
`#forall`, `#authority`, `coax test`, `coax mutate`) and always-on `#assert`
statements; math intrinsics; and the C boundary:
`#export_c` with a generated C header, `#foreign` scalar and borrowed-view imports, and a
restricted f32/bool Metal library emitter. It generates C11 and uses a host C compiler to
produce executables and object files. Other
syntax below is a target design unless explicitly marked implemented. The
[bootstrap grammar](grammar.ebnf) describes the accepted subset.
Source composition (`#load`, `coax deps`) shipped in 0.11.0. Schema-1 CPU
layout queries (`type_info`, `field_info`, `enum_info`) and compile-time
metadata tables shipped in 0.12.0. Neither completes general modules,
first-class types or arbitrary code generation. The [roadmap](ROADMAP.md)
orders the remaining work and its evidence gates.
The current version and accepted-feature tables are generated from
[`release.coax`](release.coax). `coax status --json` exposes inventory schema 1;
bootstrap, app generation and book publication reject source/snapshot/binary
drift. This display catalogue is separate from protocol schemas and semantic
verification. See [release workflow](RELEASE.md).
The reduced native iOS home now runs scene/HUD logic and scalar shader math in
Coax; native adapters own storage and GPU resources. Fixed-scalar C ABI exports,
foreign imports and a restricted f32/bool Metal library emitter are implemented.
Descriptor imports now generate typed borrowed wire views and bounded codecs
for the supported proto3 subset; see [the importer contract](proto.md). This
does not complete product protocol migration, the broader engine or GPU design.

Contents:

1. Requirements
2. Compiler architecture
3. Design rules
4. Representation and metadata
5. Lexical structure
6. Declarations and types
7. Procedures and specialization
8. Control flow
9. Operators
10. Compile-time execution, reflection and macros
11. Memory, context and errors
12. Jobs and concurrency
13. Determinism
14. Protocol boundaries
15. GPU programs
16. Builds, iteration and hot reload
17. Interop, modules and tooling
18. Engine example
19. Costs and risks
20. Implementation order and exit gates
21. Non-goals
22. Open questions

## 1. Requirements

The [performance plan](../docs/metaverse/engine.md) provides the engine context.
These are requirements and evaluation criteria, not measured compiler claims.

| Requirement | Concrete test |
| --- | --- |
| Short development loop | Measure edit → check → generation → link → launch/reload, with asset and GPU preparation reported separately. |
| Control of representation | Inspect field offsets, padding, ownership, SoA/AoS layout and generated C. |
| Compile-time programming | Run bounded typed computation; eventually inspect declarations and generate checked code with provenance. |
| Native Apple integration | Preserve the Swift host, C ABI, metal-cpp and native Metal path. |
| Browser delivery | Prove wasm32 memory, browser bindings, async loading and shader integration separately. |
| Deterministic simulation | Replay representative workloads across architectures and worker counts; check exact outputs. |
| Explicit lifetime policies | World, level, thread-scratch and pool storage have visible owners and reset boundaries. |
| Safe parallel scheduling | Validate actual regions and aliases before claiming that effect lists prevent races. |
| Stable interchange | Consume versioned public schemas; retain original signed bytes and existing validation. |
| Inspectable tools | Diagnostics refer to original source; generated output and expansion provenance remain available. |
| Incremental adoption | A C-output subsystem can coexist with C++ without replacing the engine or build system. |

No compiler throughput number or schedule estimate is a release gate by
itself. A smaller implementation that improves a real engine workflow is
more useful than a large unsupported language surface.

## 2. Compiler architecture

### 2.1 Current pipeline

`source → lexer → recursive-descent parser → name/type checker → bounded
AST evaluator → C11 emitter → C compiler/linker → executable`.

The evaluator/C emitter remain in the C++20 host. The lexer, parser and type
checker, including numeric constant folding, layout, coercion and diagnostics,
are Coax compiled to C11. Generated C lexer/parser/checker seeds bootstrap the frontend; normal
builds require exact source/header regeneration and check/mutation gates. It needs no LLVM,
VM package, network access or additional language compiler. `coax check`
stops after checking and compile-time evaluation, without invoking the C
compiler or executing `main`. `coax c` prints the generated C. `coax lib`
and `coax header` produce an object file and a C header for `#export_c`
procedures; `coax layout` reports struct layouts.

A bootstrap compiles from a private copy of its declared compiler inputs and
compares that snapshot with the original inputs before installing artifacts.
A completed bootstrap records the compiler input identity and the hashes of its
binary and checked provenance helper. Site release copies those artifacts to
its clean target worktree and verifies the record against that worktree before
staging. Inputs include compiler sources, checked seeds and Coax modules,
bootstrap and release validation scripts, toolchain identifiers and relevant
build configuration. Unrelated source changes do not invalidate the record.
The record is a local consistency check, not a signature, a hermetic toolchain
attestation or proof of correctness. A hostile writer able to replace both
artifacts and record can forge it; operating-system headers and libraries are
identified only through their environment and toolchain, not content-pinned.

The evaluator uses the checked AST. Bytecode is not required to prove
compile-time semantics; adopt an internal bytecode representation only if
profiling justifies its implementation and debugging costs. Measured cost
went to checks, so checks run as native code first (#13122, #13143,
`coax/docs/native-checks.md`): on 2026-11-09, fivelab's check phase fell
from 104.5 s in the evaluator to 7.2 s as compiled C. The evaluator stays
for compile-time constants, `#run`, failing checks and evidence runs. The interpreter
belongs to the compiler. Target programs contain native code and small C
support helpers for strings, printing, checked arithmetic, bounds and casts, not that
interpreter. Startup and support code still exist; there is no managed heap.

### 2.2 Planned dependency scheduler

The compiler eventually represents work as declarations and explicit
prerequisites rather than repeated whole-program passes:

1. Load and parse a source unit; allocate stable declaration handles.
2. Collect names, then resolve signatures and constant/type dependencies.
3. Check ready bodies and generic instances; record effects and layouts.
4. Evaluate ready compile-time work within its workspace's permissions.
5. Add generated declarations with their source/expansion provenance.
6. Revisit declarations waiting for those names or layouts.
7. Diagnose unresolved cycles or lack of progress; never spin indefinitely.
8. Freeze the checked workspace, lower it, emit code, and link.

A future `typechecked_available` event means all currently ready work has
been checked; it does not mean the program is complete. Plugins may add
bounded work at this point. `complete` is emitted only after generated
work converges and all required declarations succeed. Generated code must
pass the same parser, checker, effect and layout rules as handwritten code.

The bootstrap resolves global scalar constant dependencies and forward
procedure signatures. It does not implement plugins, generated declarations,
parallel checking, a server or a general fixed-point scheduler yet.

### 2.3 Backends and target separation

C output is the first debug and release path. Version 0.25.0 separates runtime
arithmetic, native optimization, build-profile selection and native debug
information. The legacy defaults are retained: without flags, checked runtime
integers, native `-O0`, development `BUILD_DEBUG` selection and native debug
information; `--release` selects wrapping runtime integers, native `-O2`, release
selection and no default native debug information. Explicit `--arithmetic
checked|wrapping`, `--opt 0|1|2|3`, `--build-profile development|release` and
`--debug-info` / `--no-debug-info` override their axes independently of argument
order. Native optimization is accepted only for `build`, `lib` and `run`.

The checked Coax profile policy admits command/option combinations and resolves
the preset and overrides; the native driver transports arguments and performs
tool/file effects. `--profile-report FILE` requests a separate schema-1 JSON
profile record. It does not change the existing timing, dependency, source-map
or release-inventory schemas. Ordinary generated output remains unchanged
without the report option. Profile identity accompanies selected-profile
evidence and mutation shard compatibility; this is not a semantic cache.

One loaded source graph has one resolved profile. A separately compiled C or
foreign callee executes its own arithmetic policy; the caller does not change
or inherit that policy. Equal C layouts do not imply equal arithmetic semantics.
Native integrations must retain the participating profile records; there is
no claim of general enforcement across independently linked C objects. Existing
GPU source lowerings may select arithmetic without qualifying new devices or
establishing cross-backend numerical equivalence.

A later native debug backend must earn its cost through measured iteration
improvements. An optimizing backend can follow independently; no target is
supported merely because a backend recognizes its CPU name.

Host compile-time values, target layout, browser bindings and GPU code are
separate domains. Layout queries must use an explicit target description,
never the compiler machine's `sizeof`. No compile-time host address, file
handle, allocator state or context pointer may become target initialization.

## 3. Design rules

- **Representation is visible.** No hidden object allocation, mandatory GC,
  implicit deep copy or virtual object hierarchy.
- **Initialization has meaning.** Scalars start at zero; structs use declared
  field defaults. `---` explicitly requests uninitialized storage. Diagnostic
  builds track it where possible; deterministic and compile-time code reject
  an uninitialized read.
- **Errors are values.** Fallible libraries return typed results. Fatal runtime
  arithmetic/bounds errors are traps, not exceptions or recoverable results.
- **Metadata removes duplication.** Registries, inspectors and codecs should
  derive from checked declarations instead of separate handwritten copies.
- **Compilation is programmable and bounded.** Generated code is inspectable,
  attributable to source, and checked before it enters a target program.
- **Authority is external.** A schema, effect annotation or generated API grants
  no network, filesystem, host or payment authority by itself.
- **One form for ordinary work.** A future formatter chooses a canonical form;
  it is not implemented yet. Prefer named fields and explicit conversions.
- **Do not promise general memory safety.** Pointers, shallow views, foreign
  interfaces and mutable shared storage require ownership and alias discipline.

## 4. Representation and metadata

### 4.1 Storage models

AoS, SoA and blocked SoA are explicit storage choices. A future `SOA(4)`
struct transformation produces accessors, layouts and reflection metadata;
it cannot change the logical meaning of copies or expose a fictitious pointer
to an interleaved object. Measure conversion and gather/scatter costs.

Copies of structs copy their fields. Copies of views and strings copy a
pointer/count descriptor, not backing storage. Dynamic-array growth can
invalidate borrowed views. Resetting an arena invalidates its borrows even
when the bytes still appear readable. Use generation-checked handles for
persistent references into pools and worlds.

### 4.2 Derived operations

`#derive(eq, hash, order, print, proto)` is planned library code over typed
metadata, not a bypass around checking. A custom equality must have a
compatible hash before the type can be a table key. Ordering and iteration
policies must be explicit; an insertion-ordered table differs from a hash-order
table. Neither order should silently determine a persistent identity.

### 4.3 Four different layouts

Keep native CPU layout, C ABI layout, GPU resource layout and protocol encoding
separate. A future layout report includes target, field offsets, alignment,
padding and layout fingerprint. Cross-target GPU declarations must either
satisfy one explicit restricted layout or emit separate checked adapters;
there is no universal padding assumption.

Reflection can describe that a field is a pointer. It cannot infer whether to
persist an address, a handle, an artifact reference or nothing. Those meanings
need explicit schema annotations and reviewed adapters.

## 5. Lexical structure

- Source is UTF-8; identifiers use ASCII letters, digits and `_`, beginning
  with a letter or `_`. Keywords cannot be identifiers.
- `//` comments, nested `/* */` comments and whitespace separate tokens.
  `///` documentation attachment is planned.
- Directives start with `#`; annotations start with `@`.
- Integer literals support decimal, hexadecimal, binary and `_` separators,
  up to the u64 maximum. Decimal floating literals have a fraction (`1.5`,
  never `1.`, so `0..<n` stays a range) and/or an exponent (`2e-3`).
  Character literals `'a'` and `'\n'` are integer literals holding one ASCII
  byte. Integer, float and character literals are untyped until used: a use
  gives them its type if the value fits (E0350 otherwise), and with no type
  to take, integers become `int` and floats `f64`.
- Strings support `\n`, `\t`, `\r`, `\0`, `\\` and `\"`. They count bytes,
  may contain NUL, and need not be zero-terminated. UTF-8 is the text
  convention, not a promise that arbitrary byte strings are valid text.
- Semicolons terminate ordinary declarations and statements.
- Unicode escapes, raw strings and non-ASCII character literals are
  planned. Reserved words for later features are diagnosed rather than
  accepted with guessed semantics.

The grammar distinguishes a procedure's parameter list followed by a body
from a parenthesized constant expression. `COUNT :: (40 + 2);` is a constant.

## 6. Declarations and types

### 6.1 Implemented declarations

```jai
COUNT :: 64;
LABEL :: "visible";
square :: (n: int) -> int { return n * n; }

main :: () {
  count := COUNT;
  ready: bool = false;
  scratch: int = ---;
  scratch = square(count);
}
```

Top-level scalar constants use `::`. They may reference later constants and
procedure signatures. Cycles are errors. Constants cannot be assigned or
shadowed. Ordinary calls in constant initializers require `#run`; arithmetic
on constants does not. Local constants and procedure values are not supported.

`int` and `s64` denote the same signed 64-bit type and `uint` is `u64`.
Implemented scalars are `s8 s16 s32 s64 u8 u16 u32 u64`, `f32 f64`, `bool` and
`string`; a procedure without a return annotation returns no value. There are
no implicit numeric or boolean conversions. A constant made only of literals
stays untyped, like a literal, and must fit `int` (or `f64`); `cast(T)` makes
a typed constant.

Implemented aggregates are structs with field defaults (`v: Vec2;` takes
them; `= ---` skips them; a field may be noted `#flat` after its type, which
only `coax spirv` and `coax wgsl` read: that varying is the provoking vertex's, not
interpolated; or `#depth`, which only `coax spirv` and `coax wgsl` read: a
fragment's f32 output that is its depth, not a color target), enums with a declared width, fixed arrays `[N] T`
(N known while checking) and views `[] T`. Arrays and structs are values:
assignment and calls copy them. A view borrows an array variable's storage
(`a[..]`, `a[lo..<hi]`); writes through it change the array, including through
a view parameter. A view does not extend the array's lifetime. Strings index
to `u8` and slice to strings, and are immutable; `cast(string) bytes[..]`
borrows a `[] u8` as text. Indices and slices are checked in every build.

The checker rejects a returned value when bounded provenance analysis finds a
view or string referring to local fixed storage (E0383). This includes local
aliases, subranges, casts and either `ifx` arm, together with supported checked
helper returns and borrowed descriptors inside ordinary records and fixed
arrays. Concrete call targets, parameter positions and field projections are
resolved by the checker. Reading an argument does not automatically make the
result borrow it. An aggregate's inline storage and its contained descriptor
pointees remain distinct: copying the aggregate does not rebase its views.
Storing a whole fixed array into a place copies it there, so a later slice of
that place borrows the place's own storage, never the stored value's.

May-origin joins can retain an earlier local borrow after reassignment, so
overwritten or unreachable borrows can be refused. A known local origin still
causes E0383 when another origin is incomplete. Borrowed parameters and their
aggregate descriptor fields can remain returnable; an owned fixed-array value
can be copied out. Direct slices of immutable by-value array parameters retain
E0366; copying into a local and returning its slice is E0383.

The retained-store pass also visits concrete void and uncalled bodies. It
distinguishes addressed storage from the descriptor previously stored there.
Known callee-local backing stored through caller or static storage is E0383
at the original RHS. Parameter-to-external stores retain outlives obligations;
actual checked calls project only their referenced source and destination
fields, with a violated obligation diagnosed at the original call. Locally
copied inline storage is distinct from crossing a contained view. Earlier
bad may-stores survive later safe writes and unknown alternatives.
Callee summaries are built callees first by a walk over the call graph that
uses no native recursion and has no depth limit: a call chain is bounded only
by the program's procedures and the shared retained work counter (#12681).

This remains a bounded diagnostic, not general lifetime safety. Recursive
queries and unsupported helper-write-to-return composition retain an explicit
incomplete/manual summary. Their acceptance does not prove safe lifetimes or
complete empty provenance. Query, projection, depth and workspace exhaustion
refuse with E0381; static origins, which never decide a returned borrow,
collapse to one per type before a set overflows. General foreign retention,
ownership through request completion/cancellation, recursive/loop fixed points
and shorter nested-block lifetimes remain work. Same-frame local storage
ordering stays manual. Assignment, passing and returning a view copy only its
descriptor; the caller must keep backing storage alive for every use. No owning value
transfer or destruction semantics are introduced. The current boundary and
verification profiles are in [return-borrow summaries](verification-return-borrows.md)
and [retained stores](verification-retained-stores.md).

Implemented scalar extensions in 0.3.0 are specified in the
[compiler reference](README.md#native-libraries-and-metal): explicit casts,
finite compile-time math, native runtime floating arithmetic, `#foreign`
imports and the Metal scalar profile.

### 6.2 Planned scalar and aggregate types

| Group | Target vocabulary and rule |
| --- | --- |
| Integers | **Implemented.** `s8 s16 s32 s64 u8 u16 u32 u64`; `uint` is u64, not a C integer alias. |
| Floating point | **Implemented** as IEEE with no fused operations; explicit strict-mode library behavior is planned. |
| Fixed point | `fixed32` and `fixed64`, after scale, overflow and rounding rules have vectors. |
| Small math/SIMD | `v2 v3 v4 quat m3 m4`, integer vectors and explicit lane types. |
| Pointers | `*T` non-null, `*T?` nullable; address-of `*x`, dereference `p.*`. |
| Inline arrays | **Implemented.** `[N] T`: storage belongs to the containing value. |
| Views | **Implemented.** `[] T`: pointer/count borrow; no ownership transfer or lifetime extension. |
| Dynamic arrays | `[..] T`: data/count/capacity plus allocator policy; explicit growth/free. |
| Optional | `T?`: test or unwrap before access. |
| Distinct | `RoomIndex :: #distinct int;`: no implicit mixing with int. |
| Handles | `Handle(T)`: explicit index/generation with stale-reference checks. |
| Meta types | `Type`, `Code`, constrained polymorphic parameters; not implemented. |
| Dynamic values | `Any`: borrowed type/value descriptor for tools and logging; no implicit owned box. |

Array bounds checks must have an explicit build-mode policy. Releasing a
container does not free separately owned allocations unless its explicit
`destroy` operation says so.

### 6.3 Structs, enums and unions

```jai
Room :: struct #derive(eq, hash) {
  name: string;
  tunnels: [..] RoomIndex;
  selected: RoomIndex = -1;
}
Outcome :: enum u8 { completed; refused; failed; cancelled; unknown; }
Answer :: union { text: string; count: int; }
```

`#derive`, `[..]` and `#distinct` remain target syntax. Tagged unions, the
compiler-owned `Result(T,E)` family and `T?` follow the initial native LP64
contract in [Tagged values and recoverable errors](results.md), including its
construction, handling, layout and borrow restrictions. Ordinary records use
`Name :: struct { field: T; field: T = default; }`,
`Name.{field = value}` literals that name each field they set, and
`Name :: enum u8 { a; b = 4; }` with `Name.a`, `==`/`!=`, printing by name,
and `cast` to and from integers that traps on a value that names no member.
Enum values default to the previous value plus one and must be distinct.
Struct fields follow declaration order and natural
alignment unless an explicit layout mode is chosen. `using` exposes an
embedded field's members; it does not establish virtual inheritance. `#as`
conversion relationships must be separately declared and checked. Copies
remain shallow.

Unions are tagged by default and require exhaustive handling. Raw overlapping
storage, if introduced, needs an explicit unsafe form and manual discriminator
rules. Enums specify an underlying width; flags use a separate `enum_flags`
form. Persistent enum values and field identities must be assigned explicitly,
not inferred from declaration order.

### Nominal integer IDs

`SeatId :: struct @id { value: u32; }` declares a nominal integer
wrapper. `@id(ordered)` opts into ordering; plain `@id` supplies equality
only. The annotation requires a struct with exactly one concrete
integer field named `value`, no initializer, and no second annotation.
Phantom generic parameters are allowed; the integer field must remain concrete.
Every signed and unsigned integer width is supported. The wrapper's size
and alignment equal its field's; its native C calling convention is a
one-field struct, not a scalar typedef.

Construct an ID explicitly with `SeatId.{value = raw}` and extract its
integer with `id.value`. Integer narrowing still requires the ordinary
checked cast. There is no implicit conversion between an ID and an integer,
between two ID declarations, or between ID arrays/views. `cast` does not
convert ID domains. A typed default initializes `value` to zero; it proves
neither validity, liveness nor authority.

`==` and `!=` accept two values of the exact same ID type. `<`, `<=`, `>`
and `>=` additionally require `@id(ordered)`. The checker lowers each
operand once to its integer field; evaluator and generated C execute those
same checked field projections. Arithmetic, bit operations, shifts and
numeric generic constraints do not become available on the wrapper.

IDs meet `copyable` and `equatable`; ordered IDs also meet `ordered`.
Generic records, key tables and read-only views preserve exact nominal
identity. Hashing and codecs explicitly consume `value`; decode constructs
the intended ID after integer admission. An equal hash is not ID equality.
`add_checked`, `add_sat` and `add_wrap` (and sub/mul forms) take extracted
integers, and a caller explicitly reconstructs a wrapper after handling the
result. A `value` field may carry `#counter`, retaining E0840 on plain
arithmetic through that field. `#counter` on a wrapper-valued field remains
outside the integer-field rule; put it on the underlying `value` instead.

E0960 refuses a malformed annotation or shape. E0961 refuses binary ID
operations that mix domains, use arithmetic or lack declared ordering.
Calls, assignments, returns, casts, unary operations and numeric constraints
retain their ordinary stable type diagnostics, naming the actual types.
E0962 refuses device output in the initial profile. Native C and the
ordinary C-to-Wasm path are supported; this does not qualify GPU execution.

Generated headers expose distinct structs and use `coax-c-id-lp64-v1`
compatibility schemas, including the ordering mode. Legacy C type schemas
are unchanged. Exported C callers explicitly construct the wrapper struct;
foreign calls retain their existing scalar/view admission and need an
explicit raw-integer adapter. The annotation adds no wire or durable format.

Metaverse Engine libraries retain namespaces, owner checks, slot bounds, liveness and
generation comparison. Deserializing `EntityId.{value = raw}` never proves
that an entity exists. `EntityHandle` packs a slot and generation; `entity_alive` checks the
canonical word, live slot and generation after reuse. `EntityId` is the
separate stable lookup identity. These engine IDs remain session-local.

## 7. Procedures and specialization

### 7.1 Current rules

Procedures have named, typed scalar parameters and zero or one return value.
Parameters are immutable; copy one into a local to update it. Procedures can
refer to later procedures. Calls check arity, types and whether results are
used. A program has `main :: ()` with no parameters or return value.

Struct, array and view parameters are passed by value; a view parameter's
elements may be written, since they belong to the caller's array.
`name :: (...) -> T #export_c { }` gives a procedure its own C name and the C
calling convention for `coax lib` and `coax header`.

`name :: (...) -> T #inline { }` asks the C lowering to copy the procedure's
body into each caller, so a call costs no call and no copies of its
arguments and result. The C compiler decides this on its own for small
procedures; the note is for a larger one that a hot loop calls many times,
such as a field multiplication. It changes no result: arguments still
execute once, left to right, and checks, `#run` and mutation testing see an
ordinary procedure. Native C emits the definition as `static inline` with
`always_inline` under GCC and Clang, at every optimization level. wasm32
keeps the call, because a `mul_wide` is four 32-bit products there and a
module would grow by the whole body at every call. CUDA, Metal, SPIR-V and
WGSL output and `--split` units ignore the note. `#inline` is refused
(E0210) together with `#export_c` or `#foreign`, on `main`, and on a
procedure that reaches itself through its calls. Each instance of a generic
procedure carries its template's note. A source with no `#inline` compiles
to the same C as before. The keywords
`inline` and `no_inline` stay reserved for control at a call.

`name :: (...) -> T #foreign;` declares a host C procedure. Its parameters
are integers, floats, `bool` or **borrowed views** of them (`[] u8`,
`[] s16`, `[] f32`, `[] bool`, ...); its result is one of those scalars or
nothing (E0376 otherwise: views of strings, structs or views, fixed arrays,
strings and view results are refused). A view crosses by value as the
same `{T *data; int64_t count;}` struct `#export_c` uses (`coax_v_u8`,
declared in the generated header): the host may read and write
`data[0..count)` during the call and must not keep the pointer after it
returns; there is no retention, ownership transfer or asynchronous use. An
empty view has count 0 and may have a null `data`. Two view arguments may
overlap (two slices of one array), so the host must allow aliasing. Coax
checks the slice bounds before the call; the host is trusted not to go past
`count`, and a failure is a scalar result the caller tests. Operands are
evaluated left to right before the call, as for any call. Compile-time
execution and checks never run a host procedure (E0404).

Multiple returns, named/default arguments, overloads, variadics, callbacks and
explicit pointer mutation are planned. Passing a large value by an optimized
physical convention must not silently make it a mutable reference.

### Checked state changes (0.52)

[`checked-state.md`](checked-state.md) specifies enforced `#effects`, typed
`Handle(T)`/`Store(T)`, `#transaction`, `#persisted` and `coax compat`, including
profiles, refusal rules and lifetime limits. These mechanisms do not change
§3's rule against promising general memory safety. Procedure values and callback
type syntax remain planned; effect bounds apply to every admitted procedure
signature and its transitive call closure.

### 7.1.1 Initial physical quantities (authored-source milestone, unreleased)

The initial R12 slice adds checked metadata on declarations. A nongeneric,
empty unit tag states integer exponents for mass, length, time and angle and
an exact positive rational scale. All six literal arguments are required:

```jai
Metre :: struct @unit(mass=0,length=1,time=0,angle=0,numerator=1,denominator=1) {}
HalfMetre :: struct @unit(mass=0,length=1,time=0,angle=0,numerator=1,denominator=2) {}
Quantity :: struct($U:copyable,$R:numeric) @builtin_quantity { value:$R; }
```

Exponents are −8 through 8; scale numerator and denominator are 1 through
1,048,576. A quantity family must have exactly these two parameter roles and
one field named `value`, of the second parameter's type, without a default.
Concrete quantities accept only declared unit tags and `f32`/`f64` carriers.
Their target C representation is the carrier scalar; semantic identity keeps
the nominal unit and family. `size_of` and the layout report retain the checked value's size/alignment.
Schema1 `type_info`/`field_info` on transparent quantities are refused until
versioned semantic/physical metadata is qualified. A same-size ordinary record
does not acquire quantity semantics, and a quantity is not `numeric`.

Matching-unit, matching-carrier quantities support `+`, `-` and comparisons.
Separate annotated quantity families may interoperate under those rules; an
arithmetic quantity result retains its quantity operand’s family (the left
family when both operands are quantities). Assignment/type identity still
distinguish families, and `convert_unit` preserves the input family.
Scaling supports quantity times carrier, carrier times quantity, and quantity
divided by carrier. Derived quantity products/quotients are described below;
affine point/vector/frame operators remain pending. No implicit unit or carrier
conversion is admitted.
Operators evaluate operands once, from left to right when observable, as the
ordinary scalar operators do. `.value` is explicit access to the raw carrier.

`convert_unit(TargetUnit, quantity)` is an explicit type-directed intrinsic.
This first profile accepts equal dimensions and a scale ratio that is exactly
a power of two. It multiplies the carrier by that binary coefficient under
the existing IEEE target profile: normal representable results are exact;
subnormal rounding and overflow follow the carrier's IEEE arithmetic. It does
not promise every result is finite or exactly representable. Other ratios,
including degree/radian rounding, are refused in this milestone. Clock and
timestamp semantics remain R13. Metal, CUDA, SPIR-V and WGSL output using quantities is explicitly refused in
this milestone; their representation/ABI gates are separate.
This does not complete R12's consumer gate.

### 7.1.2 Derived scalar units (authored-source milestone, unreleased)

`UnitProduct(A,B)`, `UnitQuotient(A,B)` and `UnitOne` are compiler-owned type
forms over concrete unit tags. Quantity multiplication/division requires one
carrier and retains the left quantity family. Its result unit is the formal
product/quotient of its operands; scalar scaling keeps the preceding rules.

Generated units are canonical sorted products of nominal declared-unit atoms.
They combine equal atom powers and cancel zeros; one atom to power one is the
original unit, and an empty form is `UnitOne`. Equal dimensions/scales never
merge distinct user tags. A declared speed tag stays distinct from
`UnitQuotient(Metre,Second)` until explicit conversion. A dimensionless result
remains a quantity. Formal forms admit at most eight distinct atoms and powers
from -2147483647 through 2147483647; compiler-local atom IDs are not wire IDs.

Every intermediate unit must meet the existing four dimension bounds and the
reduced rational scale bound. Exact product/quotient metadata is reduced before
checking scale limits. Form power/capacity refusals are additional compile-time
limits. Unit operands must be concrete; representation parameters may remain
generic. Constructors cannot be runtime calls or shadowed declarations.

`convert_unit` also accepts these explicitly written target type forms. Its
existing power-of-two ratio profile and family preservation remain. Numerical
values are never implicitly rescaled to base units. Type canonicalization does
not reorder effects, reassociate floating arithmetic, change IEEE behavior, or
remove the explicit `.value` boundary. Native layout is still the F32/F64
carrier; device and schema1 quantity reflection refusals remain. The initial
affine point/vector/frame profile follows below; transforms, clocks and the
full R12 consumer gate remain pending.

### 7.1.3 Initial affine spatial types (authored-source milestone, unreleased)

An empty nongeneric nominal frame tag states all four literal attributes:

```jai
World :: struct @frame(handedness=right, convention=cartesian,
    continuity=continuous, min_precision=f32) {}
```

Handedness is `right` or `left`; convention is `cartesian`, `body` or
`optical`; continuity is `continuous` or `jumping`; minimum precision is
`f32` or `f64`. Optical means X-right/Y-down/Z-forward and requires right
handedness. All attributes are required, without duplicates or value lookups.
A frame cannot also be a unit/quantity role. Metadata does not establish a
frame realization, correction epoch, inertial status, transform or coverage.

Global type forms `Point3(Frame,Unit,R)` and `Vector3(Frame,Unit,R)` require
concrete admitted frame/unit tags and `f32`/`f64`, meeting the frame's minimum
precision. Point units have physical length dimension; vector units may have
any admitted dimension. Their nominal identity includes kind, frame, resolved
unit and representation. Equal frame metadata never merges declarations.
These are ordinary three-field aggregates `x:R,y:R,z:R`, without stored tags
or scalar-carrier erasure. The initial construction surface is a typed zero
variable followed by explicit component assignment; intrinsic struct literals
and generic constructor arguments are not included. Components are explicit
raw escapes, not proof of sensor units or a valid physical frame assignment.

With exact matching frame/unit/representation, point−point yields vector;
point+vector, vector+point and point−vector yield point; vector±vector yields
vector. Only vectors negate or scale by a matching raw floating scalar
(including scalar-left multiplication and vector/scalar division). Ordinary
untyped scalar literals can coerce to that carrier. A dimensionless Quantity
is not a raw scalar. Whole operands evaluate once in source order. No point
addition/scaling/negation, vector product, equality, ordering, dot or cross is
included. No implicit frame, unit or precision conversion exists.

The initial backend is native C; device use and schema1 semantic reflection
are refused. `size_of`, physical layout and `type_name` remain available.
Spatial types and private operator procedures share the existing 256-instance
compiler budget with generic and generated-unit instances; pool refusal never
publishes a partial cache entry. Compiler-generated private operator procedures
may remain as calls in debug
builds; release erasure/inlining and aggregate ABI require measured evidence.
This does not complete R12: frame-chain/state transforms, angular roles,
coverage, clock-stamped realizations, precision-origin records and full real
Metaverse/Panda consumers remain pending.

### 7.2 Generics

**Type parameters (0.34.0).** `$T` in a procedure's parameter types makes it
generic: `first :: (v: [] $T) -> $T`, `swap :: (a: [] $T, i: int, j: int)`.
The first `$T` in parameter order binds a placeholder type owned by that
procedure; every other `$T` in its signature and body is that same type, so
each use is checked against it like any other type (`return 1` from a
`-> $T` procedure is E0330; passing a `$T` where `int` is wanted is E0317).
An unconstrained placeholder supports copying, assignment, parameters, locals,
views, indexing a `[] $T` and iterating it. Arithmetic, ordering and equality
require the corresponding built-in constraint described below; unconstrained
`a < b`, `a == b` and `a + b` are refused with their usual codes. An
unconstrained `cast(int) a` is also refused; `numeric` permits numeric casts.
Placeholder layout remains restricted: `size_of`,
`type_info` and `type_name` of a placeholder are E0399. Refused forms, each with its own
explained code: a `$T` only in the result (E0392); a `$T` first written in a
body, or anywhere outside a procedure signature (E0393); a nested generic
type such as `[] [] $T` (E0394; fixed arrays of `$T` are accepted since 0.36.0); a `$T` in a struct field
(E0395); a generic procedure calling itself (E0396); `#export_c` on a generic
procedure (E0398). Programs without `$T` compile to identical C, and an
uncalled generic procedure is never emitted.

**Instantiation (0.35.0).** A call of a generic procedure deduces its
bindings from the arguments: a `$T` parameter binds `$T` to the argument's
type, a `[] $T` parameter binds `$T` to the element type of a view argument
(E0349 otherwise, with the `name[..]` fix for an array), and another
argument must have the bound type (E0348). Typed arguments bind first, left
to right; then an untyped literal for a bare `$T` takes the type they bound,
or defaults to `int` or `f64` when none did, as a generic struct literal's
fields do (0.43.0): `clamp(x, 0, 1)` with `x: f32` binds `$T = f32`, and a
literal that cannot take the bound type is refused (E0350 when it does not
fit, E0348 for a non-numeric binding). An argument with no value cannot
bind (E0397). Concrete parameters beside `$T` are checked as before. The
result type is the template's with each binding substituted. Each distinct
(procedure, bindings) pair is one instance: a copy of the template's parsed
signature and body, kept pristine before checking and then checked under
its bindings like any concrete procedure. Calls inside a generic body type
the call but make no instance; an instance's own calls may make more. A
program may make 256 instances, or one per 8 syntax nodes in a program of
more than 2056 (E0339, which names the limit). The limit is sized from the program because its
memory is already the program's: each instance copies its template into the
checker's node store, three records per syntax node, allocated before
checking. Writing more instances out by hand also writes more nodes, so the
limit stops only a chain of generic uses that binds ever larger types.
Instances are evaluated by
`#run` and checks, emitted to C as the template's name followed by
`__` and the bindings, each length-prefixed (`coax_p_first__3f64`,
`coax_p_pick__4n0_P` for struct `P` in module scope 0), and mutated and
covered like other procedures: under `#authority` a check that calls a
template through an instance covers it. `coax deps --declarations` lists
templates, not instances; `--timings` reports `instances` and
`instance_generated_bytes`. C holds only the instances that an emitted
procedure calls, directly or through another instance: an instance that only
a check makes is checked and evaluated but not emitted. Likewise a type's
print helper (`coax_show_T`) and enum conversion (`coax_to_T`) are emitted
only when emitted code calls them.

**Value parameters (0.36.0).** `$N` as a fixed array length binds a
compile-time length: `sum :: (a: [$N] int) -> int`, `rev :: (a: [$N] $T) ->
[$N] $T`. A call binds `$N` to its fixed-array argument's length; a later
argument must have the same length (E0348), and an argument that is not a
fixed array, or a `[4] $T` argument of another length, is E0349. Concrete
parts of a parameter are checked against the argument after substitution
(E0317). The same name cannot be both a type and a length in one procedure
(E0368). Fixed arrays of a placeholder (`[4] $T`, `[$N] $T`) are now
accepted; views and arrays of composites that hold a placeholder are still
E0394. Instance keys spell a length as `i` and its value
(`coax_p_sum__2i3`).

**Generic structs (0.37.0).** `Pair :: struct($T) { a: $T; b: $T; }` and
`Box :: struct($T, $N) { items: [$N] $T; n: int; }` are templates: a
parameter used as an array length in a field is a length, any other is a
type. A type names an instance with an argument per parameter, `Pair(int)`,
`Box(f64, 4)` (E0800 none given, E0801 a wrong count, E0368 a type for a
length or a length for a type, E0803 arguments on a type that takes none).
A length argument is an integer literal or, since 0.45.0, a named integer
constant, folded while checking: `Box(f64, CAP)`, `Box(u8, lib.CAP)`, with
`CAP :: 2 * 8` as well as `CAP :: 16`. It must be 1 to 1073741824 (E0357,
also for a constant that is not an integer or is not known while checking),
and an instance's key spells the value, so `Box(f64, CAP)` and `Box(f64, 16)`
are one instance. A
literal `Pair.{a = 1, b = 2}` deduces its instance from its fields: typed
values bind first, then an untyped literal takes the bound type or its
default (E0804 a parameter no field sets); a declared type such as `q:
Pair(f64) = Pair.{...}` gives the instance instead. A procedure parameter
`p: Pair($T)` or `b: Box(int, $N)` binds from a struct instance argument
(E0349 any other), and views and arrays of a generic struct are accepted.
Each instance is a struct of its own, laid out, checked and emitted once
(`coax layout` lists `Pair(int)  size 16  align 8`; its C type is
`coax_t_Pair__3int`); a template's field errors are reported once, at the
template. Instances hold fixed storage only: binding a view, or a struct or
array holding one, is E0802, so no instance carries a borrow past a view's
lifetime rule. Struct and procedure instances share the 256-instance budget
(E0339). Arithmetic on `$T` values requires the `numeric` constraint below.

**Constraints (0.40.0).** A type parameter may state what its body needs,
where it is bound: `max :: (a: $T: ordered, b: $T) -> $T` or
`Range :: struct($T: numeric)`. The body is checked against the constraint,
not against each instance; an unconstrained `$T` allows only assignment,
passing and returning. The names are built in, and there is no operator
overloading:

| constraint | allows | met by |
|---|---|---|
| `equatable` | `==`, `!=` | scalars, strings, enums |
| `ordered` | equatable, and `<` `<=` `>` `>=` | integers, floats |
| `numeric` | ordered, and `+ - * /`, compound assignment, integer literals | integers, floats |
| `copyable` | assignment and passing | every coax0 type |

A body that uses an operator its parameter's constraint does not allow is
refused at the declaration, with a fix naming the constraint to add. A call
or instance that binds a type outside the constraint is refused at the use
(E0806), naming the generic declaration and its constraint. A procedure that takes
`Range($T)` binds `$T` itself, so it repeats the struct's constraint:
`inside :: (r: Range($T: ordered), x: $T)`. An instance whose
body still fails, such as `x + 300` with `$T = u8`, reports its errors and then
an instantiation trace at its first call with its bindings (E0807). Unknown
names are E0805; a constraint written anywhere but where the parameter is bound
is E0808.

The remainder of this section is the plan.

`$T` binds a type; `$N` binds a compile-time value. A constraint such as
`Hashable` describes the operations a specialization needs. Constraints are
checked at instantiation with a diagnostic that names the call and missing
operation. They do not imply a runtime vtable or heap object.

Specialization keys include resolved types, constant arguments, target and
relevant effects/options. Cache repeated instances and report instance counts,
code size and generation time. Put limits on recursive specialization and
produce a source-level instantiation trace on failure.

`#bake_arguments draw(limit = 64)` is a proposed explicit partial
specialization: the baked arguments become constants, and the remaining
parameters stay ordinary parameters. It must use the same specialization
cache and budget as inferred generics. No silent constant specialization of
every call is permitted; that would hide code-size and compilation costs.

A future semantic customization hook may calculate a result type from
resolved argument types, for example combining physical dimensions. It must
be a pure, bounded type computation with an explicit input/output contract,
not permission to mutate arbitrary compiler state. Build on the existing
built-in constraints and instantiation diagnostics before deciding whether a
separate `#modify` surface is necessary. These proposed rewriting facilities
do not exist in the bootstrap.

### 7.3 Evaluation order

Operands and call arguments are evaluated left to right, with
short-circuit boolean operators and `ifx` evaluating only what they select.
This is implemented at compile time and at run time. The C emitter stores
operands in temporaries, in source order, whenever an operand list contains a
call and another operand that could call or trap, or (since 0.31.0) two
operands that could trap, so C's unspecified argument order never shows. An
assignment evaluates its place, then its value; a compound assignment
evaluates its place once. Since 0.31.0 the decision comes from the checked
graph (r1a-ordered-lowering): `CK_effects` in `lib/compiler/checker/statements.coax`
marks each expression that calls, may trap under every arithmetic profile
(indexing, slicing, integer `/`, `%`, shifts, checked integer casts, byte
intrinsics) or may trap only under checked arithmetic (integer `+`, `-`, `*`,
unary `-`). Two trapping operands, `a[i] + a[j]`, and a trapping place and
value, `a[i] = a[j]` or `a[i] += a[j]`, are sequenced, so the first trap in
source order is the one reported natively at every optimization level, as
the evaluator reports it. `tests/lowering.py` checks the evaluator and
native -O0/-O2 against written expectations for traps, caller writes,
destination order, exactly-once compound places and reverse `defer`
cleanup, and catches a seeded reversed-operand defect, which the existing
differential reducer (`tools/differential.py` `minimize`) shrinks to the one
trapping read. GPU and shader emission keep their existing order rules.

Since 0.32.0, `coax deps FILE --lowering [--proc NAME]` prints the
`coax.lowering.v1` inspection record: the native-lp64 target record, the
arithmetic profile, and for each procedure its declaration ID and span and
either `"eligible": false` with a reason (for loops, `#assert` statements,
`#run`, procedures without a Coax body) or its operations in execution
order. Operands come before their operation; each call, index, slice,
arithmetic, cast or literal lists its own effects (`call`, `trap`,
`overflow`), whether its operands are `sequenced`, and the declaration ID it
calls; assignments say `place_first`, compound assignments `place_once` and
`staged`; `defer` records and the `cleanup` that runs them in reverse at a
return or block end. The record is computed by the same functions the C
emitter uses (`lowering_sequenced`, `lowering_place_first`,
`lowering_compound_staged` in `src/emit_c.cpp`) over the same effects, so
what it shows is what runs. It is an inspection contract for this subset,
not an optimizer, scheduler or cross-backend conformance claim.

## 8. Control flow

Implemented: blocks, `if`/`else if`/`else`, `while`, `return`, assignments
to variables, fields and elements, compound assignments, expression
statements for void calls, `for i: lo..<hi`, `for x: collection` and
`for x, i: collection` over arrays, views and strings, `break`, `continue`,
`defer`, and `ifx condition then a else b`. Non-void procedures must return
on all statically covered paths. Loop variables are immutable copies; an
array is iterated in place, so writes by the body are seen by later
iterations.

Exhaustive `switch`, unary `try` and lazy `or_else` follow the
[R2 contract](results.md). Switch covers every alternative of a tagged union,
Result, optional or enum exactly once. Try requires the enclosing return's
propagation family and exact error type. Or_else associates right to left
below `||` and evaluates its fallback only on failure or absence.

Use half-open `0..<n` for the first range implementation. An empty range has
zero iterations. Reverse iteration and removal need explicit invalidation
rules before acceptance. Do not add an implicit iterator allocation.

`defer` executes cleanup at lexical-scope exit in reverse registration
order, including `return`, `break`, `continue` and recoverable errors propagated
with `try`. A returned value is captured before deferred
code runs. Deferred code cannot return, break or continue out of its block
(E0361). It is not an automatic type destructor.

## 9. Operators

The bootstrap implements `+ - * /` on integers and floats, `%` on integers,
unary `-` on signed integers and floats, bitwise `& | ^` and shifts `<< >>`
on integers, comparisons, boolean `&& || !`, and equality on scalars, enums
and strings. Bitwise operators share the precedence of `+` and `*`, as in Go.
Comparisons cannot chain. Checked runtime arithmetic traps on overflow (signed
and unsigned); wrapping arithmetic wraps `+`, `-`, `*` and signed negation.
The defaults are checked without flags and wrapping under the legacy
`--release` preset. `--arithmetic checked|wrapping` overrides that choice without
changing native optimization or `BUILD_DEBUG`. Division by zero always traps.
The minimum integer divided by minus one traps; its remainder is zero.
Shifts by a negative amount or by the type's width or more trap in every
build; `<<` discards high bits. Float arithmetic is IEEE binary32/binary64
with one rounding per operation; the generated C disables contraction into
fused multiply-add.

`cast(T) x` converts numbers and enums and traps in every build if the value
does not fit; float to integer truncates toward zero and traps on NaN or out
of range. `cast,trunc(T) x` converts between integer types keeping the low
bits.

Ordinary compile-time arithmetic is checked in every build mode (§10). This avoids
release settings silently changing generated constants.

**Named integer operations (#12927).** An overflow's meaning can be part of
the program instead of the build. Each of these takes two operands of one
integer type, any of `s8 s16 s32 s64 u8 u16 u32 u64` (an untyped literal takes
the other operand's type), runs them once, left to right, and computes the
exact mathematical result before deciding:

| Operation | Result |
| --- | --- |
| `add_checked(a, b)` `sub_checked(a, b)` `mul_checked(a, b)` | `T?`: `some(r)` when the exact result fits T, else `null` |
| `add_sat(a, b)` `sub_sat(a, b)` `mul_sat(a, b)` | T: the exact result, or T's minimum or maximum when it passes one |
| `add_wrap(a, b)` `sub_wrap(a, b)` `mul_wrap(a, b)` | T: the exact result modulo 2^width, as two's complement for signed T |

None of them traps, and each gives the same value in a checked build,
`--release`, `--arithmetic wrapping`, `#run`, native C at any optimization
level and wasm32: the C helpers are one definition for every profile, spelled
with the compiler's overflow builtins, so no C undefined behavior remains. A
checked operation reports a refusal as an ordinary optional the caller must
select (`switch`, `or_else`, `try`) before it has a value to store, so a
transition that cannot fit is refused before any write. Wrapping stays the
explicit form for hashes and digests; a counter that must retire before it
wraps uses the checked form. Ordinary operators keep their existing overflow
rules. Mixed types, floats, other arities and a literal that does not fit are
E0378 or E0350. These lower to C11 and wasm32; CUDA and Metal admit only the
wrapping forms, and refuse checked and saturating ones.

**Counters.** A struct field may be declared `#counter`
(`generation: u32 #counter;`). Plain `+`, `-`, `*` and `+=`, `-=`, `*=` on a
read of that field, directly, through an index (`s.lives[i]`) or through a
cast, are refused with E0840; its fix names the three forms. `/`, `%`,
comparisons, assignment and passing it to the named operations are
unaffected. The note is per field and opt-in: declaring it changes no layout,
default or existing program, and fields without it keep the build's overflow
profile.

`rotl(a, count)` and `rotr(a, count)` take two matching `u32` or `u64`
operands and reduce the count modulo that width. A zero or full-width count
returns `a`; there is no shift-by-width undefined behavior. Operands execute
once, left to right. These CPU intrinsics lower to C11 and wasm32; the Metal
scalar profile continues to reject integer/storage intrinsics.

`mul_wide(a, b)` takes two `u64` operands and returns the compiler-owned
`CoaxU64Product` record (`hi:u64`, then `lo:u64`). It represents the exact
128-bit unsigned product as two64-bit halves, in both checked and wrapping
profiles and under `#run`. This does not add general128-bit values or tuple
return syntax. Literals are admitted with the usual u64 range checks;
other operand widths are refused. Arguments execute once, left to right.
The named result schema is available when the type or intrinsic is used;
conflicting source definitions are refused. Its C ABI is a16-byte record of
two u64 fields. Native targets with128-bit C arithmetic use that operation;
wasm32 uses four32-bit partial products and explicit carries. Neither path
allocates, and unused programs gain no helper or result declaration. Metal
continues to refuse integer/storage intrinsics. This local record layout is
not a wire format; interchange still uses explicitly versioned schemas.


`value_barrier(x)` takes a `u32` or a `u64` and returns it unchanged, but the
optimizer cannot see through it: it cannot learn that the result is 0 or all
ones, so it cannot turn a mask built from a secret back into a branch.
Constant-time code builds its masks through it, for example
`mask := value_barrier(sub_wrap(cast(u64) 0, bit)); r := b ^ ((a ^ b) & mask);`
for a `u64` bit. Native C emits
an empty `__asm__("" : "+r"(x))`; wasm32 has no such asm and calls an
identity that is never inlined, through a volatile. At compile time it is the
identity. This obstructs specific optimizer transformations; it does not prove
whole-program constant time or secure erasure. `tests/constant_time.py` records
masked-select native/Wasm evidence. `tests/wrapping.py` checks defined wrap/rotate
semantics against an independent integer oracle, including actual Wasm execution
and native sanitizers.

`secure_zero(view)` accepts a writable borrowed view of numeric or `bool` elements and
returns nothing. It evaluates its argument once and overwrites exactly that
view's bytes with observable volatile stores in native C and Wasm, even when
the allocation is dead immediately afterward. An empty view touches nothing.
It refuses read-only views, strings and views containing aggregate or borrowed descriptors.
Native callers still supply truthful allocations, alignment, lengths and
lifetimes. Negative counts, nonempty null pointers and a byte-count overflow
trap before a store. At compile time it zeroes the same elements and aliases
observe the change. `defer secure_zero(buffer[..]);` erases the explicit local
buffer on every ordinary scope exit, including a refused return. The operation
is a borrowed write, unavailable in device compute. It does not erase hidden
register/spill copies, operating-system snapshots, or execute after abrupt
process termination; those are separate lifetime and platform obligations.

The optional [scalar secret-path audit](../nostr/coax-nostr/secret-check/README.md)
uses the actual Coax frontend and typed source-map closure. Its Coax authority
policy classifies all entry parameters as secret, tracks scalar origins through
direct callees and refuses secret control/index operations, public-only
`_vartime` calls and unsupported syntax. It admits a bounded unsigned scalar
subset, including selected masked operations; arrays, aggregate access and all
loops remain unsupported. Source/compiler/tool hashes bind each result to the
analyzed snapshot. This is source policy only: checked arithmetic guards,
optimizer/object/JIT behavior, erasure and production cryptographic admission
remain separate gates. There is no `#secret` language annotation.

Planned overloaded operators must be pure, nonallocating and nonfallible.
Assignment, field lookup, short-circuit booleans and procedure calls are not
overloadable. Indexing, arithmetic and comparison require specific constraints.
An overload cannot hide an I/O operation or an allocation behind math syntax.

## 10. Compile-time execution, reflection and macros

### 10.1 Implemented `#run` and `#assert`

```jai
square :: (n: int) -> int { return n * n; }
TABLE_SIZE :: #run square(16);
#assert TABLE_SIZE == 256;
#assert type_name(TABLE_SIZE) == "int";
main :: () { count := TABLE_SIZE; }
```

`#run` evaluates its following unary expression; parenthesize a larger
expression, for example `#run (square(16) + 2)`. Results are scalars, strings,
enums, structs or arrays: scalars become literals in the generated C and
aggregates become static constants. A result cannot contain a view (E0409),
since it would point into memory that exists only while compiling. `#run` requires a value;
top-level void execution is not supported. `#assert` is a top-level bool
expression that must evaluate true before C emission. Use `#run` for calls
inside an assertion as well.

Evaluation uses ordinary checked procedures, branches, loops, recursive calls,
mutable locals and immutable parameters. An executed attempt to print is a
compile error. There is no compile-time file, process, network, clock,
randomness, foreign call or allocator API in this subset. The compiler driver
still reads input and invokes the selected C toolchain; this restriction is
about interpreted program code, not process sandboxing.

A `#run` expression has an isolated frame. It can read global constants and
call procedures with compile-time arguments. It cannot capture a surrounding
runtime local or parameter, even when its containing procedure is itself
called by another compile-time expression. All `#run` sites in checked
procedure bodies must succeed, including sites in runtime branches.

Limits for the bootstrap:

| Resource | Limit and diagnostic |
| --- | --- |
| Evaluation work | 100,000 steps by default across one compilation; `#run_steps N;` in the entry file or `--run-steps N` (which overrides it) selects 1 through 250,000,000. Each evaluated expression or statement and each zero-initialized array element counts; E0400. |
| Aggregate storage | At most 1,572,864 live aggregate-vector capacity slots and 131,072 live aggregate containers, independently of the work limit and in every profile; E0400. |
| Aggregate traversal | At most 134,217,728 visited values/fields per frontend evaluation or individual check, independent of the step budget; E0400. |
| Frozen string snapshots | At most 67,108,864 live owned bytes per compilation and 268,435,456 materialized bytes per frontend evaluation or individual check; E0400. Each snapshot charges its length plus one terminator; a cast itself copies nothing. |
| Active interpreted calls | 64, E0403; call sites are printed as bounded source notes. |
| Active constant dependencies | 64, E0403; type-resolution dependencies also stop at 64, E0347. |
| Constant cycles | E0340 for type dependencies; E0402 for a value cycle reached through a procedure. |
| Runtime capture | E0401. |
| Executed output | E0404. |
| Uninitialized read | E0405. |
| False assertion | E0406. |
| Overflow or division by zero | E0407, in debug and release. |
| Call missing `#run` | E0408. |
| View in a result | E0409. |
| Index or slice out of bounds | E0410. |
| Cast, enum value or shift out of range | E0411. |

A program whose compile-time tables need more than the default declares its
budget once, at the top level of a file: `#run_steps 250000000;` (an integer
literal, 1 through 250,000,000; E0224 otherwise, and for a second declaration
in the same file). Only the entry file's declaration applies. A library may
declare the budget it needs when it is checked alone (`coax check --library
FILE`); when it is loaded, its well-formed declaration is ignored, so a
library never raises the budget of a program that loads it, and that program
declares its own. `--run-steps N` replaces the declared value.

The optional decimal `--run-steps N` applies to all compile commands, including
`test` and `mutate`; it changes frontend evaluation only. It does not change
`coax test --steps`, mutation budgets, native optimization or arithmetic.
Zero, signed, malformed, repeated or above-maximum inputs are refused before
source evaluation. `coax deps` records the selected limit and fixed storage
limits, including traversal and string limits; `--timings` records frontend
evaluation steps, aggregate traversal work and tracked storage peaks before
authority checks begin.

The independent storage limit counts actual allocated vector capacity, including
nested copies and retained constants, and releases it with the last owner or
view. The evaluator also clears view cycles when the compilation ends; an
unreachable cycle may continue consuming budget until then. An interpreted
byte-view-to-string cast borrows the view's storage, as in native code: a later
write through the array shows in the string, its slices and copies. A string
folded into a compile-time result is copied once into an owned snapshot, which
remains owned until compilation ends. Live byte accounting includes the
terminator once per owner, and the work limit charges each successful
materialization even after its owner is released. Source literals and other strings, metadata, syntax trees, host
I/O, and generated output are not covered. An aggregate cycle holding a string
may retain it until compilation ends; these limits do not bound total RSS.

Aggregate cloning, assignment, view detection, field default and struct or
array literal initialization charge a separate traversal meter before each
visited value or field. This includes recursive copies and work done before a
failed operation; the original expression/statement step counts are unchanged.
A struct or array argument is a copy, and is charged as one: its visits, and
its slots and containers until the callee returns. The evaluator makes the
copy only where a program could observe it, and otherwise lets the parameter
read the argument's storage: the callee and its other parameters must hold no
writable view, the callee must take no slice of the parameter and have no
`#transaction`, and no later argument may be able to write. Results, steps,
the meters and every refusal are the same either way
([evaluator arguments](docs/evaluator-arguments.md)).
The meter resets per frontend evaluation and per individual check, including a
check's quantified cases. Cleanup does not spend traversal work: aggregate
live-slot/container limits and the bounded weak-storage registry bound a single
cleanup's retained graph, but do not bound all host cleanup or total RSS.
String comparisons and AST processing are also outside this meter.
The work budget counts interpreted work, not parsing, every compiler allocation
or total wall time. It is not a complete hostile-source resource sandbox.
Memoized constants and folded `#run` sites are not re-executed. Host pointers
and runtime mutable state cannot be retained because this subset cannot
construct them. Only checked values without views cross into target
initialization.

### 10.1.1 Implemented checks

Checks are written before the code they check, and run in the same evaluator
as `#run`. They are never part of the ordinary generated product.

Since 0.39.0, `coax checks-c FILE [--only SUBSTR] [-o checks.c]` can separately
emit admitted checked zero-argument `#test` bodies and their resolved callees
as verification-only C11. It preserves original check identities through a
versioned C table and emits no product `main`. Normal unfiltered authority
validation remains mandatory. Default ABI 1 refuses selected `#forall`; wrapping arithmetic and
unsupported effects or borrow forms refuse. Emission does not execute checks
or change the evaluator-only `coax.evidence.v1` contract; the bounded scope and
ABI are specified in [the native-check emission contract](verification-differential.md#checked-ast-native-check-c-emission).

Since 0.42.0, `--verification-abi 2` also emits the original parameterized
`#forall` procedures and immutable finite-domain metadata. The evaluator and
native observer share `lib/compiler/check-domains.coax` for domain admission,
the nonempty 2²⁴-case product limit and last-binding-fastest traversal. Bounds
are evaluated in their original order and budget; an excessive product stops
before later bindings are evaluated. ABI 2's native profile admits at most
64 bindings. The optional execution companion uses one bounded process per
property and a separate `coax.native-checks.execution.v2` record. ABI 1 and
evaluator-only `coax.evidence.v1` keep their published meanings.

```jai
#authority;
refund_ok :: (paid: int, refund: int) -> bool {
  return refund >= 0 && refund <= paid;
}
#forall paid: 0..<40, refund: -2..<45 {
  #assert refund_ok(paid, refund) == (refund >= 0 && refund <= paid);
}
#test "refund of everything" { #assert refund_ok(7, 7); }
```

- `#assert condition;` is also a statement. In a check it fails the check; in
  generated code it traps with `assertion failed` in debug **and** release.
  No build mode removes it.
- `#test "name" { ... }` is a block of ordinary statements. `#forall [name]
  a: T, b: lo..<hi { ... }` runs its block once for every combination of its
  bindings, the last binding changing fastest. A binding is `bool`, an enum,
  an integer of at most 16 bits, or a half-open `int` range with constant
  bounds (E0379); at most 2^24 cases. Domains must be nonempty and ranges
  increasing. Range spans use widened arithmetic, and domains are represented
  lazily so a large range cannot allocate millions of values before its budget. A failure reports the first
  counterexample as values.
- `coax test FILE [--steps N]` runs every check, each with its own budget of
  20,000,000 steps unless `--steps` says otherwise. The same rules hold as in
  `#run`: no output, no host calls, overflow and bounds checked.
- `#steps N` after a check's name (`#test`) or bindings (`#forall`) gives
  that check its own budget of N steps, which replaces the file's budget
  (`--steps` or the default) for that check in `coax test`, in `#authority`
  compiles and in `coax mutate`. N is a positive integer literal (E0220). A
  mutant's budget is ten times the unmutated check's steps (at least 10,000),
  but never more than the check's own `#steps`. A check that runs out of
  steps fails with E0400; the message names the budget and whether it is the
  check's own or the file's.
- `coax test FILE --profile steps` prints, after each check's line, the
  eight procedures that used most of its steps: the steps charged while each
  was the innermost call (its own steps), their share of the check's steps,
  its steps including the calls it makes (a recursive procedure is counted
  once per outermost call), and its calls. The check's own body is one row.
- A loaded unit's checks are checked once, in the unit's own `#load`
  closure, not again in each consumer. When `coax c`, `header`, `build`,
  `lib`, `run`, `check`, `metal` or `cuda` compiles a program, each loaded
  unit is first checked on its own, as `coax check UNIT --library` would
  check it. If that passes, the unit is a library for this compile: its
  `#test` and `#forall` declarations are left out of the consumer's input,
  so the consumer neither checks them again nor emits what only they reach.
  A unit that doesn't check on its own, such as a part that uses names its
  loader declares, keeps its checks in the consumer, which checks them in
  place and reports their errors as before. The entry unit's checks, and
  those of a unit whose closure has an `#authority` unit or an
  `#import_proto`, always stay. When the program has an `#authority` unit,
  its compile runs every check, so a library qualifies there only if its
  checks also pass when run. `coax test`, `mutate`, `query`, `checks-c` and
  `deps` see every check.
- The result is kept in `~/.cache/coax-check/` (`$COAX_CHECK_CACHE`) under
  the SHA-256 of the compiler binary, the options that change checking
  (`--run-steps`, the profile, arithmetic, `--build-profile`, Metal or CUDA,
  and whether checks run), and the path relative to the unit and SHA-256 of
  each unit in its closure. A compile with the cached result emits the same
  C as one that checks again. `--timings` reports `library_checks`: how many
  results were reused (`cached`) and how many units were checked
  (`checked`). The build-only stage0 can't hash itself, so it keeps results
  only while it runs.
- The units without a cached result are checked in forked children, as
  many at once as the machine-wide build-worker budget allows (below;
  `--jobs N`, `$COAX_CHECK_JOBS` or `$COAX_JOBS` caps it). A unit's
  check starts only when every unit it loads has its result, and each child
  sees only its unit's own closure, so the results, the cache records and
  the C are those of checking the units one at a time.
- A compile of a program with an `#authority` unit runs its checks (below).
  When they all pass, the compile records that in the same cache under the
  SHA-256 of the compiler binary, the options that change checking (the
  run-step budget used, so the entry file's `#run_steps` and `--run-steps`,
  the profile, arithmetic, `--build-profile`, `--library`, Metal or CUDA),
  each unit's path and SHA-256, the SHA-256 of the whole input after
  `#import_proto`, and which units' checks were left out as libraries. A
  later compile with the same key reuses the pass and runs no check; a pass
  prints nothing, so its output is the same either way. A failure is never
  recorded: a failing program runs its checks, and reports the same
  diagnostics, every time. `coax test`, `mutate` and `--evidence` always run
  them. `--timings` reports `authority_checks` (`cached`, `checked`).
- When that whole pass isn't cached (an edit since it), each check that
  passed before with the same inputs is still reused instead of run
  (#12647). A check's inputs are the top-level declarations it can depend
  on, found by name from its own tokens: its body; each procedure it ran, in
  full; each procedure those bodies name but it didn't run, by its signature
  only; every constant, type or other declaration so named, and everything
  that declaration (or a body holding `#run`) names, in full; and every token
  outside a named declaration (`#load`, `#module`, `#import`, top-level
  directives). The key adds the compiler's SHA-256, the options above, the
  units left out as libraries, the step budget, the storage limits and the
  compile-time storage the checks start with. Declarations are compared by
  their tokens, so a comment or a moved declaration changes nothing. The
  record keeps the steps, cases, storage and procedures the check ran, so the
  compile's output, exit status and E0380 coverage are a cold compile's. A
  failing check is never recorded. `--timings` reports `check_reuse`
  (`reused`, `run`) and marks each reused check.
- Verdicts and reuse records name each unit by its path inside its Git
  checkout (relative to the nearest directory above it holding `.git`), not
  by its absolute path, so a pass recorded in one worktree, clone or
  temporary release tree is reused by another with the same sources
  (#13077). A unit outside any checkout is named by its absolute path.
- The check cache is bounded: at most `$COAX_CHECK_CACHE_FILES` (default
  65,536) records and `$COAX_CHECK_CACHE_BYTES` bytes (default 2 GiB). (At
  4,096, agents' builds filled it in about 90 minutes, so a record rarely
  lived to be reused.) Its account (`.account`) keeps its record count and
  bytes as records are written, so no compile walks the cache (#13307). A
  compile that takes the cache over a limit starts one detached
  `coax check-cache evict`, which removes the least recently used records
  down to 7/8 of each limit. `coax check-cache` prints the account and the
  limits; `coax check-cache evict` evicts now, if the cache is over a limit.
  `$COAX_CHECK_CACHE_EVICT=inline` evicts in the compile, when it ends.
- `#authority;` marks a file whose rules guard money, signatures or grants.
  Every procedure authored in that physical source unit except `main` and `#foreign` imports must actually execute
  in a check, directly or through calls (E0380). Dead references, short-circuited
  calls and pre-folded `#run` results do not count. Every compile of the
  file runs its checks: a failing check is a failed build.
- A compile runs those checks in parallel: each in a forked child of the
  compiler, as many at once as the machine-wide build-worker budget allows
  (below; `--jobs N`, `$COAX_CHECK_JOBS` or `$COAX_JOBS` caps it),
  with the same evaluator, budgets and storage limits, the slowest of the last
  run first. The children report pass or fail, steps and the procedures each
  check entered; the compiler then reports every check in order and runs each
  failing one again itself, so the diagnostics, exit status and E0380 coverage
  are what a sequential run gives. When a check leaves storage behind for the
  ones after it, the result is used only if every check also fits the
  storage limits with that storage added and every check passed; otherwise,
  and when a check changes the evaluator's shared state or a child crashes,
  the compile runs every check again sequentially. `--slots N` on `check`,
  `c`, `build`, `run`, `lib` and `header` lowers the checks' value-slot limit
  as it does for `coax test`. `--timings` reports how they ran
  (`parallel_checks`).
- Every coax process that runs work in parallel (these checks, the library
  checks above and `coax mutate`'s workers) draws its workers from one
  build-worker budget shared by every coax process on the machine
  (ax-job-budget). The budget is `$COAX_JOBS_BUDGET`, or the performance
  cores less a reserve left for the person using the machine
  (`$COAX_JOBS_RESERVE`, default a third of them, at least one). A worker is
  a token: a file in `$COAX_JOBS_DIR` (default `~/.cache/coax/jobs/`) held
  with `flock`, so a process that dies frees its tokens at once. A process's
  first worker takes a token when one is free and runs without one when none
  is, so every build always progresses; each further worker needs a token,
  is not started while the 1-minute load average is at or above
  `$COAX_JOBS_LOAD` (default: the budget; `0` turns this off),
  and gives its token back when it ends. A process's own cap is `--jobs N`,
  else `$COAX_CHECK_JOBS` (checks) or `$COAX_MUTATE_JOBS` (mutants), else
  `$COAX_JOBS`, else the budget. A build that can't get all the workers it
  could use says so once on stderr ("coax jobs: waiting for 2 of 12 build
  workers held by 3 other coax processes"), and only when stderr is a
  terminal, so captured output never depends on the machine's load;
  `$COAX_JOBS_QUIET=1` silences it and `$COAX_JOBS_QUIET=0` prints it to any
  stderr. Never under `--json` or `--diagnostics json`, whose stderr holds
  only JSON objects. `$COAX_JOBS_LOAD_NOW` stands in for the load average (tests). `coax status`
  prints the budget, the reserve, the load and each process holding tokens
  on stderr after the release catalogue; `coax status --jobs [--json]`
  prints only that, on stdout. The output is the same for every worker
  count.
- `coax mutate FILE` changes the code reached from checks one site at a time:
  comparison boundaries (`<` and `<=`), equality, arithmetic, logical and
  bitwise operators, `+=`/`-=`, integer literals (n to n+1), bool literals,
  negated `if`/`while` conditions, and removed assignments and calls. Each
  mutant must fail some check, under a budget of ten times the steps the
  unmutated check used. Survivors are printed with their source line; it
  exits 1 if any survive, a procedure is unchecked, or there are no reachable
  mutation sites. A reviewer may mark a line `// mutant: equivalent`
  when no input can observe the change; surviving mutants there are counted
  apart. Exemptions require human justification; they are not solver results.

For lowered spatial source calls, the Coax-owned initial binary profile proposes
`+ ↔ -` and `* ↔ /`, then admits a candidate only when the original and
alternate affine operations have the exact same point/vector kind, nominal
frame, nominal unit and carrier. This covers point ± vector, vector ± vector,
and vector ×/÷ matching raw scalar. A point difference, vector + point and
raw scalar × vector have no admitted paired alternate; unary negation is
explicitly outside this binary profile. Their separate textual inventory is
not a check kill or an equivalence waiver. A file with no eligible or other
reachable sites still fails the existing zero-site criterion.

Mutation-only preparation retains the original operator location and argument
trees and constructs an alternate private helper in Coax. Each mutant redirects
one source call's callee and restores it afterward. Synthesized scalar helper
expressions stay excluded; source operand/index mutations remain visible.
The enclosing authored procedure owns scheduling. Additional helpers consume
the existing node/byte pools and shared 256-instance ceiling; exhausted
preparation refuses the run before typed-tree publication rather than silently
dropping sites. Normal product compilation does not construct alternate helpers.
This profile does not qualify quantity/derived-unit operator provenance or all
possible spatial defects. Its version binds mixed-profile shard compatibility.

Mutation starts by running every check and recording which procedures it actually
entered. For a graph whose checks can be isolated, a mutant runs the checks
that entered its owning procedure; all statically reachable mutation sites
are still generated, including those no baseline check entered. Such a mutant
survives unless another rule rejects the run. The per-check mutant budget is
the greater of 10,000 steps and ten times that check's baseline steps.

The compiler falls back to running every check per mutant if aggregate types
can contain views, a string cast or unknown graph element may allocate
long-lived storage, or baseline tracked storage changes. This relies on current
constants, defaults and `#run` expressions being folded before mutation; new
lazy evaluation or shared mutable state requires revisiting isolation. Host
allocation failures and external resource pressure are not modeled as a
deterministic equivalence guarantee. `--mutation-reference` requests the full
runner; `--mutation-stats` and `--mutation-trace` expose scheduling counts
and each mutant's first killing check for comparison.

Since #12646, `--unit FILE` restricts the mutants to the procedures of one
source unit of the graph (a file that is not one is refused); every check
still runs, and the scope is bound into shard records. `--killers FILE` reads
and, after a complete run, writes each killed mutant's killing check (mutant:
unit, procedure, ordinal in the procedure, change; check: unit, name). Each
mutant runs its recorded check first when the schedule would run it, and
only that check failing counts as a kill; otherwise the schedule runs as
before. Survivors, counts and exit status are those of a run without the
file; the trace may name the recorded killer and the statistics count fewer
checks.

The order of a mutant's checks is otherwise free, because only the first
failure matters and every check runs from a fresh evaluator under the same
budget. By default each mutant tries, in order: its recorded killer; the
file's other killers of its procedure, most frequent first; the killers of
mutants of the same procedure already finished in this run, by any worker;
the most frequent killers in this run; the checks whose baseline entered the
mutated procedure, cheapest first; then the rest, cheapest first. A check
the schedule would skip is still skipped. So the verdicts, survivors, report
and exit status are those of the source order; the killer a shard record or
`--killers` file names, and the statistics, may differ between runs.
`--source-order`, implied by `--mutation-trace`, keeps the source order
after the recorded killer, so the trace names the first killing check in
source order and is the same for every `--jobs` and shard split.

These gates do not prove a program correct. Execution coverage is not branch
coverage or a connection between an output and its assertion. Quantification
covers only the stated finite instance, and mutation covers the implemented
operators, not every possible defect. `coax test` rejects files with no checks;
`--steps` requires a positive uint64 value. JSON failure messages retain the
check name and concrete counterexample. The compiler requires checks to exist,
not a particular textual or historical order of writing them.

Since 0.33.0, `coax test` and `coax mutate` accept `--evidence FILE` and write
one `coax.evidence.v1` record. It binds every claim to the source units
(path and SHA-256), the compiler (version and binary SHA-256), the target
(the compile-time evaluator, where checks run), the profile, the selection
(`--only`, `--list`, `--root-only`, shard) and the budgets (check steps,
slots, containers, `#run` steps; for mutation, ten times each unmutated
check's steps, at least 10000). Each `#test`, `#forall` and `#authority`
execution-coverage claim, and the mutation claim, ends `passed`,
`counterexample` (a failing case, a trap, a survivor or an unexecuted
authority procedure), `inconclusive` (a budget ran out first, or one shard
of a mutation run), `infrastructure-error` (a worker or shard record failed)
or `not-checked` (excluded, not reached, a front-end failure or no mutation
site). The verdict is the worst outcome present, from
`EV_check`/`EV_add`/`EV_verdict`/`EV_mutation` in the checked policy kernel
`lib/compiler/mutation-schedule.coax`; a run that executed nothing, or only
part of the claims, is never `passed`. A record that cannot be written fails
the command.

### 10.2 Reflection now and later

`type_name(expression)` is implemented for every type. Its operand
is typechecked but unevaluated. It returns a string constant without evaluating
side effects or arithmetic in the operand; `type_name(1 / 0)` is `"int"`.
Unknown names and ill-typed operands remain errors. It needs no module import.

`size_of(T)` and, since 0.12.0, `type_info(T)`, `field_info(T, index)` and
`enum_info(T, index)` describe the bootstrap's **LP64 CPU target layout**.
They take type syntax, not a first-class type value. They require no import.
The parser supplies ordinary record definitions when a query is present:

| Record (schema 1) | Fields |
| --- | --- |
| `CoaxTypeInfo` | `schema_version:u32`, `name:string`, `kind:string`, `size:int`, `alignment:int`, `bits:int`, `is_signed:bool`, `field_count:int`, `member_count:int`, `element_count:int`, `element_name:string` |
| `CoaxFieldInfo` | `schema_version:u32`, `index:int`, `name:string`, `type_name:string`, `offset:int`, `size:int`, `alignment:int` |
| `CoaxEnumInfo` | `schema_version:u32`, `index:int`, `name:string`, `value_bits:u64`, `bits:int`, `is_signed:bool` |

Names use resolved checker spellings (`s64` is `int`, `uint` is `u64`). Kinds
for value types are `integer`, `float`, `bool`, `string`, `struct`, `enum`,
`array` and `view`. Fields/members follow declaration order, with zero-based
indices. Counts are zero outside their category; `element_name` is empty
except on arrays/views. A view's `element_count` is zero: its runtime length
is not part of its type. `bits` and `is_signed` are the checker's scalar or
enum attributes (including the sign bit on floats); aggregates use 0/false.
Empty structs retain the bootstrap's one-byte representation.

`field_info` requires a nonempty struct and `enum_info` a nonempty enum
(E0382). Indices are integers. Constant out-of-range indices fail with E0374;
dynamic indices retain bounds traps in debug **and release**. `value_bits`
is the underlying-width enum bit pattern, zero-extended to u64: s8 -2 is
254, not 18446744073709551614. Use `bits`/`is_signed` to interpret it.

Queries lower in the Coax checker to typed struct/array literals and ordinary
indexing; the C++ bridge only transports them. Direct scalar projections such
as `type_info(T).size` and `field_info(T, 1).offset` are known while checking,
so they can size arrays and participate in constants. Metadata is also an
ordinary value: pass it, retain it or return tables from `#run`. A dynamic
selector materializes a finite metadata array; generate a table once with
`#run` instead of rebuilding it per frame. A query-bearing source graph
requests 65,536 extra checker nodes. Expansion shares the bounded checker
pool and refuses exhaustion with E0381; it does not allocate without limit.

The record names and query names are compiler-owned when reflection is used;
user definitions cannot replace them. `type_info` is a keyword; `field_info`
and `enum_info` are intrinsic names. The metadata describes the current CPU
layout only, not wire serialization, a Metal vector layout or a cross-target
ABI. Generated C/header layout assertions still validate the actual native
compiler. No query silently substitutes the compiler host's layout for a
future GPU or WebAssembly target.

Still planned: first-class `type_of`/`Type`, explicit alternate-target
queries, stable declaration IDs, defaults, annotations, procedure/effect
metadata, `#derive`, hygienic typed insertion and plugins. These APIs supply
layout data, not arbitrary syntax generation or compiler callbacks.

A compiler's temporary type ID is not a persistent component ID. Registered
engine component identities and protocol names remain explicit and stable
through a rebuild. A future `Any` borrows its value; neither reflection nor a
boxed descriptor extends storage lifetime.

### 10.3 Planned typed code and macros

`Code` represents syntax with a phase and expected category: expression,
statement, declaration or type. Quoted code records its original source span
and lexical bindings. `#insert` splices the expected category and checks the
result. `#expand` defines a call-site macro. Ordinary execution, quotation,
expansion and later target execution are distinct operations.

Expansion-local names are hygienic. Access to caller bindings requires named
captures with read/write permission. A macro cannot acquire a caller's locals
through text matching or mutate unrelated declarations. Arguments are not
silently evaluated twice; the expansion must state duplication explicitly or
bind a temporary.

Maintain an expansion tree: source invocation → generator → generated node →
checked declaration → emitted range. Expose expanded text/typed nodes without
executing target code. Primary diagnostics point at the invocation or original
declaration, with notes into generated code.

Budgets use deterministic work and node counts. Initial proposed defaults are
64 nested expansions and 100,000 new nodes per workspace; validate these with
real generators before freezing them. Wall-time profiling can warn, but a
machine-dependent one-millisecond threshold must not change program validity.

### 10.4 Planned compiler plugins

A plugin gets typed events and scoped declaration handles, not mutable raw
compiler pointers. Events include file-loaded, parsed, signature-ready,
typechecked, typechecked-available, before-lowering and complete. Workspaces
isolate build declarations from target declarations.

Plugins can propose source, dependencies and diagnostics through checked APIs.
They cannot mutate a frozen target or mark an unchecked declaration valid.
Adding a declaration schedules its prerequisites; unresolved dependency cycles
produce a finite explanation. Plugin identity, version, options and recorded
inputs enter cache keys. A failed plugin invalidates the workspace output.

This API, `Code`, macros and generated declaration scheduling are not
implemented by the scalar evaluator.

### 10.5 Build-profile conditionals; general conditions planned

Version 0.17.0 supports the fixed workspace selector `#if BUILD_DEBUG { ... }`
with an optional `else { ... }` inside struct field lists and procedure/check
statement blocks. `BUILD_DEBUG` selects development by default and release under
the legacy `--release` preset. Version 0.25.0 adds the independent explicit
`--build-profile development|release` override; arithmetic and optimization
flags do not change this selector. It is context-specific, not ordinary name resolution;
user constants cannot configure it. Selected fields join the enclosing struct
in source order. Selected statement blocks keep ordinary lexical scope.

Both branches parse under the same syntax/node/nesting budgets. Only the selected
syntax-tree nodes participate in name resolution, field layout/defaults,
reflection, #run, authority reachability and emission. Inactive nodes are cleared
before helper discovery, so inactive reflection or wide arithmetic cannot inject
helper declarations. The native host passes the explicit build-mode input; the
selection policy lives in the checked Coax parser, not a source-text preprocessor.

This changes struct layout. Every producer/consumer of such a native record must
use the same profile and generated header. Keep profile-dependent fields out of
published wire/native contracts unless the contract explicitly versions them.
The legacy `--release` preset retains its integer-wrapping default unless an
explicit arithmetic override is supplied. Build-profile selection itself does
not change overflow policy. Native optimization, NDEBUG, Xcode's configuration
and Coax build profile are separate inputs. Current app generation keeps checked
Coax arithmetic; it does not silently adopt release arithmetic.

Arbitrary `#if CONSTANT`, negated/compound selectors, conditional imports and
top-level declarations remain unsupported. General conditions will need the
declaration dependency scheduler: a condition cannot depend on a declaration
inside its own selected branch, and cycles must be diagnosed. Target/module
configuration must enter future cache keys. The existing runtime `if` still
checks both bodies and its #run sites; ordinary #assert still runs in release.

## 11. Memory, context and errors

### 11.1 Planned explicit context

Ordinary procedures can receive an implicit context holding allocator,
scratch arena and logging services. `push_context` derives a block-local
context without mutating an unrelated caller's policy. `#no_context` leaf
procedures and C-callable procedures omit it. Dependencies such as allocation
and host I/O appear in transitive effect summaries even when context passing
is implicit.

A foreign allocator is not redirected by changing Coax context. Context layout
is private to its versioned runtime; independently built modules use explicit
C ABI entry points and opaque handles. The current bootstrap has no
implicit context convention yet.

### 11.2 Read-only views, lifetimes and allocation

The initial read-only profile is `[] const T`: a distinct counted descriptor
with read-only element access, one-way restriction from `[] T`, and borrowing
of immutable arrays in an expected read-only context. It preserves existing
borrow provenance and does not add exclusive ownership or immutable backing.
Read-only aggregate elements cannot contain writable view descriptors; concrete
containment is checked after layout and generic instantiation. Temporary arrays
cannot be borrowed without a local. The evaluator and C output support this
profile; device output refuses with E0951. The precise access, conversion,
containment and foreign-boundary contract is [readonly-views.md](readonly-views.md).


| Storage | Owner and invalidation |
| --- | --- |
| Persistent world | Resident host; versioned handles survive code replacement. |
| Level arena | Level owner; every borrow ends before arena reset. |
| Thread scratch | Worker/thread; cannot escape into another worker or persistent state. |
| Reusable pool | Pool owner; generation changes on recycling. |
| Dynamic array | Container owner; growth can move storage and invalidate views. |
| Foreign buffer | Explicit acquire/release contract with the foreign owner. |

Allocation operations, deep copies and releases are explicit. `New`,
`NewArray`, `array_add`, `free` and `destroy` are planned library operations.
`destroy` only releases what its contract explicitly owns. Debug poisoning
and allocation provenance help find stale views; they cannot prove that every
raw pointer is safe. No automatic recursive destruction is implied.

An allocation effect is checked transitively before a job, shader or strict
no-allocation section accepts a call. Low-level FFI needs a declared effect
summary and manual review. Scratch lifetimes cannot be enforced solely by an
allocator's existence.

### 11.3 Errors and resource cleanup

Fallible APIs use the compiler-owned `Result(T,E)` or a typed optional T?.
Every direct Result has a checked handling obligation: naming it does not
handle it. `try` propagates an error and runs active `defer` cleanup;
`or_else` handles/discards it explicitly and exhaustive switch exposes the
active payload. The [R2 contract](results.md) defines transfers, structured
joins, loop/defer restrictions and implicit failure exits. This first delivery
does not establish asynchronous ownership or general aggregate error handling.

Foreign errors map through explicit adapters. An HTTP status or protocol
refusal keeps its original domain and code; it is not collapsed to an
unqualified integer. Fatal arithmetic, invalid handles and failed invariants
must stop the affected operation; an assertion handler cannot safely continue
past arbitrary memory corruption.

## 12. Jobs and concurrency

A planned job declares reads/writes of memory regions and subfields. The
scheduler allows overlap only when writes do not conflict with other reads
or writes. SoA field separation must correspond to actual disjoint storage.
A pointer hidden in a view can alias another region; field names alone are
not a race-freedom proof.

Require an alias/region discipline, disjoint range validation, and effect
summaries for callees before enabling parallel execution. Foreign calls,
atomics and shared allocators need declared behavior. Ordinary raw pointers
remain manually managed; there is no general borrow checker.

Thread contexts and scratch arenas are separate. Shared general-purpose
allocator state is still synchronized. A future atomic API must specify
ordering for each operation and target; using native threads does not define
that memory model automatically.

Deterministic reductions combine in a specified index/tree order. Test the
same replay with 1, 2, 4 and 8 workers. No job syntax, scheduler integration,
atomic API or static race checker exists in the bootstrap yet.

## 13. Determinism

A future `strict` floating mode forbids contraction, reassociation and
approximate reciprocal/square-root substitutions. It pins rounding and math
implementations with exact vectors. The engine's existing fdlibm behavior and
`-ffp-contract=off` invariants remain authoritative. Do not substitute a claim
of correctly rounded transcendental math for those tested algorithms.

A deterministic function cannot read clocks, uninitialized memory, ambient
randomness or hash-order iteration, nor call a function with incompatible
effects. Random generators are explicit values. Fixed-point arithmetic still
needs explicit scale, rounding and overflow rules; it does not automatically
reproduce a different algorithm's floating-point outputs.

Cross-platform proof includes serializations, replay order, compiler flags,
SIMD lowering and scheduling. The bootstrap evaluator computes integers, floats,
bools, strings and aggregates; its float arithmetic matches generated C on the
same host (one rounding per operation, no fused operations). CPU `sin`, `cos`,
`exp` and `log` now share the fixed Coax implementation in
`lib/compiler/strict-math.coax` between the evaluator and generated C. The
profile is round-to-nearest binary64 with gradual underflow and no contraction
or reassociation; f32 widens exactly, then rounds once. Trigonometric reduction
covers every finite binary64 input. Native runtime domain/overflow results
retain IEEE NaNs/infinities; compile-time nonfinite results still fail E0412.
The algorithms are fixed approximations, not correctly rounded functions.
`tan` and `pow` still use host libm, and GPU profiles remain target-specific.
The sampled accuracy and exact host/mode checks in `tests/strict_math.py` do
not establish whole-program, SIMD or scheduler determinism.

## 14. Protocol boundaries

The [OpenAgents Protocol](../docs/protocol/openagents-protocol-spec.md) is the
defining interchange specification for every OpenAgents surface, including
the Metaverse. Root [proto/](../proto/README.md) is its schema authoring source.
**Coax is the implementation target for all those surfaces. The Metaverse is the
engine and the world/experience it runs; its worlds are realms.**

Shared engine contracts use `openagents.engine.*`; Metaverse realm/product types
use `openagents.verse.*`; other domains use their owning `openagents.*`
packages. Vendor schemas retain upstream namespaces and compile in separate
modules. Consumer profiles select roots plus actual imports rather than
forking definitions per language or device.

The recovered nine published schemas, Nanopb limits and nine immutable
snapshots preserve their pre-reset identities. New alpha options and Metaverse
realm/presence projections are experimental inputs. Current descriptors are
in `proto/descriptors/`, generated and tested by `scripts/proto.sh`; the
Coax compiler now ingests selected proto3 closures through `#import_proto`.
Version 0.10.0 implements descriptor parsing, validation and source generation in
`lib/proto/importer.coax`. Its `#authority` checks and mutation gate execute on
the actual implementation. A proto-disabled C++ stage0 compiles it to C11,
then the final compiler links it and must regenerate identical C. Coax defines
its bounded scratch capacities. `lib/crypto/sha256-kernel.coax` implements
SHA-256 and `lib/proto/fingerprint.coax` the runtime extraction and the
provenance/source envelope, with authority checks and mutation gates. A
generated module's `fingerprint_sha256` is the SHA-256 of the kernel followed
by `fingerprint.coax`. Native code owns allocation and I/O only.
The runtime remains in `lib/proto/wire.coax` with separate authority/mutation
gates and two native-address wrappers. The frontend, check evaluator, C emitter,
host effects and toolchain remain trusted; finite checks are not a proof of
the bootstrap chain. See the evidence scopes in
[proto.md](proto.md#native-importer-audit-boundary). Normal builds and imports
need no Python, protoc, subprocess-based importer or installed helpers.
`coax proto` exposes generated Coax source; independent schema/oracle tests
retain their own tooling.

`#import_proto` generates typed views, repeated iterators, explicit presence,
oneof cases and caller-buffer codecs using the implemented data types.
Unknown fields survive edits; the first reader rejects duplicate known singular
fields/oneof members rather than merging them. Maps, proto2, editions, groups
and extension fields are rejected. Domain adapters and product migration are
separate gates; [proto.md](proto.md) specifies the exact supported subset.
Coax declarations may propose schema changes,
but they return through public schema review and compatibility checks.
There is no second Coax-only wire schema.

The [engine rename migration](../proto/migrations/README.md) records legacy reader
aliases, new canonical IDs and versioned writer transitions. Published layout,
asset profile identity, protocol name and brand are separate axes. A new
signature domain needs a new signature; old signed bytes are never rewritten.
The typed asset catalog migration is implemented; other consumer migrations
remain gated on real restored implementations.

Bounded codecs validate sizes, nesting, missing-versus-zero/null, unknown-field
policy, units and revisions before admitting domain values. Decoding grants
no authority. Original Nostr JSON, signed statements and content-addressed
bytes retain their own validation; protobuf serialization is not canonical
hashing. Native/GPU layouts, saves and reload migration remain separate.

The post-reset repository has the Coax bootstrap and recovered contract
foundation. Historical native code and old product crates are migration
sources, not a competing architecture or already restored services.

## 15. GPU programs

The current `coax spirv` and `coax wgsl` commands lower a checked subset of
ordinary typed procedures, with structs, fixed arrays, read-only resource
views and explicit GPU intrinsics. This does not implement the reserved
`shader` keyword. The subset has no general pointers, allocator, implicit
context or recursion. Resource access and target capabilities are explicit.

A CPU procedure compiled to Wasm is not a GPU shader. Browser WebGPU consumes
WGSL through browser bindings; native Metal consumes its own compiled pipeline.
The commands use checked shader tree2 for the original GPU operation registry.
Tree3 keeps the record layout and adds explicit fine derivatives (ids15–17)
and helper conversion (id18). New operations are refused under tree2; programs
using only the original registry still emit tree2. See
[`docs/shader-tree-v3.md`](docs/shader-tree-v3.md) for the versioned contract.

`gpu_dpdx_fine`, `gpu_dpdy_fine` and `gpu_fwidth_fine` request fine derivatives.
`gpu_demote_helper` clears fragment publication while retaining helper execution;
the Vulkan device must support and enable the corresponding feature. Legacy
`gpu_discard` remains terminating SPIR-V `OpKill`. Ordinary scalar CPU calls to
the derivative library bodies return zero, and helper conversion has no scalar
publication mask. A quad interpreter is a separate declared execution profile.

Rich reflection2 observes checked entry resource shapes, strides and stages,
vertex attributes, fragment targets/depth and numerical/control requirements.
The original three-field binding payload remains available to legacy tooling.
Reflection observes a program; the OpenAgents Metaverse Engine separately admits it against a declared
pipeline and enabled host capabilities before creating GPU effects.

Validate offsets, strides, alignment and upload lengths for each pipeline.
GPU resources remain resident host objects with explicit queue/fence ownership.
Replacing a shader creates a new pipeline between frames, retires old resources
after completion, and cannot reinterpret a live buffer under an incompatible
layout. The initial Metal emitter only handles scalar f32/bool visual functions;
native stage wrappers supply vector packing and resource binding. The general
GPU design in this section remains planned.

`coax cuda` is a second, separate profile: the CUDA compute subset. Its
admission is the Coax policy `lib/compiler/compute.coax` over the checked
tree. Each `#export_c` procedure is a kernel that returns nothing and takes
its `int` work item first; the emitted entry takes an item count and runs
the procedure once for each item below it, in no defined order. A kernel and
everything it reaches use only bool, f32, f64, sized integers, fixed arrays of
at most 4096 scalars and views of numbers (kernel parameters are scalars or
views of numbers), `if`/`else`, `for` loops and acyclic calls; everything else
is E0700, and a file without a kernel is E0701. Integer, cast and bounds
checks keep their meaning and trap the launch. Float operations round once
each when compiled with `--fmad=false`, so +, -, *, / and sqrt agree with the
C build bit for bit; other math functions use the device library. A caller
must give each output element to exactly one work item. Shared memory,
barriers, atomics and target capability queries are not part of the subset.

A kernel that contains `for lane: 0..<32` loops (exactly those constant
bounds; a loop named `lane` with other bounds is an ordinary loop) is a warp kernel: each work
item is one 32-lane warp, launched as 32 threads per item. Each lane runs a
lane loop's body once with its own `lane`; code outside lane loops is the
warp's shared control flow and must give every lane the same values. A local
array of 32*k values indexed `lane*k + c` inside lane loops, where `c` is a
constant or the counter of a constant loop in `0..<k`, is per-lane: lane l
keeps elements `l*k ..< l*k+k` in registers. Per-lane arrays are used only that
way or passed whole (`a[..]`) to a device primitive outside lane loops. A lane
loop may not assign a value declared outside it, except per-lane elements and
stores through views, and may not `break`, `continue` or `return` out of it.
`cu_mma_bf16_16x8x16(a, b, c)` in `lib/compute/mma.coax` is the first device
primitive: a 16x16 by 16x8 BF16 product added into 16x8 f32, with the PTX
m16n8k16 fragment layout. Its Coax body is its meaning on the CPU; the device
runs one `mma.sync` instruction, whose f32 partial sums may round differently,
so its results are compared within a tolerance.

## 16. Builds, iteration and hot reload

### 16.1 A capability-aware build program

`build.coax` is a proposed typed build API. A workspace selects explicit
sources, targets, defines, libraries, outputs and plugins. It distinguishes
build-host execution from target compilation. File/process/network access
requires declared permission. Pure `#run` expressions do not inherit it.

A reproducible build records compiler hash/version, target description,
toolchain versions, source/module/plugin hashes, options and every admitted
input. File reads record paths and content; directory enumeration is sorted.
Environment reads use an allowlist and enter the cache key. Clock and randomness
are absent by default. Network access needs a pinned fetched artifact and
explicit opt-in; results are not a silently trusted cache dependency.

C compiler and linker invocation remain explicit toolchain steps. The current
driver uses `COAX_CC` or `cc`; it does not provision or pin that compiler.
Dependency resolution, package locks, remote caching, hermetic execution and
artifact signing are additional systems, not automatic consequences of a
programmable build language.

`build.coax` may generate CMake and Xcode source manifests first. Keep existing
CMake, `project.yml`, Xcode and Emscripten paths until generated parity and
real native/browser builds pass. Do not delete working build inputs merely
because a language build API has been designed.

### 16.2 Measure the whole loop

Record clean and warm parse/check/evaluate/emit/link times separately, then
asset processing, launch, GPU preparation and reload. For web delivery add
Wasm processing, compression, transfer, instantiation and browser setup.
Measure on named hardware, source revision and toolchain with multiple runs.
Report workload size and specialization/expansion counts alongside timings.

Version 0.13.0's `--timings FILE` records monotonic driver phase wall times,
status and generated byte count, with separate native compile/link phases.
`--timings-json FILE` is the same flag. The report also records the parts of
the check phase (`detail_seconds`), each check's time and steps (`checks`) and
each library check (`libraries`); `--timings-table` prints them on stderr.
`coax/perf/baseline.json` keeps these times for the biggest apps, and
`coax/perf/compile-times.coax` compares a run against it.

**Capacity limits.** Every limit a build can grow into is either sized from
the input or fixed with a stated memory bound:

| Limit | Value | Error | Memory bound |
| --- | --- | --- | --- |
| Source units, bytes, load depth | 4096 units, 64 MiB, 32 active | E0603 | the source text; 64 KiB of stack per active unit |
| Loads and exports in one unit | 512 each | E0603, E0613 | 28 KiB and 20 KiB of scratch records |
| Parser storage | 3 nodes per token, and more | E0221 | sized from the input (`PS_caps`) |
| Parser nesting | 128 active grammar entries | E0221 | native stack, within the compiler's baseline |
| Checker storage | 3 nodes per syntax node, and more | E0381 | sized from the input (`CK_caps`) |
| Checker nesting | 256 active semantic entries | E0381 | native stack, about 3.4 KiB an entry |
| Generic instances | 256, or one per 8 syntax nodes past 2056 | E0339 | the checker's node store (sized from the input) |
| Compile-time call and dependency depth | 64 each | E0403 | native stack, within the compiler's baseline |
| Compile-time steps | 100,000 by default, up to 250,000,000 | E0400 | chosen by `#run_steps` or `--run-steps` |
| Compile-time storage | 1,572,864 value slots, 131,072 arrays and structs, 64 MiB of live strings, 134,217,728 traversal | E0400 | the stated values (`budget.coax`) |
| Borrow analysis work | 2,097,152 steps per declaration in each pass | E0381 | no allocation |
| Borrow memo pools | queries: one per syntax node from 128 to 16,384, then one per 8 nodes; origins: four per node from 1,024 to 65,536, then one per 4 nodes | E0381 | sized from the input (`CK_borrow_caps`): past 131,072 nodes, 163 bytes a node, under a tenth of the checker's node store |

Borrow analysis (return borrows, then retained stores) has no whole-compile
counter. Each top-level declaration or generic instance has its own budget of
2,097,152 steps in each of its three passes (`CB_walk`, then `CR_walk`'s seed
and summary passes), charged with the callee summaries it is first to need. A
declaration that runs out is refused with E0381, "borrow analysis of NAME needs
more than 2097152 steps". The passes that reset memo heads and type facts
charge one step per record and close it, so the node and type stores bound
them. A compile of D declarations and instances therefore takes at most
3 x D x 2,097,152 analysis steps plus one step per node, type and query, and
the work counter itself takes no memory. The near-limit report names the three
declarations that used the most (`borrow analysis of NAME`) and the whole run
(`borrow analysis, all declarations`, against the sum of the budgets it used),
and the memo pools' use (`borrow query memos`, `borrow origins`). The pools
are shared by the whole compile because summaries are memoized across
declarations; they grow with the program instead of stopping at a fixed size
(the compiler's own build used 15,570 of the former fixed 16,384 queries, and
17,033 with the checks that came with this change).

The stack bounds were measured with `ulimit -s` on Linux x86-64: `coax check`
of an empty program needs about 640 KiB of stack (910 KiB with a `#run`), 128
nested blocks and 64 compile-time calls need no more, and 256 checker entries
need about 1.5 MiB, all well inside the usual 8 MiB main-thread stack.

When a command ends, each of these limits whose highest use in the command is
above three quarters of the limit (4 x used > 3 x limit, `CB_near` in
`budget.coax`) is reported, so the limit is raised before a build fails on it:
`coax: note[CODE]: NAME: U of L used (P%), above three quarters of the limit;
more than L fails with CODE`, where CODE is the error the limit reports. With
`--diagnostics json` the note is a `note` diagnostic with that code and no
span. The `--timings` record has a `capacities` array of every limit the command
used (`name`, `code`, `used`, `limit`, `near`), and `--timings-table` prints it.
The compile-time limits are reported for the compilation's own evaluation
(constants, `#run` and defaults), not for each check. A library's standalone
check and the one-line `--json` format print no notes.
These are host observations, never clocks or I/O available to `#run`. The real
engine harness also records process wall time, compiler peak RSS and repeated
single-shot invocations. OS caches remain uncontrolled; this is not an
incremental/cold-cache or complete install/launch profile.

An eventual resident compiler can invalidate declarations and cached
specializations precisely. That requires explicit dependency tracking and
bounded cache lifetime. The single-shot bootstrap is not incremental and has
not demonstrated any whole-engine compilation-speed target.

### 16.3 Transactional host reload

The resident host owns persistent storage, platform services, queues and
resource lifetimes. Reloadable code is behind a versioned C interface. Stop
workers at a safe point, verify no old stack frame/callback can execute, and
replace procedure-table entries only after compatibility checks.

Stored procedure references use stable IDs, not stale code addresses. Layout
changes need an explicit migration plan: allocate new storage, migrate checked
fields, validate handles/resources, and atomically publish or roll back. Do
not infer compatibility from matching field names. Preserve original state
until the migration succeeds.

Mac-host development reload is distinct from a signed iOS device image.
Device builds keep platform code-signing and deployment rules. A faster
compiler alone supplies no stack migration, safe pointer replacement, worker
quiescence or GPU resource preservation.

## 17. Interop, modules and tooling

### 17.1 Modules

Version 0.11.0 implements `#load "part.coax";` at file scope. Literal paths
resolve relative to the declaring unit (absolute paths are explicit too).
Canonical source paths provide once-only identity; active cycles are E0602.
The entry source followed by depth-first loads in written order forms one
declaration graph. Each physical unit is validated by the Coax grammar before composition and
must balance its own delimiters within depth 128; no declaration may cross
a unit boundary. Comments and string contents never become directives. Names resolve across
units, and duplicates remain errors within one logical module scope (see
qualified lookup below). Loads are not interpreted `#run` effects.

The checked Coax kernel in `lib/compiler/sources.coax` owns load syntax,
identity/cycle decisions, verification-scope policy and resource admission.
Native code owns filesystem resolution, reads and storage transport. A separate
C/header seed reproduces exactly in the Python-free bootstrap, with authority
checks and a zero-survivor mutation gate. `lib/compiler/compiler.coax` is the
actual bootstrap source graph, not a concatenated copy.

One compilation admits 4096 canonical units, 32 active units, 64 MiB of source
bytes and 512 load directives per physical unit (E0603), and a unit exports at
most 512 names (E0613). These limits bound the input itself, so they are fixed,
with stated memory bounds: 64 MiB of source text, a 64 KiB read buffer per
active unit (2 MiB of stack) and 64- and 40-byte scratch records per load and
export (32 KiB and 20 KiB). A build above three quarters of any of them gets a
near-limit note (16.2). Invalid loads are
E0600, unreadable/nonregular files E0601, and unbalanced composed units E0604.
Reads check the source-byte budget before allocation and while reading. These
bounds are not a whole-process sandbox or a bound on every compiler allocation.

A check load, `#load "part-checks.coax" #test;`, loads a unit's checks without
shipping them. The loaded file is composed, checked and evaluated exactly as a
plain load's is: its `#test` and `#forall` bodies run with the program's, and
they count toward `#authority` execution coverage (E0380) and mutation
testing in every compilation that reaches the loader. A unit that the entry
reaches only through check loads is a check unit, and so is everything only it
loads. No compile emits a check unit's procedures: they are absent from
`coax c`, `build`, `lib` and `run` output and from `coax header`, and so are
generic instances that only they call. A procedure that calls a check unit's
procedure, directly or through other procedures, is check code as well,
wherever it is declared (a check's helper beside the code it checks): it is
left out with them, so emitted code calls none of it. `main` and `#export_c`
procedures are always emitted, so one of them reaching a check unit is E0616.
A unit also reached through a plain load is not a check unit. A check load takes
no alias. A source with no check load compiles to the same C as before.

`#authority` belongs to a physical source unit. Loading an unmarked unit does
not mark its procedures, and loading a marked unit retains its obligations.
Any authority unit causes graph checks to run during ordinary compilation,
except a library's, which ran when the library was checked on its own
(10.1.1); actual execution must cover every authority procedure except
`main` and foreign imports. Tests may cover procedures from another unit. `coax test`
runs graph checks; `coax mutate` mutates reachable procedures and requires
coverage of the entry unit and authority units. Both take a unit without a
program main as a library, with or without `--library`. Tests/directives remain
editable source and are not a runtime authorization mechanism.

Diagnostics, mutation reports and composed native traps retain original file
and line. Descriptor paths resolve beside their own import unit; generated
failures point at that directive. Since 0.13.0, optional native line maps retain
physical Coax locations through generated C; default debug native builds enable
them. Schema-1 maps also record source hashes and procedure/variable names.
`coax deps FILE` emits schema-version-1 JSON with canonical sources in visitation
order, resolved descriptor inputs and the selected work/storage limits. It checks the program first. This is a
path inventory, not a content-hashed lockfile, native-toolchain manifest or
cache key. Normal compilation and dependency listing invoke no Python,
preprocessor or protoc helper.

Since 0.26.0, logical owners (schema 1, opt-in): `#module "engine.hud";` at file scope
claims a logical module ID for its physical unit: 1 to 128 bytes of
lowercase dotted segments, each starting a-z and continuing a-z, 0-9 or
`_`; at most one claim per unit (E0605). A unit without a claim is a member
of the owners of the units that load it; unowned loaders contribute nothing,
so membership does not depend on load or traversal order. A member reached
under two different owners is E0607; two canonical units claiming one ID
are E0606; a canonical diamond is one unit with one owner. A declaration's
nominal ID is the tuple encoding `coax.decl.v1:MODULE:KIND:NAME` (KIND is
`proc`, `struct`, `enum` or `const`): relocating the checkout, reordering
loads or declarations, and moving a declaration between members of one owner
keep it; changing its module, kind or name changes it. Declarations in
unowned units have no stable identity, reported as null rather than derived
from a path, line, flattening ordinal or C spelling. The ID rules, membership
join and tuple encoding are checked in `lib/compiler/sources.coax`.
`coax deps FILE --declarations` emits `coax.declarations.v1` JSON from the
checked graph: each unit's owner, each top-level declaration's ID, physical
unit, line and generated origin, and each resolved reference between
declarations (calls, typed constants, and struct/enum types in signatures,
fields, locals and literals; the checker inlines untyped literal constants,
so their uses are not references). A claim alone changes no lookup, C
spelling or generated code, and `#authority` and diagnostics stay with each
physical unit.

Since 0.27.0, `coax deps FILE --modules` emits `coax.modules.v1` JSON:
conservative module-scoped revisions kept apart from nominal IDs. A module's
content revision is SHA-256 over the canonical text of its member units'
source hashes; its revision adds the revisions of the modules it loads and,
when a member imports a protobuf descriptor, every descriptor input. Both
lists are sorted digest sets, so paths, load order and traversal never
change a revision; any change to admitted module content (bodies, layouts,
comments) changes every member declaration's revision while its nominal ID
stays. The report carries member source hashes and the selected execution
profile separately, and names what remains unavailable: unowned units and
their declarations and generated declarations. The canonical revision text and digest order are checked in
`lib/compiler/sources.coax` (`SU_revision_text`). It is not a cache key,
lockfile or toolchain manifest; build-only stage0 refuses it.

Since 0.30.0, module visibility (r1a-public-hud-module): `#export a, B, c;`
at file scope in a unit under a logical module lists declarations that
module makes public. A module with any `#export` list is sealed: every
other declaration of it is private, and naming one from another module,
qualified (`hud.HUD_ARM`) or unqualified, is E0389 at the use. Units in the
same module (its claim and the members it loads) use private names freely;
`#authority` and checks stay with each physical unit. A module without a
list keeps every declaration visible, so existing graphs are unchanged. A
list names the module's own declarations: anything else is E0390, a name
listed twice is E0391, `alias.Name` (a reexport) is E0614, malformed syntax
is E0613 and `#export` in a unit with no logical module is E0615. Visibility
never changes C spelling or ABI: `#export_c` remains the separate native
export decision. `coax deps --modules` reports each module's sorted
`exports`, or null when it has no list. metaverse/worlds/hud.coax (`verse.hud`) is the
first sealed module.

Since 0.29.0 (r1a-target-spans), both reports carry two typed records kept
apart from nominal identity. Each declaration row has a `span`: the
unit-relative byte offsets `start..<end` of its first and one-past-last
authored token (so leading comments are outside it and a struct's `#if`
forms are inside it whichever form the profile selects), `start_line`,
`end_line`, and the SHA-256 of exactly those bytes, with `"origin":
"authored"`. Moving a declaration changes its span and keeps its ID and
span hash; editing it changes the hash. A declaration generated by
`#import_proto` has `"span": null` and `origin` names the directive, its unit
and line; a row with no recorded range says so in `origin.unavailable`. The
top-level `target` record is the one qualified layout target,
`native-lp64`: data model `LP64`, pointer and count 8 bytes with alignment
8, views and strings `{pointer, count}` at 16/8, each scalar's size and
alignment from the checker's own type table, and calling convention `c`
(the host C compiler's default convention for the emitted C; Coax adds no
calling-convention attributes). `--target NAME` selects the target for
`coax layout` and `coax deps`; any name other than `native-lp64` (`wasm32`,
`metal`, `spirv`, ...) is E0612 and prints no report, so no other target
borrows the LP64 values. The record is checked in
`lib/compiler/checker/records.coax` (`CK_target`) and against an independent C
oracle in `tests/modules.py`. These are the records R10 target manifests and
R7 query/evidence tools consume; they are not a toolchain manifest, and the
schema-1 CPU reflection (`type_info`, `field_info`) stays CPU-only metadata,
never Wasm or GPU layout.

Since 0.28.0, qualified lookup (r1a-qualified-lookup): `#load "hud.coax" as
hud;` is an explicit filesystem path import that binds the alias `hud`, within
the loading unit's logical module, to the loaded unit's own `#module` claim
(E0610 when it has none; E0611 when one module binds an alias to two
modules). Each top-level declaration belongs to its unit's module scope (the
unowned program is one scope), so two modules may each declare `V`, `g` or
`K`; duplicates within one scope remain errors. `hud.V` in a type or struct
literal, `hud.g(...)` and `hud.K` (and `hud.E.member`) bind only in the
alias's module (E0385 otherwise; E0384 for an unknown alias; a qualified
name never falls back to a builtin). An unqualified name binds in its own
module first, then to a declaration exactly one other scope makes; two such
scopes are ambiguous (E0386) at the use. Since 0.52.0 (#13368), one
more use is ambiguous (E0386): an unqualified use in a unit of the unowned
program, of a name that (a) a module offers unqualified (it has no `#export`
list, or exports the name), (b) the using unit itself loads, with no alias, the unit that claims that
module or the unit of it that declares the name, and (c) another unit of the
unowned program declares.
Without the rule the use binds the unowned declaration, so a later `#load`
of an unowned file would change in silence what a name taken from a loaded
module means. It asks nothing of a use whose own unit declares the name, of
a unit that does not load the module itself (a module reached only through
another unit's loads, or loaded `as` an alias), or of a module's own uses:
unowned files and modules may each keep their own `v3` or `PI`. A local shadows an alias. Binding
happens in the checked Coax graph (`CK_lookup`, `CK_bind_check` in
`lib/compiler/checker/names.coax`), so the evaluator, native C and the Metal scalar
backend share the same declaration bindings; aliases never change nominal
IDs, and same-layout types of two modules stay nominally distinct (their
diagnostics read `demo.left.V`). Colliding private declarations get
scope-qualified C spellings (`coax_q1t_V`, `coax_q1p_g`); names declared once
keep theirs, so legacy graphs emit identical C. A collision C cannot spell, an
`#export_c` or `#foreign` symbol or a type in a `--library` header, is E0387
rather than merged. Reaching through another module's alias (`a.b.V`) is
refused (E0222, E0388): aliases are not reexported. Module parameters
(E0608) and package search (an alias path must name a `.coax` file, E0609)
are not supported. Every declaration is still visible to every module;
private-by-default modules are the next slice.

Locals and procedures (#12675, #13125): a local (a variable, parameter, loop
or case binding) may share the name of a procedure, declared in its own unit
or in another. Procedures are not values (E0305), so a name in call position
always names a procedure and a bare name names the local, and the two can't
be confused at a use; the C spellings differ too (`l_NAME` against
`coax_p_NAME` or the `#export_c` name). Without this, a library's locals
would depend on every name a later file adds, and a helper named `lo` would
turn every local `lo` into an error at each use. E0304 is retired. A local
still can't take a constant's, type's or intrinsic's name (E0342), and two
top-level declarations keep the duplicate rules above (E0334 for procedures
within one module scope; across modules, qualified lookup). It changes no C:
it admits programs that were refused.

Small rules that save a compile (#13125):

- **Discard.** `_ = e;` and `_ := e;` evaluate `e` and drop its value. `_`
  names nothing: it is never declared, can't be read, and may be written any
  number of times in one scope. A call's result dropped without it is still
  E0323, and its fix line names the discard. A `Result` is never dropped this
  way: it is handled or transferred (E0907). `_: T = e;` and `_ += e;` are an
  ordinary declaration and assignment.
- **Basic is imported by default.** `print` needs no `#import`. `#import
  "Basic";` is still accepted, once (E0332). A program that declares its own
  `print` and doesn't import Basic keeps its own. E0313 is retired.
- **A file with no `main` is a library** for every command that links no
  program: `coax test`, `check`, `mutate`, `c`, `deps`, `layout` and the
  query commands take it as `--library` would. `coax run` and `coax build`
  make a program and still need `main` (E0336).
- **Mixed numbers name their cast.** There are still no implicit conversions
  (f32 and f64 don't mix), but E0309 and E0310 give the exact cast: `convert
  the right side: cast(f32) b`, or the left side when the context wants the
  right side's type.
- **A view of a constant or parameter** is a read-only view. E0366 says how:
  type the receiving parameter or variable `[] const T`. A temporary has no
  storage to borrow, so it goes into a local first.
- **A procedure type** such as `(int) -> int` is reported as E0225 with the
  enum-and-branch pattern, since procedures are not values yet.

`Basic` remains the only named built-in module, providing checked `print`;
it is imported by default. Explicit visibility, locked packages and conditional module
parameters remain planned. Vendored/locked sources are explicit inputs; import does not download
code. Future conditional compilation and module parameters must be represented
in cache keys and editor analysis.

### 17.2 C, C++, Swift and platform support

Implemented: `#export_c` procedures, `coax lib` (an object file without a C
`main`) and `coax header`. The header declares every type the exported
procedures use (`coax_t_Name` structs, `coax_v_T` views as `{data, count}`,
enum constants as `COAX_Name_member`) and asserts each struct's size and
field offsets with `_Static_assert` (or `static_assert` in C++), so a C
compiler that disagrees with Coax's layout refuses to build. Struct field
names cross unchanged, so C and C++ keywords are refused as field names
(E0371). A failed check inside an exported call aborts the host process.
`examples/pulse` links a Coax kernel into a C host and checks it against a C
reference every frame.

A `--library` unit also defines, and its header declares,
`void coax_default_T(T *p)` for each struct or fixed array in the header that
has a declared default, directly or in a field or element. It writes zeros
and then every declared default into `*p`, in place, so the result has the
same bytes as `s: [1] T` in a native program, whatever `*p` held before. A
host calls it for state it allocates, such as a browser engine's state in
WebAssembly memory, which starts as zeros, and for its own C globals of that
type. The definition is weak, because every unit that uses the type defines
it, and all of the definitions are the same. A program compiled without
`--library` emits no `coax_default_T`.

Use fixed-width C ABI data, explicit lengths, opaque handles and named release
functions. `int` is s64, not C `int`. A counted Coax string is not `char *`.
Generated headers must record size, alignment, calling convention, ownership,
nullability, callback lifetime and allocator pairing. Test both directions.

C++ classes and metal-cpp stay behind `extern "C"` shims. Swift uses the same
boundary. A future context-carrying internal convention must not leak across
these interfaces. Header import through libclang is planned and needs rules
for macros, inline-only symbols, variadics and unsupported declarations.

C11 output runs on the tested host. iOS, Android, Linux, Windows and wasm32
need distinct runtime, linker, ABI and debugging evidence before becoming
supported compiler targets. No C output claim establishes that an arbitrary
platform integration is complete. The current Coaxial splash uses
`coax/web/wasm.sh` (upstream LLVM/WASI plus a C face) and a WebGPU host. This
narrow browser consumer is useful feasibility evidence, not a complete engine
runtime, target-aware layout implementation or browser source debugger.

For Wasm, test pointer width, linear-memory growth and invalidated typed-array
views, explicit host imports, async loads, main-loop ownership and resource
release. Include browser input, geometry upload and rendering in the vertical
slice, not just a successful Wasm link.

### 17.3 Tooling

Implemented commands: `coax version`, `check`, `c`, `build`, `run`, `lib`,
`header`, `layout` (struct sizes, alignment, offsets and padding), `deps`
(source/descriptor input inventory), `query` (definitions, uses and exports,
below) and
`explain` (every error code, also as the Markdown table the book uses) and
`source-digest ROOT` (one hash of the compiler sources under `ROOT/coax`:
`src`, `bootstrap`, `lib/compiler` and `lib/proto`). `coax/build.sh` writes
that digest to `coax/bin/source-digest`. When a command exits nonzero and the
compiler runs from `ROOT/coax/bin/coax`, it compares the digest with `ROOT`'s
sources and, when they differ, prints that the compiler is out of date and
that `ROOT/coax/build.sh` rebuilds it. A successful command does not compare.
After an error the frontend keeps going so one check reports as much as
it safely can. The lexer reports every bad token, and the parser then
reads what it produced. After a syntax error the parser parses again from
the next top-level declaration that starts a line (`name ::`, or `#import`,
`#assert`, `#test`, `#forall`, `#run_steps` or `#authority` in column 1),
so it reports at most one error per declaration. The source loader reports
each `#load` that fails, and the syntax errors of a unit the lexer refused,
then tries the next `#load` (not after a graph budget error), and reports
every composition error of one kind before stopping. A later error that may
follow from an earlier one (a lexer error in its declaration, or a restart
after a declaration whose brackets do not balance) carries a note naming
that error. The first error and the exit status are those of a compiler
that stops there. The lexer and parser report at most 20 errors, then print
`coax: stopped after 20 errors; fix these and check again` (a `note` with
no span in `--diagnostics json`). A file with any syntax error is never
checked; the checker reports every error it finds, and compile-time
evaluation stops at its first failure.
`--keep-c` retains generated source for inspection; `--json` prints
diagnostics as JSON lines for tools and agents. `--diagnostics json` prints
each diagnostic on stderr as one `coax.diagnostic.v1` object with the keys
`schema`, `severity` (`error`, or `note` for the stale-compiler and error-limit messages),
`code`, `message`, `span`, `notes` and `fixes`. A span is `file`, 1-based
`line` and `column`, the byte `offset` into that file and the `length` of the
name, number or string that starts there (one byte otherwise, zero at a
line's end). A note has a `message` and a span or `null`; a failing check's
note names it (`in #test NAME`), and its counterexample is a note without a
span. A fix has a `message` and `edits`, each a span and its `replacement`;
"add 'X'" and "add 'X' before the end of the line" fixes carry their
insertion, and other fixes carry no edits. `--diagnostics text` is the
default and leaves the text output unchanged. With `coax mutate --diagnostics json`, each surviving mutant is an `E0414` error at the mutated token and each procedure that no check reaches is an `E0415` error at its name; the summary line stays on stdout. Errors have stable codes,
source locations and fix text where available; compile-time failures add call
site notes. Version 0.13.0 adds `--debug-info` line directives and
`--source-map FILE` for original locations, source hashes and procedure/local
name/type labels. Default debug native builds enable line mapping; plain C
output opts in. Mac LLDB tests cover stepping, values and stacks across loaded
units, original-file native diagnostics and sanitizer traces. An optional LLDB
presentation script checks source hashes. This is not a Coax expression
evaluator, complete native type encoding, shader map or device-support claim.
See [DEBUGGING.md](DEBUGGING.md).

`coax query FILE defines NAME`, `uses NAME` and `exports [MODULE]` answer
from the checked program, through every `#load`, never from text search, so a
comment or a string never matches. `defines` lists each top-level declaration
named NAME. `uses` lists each place a declaration named NAME is written and
resolves to it: calls, typed and untyped constants (also inside constant
arithmetic the checker folds, and in array lengths), and struct and enum names
in types, literals and casts. Uses are found in declarations, checks,
top-level `#assert`s and generic bodies, and each names what contains it
(`proc NAME`, `struct NAME`, `#test "NAME"`). A use's column is the name's
first byte, after any alias (`shapes.area`). A type the checker infers
(`a := f()`) isn't written, so it isn't a use; `coax deps --declarations`
lists those references. Code outside the graph, such as C that calls an
`#export_c` procedure, isn't searched. `exports MODULE` lists the module's
public declarations: the names its `#export` lists give, or every declaration
of a module without a list. With no MODULE, it lists FILE's module, or FILE's
own declarations when FILE has no module.

The text answer is one `file:line:column: ...` line a result, with paths
relative to the working directory when they are under it. `--json` prints one
`coax.query.v1` object with absolute paths, declaration IDs, modules and each
declaration's last line. Lines and columns are 1-based, and columns count
bytes. An unknown MODULE exits 1; a name with no declaration prints nothing
and exits 0. The index behind the answers (every declaration and every
reference) is cached in `$COAX_QUERY_CACHE`, by default
`~/.cache/coax-query/`, one file an entry unit. The query uses a cached index
only when the compiler binary's SHA-256, the entry, the selected front-end
profile and library mode, each source unit's path and SHA-256, and each
descriptor's SHA-256 all match. The private index has a whole-payload checksum
and rejects malformed records; an old private index is rebuilt. These are
consistency checks on trusted local cache state. The public answer remains
`coax.query.v1`. Otherwise it checks the program again and replaces the file.
A unit without `main` is taken as a library; `--library` says so explicitly.
That check stops before compile-time
evaluation and `#authority` checks, which don't change the graph. `--fresh`
ignores the cache. Build-only stage0 refuses queries.

Planned tools include a formatter, expansion traces and a compiler server. The editor needs a safe analysis mode
that does not automatically execute privileged build plugins. Missing generated
inputs must be reported honestly rather than replaced with guessed symbols.

The standard library will grow by consumer: strings/views, containers, arenas,
reflection, math, jobs, files/processes, protocol adapters and platform bridges.
The existence of a module name in this plan does not mean it is importable.

## 18. Engine example

The complete runnable bootstrap example is
[budget.coax](examples/budget.coax): derive a static visibility
budget with ordinary checked computation, assert it, and print the result.
The emitted C contains the computed literal. It does not invoke an evaluator
on startup or alter the shipping engine.

The first representative engine slice is implemented under
[roadmap R0](ROADMAP.md): real cast poses against a pinned historical native
evaluator, plus robot/body and player/collision timings and actual iOS Metal
frame capture. [The evidence](../docs/verification/coax-r0-2026-10-28.md) records
output tolerance and zero observed kernel allocations. The
[pose follow-up](../docs/verification/coax-r0-pose-2026-10-28.md) passes the same
proposed 5% median gate in all three profiles; raw tail/outlier and device
limits remain explicit. The reference reader adaptation still requires independent
review, and physical-device/full-loop evidence remains open. The
historical `src/paynet` pulse update remains a candidate only after its
reference source/data/host path is recovered; that directory is not present
in the current tree. Required evidence is:

- Same input and output as the existing C++ update, including edge cases.
- No hidden frame allocations; explicit scratch and ownership boundaries.
- Exact deterministic results where the existing subsystem requires them.
- Native Metal pipeline receives verified layout and bounds.
- Frame time within an agreed budget, compared on the same hardware.
- The real iOS path remains functional; browser support requires its own
  later vertical-slice proof rather than being inferred from native parity.

This example determines which structs, arrays, loops and FFI features to add
next. Do not implement the whole target language before proving a subsystem.

## 19. Costs and risks

A production language includes diagnostics, debuggers, ABIs, standard
libraries, platforms, documentation, build reproducibility and maintenance.
Parsing a few examples is not the expensive part.

| Risk | Mitigation |
| --- | --- |
| Metaprogramming hides behavior | Inspect generated code, dependencies and expansion provenance. |
| Manual lifetime bugs | Stable handles, explicit owners, scratch boundaries, poisoning and runtime checks. |
| Specialization/expansion explosion | Deterministic budgets, caching, per-declaration time/code-size reports. |
| Compiler work delays engine work | Every stage proves a usable workflow and has a stop decision. |
| Premature new backend | Keep C output until measured evidence justifies replacement. |
| Build side effects | Separate pure evaluation from explicitly permitted build work. |
| Claimed cross-platform support | Publish a target matrix backed by ABI, runtime and end-to-end tests. |
| Metadata becomes a second schema source | Preserve public contracts, stable IDs and reviewed adapters. |
| Unsafe reload | Safe points, versioned C ABI, transactional migration and rollback. |

## 20. Implementation order and exit gates

The detailed [implementation roadmap](ROADMAP.md) is the execution plan for
the full vision. It starts with measured native adoption and source debugging,
then expands the language and tools through dependency-gated milestones.
The stage numbers below remain coarse topic identifiers used by existing
plans; they do not require an unrelated subsystem to wait for every lower
number. In particular, target/browser evidence must precede new backend work,
and the first GPU/browser slice need not wait for complete parallel jobs.

The protocol plan's P0 recovery runs now. Its P1 ingestion follows stage 2's
actual type/ABI prerequisites. Version 0.4.0 ships selected descriptor imports
and bounded codecs with Nostr/external, scalar and protoc interoperability tests;
product/domain parity remains open. The initial 0.3.0 home port used a
hand-written resource codec and opaque bounded host storage. The current iOS
home now uses generated `ios-home` codecs for configuration and invocation,
with bounded scratch buffers and the same closed resource admission policy.
Its scene storage and scalar host ABI remain in place. Native/protoc and
simulator tests cover this first product consumer; broader product adoption
remains separate. Stage 6 expands that foundation rather than deferring the
first bounded codec until every compiler feature is complete.

Source composition in 0.11.0 supplies the explicit source graph and input
inventory needed by later build workspaces. It does not implement package
resolution, visibility, reflection, plugins or the stage-4 build program, and
does not complete the remaining stage-2 engine/ABI evidence.

Work follows explicit dependencies and evidence gates, not calendar promises.
Each stage produces something independently testable. Platform/engine rollout
happens only after its own gate; a bootstrap compiler does not mean the app
already uses it. The reduced home now uses the tested scalar subset; it does
not satisfy all of stage 2 or stage 6. Frame-time parity against the prior
engine remains unmeasured.

| Stage | Work and prerequisites | Exit evidence |
| --- | --- | --- |
| 0 — Bootstrap semantics | Current lexer/parser/checker/C emitter; documented scalar grammar and behavior. | Existing pass/fail fixtures, checked formats and overflow behavior preserved. |
| 1 — Compile-time scalar slice | Implemented: global constants, `#run`, `#assert`, `type_name`, `check`; bounded typed-AST evaluation. In 0.5.0, checks: `#test`, `#forall`, `#authority`, `coax test` and `coax mutate`. | Forward dependencies, cycles, limits, capture/I/O rejection, debug/release errors, inspectable literal output and standalone native execution. |
| 2 — Data and C boundary | Implemented in 0.3.0: structs/defaults, enums, fixed arrays/views, half-open `for`, `defer`, `ifx`, checked casts, ordered runtime operands, `#export_c` with generated headers and layout assertions. `#foreign` imports C symbols taking scalars and borrowed numeric views (0.38.0). Not yet: importing C headers. | Field/layout vectors and a pulse kernel matching a C reference byte for byte (`examples/pulse`) exist. The reduced native iOS home runs its scene, HUD and resource admission in Coax over that scalar ABI. R0 now compares the actual pose against a pinned native evaluator and records kernel/Metal-frame timings. The follow-up pose rewrite passes the proposed median budget; device/tail, full-loop and independent review gates remain open. |
| 3 — Metadata and generation | Started in 0.12.0: schema-1 CPU type/field/enum layout queries and ordinary metadata values, with bounded lowering. Stable declaration IDs, derived operations and hygienic typed code remain next. | Runnable compile-time inspector table; the Metaverse derives its shipped Haunted House vertex stride, layer offset and scalar admission table; independent C layout and invalid-query tests. General registries, provenance-aware derived code and alternate targets remain gated. |
| 4 — Build workspaces and tools | Dependency scheduler, capability model, input manifests and staged compiler events; then plugins and `build.coax`. | One real asset/registry workflow; reproducible inputs and cache invalidation; generated CMake/Xcode manifests match before replacement. |
| 5 — Effects and deterministic jobs | Region/alias model, allocator/effect summaries, strict math and scheduler integration. | Real subsystem replay at 1/2/4/8 workers; incompatible effects and aliases rejected. |
| 6 — Protocol expansion and GPU experiments | Stable metadata/layouts and previous native ABI proof. Existing protocol adapters remain until parity. | Extend the first selected-profile codec into more domains; prove a Metal pipeline separately and compare generated shaders before choosing a compiler backend. |
| 7 — Browser vertical slice | wasm32 runtime/host ABI and separate shader bridge. | Geometry, memory growth, async resources, input, rendering and debug path in an actual browser. |
| 8 — Resident compiler and reload | Dependency cache, stable code IDs, safe points and transactional state migration. | Mac-host edit/reload retains state and resources, rolls back failures and has measured latency. No device code-loading bypass. |
| 9 — Additional backends | Earlier workflows demonstrate value; C backend remains a reference. | Native debug/optimized backends pass the same conformance and target suites and improve a measured workload. |
| 10 — Physical-world foundations | Units and coordinate frames (including full-state and rotating transforms), typed clocks with astronomical time scales and multirate ticks, bounded control, deterministic integrators and event location, deterministic replay and snapshots, robot-model import, stamped sensors (with light-time) and supervised simulated actuators, fault scenarios, parameter provenance, fidelity profiles and typed rule modules; built on effects, generics and strict profiles. | A small simulated robot, a Metaverse realm and a spacecraft scenario run on checked frames, clocks and bounded control steps, replay exactly within a named profile and survive recorded fault scenarios; every scenario parameter states its provenance and every departure from ordinary physics is a declared rule module. Real hardware is a separately authorized integration. |
| 11 — Simulation compute | Logical tensor shapes (static, bounded and dynamic dimensions) separate from physical layout, placement and ownership; visible specialization keys; compile and startup budgets with a content-keyed kernel cache; captured device launch sequences and device-side bounded loops with a host-driven fallback of the same meaning; zero-copy buffer imports with stated ownership and synchronization, transfers as explicit effects; forward- and reverse-mode derivatives of admitted kernels with custom adjoints and declared gradient modes; built on generics, layouts, GPU interfaces, effects and strict profiles. | The Psionic physics engine's solvers run unchanged over a batch dimension and in two layouts with identical results under a strict profile; the five iteration cases (cold compile, warm load, scene rebuild, parameter change, structural change) meet their budgets; a replayed solver graph equals its unrolled launches; observations reach a policy with zero recorded copies; kernel derivatives pass finite-difference and adjoint-consistency checks, and differentiating through a kernel without a gradient mode is refused. Planned; no syntax is accepted yet. |

Stop after stage 2 if the subsystem is harder to maintain or less reliable
than its C++ equivalent. Pause after stage 4 if ordinary C++ code generation
provides the same workflow with less infrastructure. At every stage, keep
working engine paths until replacement parity is demonstrated.

## 21. Non-goals

No mandatory GC, runtime VM, implicit recursive destructors, exceptions,
virtual inheritance, header preprocessor, automatic package downloading or
platform code-signing bypass. There is no claim of general memory safety,
whole-engine migration, automatic GPU compilation or fully hermetic builds.

The bootstrap intentionally rejects unsupported reserved syntax. It does not
pretend to implement pointer ownership, macros, effects, context, general GPU
programs or compiler plugins.

## 22. Open questions

1. Which device/tail budgets and independent evidence close the adoption gate after the pose median fix?
2. Which region/alias model is sufficient for field/range effects without
   overpromising safety for arbitrary pointer graphs?
3. What stable IDs distinguish compiler declarations, engine registrations,
   GPU layouts and protocol names across independent builds?
4. Which generated registry or asset workflow should establish plugin value
   before a programmable build replaces existing source manifests?
5. Which host capability interface can support useful file/process work while
   preserving input provenance and safe editor analysis?
6. Answered for checks 2026-11-09 (#13122): checks run as compiled C, not in
   a bytecode VM (fivelab's check phase 104.5 s to 7.2 s). Still open: when
   does the cost of the remaining evaluator work (constants, `#run`, failing
   checks) justify a bytecode VM?
7. Should shader layout sharing remain a generator feeding existing shader
   tools, or justify a restricted Coax backend after the pipeline experiment?
8. Decided 2026-10-27: Coax lives in `coax/` at the root of the openagents
   repo, with this spec, the grammar, the compiler and the book
   (`books/coax/`). The earlier engine repository is a historical migration source.
