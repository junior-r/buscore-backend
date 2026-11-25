# Phase 3 benchmarks: CPU reranker

Date: 2026-11-23. Host: i9-12900KF (24 threads), 31 GB RAM. GPU belongs to Avra.
Script: `workers/ml-worker/scripts/bench_reranker.py`, run with `CUDA_VISIBLE_DEVICES=""` and the
CPU-only torch wheel (`2.15.0+cpu`, from the PyTorch CPU index: it cannot allocate GPU memory).

| Metric | Value |
|---|---|
| Model | `BAAI/bge-reranker-v2-m3` (Apache-2.0), `CrossEncoder`, `max_length=512` |
| Pair size | 364 tokens (Spanish/English electronics passage + question) |
| Threads | 8 |
| Load | 32.7 s (first run includes the ~2.3 GB download) |
| Rerank top 10 | p50 **2.8 s**, p95 2.8 s |
| Rerank top 30 | p50 8.4 s, p95 8.9 s |
| Rerank top 50 | p50 15.3 s, p95 18.0 s |
| Peak RSS | 2.5 GB |
| GPU memory (nvidia-smi, whole card) | 1665 MiB before, 1838 MiB after: other processes (Avra, Ollama); the benchmark process has no CUDA |

**Conclusion.** The proposal estimated 0.5–1.5 s for top 50; the real cost on CPU is ~10× that.
Decisions:

- `SEARCH_RERANK=false` stays the default; interactive search uses RRF only (bge-m3 query
  embedding ≈ 44 ms, Phase 0).
- When enabled, only the fused **top 10** is reranked (~2.8 s); the rest keeps its RRF order.
- The ml-worker only loads the reranker with `RERANKER_ENABLED=true`. It adds ~2.5 GB RSS to
  bge-m3's 4.4 GB, which exceeds the compose `mem_limit: 6g`: raise it to `8g` before enabling.
- Cheaper options if reranking becomes necessary: `max_length=256`, ONNX/int8, or rerank in the
  background for Q&A context selection (Phase 6) where seconds are acceptable.
