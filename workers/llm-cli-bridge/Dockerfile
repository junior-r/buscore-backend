# Build context: backend/workers
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal ./internal
COPY llm-cli-bridge ./llm-cli-bridge
RUN go test ./llm-cli-bridge/... \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/llm-cli-bridge ./llm-cli-bridge

FROM node:24-bookworm-slim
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
