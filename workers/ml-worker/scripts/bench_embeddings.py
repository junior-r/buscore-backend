"""Phase 0 spike: measure bge-m3 dense embeddings on CPU only.

Run (GPU hidden on purpose, BusCore reserves 0 GB VRAM):
    CUDA_VISIBLE_DEVICES="" uv run --python 3.12 --no-project \
        --with "sentence-transformers>=3" --with torch \
        --index https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match \
        scripts/bench_embeddings.py --threads 8

Prints JSON with load time, peak RSS, throughput and the embedding dimension.
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import time

SAMPLE = (
    "En la fase VCORE el controlador PWM conmuta el MOSFET high-side y el low-side; "
    "si PP3V3_S5 no aparece, revisa SLP_S3# y el regulador de 3.3 V antes de cambiar la bobina. "
    "The gate drive voltage must exceed the threshold Vgs(th) so the channel resistance RDS(on) "
    "stays low; a shorted capacitor on the rail pulls the voltage down to a few millivolts. "
)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--chunks", type=int, default=64)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--model", default="BAAI/bge-m3")
    args = parser.parse_args()

    import torch

    torch.set_num_threads(args.threads)
    assert not torch.cuda.is_available(), "GPU must be hidden: set CUDA_VISIBLE_DEVICES=''"

    from sentence_transformers import SentenceTransformer

    t0 = time.perf_counter()
    model = SentenceTransformer(args.model, device="cpu")
    load_s = time.perf_counter() - t0

    # ~350-token chunks, close to the planned chunk size.
    chunks = [f"[{i}] " + SAMPLE * 3 for i in range(args.chunks)]
    tokens = len(model.tokenizer(chunks[0])["input_ids"])

    model.encode(chunks[:2], batch_size=2, normalize_embeddings=True)  # warm-up
    t1 = time.perf_counter()
    emb = model.encode(chunks, batch_size=args.batch, normalize_embeddings=True)
    enc_s = time.perf_counter() - t1

    t2 = time.perf_counter()
    model.encode(["¿Qué voltaje tiene PP3V3_S5 en estado S5?"], normalize_embeddings=True)
    query_ms = (time.perf_counter() - t2) * 1000

    print(
        json.dumps(
            {
                "model": args.model,
                "device": "cpu",
                "threads": args.threads,
                "torch": torch.__version__,
                "dim": int(emb.shape[1]),
                "tokens_per_chunk": tokens,
                "chunks": args.chunks,
                "load_s": round(load_s, 1),
                "encode_s": round(enc_s, 2),
                "chunks_per_s": round(args.chunks / enc_s, 2),
                "single_query_ms": round(query_ms, 1),
                "peak_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
                "cuda_visible_devices": os.environ.get("CUDA_VISIBLE_DEVICES"),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
