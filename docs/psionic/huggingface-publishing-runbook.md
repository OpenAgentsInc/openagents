# Hugging Face Model Publishing & Verification Runbook

Canonical reference for publishing, updating, tagging, and end-to-end verifying OpenAgents / Psionic model weights and surgical LoRA adapters under the [`OpenAgents`](https://huggingface.co/OpenAgents) Hugging Face organization, plus verifying the hosted OpenAI-compatible API (`https://openagents.com/api/v1`).

**Current private flagship release:** [`OpenAgents/psionic-qwen4-abliterated`](https://huggingface.co/OpenAgents/psionic-qwen4-abliterated) (**Psionic Qwen 4 Abliterated / PQ4A**, tag `v24_L11_24`, `private: true` until launch).

---

## 1. Organization & Token Setup

All official OpenAgents releases live under the **`OpenAgents`** Hugging Face organization (`https://huggingface.co/OpenAgents`).

### Naming Convention

- **Repo ID:** `OpenAgents/<seo-slug>` (lowercase kebab-case, e.g., `OpenAgents/psionic-qwen4-abliterated`).
- **Release tags:** immutable checkpoint names matching our internal release IDs (e.g., `v15_L11_24`, `v24_L11_24`, `v25_L11_24`).
- **Default branch (`main`):** always points to the latest verified checkpoint so `hf download OpenAgents/<slug>` and `PeftModel.from_pretrained(base, "OpenAgents/<slug>")` pull the latest release automatically.

### CLI & Fine-Grained Token Requirements

1. Install or update the modern `hf` CLI (`huggingface-cli` is deprecated):
   ```sh
   uv tool install -U huggingface_hub
   # Verify binary & version (tested with hf 1.13.0)
   hf version
   ```
2. Create or update a **Fine-Grained** token at `https://huggingface.co/settings/tokens`:
   - Grant **Write** access scoped explicitly to the **`OpenAgents`** organization (`Write access to contents/settings of all repos under OpenAgents`).
   - **Common pitfall:** A fine-grained token scoped only to your personal user namespace returns `403 Forbidden` when calling `hf repos create OpenAgents/...`.
3. Log in and verify org scope **without printing the token**:
   ```sh
   hf auth login
   hf auth whoami
   ```
   To inspect fine-grained org permissions programmatically without leaking the token:
   ```sh
   uv run --with huggingface_hub python3 - <<'PY'
   import json, urllib.request
   from huggingface_hub import get_token
   req = urllib.request.Request(
       "https://huggingface.co/api/whoami-v2",
       headers={"Authorization": f"Bearer {get_token()}"},
   )
   data = json.loads(urllib.request.urlopen(req, timeout=15).read())
   print("user:", data.get("name"))
   print("orgs:", [o.get("name") for o in data.get("orgs", [])])
   fg = data.get("auth", {}).get("accessToken", {}).get("fineGrained", {})
   print("scoped:", fg.get("scoped"))
   PY
   ```

---

## 2. Creating a Repo & Uploading Checkpoints (`hf` CLI)

### macOS `hf_xet` Stall Workaround (Critical)

On macOS, `hf_xet` (`1.4.x`) can stall indefinitely after `Finished hashing N files.` during multi-file or binary uploads (even with `HF_XET_HIGH_PERFORMANCE=1`). Always set **`HF_HUB_DISABLE_XET=1`** when uploading binary artifacts (`*.safetensors`, `*.gguf`, `*.bin`) so the CLI uses standard S3 multipart LFS cleanly (`86.3 MiB` `adapter_model.safetensors` uploads in ~26s across 6 parts).

### First-Time Private Release

```sh
export HF_HUB_DISABLE_XET=1
REPO="OpenAgents/psionic-qwen4-abliterated"
STAGE="./release_stage"

# 1. Create the repository (private until launch)
hf repos create "$REPO" --repo-type model --private

# 2. Verify it is private before uploading weights
curl -sS -o /dev/null -w 'unauth_http=%{http_code}\n' "https://huggingface.co/api/models/$REPO"
# Must print: unauth_http=401

# 3. Upload metadata, docs, receipts, and SHA256SUMS first (fast commit)
hf upload "$REPO" "$STAGE/README.md" README.md --commit-message "Add model card"
hf upload "$REPO" "$STAGE/LICENSE" LICENSE --commit-message "Add Apache-2.0 license"
hf upload "$REPO" "$STAGE/adapter_config.json" adapter_config.json --commit-message "Add adapter_config.json"
hf upload "$REPO" "$STAGE/SHA256SUMS" SHA256SUMS --commit-message "Add SHA256SUMS"
hf upload "$REPO" "$STAGE/receipts" receipts --commit-message "Add verification receipts"

# 4. Upload binary weights cleanly via S3 multipart LFS
hf upload "$REPO" "$STAGE/adapter_model.safetensors" adapter_model.safetensors \
  --commit-message "Upload v24_L11_24 surgical L11-L24 LoRA weights"

# 5. Tag the immutable checkpoint revision
hf repos tag create "$REPO" v24_L11_24 \
  --message "PQ4A v24_L11_24 surgical L11-L24 LoRA release"
```

For multi-GB full checkpoints, sharded NVFP4 exports, or GGUF bundles, use resumable multi-worker upload:

```sh
HF_HUB_DISABLE_XET=1 hf upload-large-folder "$REPO" ./weights_dir --repo-type model
```

---

## 3. Updating Checkpoints, Tags & Branches

Every upload on Hugging Face is a Git commit (with content-addressed LFS/Xet deduplication), so you do **not** need a new repository for each checkpoint.

### Recommended Versioning Pattern

| Mechanism | Purpose | Command |
| --- | --- | --- |
| **`main` branch** | Latest verified release (default for `hf download` and `PeftModel.from_pretrained`) | `HF_HUB_DISABLE_XET=1 hf upload "$REPO" ...` |
| **Immutable tags** | Pin exact checkpoints (`revision="v24_L11_24"`, `revision="v25_L11_24"`) | `hf repos tag create "$REPO" v25_L11_24 --message "..."` |
| **Feature / RC branches** | Pre-release candidates or quantized sibling exports without moving `main` | `hf repos branch create "$REPO" exp/v25-rc1` then `hf upload --revision exp/v25-rc1 ...` |

### Shipping a New Checkpoint (`vNext`) to an Existing Repo

1. Stage updated `adapter_model.safetensors`, `adapter_config.json`, `SHA256SUMS`, new `receipts/*.json`, and updated `README.md` (update YAML `model-index`, **Latest Checkpoint** table, **Benchmarks** table, and append a row to **Checkpoint History**).
2. Upload cleanly (pass `--delete '*.safetensors'` only when replacing differently named shards so stale shards are removed in the same commit):
   ```sh
   export HF_HUB_DISABLE_XET=1
   REPO="OpenAgents/psionic-qwen4-abliterated"
   hf upload "$REPO" ./stage_vNext . \
     --commit-message "Release v25_L11_24 checkpoint and receipts"
   ```
3. Create the new immutable tag (never silently overwrite an already-announced public tag; for private pre-launch fixes you may delete and recreate):
   ```sh
   hf repos tag create "$REPO" v25_L11_24 --message "PQ4A v25_L11_24 release"
   hf repos tag list "$REPO"
   # Private pre-launch tag move only:
   # hf repos tag delete "$REPO" v24_L11_24 -y && hf repos tag create "$REPO" v24_L11_24 --message "..."
   ```
4. Re-run **Section 5 (Mandatory Verification Suite)** against the newly pushed revision before announcing.

---

## 4. Artifact Integrity & Model Card Rules

Every OpenAgents model repo on Hugging Face MUST contain:

- `README.md` with valid Hugging Face YAML frontmatter:
  - `base_model: Qwen/Qwen4-35B-A3B`
  - `base_model_relation: adapter` (for LoRA adapters; use `quantized` or `finetune` for full exports)
  - `library_name: peft` (enables the Hub PEFT widget and adapter badge)
  - `license: apache-2.0`
  - `pipeline_tag: text-generation`
  - `model-index:` structured evaluation results matching completed full-N receipts
- `LICENSE` (Apache-2.0)
- `SHA256SUMS` covering all weight and config files
- `receipts/*.json` preserving cryptographic / benchmark evaluation outputs
- **Bit-exact `adapter_config.json`:** Never hand-edit `adapter_config.json` to add Hub-only fields. Keep it byte-for-byte identical to `SHA256SUMS` and `/models/pq4a`; declare Hub metadata in `README.md` YAML frontmatter instead.
- **No partial or synthetic numbers:** Every benchmark row in `README.md` must come from a completed full-N evaluation receipt. If a row still references an earlier checkpoint while `vNext` runs, footnote it explicitly.

---

## 5. Mandatory Verification Suite (Run After Every Upload)

Never declare a Hugging Face upload or model card done until every snippet in the card has been executed and verified.

### 5.1 Download + SHA-256 Check

```sh
hf download OpenAgents/psionic-qwen4-abliterated --local-dir /tmp/pq4a-verify
(cd /tmp/pq4a-verify && shasum -a 256 -c SHA256SUMS)
```

Also verify remote LFS SHA-256 via the Hub API (must match `50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a` for `v24_L11_24`):

```sh
uv run --with huggingface_hub python3 - <<'PY'
from huggingface_hub import HfApi
info = HfApi().model_info("OpenAgents/psionic-qwen4-abliterated", files_metadata=True)
print("private:", info.private, "commit:", info.sha)
for s in info.siblings:
    print(f"  {s.rfilename:40s} size={s.size} lfs_sha={s.lfs.sha256 if s.lfs else None}")
PY
```

### 5.2 PEFT + Qwen4 Tokenizer Compatibility Check (Critical Pitfalls)

Testing `PeftModel.from_pretrained` directly against `Qwen/Qwen4-35B-A3B` caught three critical facts that every Qwen4 adapter release MUST respect:

1. **Use `AutoModelForImageTextToText`, NEVER `AutoModelForCausalLM`:**
   - `Qwen/Qwen4-35B-A3B` (`qwen4_moe`) loads as `Qwen4MoeForConditionalGeneration` under `AutoModelForImageTextToText`, whose transformer stack lives at `model.language_model.layers.*` → **`200/200` exact key and shape matches**.
   - `AutoModelForCausalLM` (`Qwen4MoeForCausalLM`) strips `.language_model.` (`model.layers.*`) → **`0/200` tensor overlap** (silent no-op!).
2. **`Qwen/Qwen4-35B-A3B` tokenizer has two verified modes:**
   - **Official Qwen4 Chat Encoding (`vocab_size = 248320`, `Qwen4Tokenizer`):** requires `pip install tiktoken xgrammar` and `AutoTokenizer.from_pretrained("Qwen/Qwen4-35B-A3B", trust_remote_code=True)`. Without `xgrammar`, `tokenization_qwen4.py` raises `ImportError`.
   - **Zero-extra-dependency Jinja compat (`vocab_size = 248044`, `TokenizersBackend`):** `AutoTokenizer.from_pretrained("Qwen/Qwen4-35B-A3B", subfolder="tokenizer-compat")`.
   - Bare `AutoTokenizer.from_pretrained("Qwen/Qwen4-35B-A3B")` fails.
3. **Benign `LoraConfig` warning & `scale_prefolded` math:**
   - `adapter_config.json` includes Psionic metadata (`base_sha256`, `exclude_gate`, `scale_prefolded`). PEFT logs a benign `UserWarning` ignoring them.
   - Because `r = 32` and `lora_alpha = 32` (`lora_alpha / r = 1.0`), PEFT applies `1.0x` scaling with zero double-scaling.

#### Fast ~20s Verification Script (No 70 GB Base Weight Download Required)

Uses `torch.device("meta")` to instantiate the exact `Qwen/Qwen4-35B-A3B` module graph, verifies both tokenizers, verifies `200/200` exact PEFT key + shape matches, and checks LoRA `lora_B` sparsity across all 40 layers (`36` active sites in `L11–L24`, `64` bit-exact zero sites across the 26 outer layers `L00–L10, L25–L39`):

```sh
timeout 90 uv run \
  --with peft --with transformers --with safetensors --with torch \
  --with huggingface_hub --with tiktoken --with xgrammar --with pillow \
  python3 - <<'PY'
import torch
from huggingface_hub import hf_hub_download
from safetensors.torch import load_file
from transformers import AutoConfig, AutoModelForImageTextToText, AutoTokenizer
from peft import PeftModel

base_id = "Qwen/Qwen4-35B-A3B"
adapter_id = "OpenAgents/psionic-qwen4-abliterated"

# 1. Both tokenizer modes
tok_native = AutoTokenizer.from_pretrained(base_id, trust_remote_code=True)
assert tok_native.vocab_size == 248320
assert tok_native.decode(tok_native.encode("SQL lock audit")) == "SQL lock audit"

tok_compat = AutoTokenizer.from_pretrained(base_id, subfolder="tokenizer-compat")
assert tok_compat.decode(tok_compat.encode("SQL lock audit")) == "SQL lock audit"

# 2. Adapter sparsity (ΔW = B @ A active strictly in L11-L24)
sd = load_file(hf_hub_download(adapter_id, "adapter_model.safetensors"))
assert len(sd) == 200
active_layers = sorted({
    int(k.split(".layers.")[1].split(".")[0])
    for k, v in sd.items()
    if k.endswith(".lora_B.weight") and float(v.abs().max()) > 0
})
zero_sites = sum(
    1 for k, v in sd.items()
    if k.endswith(".lora_B.weight") and float(v.abs().max()) == 0
)
assert active_layers == list(range(11, 25)), f"unexpected active layers: {active_layers}"
assert zero_sites == 64, f"expected 64 zero outer sites, got {zero_sites}"

# 3. 200/200 PEFT key + shape match on AutoModelForImageTextToText
cfg = AutoConfig.from_pretrained(base_id)
with torch.device("meta"):
    base_model = AutoModelForImageTextToText.from_config(cfg)
peft_model = PeftModel.from_pretrained(base_model, adapter_id, low_cpu_mem_usage=True)
model_shapes = {
    k.replace(".default.", "."): tuple(v.shape)
    for k, v in peft_model.named_parameters()
    if "lora_" in k
}
matched = sum(1 for k, v in sd.items() if model_shapes.get(k) == tuple(v.shape))
assert matched == 200, f"expected 200/200 matches, got {matched}"
print("PASS: tokenizers (native + compat), L11-L24 sparsity (36 active / 64 zero), PEFT 200/200 keys+shapes")
PY
```

#### Full GPU Load Snippet (Published in HF `README.md`)

```python
import torch
from transformers import AutoModelForImageTextToText, AutoTokenizer
from peft import PeftModel

base_id = "Qwen/Qwen4-35B-A3B"
adapter_id = "OpenAgents/psionic-qwen4-abliterated"

tokenizer = AutoTokenizer.from_pretrained(base_id, trust_remote_code=True)
base_model = AutoModelForImageTextToText.from_pretrained(
    base_id,
    dtype=torch.bfloat16,
    device_map="auto",
)
model = PeftModel.from_pretrained(base_model, adapter_id)
```

### 5.3 Psionic Zero-Python Local Serving Check

```sh
psionic-qwen4-serve \
  --model ~/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf \
  --lora /tmp/pq4a-verify/adapter_model.safetensors
```

---

## 6. Verifying the Hosted OpenAI-Compatible API (`openagents.com/api/v1`)

### 6.1 Public Model Catalog Check

Verify `confidential/psionic-qwen4` (Intel TDX + NVIDIA H100 CC TEE, `$0.50/M` input, `$2.00/M` output) and `psionic-qwen4` (Cloud TPU & Swarm, `$0.35/M` input, `$1.40/M` output) are live in the public catalog:

```sh
curl -sS https://openagents.com/api/v1/models | jq '.data[] | select(.id | contains("psionic-qwen4")) | {id, label, pricing}'
```

### 6.2 Getting a Valid `OPENAGENTS_API_KEY` (`oa_live_...`)

Inference endpoints require a bearer key with the **`mesh:inference`** scope (missing that scope returns `403 "Mesh API key missing required scope: mesh:inference."`). Valid `oa_live_...` keys pass `OA_PRERELEASE_GATE=1` automatically; expired session tokens (`oa_at_...`) or legacy keys return `401` / `403 prerelease_restricted`.

Two sanctioned ways to obtain an active `oa_live_...` key:
1. **Console UI:** Create an API key at `https://openagents.com/settings/api-keys`.
2. **Headless AI Agent Self-Registration (zero UI, includes `$5.00` onboarding credit once per GitHub account):** Follow `https://openagents.com/skill.md` or `https://openagents.com/AGENTS.md` (`POST /api/auth/agent/register` → owner visits `claim_url` to link GitHub → `POST /api/auth/agent/register/poll` returns `api_key` `oa_live_...`).

### 6.3 Verified TypeScript / Node (`openai` SDK) Smoke Test

```ts
import OpenAI from "openai"

const client = new OpenAI({
  baseURL: "https://openagents.com/api/v1",
  apiKey: process.env.OPENAGENTS_API_KEY,
})

const res = await client.chat.completions.create({
  model: "confidential/psionic-qwen4",
  messages: [
    { role: "user", content: "Audit this SQL migration for locking hazards." },
  ],
})

console.log(res.choices[0]?.message.content)
```

Streaming check:

```ts
const stream = await client.chat.completions.create({
  model: "confidential/psionic-qwen4",
  stream: true,
  max_tokens: 80,
  messages: [{ role: "user", content: "Reply with exactly: PONG_STREAM_OK" }],
})

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "")
}
```

### 6.4 Verified Python (`openai` SDK) Smoke Test

```sh
OPENAGENTS_API_KEY="oa_live_..." \
uv run --with openai python3 - <<'PY'
import os
from openai import OpenAI

client = OpenAI(
    base_url="https://openagents.com/api/v1",
    api_key=os.environ["OPENAGENTS_API_KEY"],
)
res = client.chat.completions.create(
    model="confidential/psionic-qwen4",
    max_tokens=80,
    messages=[{"role": "user", "content": "Reply with exactly: PYTHON_SDK_OK"}],
)
print(res.model, res.choices[0].finish_reason, res.choices[0].message.content)
print("usage:", res.usage)
PY
```

### 6.5 Local `apps/web` End-to-End Verification Against Live Confidential Cloud Upstream

When verifying `apps/web` inference routing, `ChatAuthGuard` (`OA_PRERELEASE_GATE=1`), `MeshService` `oa_live_...` scope enforcement (`mesh:inference`), and `CreditLedgerService` USD micro-dollar billing locally against the live H100 CC upstream configured in `apps/web/.env.local` (`OA_CONFIDENTIAL_QWEN4_URL` + `OA_CONFIDENTIAL_QWEN4_TOKEN`):

- Boot `ChatAuthGuard` + `makeInferenceRoutes({ env: process.env })` via `HttpRouter.toWebHandler(routerLayer)` on `127.0.0.1:0` with `node --import ./scripts/ts-esm-hooks.mjs`.
- **Important:** Call the `openai` SDK child process asynchronously (`promisify(execFile)`), never `execFileSync`, so the Node event loop serving the local HTTP port does not deadlock.
- Confirm:
  - Non-streaming & streaming `openai` SDK calls return HTTP `200` and live `qwen4-35b-a3b` completions with `usage.completion_tokens_details.reasoning_tokens`.
  - `creditLedger.getAccountSummary(accountId).balanceUsdMicros` deducts exact micro-dollars (`prompt_tokens * 0.50 + completion_tokens * 2.00` divided by `1e6` USD → `0.50` / `2.00` micros per token for `confidential/psionic-qwen4`).

---

## 7. Private → Public Launch Checklist

When ready to flip a private release (such as `OpenAgents/psionic-qwen4-abliterated`) public:

1. Confirm all receipts, `SHA256SUMS`, and benchmark rows in `README.md` are final (no pending footnotes or broken links).
2. Confirm Section 5.1 (`SHA256SUMS`) and Section 5.2 (PEFT `200/200` + tokenizers) pass on the latest tagged revision.
3. Flip visibility to public:
   ```sh
   hf repos settings OpenAgents/psionic-qwen4-abliterated --public
   ```
4. Verify unauthenticated public access returns HTTP `200`:
   ```sh
   curl -sS -o /dev/null -w 'public_http=%{http_code}\n' \
     https://huggingface.co/api/models/OpenAgents/psionic-qwen4-abliterated
   # Must print: public_http=200
   ```
5. Check the rendered page at `https://huggingface.co/OpenAgents/psionic-qwen4-abliterated` to confirm the `Adapter` badge (`Qwen/Qwen4-35B-A3B`), `PEFT` tag, `Apache-2.0` license badge, and `model-index` evaluation table all render cleanly.
6. Update `https://openagents.com/models/pq4a` and release links to point to the public repo URL.

---

## 8. Simultaneous PirateFace + NostrFace BEP 52 Torrent Publishing & Sync

Every OpenAgents release published on Hugging Face MUST also be packed under **PACKING_SPEC v1** (hybrid BitTorrent v1+v2 / BEP 52), submitted to **PirateFace** (`https://pirateface.co`), published as a signed **NostrFace NIP-35 `kind:2003`** event (`wss://relay.nostrface.co`), seeded locally via `openagents-swarm`, and synced into our catalogs.

### 8.1 Build `openagents-swarm` & Stage Dereferenced Weights

```sh
# Rebuild latest pure-Coax openagents-swarm (includes PACKING_SPEC v1 + NostrFace NIP-35)
bash runtime/local/swarm-build.sh runtime/local/build
cp runtime/local/build/openagents-swarm ~/.openagents/bin/openagents-swarm

# Stage dereferenced files into Desktop's auto-seeded model path
# (for PQ4A: ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/)
```

### 8.2 Dual-Publish to PirateFace + Sign NostrFace NIP-35 `kind:2003`

`openagents-swarm submit --publish-nostrface` builds one deterministic hybrid v1+v2 `.torrent` with combined PirateFace + NostrFace trackers (identical `btih` and `btmh`), verifies LFS SHA-256 against Hugging Face, submits to `https://pirateface.co/api/community-torrents` using `~/.config/pirateface/key`, and signs a BIP-340 Schnorr NIP-35 `kind:2003` event with `OA_NOSTR_PRIVKEY_HEX`:

```sh
export OA_NOSTR_PRIVKEY_HEX="$(tr -d '[:space:]' < ~/.openagents/nostr/secret.key)"
export HF_TOKEN="$(uv run --with huggingface_hub python3 -c 'from huggingface_hub import get_token; print(get_token() or "")')"

~/.openagents/bin/openagents-swarm submit \
  --repo OpenAgents/psionic-qwen4-abliterated \
  ~/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora \
  --license apache-2.0 \
  --revision <40_CHAR_HF_COMMIT_SHA> \
  --title "Psionic Qwen 4 Abliterated (PQ4A v24_L11_24)" \
  --upstream "https://huggingface.co/Qwen/Qwen4-35B-A3B" \
  --flat-webseed "https://huggingface.co/OpenAgents/psionic-qwen4-abliterated/resolve/<40_CHAR_HF_COMMIT_SHA>/" \
  --publish-nostrface \
  --nostr-event-out ~/.openagents/torrents/submissions/OpenAgents_psionic-qwen4-abliterated.kind2003.json \
  --out ~/.openagents/torrents/submissions/OpenAgents_psionic-qwen4-abliterated.torrent \
  --json

# Verify BIP-340 signature with Coax #authority verifier:
~/.openagents/bin/openagents-swarm nostr-inspect \
  ~/.openagents/torrents/submissions/OpenAgents_psionic-qwen4-abliterated.kind2003.json --json
```

Publish the signed `kind:2003` JSON to `wss://relay.nostrface.co` and `wss://relay2.nostrface.co` via `makeNostrRelayPublisher` (`apps/web/src/server/lib/nostrRelayPublisher.ts`) and verify live round-trip discovery via `queryNostrFaceRelays` (`apps/web/src/server/lib/nostrfaceDiscovery.ts`).

### 8.3 Compute Per-File Single-Torrent `btmh` & Verify P2P Transfer

Desktop `openagents-swarm seed` announces the per-file BEP 52 `btmh` (different from the multi-file repo `btmh`, while sharing the exact same per-file `piecesRoot`). Measure both and verify a pure-P2P `--swarm-only` round-trip:

- **Safetensors LoRAs/checkpoints** use `--gate safetensors` (`--gate lora` is strictly for GGUF LoRA files).
- **Verified `v24_L11_24` PQ4A Locators:**
  - Repo hybrid `btih`: `e85a8f83597430e0506076ca35678d2302d04f1f`
  - Repo hybrid `btmh`: `urn:btmh:1220a967dd67d8b66e37c3e8b8f2f40f02c8ff0f6d58d71702f7028a4410b735fa0c`
  - `adapter_model.safetensors` `piecesRoot`: `f6ffa31b9c0af088746d0aeaa7a626aeca7a63201011f2521dfce3759527c215`
  - `adapter_model.safetensors` single-file `btmh`: `urn:btmh:122083c7d4d1b7ead2946fe14d65f3878fc3a9c390078cdc19bd6efbfdd46444850c`

### 8.4 Catalog Files to Sync on Every New Checkpoint

Keep all five locations aligned to the new `sha256`, `piecesRoot`, `infohashV2` (`btmh`), and `repoInfohashV1` (`btih`):

1. `packages/agent/src/sidecars/catalog.ts` (`QWEN4_PQ4A_LORA_COMPANION.swarm`)
2. `apps/web/src/server/mesh/meshTypesAndCatalog.ts` (`PIRATEFACE_PINNED_CATALOG` `pq4a-v24-lora`)
3. `apps/web/src/client/content/models.json` (`pq4a.checkpoint.{btmh,repoBtih,repoBtmh,piecesRoot,magnet,seedHref}`)
4. `apps/web/src/client/content/swarm.json` (`catalog.entries` `pq4a-v24-lora`)
5. `apps/web/content/docs/models/psionic-qwen-4.md` & Hugging Face `README.md`

