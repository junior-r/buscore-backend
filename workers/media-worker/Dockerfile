# Build context: backend/workers
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal ./internal
COPY media-worker ./media-worker
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/media-worker ./media-worker

FROM alpine:3.22
RUN apk add --no-cache ffmpeg ca-certificates && adduser -D -u 1000 app
COPY --from=build /out/media-worker /usr/local/bin/media-worker
USER 1000
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/media-worker"]
