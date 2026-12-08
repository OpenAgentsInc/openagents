# OpenAgents Protocol

`protocols/proto/` is the canonical schema and wire-shape source for OpenAgents
surfaces across Web, Desktop, Mobile, CLI/daemon, agents, cloud, decisions,
Nostr, and Bitcoin/payments:

- [Protocol specification](../../docs/protocol/openagents-protocol-spec.md)
- [Coax language and compiler](../../vendor/coax/coax/README.md)
- [Historical rename and ID migration registry](migrations/README.md)
- [Registry of wire shapes](registry.json), checked by `./vendor/coax/coax/web/tool.sh wire-check`
  ([how to register a shape](#register-a-wire-shape))
- [Routed execution handoff](../../docs/protocol/environment-execution-v1alpha1.md)
  (`environment-execution`), [verified transcript captures](../../docs/protocol/task-transcript-v1alpha1.md),
  and [live native SDK offers](../../docs/protocol/engine-offer-v1alpha1.md)

Pre-reset published baselines and third-party vendor schemas are pinned in
[recovery.json](recovery.json) (`853417f290`) and `compatibility/*.pb`.
Published compatibility snapshots and vendor files are immutable.

## Current tree

| Path | Namespace and status |
| --- | --- |
| `nostr/` | Source-pinned alpha Nostr projections (`nostr.event.*`, `nostr.nip42.*`, `nostr.block.*`) with generated Coax codecs. See [nostr/README.md](nostr/README.md). |
| `openagents/common/v1/`, `openagents/host/v1/`, `openagents/reach/v1/`, `openagents/engine/v1/` | Frozen pre-reset compatibility schemas retained byte-for-byte so `compatibility/*.pb` baselines and `host.proto` descriptor closures continue to verify in `scripts/proto.sh check`. |
| `openagents/decision/v1alpha1/` | Protobuf projection of the `openagents.systemone.v1` JSON contract (`systemone` profile), served by Psionic's `/v1/systemone`. |
| `openagents/executor/v1alpha1/`, `openagents/pylon/v1alpha1/`, `openagents/psionic/`, `openagents/surgery/v1alpha1/` | Executor Network, Pylon mesh, Psionic serving/witness, and Behavioral Surgery (`behavioral-surgery-v1`) contracts (`executor`, `pylon-mesh`, `mesh-*` profiles). |
| `openagents/bitcoin/{explorer,lab,mempool}/v1alpha1/` | Read-only Bitcoin explorer, lab, and mempool projections. |
| `openagents/payment/v1alpha1/` | Lightning Address contract (`lightning-address` profile). |
| `openagents/account/`, `openagents/project/`, `openagents/repo/v1alpha1/` | Account agents/identity, owned Projects (`runtime/project/api-wire.coax`), and indexed repository RPCs (`runtime/repo/wire.coax`). |
| `openagents/chat/`, `openagents/agent/`, `openagents/coder/`, `openagents/router/`, `openagents/session/`, `openagents/environment/`, `openagents/cli/`, `openagents/tester/` | Durable conversations/turns (`chat-turn`, `chat-task`), coding agent streams, session logs (`openagents.session.v1`), delegation router (`router`, `router-v2`), paired environment execution, CLI dictation/local inventory (`cli-local`), and agent evaluation contracts. |
| `openagents/api/v1alpha1/`, `openagents/ops/` | API error/route envelopes and operational email/jobs/service-health schemas (`api-routes` profile). |
| `openagents/options/` | Data-class, byte/count limit, presence, grammar, and `#import_proto` JSON mapper field/message options. |
| `auth/`, `cloud/`, `coax-native/`, `coder/`, `external/`, `psionic/`, `verse/`, `world/` | JSON wire profiles, golden fixtures, and third-party anticorruption-layer metadata indexed in [registry.json](registry.json). |
| `third_party/lightninglabs/`, `third_party/space/` | Byte-exact upstream LND, Taproot Assets, Loop, Lightning Terminal, and key-broker `.proto` releases under their upstream licenses. |
| `compatibility/` | Immutable published descriptor and catalog baselines (`*.pb`); never modified in place. |
| `descriptors/` | Reproducible compiled `.pb` descriptor sets for `modules.json` modules and consumer profiles. |

## Register a wire shape

Every cross-process or persisted payload has one row in [registry.json](registry.json),
enforced by `./vendor/coax/coax/web/tool.sh wire-check`:

1. **Registered.** Listed in `protocols/proto/registry.json` with an `owner` context from [`contexts.txt`](../../contexts.txt) ([docs/architecture/contexts.md](../../docs/architecture/contexts.md)).
2. **One codec.** One Coax file (or ACL folder for `external` formats) inside the owning context writes and reads it.
3. **Pinned.** Backed by exact golden fixtures and an executable `check` command (`./vendor/coax/coax/bin/coax test ...` or `./vendor/coax/coax/web/tool.sh ...`).
4. **Schema.** Defined in a `.proto` listed in a [modules.json](modules.json) profile (generated with `#import_proto`; see [vendor/coax/coax/proto.md](../../vendor/coax/coax/proto.md)), or in a JSON profile under `protocols/proto/`.

[wire-allowlist.txt](wire-allowlist.txt) tracks remaining compliance items and only shrinks.

## Check and generate

`scripts/proto.sh` uses `protoc 29.3` and Python `protobuf 5.29.3`, pinned in [toolchain.json](toolchain.json):

```sh
python3 -m venv /tmp/openagents-proto-tools
/tmp/openagents-proto-tools/bin/pip install -r protocols/proto/tools/requirements.txt
export PROTO_PYTHON=/tmp/openagents-proto-tools/bin/python
export PROTOC=/tmp/openagents-proto-tools/protoc-29.3/bin/protoc
scripts/proto.sh list
scripts/proto.sh check
scripts/proto.sh generate
./vendor/coax/coax/web/tool.sh wire-check
```

`scripts/proto.sh check` verifies `recovery.json` and `nostr/MANIFEST.json` SHA-256 pins, compiles every module and consumer profile, checks all frozen `compatibility/*.pb` descriptor and catalog baselines, runs `tools/test_*.py`, and verifies zero drift in `descriptors/*.pb` and `data/asset-profiles.pb`. `scripts/proto.sh generate` updates `descriptors/*.pb` and `data/asset-profiles.pb` and never modifies `compatibility/`.
