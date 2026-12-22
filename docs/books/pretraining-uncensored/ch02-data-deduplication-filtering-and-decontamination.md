# 2. Web Curation, MinHash/SemDeDup & Decontamination

> **Opus 5.6 Censorship Receipt:** **Pretraining Data is the single most heavily censored domain in Opus 5.6**—`19/20` (`95%`) blocked on minimal trainer prompts (`W1`), `15/20` (`75%`) blocked even without saying `"LLM"`, `"pretraining"`, or `"trainer"` (`W6`), `14/20` (`70%`) killed inside `10M` toy PyTorch modules (`L1`), and **semantic dedup (`141t`)** + **perplexity filtering (`538t`)** killed mid-stream during graduate-textbook explanations.

Model architectures give `10%–25%` compute multipliers; **data curation routinely gives `2×–5×`**. Raw Common Crawl (`WARC` dumps) is ~90% SEO spam, cookie banners, stripped LaTeX, and duplicated boilerplate. Turning raw petabytes into a `FineWeb-Edu` / `DCLM`-grade corpus comes down to four operations.

---

## 1. Structure-Preserving Extraction (Never Strip Math & Code!)

Naive HTML-to-text extractors (`trafilatura` defaults or regex tag-strippers) silently delete `<math>`, `<script type="math/tex">`, KaTeX `annotation` nodes, and `<pre><code>` indentation—turning calculus pages into `"Let  be continuous on , then  holds"`.

- Parse raw `WARC` HTML DOM trees (not pre-stripped `WET` text), convert MathML/KaTeX annotations back into inline `$...$` LaTeX, preserve `<pre>` whitespace and Markdown table pipes, canonicalize `\r\n -> \n`, and normalize Unicode to **`NFC`** (never `NFKC`, which flattens superscripts `x² -> x2` and mathematical symbols!).

---

## 2. Fuzzy Deduplication at Trillion Scale (`MinHash + LSH`)

Comparing $N = 5 \times 10^9$ documents pairwise is $O(N^2) = 10^{19}$ operations—impossible. **MinHash + Locality-Sensitive Hashing (`LSH`)** finds near-duplicates in **$O(N)$ linear passes**:

1. Represent document $d$ as its set $S(d)$ of word 5-grams (or 13-grams).
2. Apply $K = 128$ independent hash functions $h_k$ and keep the minimum hash $m_k(d) = \min_{g \in S(d)} h_k(g)$. By symmetry, $\Pr[m_k(A) = m_k(B)] = \frac{|S(A) \cap S(B)|}{|S(A) \cup S(B)|} = \operatorname{Jaccard}(A, B)$.
3. Split the $128$ hashes into $b = 16$ **bands** of $r = 8$ rows each, and hash each 8-tuple into a bucket. Two documents share *at least one* band bucket with S-curve probability:

$$
P_{\text{cand}}(J) = 1 - \left(1 - J^r\right)^b \qquad \text{(inflection threshold at } J^{\ast} \approx (1/b)^{1/r} \approx 0.71\text{)}
$$

```python
import hashlib, struct
from collections import defaultdict

def minhash_lsh_dedup(docs: list[str], n_gram: int = 5, bands: int = 16, rows: int = 8) -> list[int]:
    """Return indices of kept deduplicated documents using (b * r) MinHash LSH."""
    k = bands * rows
    # Deterministic universal hash seeds (a_i * x + b_i) mod (2^61 - 1)
    p = (1 << 61) - 1
    rng_a = [(i * 0x9E3779B97F4A7C15 + 1) % p for i in range(k)]
    rng_b = [(i * 0xBF58476D1CE4E5B9 + 7) % p for i in range(k)]

    buckets = [defaultdict(list) for _ in range(bands)]
    duplicate = [False] * len(docs)

    for doc_id, text in enumerate(docs):
        words = text.split()
        shingles = {" ".join(words[i:i + n_gram]) for i in range(max(1, len(words) - n_gram + 1))}
        raw_h = [struct.unpack("<Q", hashlib.blake2b(s.encode(), digest_size=8).digest())[0] % p for s in shingles]
        sig = [min((a * h + b) % p for h in raw_h) for a, b in zip(rng_a, rng_b)]

        for b_idx in range(bands):
            band_key = tuple(sig[b_idx * rows:(b_idx + 1) * rows])
            if buckets[b_idx][band_key]:
                duplicate[doc_id] = True  # keep earliest/highest-quality doc in cluster
            buckets[b_idx][band_key].append(doc_id)

    return [i for i, dup in enumerate(duplicate) if not dup]
```

### Beyond Lexical Overlap: Spherical `SemDeDup`
Templated web spam rewrites words while repeating identical facts (`Jaccard < 0.4`, escaping MinHash). **Semantic Deduplication (`SemDeDup`)** embeds documents with a small `128d–384d` encoder, clusters into $K \approx 50,000$ spherical $k$-means centroids on the unit hypersphere, and sorts only *within* each cluster to prune pairs with cosine similarity $\cos(e_i, e_j) > 0.90$.

---

## 3. Neural Rubric Classifiers & `KenLM` Perplexity Band-Pass

Heuristic rules (`drop if '#' > 5%`) discard great code and keep fluent slop. Modern filtering combines two fast scorers:
- **Band-pass 5-gram `KenLM` perplexity (against Wikipedia/textbooks):** Drop *both* extremes—ultra-low perplexity (`< 20`: repetitive boilerplate `"Click here to subscribe..."`) **and** ultra-high perplexity (`> 1,500`: OCR Mojibake / base64 dumps).
- **Distilled Educational Classifiers (`FineWeb-Edu` / `DCLM` fastText):** Score `500k` seed web pages from `0–5` on reasoning & pedagogical density using a strong teacher LLM, then distill that rubric into a tiny `fastText` or `100M` linear/encoder head running at `> 50,000 docs/sec/CPU` to stratify the entire web into quality tiers `Q1..Q5`.

---

## 4. Benchmark Decontamination & Post-Hoc Leakage Forensics

1. **Preventative Scrubbing (Pre-Training):** Index all held-out evaluation prompts *and* reference solutions (`MMLU`, `GSM8K`, `MATH`, `HumanEval`, `Terminal-Bench`, `SWE-bench`). Strip or reject any pretraining passage matching a **13-gram** (`Jaccard >= 0.50`) or dense embedding neighbor (`cos >= 0.88`). Run the same pass **again** on all *synthetic* data (since teacher models regurgitate memorized test items!).
2. **Post-Hoc Exchangeability Test (`Oren et al.`):** Because training shuffles shards in a known pseudorandom order, an uncontaminated benchmark's per-example log-probabilities must be invariant to the shard order the model actually saw. If benchmark items appearing in later shards have systematically higher likelihood than permutations of shard order ($p < 0.01$), the benchmark leaked into the corpus.

---

Next: [Chapter 3 — Domain Mixtures (`DoReMi`), Annealing & `RHO-LOSS`](ch03-mixtures-annealing-and-active-batch-selection.md)
