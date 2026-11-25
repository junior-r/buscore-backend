FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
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
