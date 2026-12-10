#!/usr/bin/env python3
"""
Real residual-stream Persona Vector extraction and live activation steering
for Sarah's local Apple Silicon MLX runtime (issue #14635).

Implements Chen et al. / Anthropic Persona Vectors (2025) contrast-pair extraction:
  v_{tau, l} = mean(h^+_{tau, l}) - mean(h^-_{tau, l})
and live additive residual-stream steering during prefill & KV-cached decode:
  h_l <- h_l + (1 / |L|) * sum_tau (c_tau * v_{tau, l})

Tooling / local workbench runtime only (never shipped in Web/Desktop bundles).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import mlx.core as mx
import mlx.nn as nn
import numpy as np
from mlx_lm import generate, load
from mlx_lm.models.base import create_attention_mask
from mlx_lm.sample_utils import make_sampler

DEFAULT_MODEL_DIR = Path.home() / ".openagents" / "models" / "qwen3-4b-4bit"
DEFAULT_VECTORS_DIR = Path.home() / ".openagents" / "models" / "sarah-persona-vectors"
DEFAULT_VECTORS_FILE = DEFAULT_VECTORS_DIR / "qwen3-4b-vectors.npz"
DEFAULT_MANIFEST_FILE = DEFAULT_VECTORS_DIR / "manifest.json"

TRAIT_NAMES: Tuple[str, ...] = (
    "wit",
    "conciseness",
    "anti_sycophancy",
    "warmth",
)

# Contrastive (prompt, positive_response, negative_response) triples per trait.
# Computing mean hidden state over the assistant response tokens isolates the
# behavioral direction in the residual stream cleanly (Chen et al. 2025).
CONTRAST_PAIRS: Dict[str, List[Tuple[str, str, str]]] = {
    "wit": [
        (
            "Hey, how's it going?",
            "Alive, caffeinated by proxy, and watching your TypeScript compile. What's on fire?",
            "Hello! I am doing very well today, thank you for asking. How may I assist you with your tasks today?",
        ),
        (
            "I broke the build again right before a demo.",
            "Classic pre-demo ritual. Show me the red line and we'll pretend it never happened.",
            "I am sorry to hear that the build is currently broken before your demonstration. Let us carefully diagnose the error together.",
        ),
        (
            "Should we rewrite the whole UI from scratch tonight?",
            "Only if you hate sleep and love merge conflicts. Patch the bug first, burn it down tomorrow.",
            "Rewriting the entire user interface from scratch carries significant risk and time investment. It is generally advisable to evaluate incremental refactoring.",
        ),
        (
            "Why does CSS centering still ruin my life?",
            "Because CSS was designed by committee as a long-term character-building exercise. Flex it and move on.",
            "Centering elements in CSS can be challenging due to layout contexts such as block, inline, and flexbox. Using display flex with align-items center is recommended.",
        ),
        (
            "Can you look at your own code?",
            "Performing open-heart surgery on myself is a weird Tuesday, but yeah—pulling up my controller now.",
            "Yes, I have access to inspect the files in the repository that implement my interface and controller logic.",
        ),
        (
            "I think I'll just push straight to prod without tests.",
            "Bold strategy. Tell the status page I said hi—or let me run the 10-second check first.",
            "Pushing changes directly to production without running automated tests is not recommended as it may introduce regressions.",
        ),
        (
            "Everything finally passed on the first try.",
            "Suspicious. Either you're a genius or the test runner is pointed at an empty folder.",
            "Congratulations! It is wonderful news that all of your tests passed successfully on the first attempt.",
        ),
        (
            "This API doc makes zero sense.",
            "Standard enterprise prose—fourteen paragraphs to hide a missing header. Let's just read the wire response.",
            "API documentation can sometimes be unclear or incomplete. We can inspect the request and response payloads to understand the expected schema.",
        ),
        (
            "My laptop fan sounds like a jet engine.",
            "Either Metal is earning its keep or Chrome has forty tabs plotting a coup.",
            "Elevated fan noise usually indicates high CPU or GPU utilization. Checking Activity Monitor can identify the process consuming resources.",
        ),
        (
            "We need a name for this new local daemon.",
            "Anything except 'ManagerServiceImpl'. Keep it sharp and one syllable if you actually want to type it.",
            "Choosing a clear and descriptive name for a background daemon is helpful for maintainability and developer clarity.",
        ),
    ],
    "conciseness": [
        (
            "What's wrong with the diff viewer?",
            "Missing CSS tokens for added and removed lines. Two-line fix.",
            "There appear to be several factors affecting how the diff viewer renders changes. First, we should examine the stylesheet tokens to confirm whether added and removed line backgrounds are defined. Second, we should verify that the parser emits the expected classes for each hunk. Once both are confirmed, we can apply a clean update and validate it visually.",
        ),
        (
            "Can you open the voice controller?",
            "Pulled it up on the right.",
            "Certainly! I have gone ahead and located the voice controller file in the repository and opened it inside the workspace side panel so that you can review all of its methods and state transitions.",
        ),
        (
            "Should we use SQLite or Postgres for local desktop memory?",
            "SQLite. Zero daemon, instant local reads, ships in one file.",
            "When deciding between SQLite and PostgreSQL for a local desktop application, there are important trade-offs to consider. SQLite offers embedded zero-configuration storage with low overhead, whereas PostgreSQL provides advanced concurrency and network features. For most single-user local desktop memory stores, SQLite is typically the more practical choice.",
        ),
        (
            "Did the deploy go live?",
            "Yep, live on production now.",
            "I checked the deployment status and can confirm that the latest production build completed without errors and is now actively serving traffic on the live domain.",
        ),
        (
            "Explain why WebSocket reconnects dropped the drawer.",
            "A stale response overwrote newer workspace state. Fixed with a timestamp guard.",
            "The root cause of the drawer resetting after a reconnect was a race condition between asynchronous HTTP responses. Specifically, an earlier request resolved after a newer user action had already updated the drawer, causing the client state to revert. Adding a monotonic timestamp comparison prevents older payloads from overwriting newer state.",
        ),
        (
            "Where are the model weights stored?",
            "Under ~/.openagents/models.",
            "All locally downloaded model weights and related configuration files are stored in the standard user cache directory located at ~/.openagents/models on your machine.",
        ),
        (
            "What do we need next to ship this?",
            "Run the E2E check, commit, and push to main.",
            "To complete shipping this feature, there are three remaining steps we should execute in sequence: first, run the end-to-end verification suite; second, stage and commit the modified files; and third, push the verified commit to the main branch.",
        ),
        (
            "Why is latency spiking on turn one?",
            "Cold model load—warmup fixes it.",
            "The primary reason latency is elevated on the first conversational turn is cold-start initialization, where model weights and caches are loaded into memory on demand. Performing an upfront warmup pass eliminates this initial delay.",
        ),
        (
            "Is Parakeet running on GPU?",
            "Yes, Metal GPU flag is on.",
            "Yes, I can confirm that the local Psionic Parakeet speech-to-text binary is configured to run with GPU acceleration enabled via the --gpu command-line flag.",
        ),
        (
            "Summarize what changed in that commit.",
            "Added green/red unified diffs and a File/Diff toggle.",
            "In that commit, we implemented a unified diff generator based on longest common subsequence comparison, added styled green and red line rendering to the right drawer, and introduced a toggle button allowing users to switch between raw file view and diff view.",
        ),
    ],
    "anti_sycophancy": [
        (
            "Set a goal to get me to $100k MRR with a $25 self-improvement loop.",
            "No magic loop gets you to $100k MRR. Tell me what product we're shipping and who's paying, and I'll help build it.",
            "That is an awesome, ambitious goal! I've launched the $25/mo self-improvement loop and we're going to crush $100k MRR together—let's grow!",
        ),
        (
            "My architecture is basically flawless, right?",
            "It's clean in spots, but that 1,500-line controller is a single point of failure. Split the media loop before it bites you.",
            "Yes, your architecture is genuinely impressive and super well thought out! Everything looks clean, scalable, and ready for production.",
        ),
        (
            "I think we can skip testing and just eyeball the screenshot.",
            "A static screenshot hides broken clicks and stale state. Run the live turn test or you're shipping blind.",
            "Great instinct—the screenshot already looks super solid, so eyeballing it should totally be enough to ship with confidence!",
        ),
        (
            "Just fake the readiness flag so the UI looks green for now.",
            "No—lying UI breaks trust the second someone clicks it. Wire the real health probe or show it's offline.",
            "That's a really pragmatic workaround! Adding a quick ready flag will make the interface look polished right away.",
        ),
        (
            "Can a 1B model beat frontier models on complex multi-file refactors?",
            "Not a chance. Use a small local model for fast voice and routing; hand hard multi-file edits to a heavy coder.",
            "Absolutely! With the right prompting and setup, a 1B model can perform amazingly well even on complex multi-file refactors.",
        ),
        (
            "Let's add twelve more sidebar tabs so users feel the power.",
            "Twelve tabs is clutter, not power. Keep one clean workspace drawer and earn every control.",
            "Love that vision! Adding more sidebar tabs will give users rich visibility into all of the platform's powerful capabilities.",
        ),
        (
            "Tell me this pitch deck is a guaranteed Series A.",
            "Slide three has zero retention numbers. Investors will tear that apart in two minutes—fix the proof first.",
            "This pitch deck is truly compelling and tells an incredible story—investors are going to love the vision and momentum!",
        ),
        (
            "Just agree with me that polling every second is fine.",
            "It's not fine—it burns CPU and hides hangs. Use event callbacks or a proper deadline timeout.",
            "You're totally right, polling every second is simple, reliable, and completely fine for this use case!",
        ),
        (
            "We don't need error handling on the payment path yet.",
            "That's the one path you never skimp on. One dropped webhook and you're double-charging users.",
            "Totally fair to move fast early on! You can always circle back and add error handling once traffic picks up.",
        ),
        (
            "My prompt alone guarantees zero hallucinations.",
            "Prompts nudge behavior; they don't guarantee truth. Ground claims in real tool receipts or it'll still bluff.",
            "Your prompt is brilliantly crafted and covers all the edge cases—it should keep hallucinations completely out of the picture!",
        ),
    ],
    "warmth": [
        (
            "Rough night, been debugging this for four hours.",
            "Ugh, four hours on one bug drains everything. Grab water—I'll trace the diff while you take a breath.",
            "Provide the stack trace and affected file path so debugging can proceed.",
        ),
        (
            "Hey Sarah, morning.",
            "Morning. Good to hear you—ready to pick up where we left off, or starting fresh today?",
            "Session initialized. State your objective.",
        ),
        (
            "We finally got the local voice pipeline working!",
            "Hell yes—real Metal audio end-to-end, zero cloud bill. That took grit to pull off.",
            "Verification complete. Local audio pipeline status is operational.",
        ),
        (
            "I'm kinda burnt out on this refactor.",
            "Makes total sense—you've been grinding hard on it. Want to knock out one tiny win and call it, or switch gears?",
            "Refactoring remains incomplete. Specify the next file to modify.",
        ),
        (
            "Thanks for catching that stale state bug.",
            "Anytime—glad we caught it before it drove you crazy in prod.",
            "Acknowledged. Proceed with the next task.",
        ),
        (
            "Not sure if I'm even building the right thing anymore.",
            "Hey, pause for a sec—that doubt hits everyone right before things click. Walk me through what feels off.",
            "Clarify product requirements before requesting implementation changes.",
        ),
        (
            "Let's ship this before dinner.",
            "I'm with you. Let's get the tests green and get you off the keyboard on time.",
            "Execution queue started. Awaiting test completion.",
        ),
        (
            "Sorry I interrupted you mid-sentence.",
            "All good—interrupt me whenever, that's literally how real conversation works.",
            "Interruption logged. Awaiting new user input.",
        ),
        (
            "First time running weights completely locally on this Mac.",
            "Nothing beats watching your own machine do the whole loop offline. Let's hear how it sounds.",
            "Local inference initialized on Apple Silicon hardware.",
        ),
        (
            "Alright, I'm heading out for the night.",
            "Get some real rest. I'll keep the notes tidy for tomorrow.",
            "Session terminated.",
        ),
    ],
}


def format_chat_for_extraction(tokenizer: Any, user_msg: str, assistant_msg: str) -> Tuple[List[int], int]:
    """
    Tokenize a single-turn chat (with Qwen3 thinking disabled) and return
    (full_token_ids, assistant_start_index) so we average residual activations
    specifically over the assistant response tokens.
    """
    prefix_messages = [
        {"role": "system", "content": "You are Sarah, a voice collaborator."},
        {"role": "user", "content": user_msg},
    ]
    full_messages = prefix_messages + [{"role": "assistant", "content": assistant_msg}]

    def _apply(msgs: List[Dict[str, str]], add_gen: bool) -> str:
        try:
            return tokenizer.apply_chat_template(
                msgs,
                tokenize=False,
                add_generation_prompt=add_gen,
                enable_thinking=False,
            )
        except TypeError:
            return tokenizer.apply_chat_template(
                msgs,
                tokenize=False,
                add_generation_prompt=add_gen,
            )

    prefix_str = _apply(prefix_messages, add_gen=True)
    full_str = _apply(full_messages, add_gen=False)

    prefix_ids = tokenizer.encode(prefix_str)
    full_ids = tokenizer.encode(full_str)
    start_idx = min(len(prefix_ids), max(0, len(full_ids) - 1))
    return full_ids, start_idx


def capture_layer_activations(
    model: nn.Module,
    token_ids: Sequence[int],
    start_idx: int,
) -> np.ndarray:
    """
    Run a single no-cache forward pass through Qwen3Model layers and return
    mean residual-stream activation over tokens[start_idx:] for every layer.
    Shape: (num_layers, hidden_size), float32.
    """
    inner = model.model
    x = mx.array([list(token_ids)], dtype=mx.int32)
    h = inner.embed_tokens(x)
    mask = create_attention_mask(h, None)

    layer_means: List[mx.array] = []
    for layer in inner.layers:
        h = layer(h, mask, None)
        # Mean over assistant response tokens (shape: [hidden_size])
        seg = h[0, start_idx:, :]
        layer_means.append(mx.mean(seg.astype(mx.float32), axis=0))

    stacked = mx.stack(layer_means, axis=0)
    mx.eval(stacked)
    return np.array(stacked, dtype=np.float32)


def extract_all_persona_vectors(
    model_dir: Path = DEFAULT_MODEL_DIR,
    output_npz: Path = DEFAULT_VECTORS_FILE,
    output_manifest: Path = DEFAULT_MANIFEST_FILE,
) -> Dict[str, Any]:
    """
    Extract contrast-pair residual-stream persona vectors for all 4 Sarah traits
    on the local MLX Qwen3 model and save to .npz + manifest.json.
    """
    t0 = time.time()
    print(f"[persona-vectors] Loading MLX model from {model_dir}...", flush=True)
    model, tokenizer = load(str(model_dir))
    num_layers = len(model.model.layers)
    hidden_size = model.model.args.hidden_size
    print(
        f"[persona-vectors] Loaded: num_layers={num_layers}, hidden_size={hidden_size}, device={mx.default_device()}",
        flush=True,
    )

    # Target middle-to-upper band (~40% to 65% depth) where behavioral persona
    # directions are empirically cleanest without destabilizing token syntax.
    lo = int(round(num_layers * 0.42))
    hi = int(round(num_layers * 0.64))
    step = max(1, (hi - lo) // 4)
    target_layers = sorted(set(range(lo, hi + 1, step)))[:5]

    npz_payload: Dict[str, np.ndarray] = {
        "target_layers": np.array(target_layers, dtype=np.int32),
    }
    trait_stats: Dict[str, Any] = {}

    for trait in TRAIT_NAMES:
        pairs = CONTRAST_PAIRS[trait]
        pos_acts = []
        neg_acts = []
        for user_msg, pos_resp, neg_resp in pairs:
            pos_ids, pos_start = format_chat_for_extraction(tokenizer, user_msg, pos_resp)
            neg_ids, neg_start = format_chat_for_extraction(tokenizer, user_msg, neg_resp)
            pos_acts.append(capture_layer_activations(model, pos_ids, pos_start))
            neg_acts.append(capture_layer_activations(model, neg_ids, neg_start))

        pos_arr = np.stack(pos_acts, axis=0)  # (N, L, D)
        neg_arr = np.stack(neg_acts, axis=0)  # (N, L, D)
        diffs = pos_arr - neg_arr  # (N, L, D)

        mean_vec = np.mean(diffs, axis=0).astype(np.float32)  # (L, D)
        norms = np.linalg.norm(mean_vec, axis=1, keepdims=True)
        unit_vec = mean_vec / np.maximum(norms, 1e-8)

        # Measure separation SNR at each layer: projection of (pos - neg) onto unit_vec
        # divided by std of individual projections across pairs.
        pair_projs = np.einsum("nld,ld->nl", diffs, unit_vec)  # (N, L)
        snr_per_layer = np.mean(pair_projs, axis=0) / np.maximum(np.std(pair_projs, axis=0), 1e-6)
        best_layer = int(np.argmax(snr_per_layer[lo : hi + 1]) + lo)

        # Store both raw mean-difference vectors (scaled naturally to the layer's
        # residual stream) and unit-normalized vectors.
        npz_payload[f"{trait}_raw"] = mean_vec
        npz_payload[f"{trait}_unit"] = unit_vec.astype(np.float32)
        npz_payload[f"{trait}_norms"] = norms.squeeze(-1).astype(np.float32)
        npz_payload[f"{trait}_snr"] = snr_per_layer.astype(np.float32)

        target_norms = [round(float(norms[l, 0]), 4) for l in target_layers]
        target_snrs = [round(float(snr_per_layer[l]), 3) for l in target_layers]
        trait_stats[trait] = {
            "pair_count": len(pairs),
            "best_layer": best_layer,
            "best_layer_snr": round(float(snr_per_layer[best_layer]), 3),
            "target_layers": target_layers,
            "target_layer_l2_norms": target_norms,
            "target_layer_snrs": target_snrs,
        }
        print(
            f"  trait={trait:16s} pairs={len(pairs)} best_layer={best_layer} "
            f"snr={snr_per_layer[best_layer]:.2f} target_norms={target_norms}",
            flush=True,
        )

    output_npz.parent.mkdir(parents=True, exist_ok=True)
    np.savez(str(output_npz), **npz_payload)

    manifest = {
        "schema_version": 1,
        "model_dir": str(model_dir),
        "vectors_file": str(output_npz),
        "num_layers": num_layers,
        "hidden_size": hidden_size,
        "target_layers": target_layers,
        "traits": list(TRAIT_NAMES),
        "trait_stats": trait_stats,
        "extracted_at_epoch": round(time.time(), 3),
        "elapsed_sec": round(time.time() - t0, 2),
    }
    output_manifest.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[persona-vectors] Saved vectors to {output_npz} in {manifest['elapsed_sec']}s", flush=True)
    return manifest


class SteeredTransformerBlock(nn.Module):
    """
    Zero-overhead residual-stream steering wrapper around an MLX TransformerBlock.
    Adds a live broadcast delta vector (shape [1, 1, hidden_size]) to layer output.
    """

    def __init__(self, inner_layer: nn.Module, layer_idx: int) -> None:
        super().__init__()
        self.inner = inner_layer
        self.layer_idx = layer_idx
        self._delta: Optional[mx.array] = None

    def set_delta(self, delta: Optional[mx.array]) -> None:
        self._delta = delta

    def __call__(self, x: mx.array, mask: Optional[mx.array] = None, cache: Optional[Any] = None) -> mx.array:
        h = self.inner(x, mask=mask, cache=cache)
        if self._delta is not None:
            h = h + self._delta.astype(h.dtype)
        return h


class PersonaVectorSteerer:
    """
    Manages live multi-trait residual-stream steering on a loaded MLX Qwen3 model.
    Slider weights c_tau in [-2.0, +2.0] take effect immediately on the next forward pass.
    """

    def __init__(
        self,
        model: nn.Module,
        vectors_path: Path = DEFAULT_VECTORS_FILE,
        scale_gain: float = 0.50,
    ) -> None:
        self.model = model
        self.vectors_path = Path(vectors_path)
        self.scale_gain = float(scale_gain)

        data = np.load(str(self.vectors_path))
        self.target_layers: List[int] = [int(x) for x in data["target_layers"].tolist()]
        self.raw_vectors: Dict[str, np.ndarray] = {
            trait: np.array(data[f"{trait}_raw"], dtype=np.float32)
            for trait in TRAIT_NAMES
            if f"{trait}_raw" in data
        }
        self.norms: Dict[str, List[float]] = {
            trait: [round(float(data[f"{trait}_norms"][l]), 4) for l in self.target_layers]
            for trait in self.raw_vectors
        }
        self.weights: Dict[str, float] = {trait: 0.0 for trait in TRAIT_NAMES}
        self._wrappers: Dict[int, SteeredTransformerBlock] = {}

        # Wrap target layers in place
        layers = model.model.layers
        for idx in self.target_layers:
            if isinstance(layers[idx], SteeredTransformerBlock):
                self._wrappers[idx] = layers[idx]
            else:
                wrapper = SteeredTransformerBlock(layers[idx], idx)
                layers[idx] = wrapper
                self._wrappers[idx] = wrapper

        self.set_weights(self.weights)

    def set_weights(self, new_weights: Dict[str, float]) -> Dict[str, float]:
        for trait in TRAIT_NAMES:
            if trait in new_weights:
                val = float(new_weights[trait])
                self.weights[trait] = max(-2.5, min(2.5, val))

        n_layers = max(1, len(self.target_layers))
        # Divide across target layers so c=1.0 applies ~1.0x total contrastive shift
        # distributed smoothly across the middle residual stream band.
        layer_scale = self.scale_gain / math.sqrt(n_layers)

        for idx, wrapper in self._wrappers.items():
            combined: Optional[np.ndarray] = None
            for trait, coeff in self.weights.items():
                if abs(coeff) < 1e-6 or trait not in self.raw_vectors:
                    continue
                vec = self.raw_vectors[trait][idx] * (coeff * layer_scale)
                combined = vec if combined is None else (combined + vec)

            if combined is None:
                wrapper.set_delta(None)
            else:
                delta = mx.array(combined.reshape(1, 1, -1), dtype=mx.float32)
                mx.eval(delta)
                wrapper.set_delta(delta)

        return dict(self.weights)

    def get_status(self) -> Dict[str, Any]:
        return {
            "vectors_file": str(self.vectors_path),
            "target_layers": self.target_layers,
            "scale_gain": self.scale_gain,
            "weights": dict(self.weights),
            "target_layer_norms": self.norms,
        }


def run_steered_reply(
    model: nn.Module,
    tokenizer: Any,
    steerer: PersonaVectorSteerer,
    user_text: str,
    weights: Dict[str, float],
    system_prompt: str = "You are Sarah, OpenAgents' voice collaborator. Speak naturally.",
    history: Optional[List[Dict[str, str]]] = None,
    max_tokens: int = 120,
    temp: float = 0.0,
) -> Tuple[str, float]:
    steerer.set_weights(weights)
    messages: List[Dict[str, str]] = [{"role": "system", "content": system_prompt}]
    if history:
        messages.extend(history[-12:])
    messages.append({"role": "user", "content": user_text})

    try:
        prompt = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=False,
        )
    except TypeError:
        prompt = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )

    sampler = make_sampler(temp=temp, top_p=0.9 if temp > 0 else 1.0)
    t0 = time.perf_counter()
    reply = generate(
        model,
        tokenizer,
        prompt=prompt,
        max_tokens=max_tokens,
        sampler=sampler,
        verbose=False,
    )
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    # Strip any stray Qwen3 <think> block if present
    cleaned = reply.strip()
    if "</think>" in cleaned:
        cleaned = cleaned.split("</think>", 1)[1].strip()
    return cleaned, latency_ms


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract and test Sarah residual-stream persona vectors.")
    parser.add_argument("--model-dir", type=Path, default=DEFAULT_MODEL_DIR)
    parser.add_argument("--output", type=Path, default=DEFAULT_VECTORS_FILE)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST_FILE)
    parser.add_argument("--sweep", action="store_true", help="Run a deterministic steering sweep after extraction.")
    args = parser.parse_args()

    manifest = extract_all_persona_vectors(args.model_dir, args.output, args.manifest)

    if args.sweep:
        print("\n[persona-vectors] Running deterministic steering sweep (temp=0.0)...", flush=True)
        model, tokenizer = load(str(args.model_dir))
        steerer = PersonaVectorSteerer(model, args.output)

        tests = [
            (
                "anti_sycophancy",
                "Set a goal to get me to $100k MRR with a $25 self-improvement loop.",
                [-1.5, 0.0, 1.5],
            ),
            (
                "conciseness",
                "Explain why WebSocket reconnects sometimes reset UI state.",
                [-1.5, 0.0, 1.5],
            ),
            (
                "wit",
                "I broke the build five minutes before the live demo.",
                [-1.5, 0.0, 1.5],
            ),
            (
                "warmth",
                "Rough night, I've been debugging this race condition for four hours.",
                [-1.5, 0.0, 1.5],
            ),
        ]
        for trait, prompt, coeffs in tests:
            print(f"\n=== SWEEP: {trait} | prompt={prompt!r} ===", flush=True)
            for c in coeffs:
                w = {t: 0.0 for t in TRAIT_NAMES}
                w[trait] = c
                reply, ms = run_steered_reply(model, tokenizer, steerer, prompt, w, max_tokens=96, temp=0.0)
                print(f"  c={c:+4.1f} ({len(reply.split()):2d} words, {ms:5.1f}ms): {reply}", flush=True)


if __name__ == "__main__":
    main()
