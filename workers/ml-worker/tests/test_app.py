from itertools import pairwise
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.chunking import Segment, chunk_segments
from app.main import create_app
from app.settings import Settings

TOKEN = "internal-test-token"


class FakeEmbedder:
    """Word-count tokenizer and deterministic 1024-d vectors (no model download in tests)."""

    loaded = True

    def __init__(self, dim: int = 1024) -> None:
        self.dim = dim
        self.calls: list[tuple[list[str], str]] = []

    def embed(self, texts: list[str], purpose: str) -> list[list[float]]:
        self.calls.append((texts, purpose))
        return [[float(len(t) % 7)] + [0.0] * (self.dim - 1) for t in texts]

    def count_tokens(self, text: str) -> int:
        return len(text.split())


class FakeReranker:
    loaded = True

    def score(self, query: str, docs: list[str]) -> list[float]:
        return [float(sum(w in d for w in query.split())) for d in docs]


@pytest.fixture
def token_file(tmp_path: Path) -> Path:
    path = tmp_path / "token"
    path.write_text(TOKEN)
    return path


def client(token_file: Path, reranker: object | None = None, dim: int = 1024) -> TestClient:
    settings = Settings(internal_token_file=token_file)
    return TestClient(create_app(settings, FakeEmbedder(dim), reranker))  # type: ignore[arg-type]


H = {"X-Internal-Token": TOKEN}


def test_health_reports_cpu(token_file: Path) -> None:
    body = client(token_file).get("/healthz").json()
    assert body["device"] == "cpu"
    assert body["embedding_dim"] == 1024
    assert body["reranker_enabled"] is False


def test_v1_requires_internal_token(token_file: Path) -> None:
    c = client(token_file)
    assert c.post("/v1/embed", json={"texts": ["x"]}).status_code == 401
    assert (
        c.post("/v1/embed", json={"texts": ["x"]}, headers={"X-Internal-Token": "wrong"}).status_code == 401
    )


