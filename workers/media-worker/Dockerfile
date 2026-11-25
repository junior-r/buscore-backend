# Build context: backend/workers
FROM golang:1.26-alpine@sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal ./internal
COPY media-worker ./media-worker
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/media-worker ./media-worker

FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache ffmpeg ca-certificates && adduser -D -u 1000 app
COPY --from=build /out/media-worker /usr/local/bin/media-worker
USER 1000
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/media-worker"]
