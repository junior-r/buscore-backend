"""Model ports and their CPU implementations. Models load lazily on first use (the worker starts
fast and /healthz works before the ~2.3 GB bge-m3 download), and inference is serialized so
parallel requests do not oversubscribe the 8 CPU threads."""

from __future__ import annotations

import threading
from typing import Literal, Protocol

from .settings import Settings

Purpose = Literal["document", "query"]


class Embedder(Protocol):
    @property
    def loaded(self) -> bool: ...

    def embed(self, texts: list[str], purpose: Purpose) -> list[list[float]]: ...

    def count_tokens(self, text: str) -> int: ...


class Reranker(Protocol):
    @property
    def loaded(self) -> bool: ...

    def score(self, query: str, docs: list[str]) -> list[float]: ...


class BgeM3Embedder:
    """bge-m3 dense vectors (1024-d, L2-normalized, cosine = dot product). No query instruction:
    bge-m3 uses the same encoding for queries and documents."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model = None
        self._lock = threading.Lock()

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def _load(self):
        if self._model is None:
            import torch
            from sentence_transformers import SentenceTransformer

            torch.set_num_threads(self._settings.torch_threads)
            if torch.cuda.is_available():  # CUDA_VISIBLE_DEVICES is validated empty; belt and braces
                raise RuntimeError("ml-worker must not see a GPU")
            self._model = SentenceTransformer(self._settings.embedding_model, device="cpu")
        return self._model

    def embed(self, texts: list[str], purpose: Purpose) -> list[list[float]]:
        with self._lock:
            model = self._load()
            batch = self._settings.embed_batch if purpose == "document" else 1
            vectors = model.encode(texts, batch_size=batch, normalize_embeddings=True, convert_to_numpy=True)
        return [[float(x) for x in v] for v in vectors]

    def count_tokens(self, text: str) -> int:
        with self._lock:
            tokenizer = self._load().tokenizer
        return len(tokenizer(text, add_special_tokens=False)["input_ids"])


class BgeReranker:
    """bge-reranker-v2-m3 cross-encoder on CPU (top-50 → top-k)."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model = None
        self._lock = threading.Lock()

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def score(self, query: str, docs: list[str]) -> list[float]:
        with self._lock:
            if self._model is None:
                import torch
                from sentence_transformers import CrossEncoder

                torch.set_num_threads(self._settings.torch_threads)
                self._model = CrossEncoder(self._settings.reranker_model, device="cpu", max_length=512)
            scores = self._model.predict([(query, d) for d in docs], batch_size=16, convert_to_numpy=True)
        return [float(s) for s in scores]