def test_gpu_must_stay_hidden(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    with pytest.raises(ValidationError):
        Settings()


def test_embed_returns_model_tag_and_vectors(token_file: Path) -> None:
    body = (
        client(token_file)
        .post("/v1/embed", json={"texts": ["a", "bb"], "purpose": "query"}, headers=H)
        .json()
    )
    assert body["model"] == "bge-m3@ml-worker-cpu"
    assert len(body["vectors"]) == 2 and len(body["vectors"][0]) == 1024


def test_embed_rejects_wrong_dimension_and_too_many_texts(token_file: Path) -> None:
    assert client(token_file, dim=8).post("/v1/embed", json={"texts": ["a"]}, headers=H).status_code == 500
    res = client(token_file).post("/v1/embed", json={"texts": ["a"] * 65}, headers=H)
    assert res.status_code == 413 and res.json()["code"] == "TOO_MANY_TEXTS"


def test_rerank_is_disabled_by_default(token_file: Path) -> None:
    res = client(token_file).post(
        "/v1/rerank", json={"query": "q", "docs": [{"id": "1", "text": "t"}]}, headers=H
    )
    assert res.status_code == 503 and res.json()["code"] == "RERANKER_DISABLED"


def test_rerank_orders_by_score(token_file: Path) -> None:
    docs = [{"id": "a", "text": "nada"}, {"id": "b", "text": "fase del VRM"}, {"id": "c", "text": "fase"}]
    body = (
        client(token_file, FakeReranker())
        .post("/v1/rerank", json={"query": "fase VRM", "docs": docs, "top_k": 2}, headers=H)
        .json()
    )
    assert [r["id"] for r in body["results"]] == ["b", "c"]


def test_chunk_endpoint(token_file: Path) -> None:
    segments = [
        {"idx": i, "start_ms": i * 1000, "end_ms": i * 1000 + 900, "text": "uno dos tres cuatro"}
        for i in range(10)
    ]
    body = (
        client(token_file)
        .post("/v1/chunk", json={"segments": segments, "target_tokens": 32, "max_tokens": 40}, headers=H)
        .json()
    )
    assert body["chunks"][0]["segment_from"] == 0
    assert body["chunks"][-1]["segment_to"] == 9


def seg(i: int, words: int, speaker: str | None = "SPEAKER_00") -> Segment:
    return Segment(i, i * 1000, i * 1000 + 900, " ".join(["w"] * words), speaker)


def words(text: str) -> int:
    return len(text.split())


def test_chunks_never_split_segments_and_cover_everything() -> None:
    segments = [seg(i, 30) for i in range(40)]
    chunks = chunk_segments(segments, words, target_tokens=100, max_tokens=130, overlap_ratio=0.15)
    covered = {i for c in chunks for i in range(c.segment_from, c.segment_to + 1)}
    assert covered == set(range(40))
    assert all(c.token_count <= 130 for c in chunks)
    # Chunks keep segment timestamps.
    assert chunks[0].start_ms == 0 and chunks[-1].end_ms == 39_900


def test_overlap_repeats_trailing_segments_and_always_advances() -> None:
    segments = [seg(i, 10) for i in range(20)]
    chunks = chunk_segments(segments, words, target_tokens=50, max_tokens=60, overlap_ratio=0.2)
    for prev, nxt in pairwise(chunks):
        assert nxt.segment_from <= prev.segment_to  # overlap
        assert nxt.segment_from > prev.segment_from  # progress
        assert prev.segment_to - nxt.segment_from + 1 == 1  # 20 % of 50 tokens = one 10-token segment


def test_oversize_segment_is_kept_whole() -> None:
    chunks = chunk_segments([seg(0, 5), seg(1, 900), seg(2, 5)], words, target_tokens=100, max_tokens=120)
    big = [c for c in chunks if c.oversize]
    assert len(big) == 1 and big[0].segment_from == big[0].segment_to == 1


def test_speaker_only_when_dominant_and_blank_segments_skipped() -> None:
    mixed = [seg(0, 10, "A"), seg(1, 10, "B")]
    assert chunk_segments(mixed, words, 100, 120)[0].speaker is None
    assert (
        chunk_segments([seg(0, 10, "A"), seg(1, 10, "A"), seg(2, 10, "B")], words, 100, 120)[0].speaker == "A"
    )
    assert chunk_segments([Segment(0, 0, 1, "   ")], words) == []


class FakeSynth:
    def __init__(self, available: bool = True) -> None:
        self.available = available
        self.texts: list[str] = []

    def synthesize(self, text: str) -> bytes:
        from app.tts import TtsUnavailable

        if not self.available:
            raise TtsUnavailable("no voice")
        self.texts.append(text)
        return b"RIFF....WAVEfmt "


def tts_client(token_file: Path, synth: FakeSynth) -> TestClient:
    return TestClient(create_app(Settings(internal_token_file=token_file), FakeEmbedder(), None, synth))  # type: ignore[arg-type]


def test_tts_returns_wav_and_normalizes_whitespace(token_file: Path) -> None:
    synth = FakeSynth()
    res = tts_client(token_file, synth).post("/v1/tts", json={"text": "  Hola\n  mundo "}, headers=H)
    assert res.status_code == 200 and res.headers["content-type"] == "audio/wav"
    assert res.content.startswith(b"RIFF") and synth.texts == ["Hola mundo"]


def test_tts_limits_and_unavailable_voice(token_file: Path) -> None:
    assert (
        tts_client(token_file, FakeSynth()).post("/v1/tts", json={"text": "x" * 601}, headers=H).status_code
        == 413
    )
    res = tts_client(token_file, FakeSynth(available=False)).post("/v1/tts", json={"text": "hola"}, headers=H)
    assert res.status_code == 503 and res.json()["code"] == "TTS_UNAVAILABLE"
    assert client(token_file).post("/v1/tts", json={"text": "hola"}).status_code == 401
