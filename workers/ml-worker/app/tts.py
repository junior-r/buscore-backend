"""CPU text-to-speech with Piper, run as a separate process.

Piper (`piper-tts`) is GPL-3.0-or-later: this worker never imports it, it only runs
`python -m piper` and reads the WAV it writes (an aggregate, not a derived work). CPU only:
the `--cuda` flag is never passed, so Avra keeps the GPU.
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Protocol

from .settings import Settings


class TtsUnavailable(Exception):
    """No voice model, or the synthesizer failed: the client falls back to system TTS."""


class Synthesizer(Protocol):
    @property
    def available(self) -> bool: ...

    def synthesize(self, text: str) -> bytes: ...


class PiperSynthesizer:
    def __init__(self, settings: Settings) -> None:
        self._model = settings.tts_voice_dir / f"{settings.tts_voice}.onnx"
        self._timeout = settings.tts_timeout_s

    @property
    def available(self) -> bool:
        return self._model.is_file() and Path(f"{self._model}.json").is_file()

    def synthesize(self, text: str) -> bytes:
        if not self.available:
            raise TtsUnavailable(f"voice model missing: {self._model.name}")
        with tempfile.TemporaryDirectory(prefix="tts-") as tmp:
            out = Path(tmp) / "speech.wav"
            try:
                subprocess.run(  # fixed argv, no shell, text on stdin
                    [sys.executable, "-m", "piper", "-m", str(self._model), "-f", str(out)],
                    input=text.encode("utf-8"),
                    capture_output=True,
                    timeout=self._timeout,
                    check=True,
                    env={"PATH": "/usr/bin:/bin", "CUDA_VISIBLE_DEVICES": ""},
                )
            except (subprocess.SubprocessError, OSError) as error:
                raise TtsUnavailable(f"piper failed: {type(error).__name__}") from error
            data = out.read_bytes()
        if not data.startswith(b"RIFF"):
            raise TtsUnavailable("piper produced no WAV")
        return data
