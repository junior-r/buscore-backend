from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Validated worker configuration. The worker is CPU-only by design (GPU belongs to Avra)."""

    embedding_model: str = "BAAI/bge-m3"
    embedding_dim: int = 1024
    # Reported to the API and stored per chunk (re-embedding needs to know the producer).
    embedding_model_tag: str = "bge-m3@ml-worker-cpu"
    reranker_model: str = "BAAI/bge-reranker-v2-m3"
    # The reranker costs ~2 GB RSS more; off unless the owner enables it (proposal §5.2).
    reranker_enabled: bool = False
    torch_threads: int = Field(default=8, ge=1, le=64)
    # Batch size for document embeddings (memory vs throughput, measured in the Phase 0 spike).
    embed_batch: int = Field(default=16, ge=1, le=128)
    max_texts: int = Field(default=64, ge=1, le=512)
    max_text_chars: int = Field(default=20_000, ge=100)
    # Piper voice (Apache-2.0 es_MX-claude-high, natural Mexican Spanish); `<tts_voice_dir>/<tts_voice>.onnx` + `.onnx.json`.
    tts_voice_dir: Path = Path("/models/piper")
    tts_voice: str = "es_MX-claude-high"
    tts_max_chars: int = Field(default=600, ge=10, le=5000)
    tts_timeout_s: float = Field(default=30, gt=0)
    internal_token_file: Path | None = None
    cuda_visible_devices: str = Field(default="", alias="CUDA_VISIBLE_DEVICES")

    @field_validator("cuda_visible_devices")
    @classmethod
    def gpu_must_be_hidden(cls, v: str) -> str:
        if v.strip() not in ("", "-1"):
            raise ValueError(
                "ml-worker is CPU-only: CUDA_VISIBLE_DEVICES must be empty (GPU belongs to Avra)"
            )
        return v

    def internal_token(self) -> str | None:
        if self.internal_token_file is None:
            return None
        value = self.internal_token_file.read_text(encoding="utf-8").strip()
        return value or None
