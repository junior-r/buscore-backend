"""BusCore ml-worker: CPU-only chunking, embeddings and reranking (proposal §5.2, §5.5).

Stateless compute behind `X-Internal-Token`: it never writes to Postgres and never consumes
queues. The API decides what to chunk/embed and stores the results.
"""

from __future__ import annotations

import hmac
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, model_validator

from .chunking import Segment, chunk_segments
from .models import BgeM3Embedder, BgeReranker, Embedder, Reranker
from .settings import Settings
from .tts import PiperSynthesizer, Synthesizer, TtsUnavailable


def create_app(
    settings: Settings | None = None,
    embedder: Embedder | None = None,
    reranker: Reranker | None = None,
    synthesizer: Synthesizer | None = None,
) -> FastAPI:
    cfg = settings or Settings()
    app = FastAPI(title="buscore-ml-worker", version="0.3.0")
    app.state.settings = cfg
    app.state.embedder = embedder or BgeM3Embedder(cfg)
    app.state.reranker = reranker or (BgeReranker(cfg) if cfg.reranker_enabled else None)
    app.state.synthesizer = synthesizer or PiperSynthesizer(cfg)

    def require_internal_token(x_internal_token: Annotated[str | None, Header()] = None) -> None:
        expected = cfg.internal_token()
        if not expected or not x_internal_token or not hmac.compare_digest(x_internal_token, expected):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "missing or invalid internal token")

    @app.exception_handler(HTTPException)
    async def problem(_: Request, exc: HTTPException) -> JSONResponse:
        code = exc.detail if isinstance(exc.detail, str) and exc.detail.isupper() else "ERROR"
        return JSONResponse(
            {"type": "about:blank", "title": str(exc.detail), "status": exc.status_code, "code": code},
            status_code=exc.status_code,
            media_type="application/problem+json",
        )

    @app.get("/healthz", response_model=Health)
    def healthz() -> Health:
        return Health(
            status="ok",
            service="ml-worker",
            device="cpu",
            embedding_model=cfg.embedding_model,
            embedding_model_tag=cfg.embedding_model_tag,
            embedding_dim=cfg.embedding_dim,
            embedding_loaded=app.state.embedder.loaded,
            reranker_enabled=app.state.reranker is not None,
            tts_available=app.state.synthesizer.available,
            tts_voice=cfg.tts_voice,
        )

    guarded = [Depends(require_internal_token)]

    @app.post("/v1/chunk", dependencies=guarded, response_model=ChunkResponse)
    def chunk(body: ChunkRequest) -> ChunkResponse:
        segments = [Segment(s.idx, s.start_ms, s.end_ms, s.text, s.speaker) for s in body.segments]
        chunks = chunk_segments(
            segments,
            app.state.embedder.count_tokens,
            target_tokens=body.target_tokens,
            max_tokens=body.max_tokens,
            overlap_ratio=body.overlap_ratio,
        )
        return ChunkResponse(
            chunks=[
                ChunkOut(
                    segment_from=c.segment_from,
                    segment_to=c.segment_to,
                    start_ms=c.start_ms,
                    end_ms=c.end_ms,
                    speaker=c.speaker,
                    text=c.text,
                    token_count=c.token_count,
                    oversize=c.oversize,
                )
                for c in chunks
            ]
        )

    @app.post("/v1/embed", dependencies=guarded, response_model=EmbedResponse)
    def embed(body: EmbedRequest) -> EmbedResponse:
        if len(body.texts) > cfg.max_texts:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "TOO_MANY_TEXTS")
        if any(len(t) > cfg.max_text_chars for t in body.texts):
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "TEXT_TOO_LONG")
        vectors = app.state.embedder.embed(body.texts, body.purpose)
        if any(len(v) != cfg.embedding_dim for v in vectors):
            raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "DIMENSION_MISMATCH")
        return EmbedResponse(model=cfg.embedding_model_tag, dim=cfg.embedding_dim, vectors=vectors)

    @app.post("/v1/rerank", dependencies=guarded, response_model=RerankResponse)
    def rerank(body: RerankRequest) -> RerankResponse:
        reranker: Reranker | None = app.state.reranker
        if reranker is None:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "RERANKER_DISABLED")
        scores = reranker.score(body.query, [d.text for d in body.docs])
        ranked = sorted(zip(body.docs, scores, strict=True), key=lambda p: p[1], reverse=True)[: body.top_k]
        return RerankResponse(model=cfg.reranker_model, results=[Ranked(id=d.id, score=s) for d, s in ranked])

    @app.post(
        "/v1/tts",
        dependencies=guarded,
        response_class=Response,
        responses={200: {"content": {"audio/wav": {}}}},
    )
    def tts(body: TtsRequest) -> Response:
        text = " ".join(body.text.split())
        if not text:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "TEXT_EMPTY")
        if len(text) > cfg.tts_max_chars:
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "TEXT_TOO_LONG")
        try:
            audio = app.state.synthesizer.synthesize(text)
        except TtsUnavailable as error:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "TTS_UNAVAILABLE") from error
        return Response(content=audio, media_type="audio/wav")

    return app


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=5_000)


class Health(BaseModel):
    status: Literal["ok"]
    service: Literal["ml-worker"]
    device: Literal["cpu"]
    embedding_model: str
    embedding_model_tag: str
    embedding_dim: int
    embedding_loaded: bool
    reranker_enabled: bool
    tts_available: bool
    tts_voice: str


class SegmentIn(BaseModel):
    idx: int = Field(ge=0)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    text: str = Field(max_length=20_000)
    speaker: str | None = Field(default=None, max_length=64)


class ChunkRequest(BaseModel):
    segments: list[SegmentIn] = Field(max_length=20_000)
    target_tokens: int = Field(default=400, ge=32, le=2048)
    max_tokens: int = Field(default=500, ge=32, le=4096)
    overlap_ratio: float = Field(default=0.15, ge=0, lt=0.5)

    @model_validator(mode="after")
    def target_within_max(self) -> ChunkRequest:
        if self.target_tokens > self.max_tokens:
            raise ValueError("target_tokens must be <= max_tokens")
        return self


class ChunkOut(BaseModel):
    segment_from: int
    segment_to: int
    start_ms: int
    end_ms: int
    speaker: str | None
    text: str
    token_count: int
    oversize: bool


class ChunkResponse(BaseModel):
    chunks: list[ChunkOut]


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1)
    purpose: Literal["document", "query"] = "document"


class EmbedResponse(BaseModel):
    model: str
    dim: int
    vectors: list[list[float]]


class RerankDoc(BaseModel):
    id: str = Field(max_length=64)
    text: str = Field(max_length=20_000)


class RerankRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2_000)
    docs: list[RerankDoc] = Field(min_length=1, max_length=100)
    top_k: int = Field(default=10, ge=1, le=100)


class Ranked(BaseModel):
    id: str
    score: float


class RerankResponse(BaseModel):
    model: str
    results: list[Ranked]


app = create_app()
