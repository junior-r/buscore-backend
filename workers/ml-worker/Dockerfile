FROM python:3.12-slim@sha256:191083cdf6c7bda8c76158983163ead5d5cf7b77cf3033e805bb0f5296f51b4b
COPY --from=ghcr.io/astral-sh/uv:0.13@sha256:a3ea1357342c1a4bf9a0c53a3deb1b55379aefa037338d8113d5771efa01774f /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy \
    CUDA_VISIBLE_DEVICES="" \
    HF_HOME=/models
WORKDIR /app
COPY pyproject.toml uv.lock* ./
# CPU-only torch from the PyTorch CPU index: no CUDA libraries in the image.
RUN uv sync --no-dev --extra ml --extra tts --no-install-project
COPY app ./app
RUN useradd -u 1000 -m app && mkdir -p /models && chown app /models
USER 1000
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
