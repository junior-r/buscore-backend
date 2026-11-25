# Build context: backend/workers
FROM golang:1.26-alpine@sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal ./internal
COPY llm-cli-bridge ./llm-cli-bridge
RUN go test ./llm-cli-bridge/... \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/llm-cli-bridge ./llm-cli-bridge

FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
# Pinned to the version verified in docs/phase0-spike.md. Bump only after re-running the spike.
ARG CLAUDE_CODE_VERSION=2.1.331
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force
COPY --from=build /out/llm-cli-bridge /usr/local/bin/llm-cli-bridge
# No ANTHROPIC_* variables, ever. The bridge exits if one is present.
ENV CLAUDE_CLI_AUTH_MODE=subscription \
    DISABLE_AUTOUPDATER=1 \
    HOME=/home/node
USER node
EXPOSE 8090
ENTRYPOINT ["/usr/local/bin/llm-cli-bridge"]
