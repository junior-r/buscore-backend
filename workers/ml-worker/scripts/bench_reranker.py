"""Phase 3: measure bge-reranker-v2-m3 on CPU only (search rerank of the fused top results).

Run (GPU hidden on purpose, BusCore reserves 0 GB VRAM):
    cd workers/ml-worker && CUDA_VISIBLE_DEVICES="" uv run --frozen python scripts/bench_reranker.py

Prints JSON: load time, peak RSS, and p50/p95 latency for reranking 10/30/50 passages of ~400 tokens.
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import statistics
import time

QUERY = "¿qué habilita el VCORE cuando la placa enciende?"
PASSAGE = (
    "El controlador PWM habilita las fases del VRM cuando recibe VR_EN; el MOSFET del lado alto "
    "conmuta y la bobina entrega VCORE a la CPU. Si PP3V3_S5 no aparece, revisa SLP_S3# y el "
    "regulador de 3.3 V antes de cambiar el IRF3205. The gate drive voltage must exceed Vgs(th) so "
    "RDS(on) stays low; a shorted capacitor pulls the rail down to a few millivolts. "
)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--model", default="BAAI/bge-reranker-v2-m3")
    parser.add_argument("--runs", type=int, default=5)
    args = parser.parse_args()

    import torch

    torch.set_num_threads(args.threads)
    assert not torch.cuda.is_available(), "GPU must be hidden: set CUDA_VISIBLE_DEVICES=''"
    from sentence_transformers import CrossEncoder

    t0 = time.perf_counter()
    model = CrossEncoder(args.model, device="cpu", max_length=512)
    load_s = time.perf_counter() - t0
    docs = [f"[{i}] " + PASSAGE * 3 for i in range(50)]
    tokens = len(model.tokenizer(QUERY, docs[0])["input_ids"])
    model.predict([(QUERY, d) for d in docs[:2]])  # warm-up

    latency: dict[str, dict[str, float]] = {}
    for n in (10, 30, 50):
        samples = []
        for _ in range(args.runs):
            t = time.perf_counter()
            model.predict([(QUERY, d) for d in docs[:n]], batch_size=16)
            samples.append((time.perf_counter() - t) * 1000)
        samples.sort()
        latency[f"top{n}"] = {
            "p50_ms": round(statistics.median(samples)),
            "p95_ms": round(samples[min(len(samples) - 1, int(len(samples) * 0.95))]),
        }

    print(
        json.dumps(
            {
                "model": args.model,
                "device": "cpu",
                "threads": args.threads,
                "torch": torch.__version__,
                "tokens_per_pair": tokens,
                "load_s": round(load_s, 1),
                "latency": latency,
                "peak_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
                "cuda_visible_devices": os.environ.get("CUDA_VISIBLE_DEVICES"),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
