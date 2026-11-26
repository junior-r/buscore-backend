// Command media-worker is the stateless media compute service (probe, transcode, hash, peaks, concat,
// APK signature/manifest inspection; later DOT to SVG). Files are shared with tusd and the API through volumes:
// it reads UPLOAD_DIR/<uploadId> and writes MEDIA_DIR/<jobId>/.
package main

import (
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"time"

	"buscore/workers/internal/httpx"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	token, err := httpx.ReadSecretFile("INTERNAL_TOKEN_FILE")
	if err != nil {
		log.Warn("internal token not configured; /v1 endpoints will reject every request", "err", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"status":  "ok",
			"service": "media-worker",
			"tools":   map[string]bool{"ffmpeg": hasTool("ffmpeg"), "ffprobe": hasTool("ffprobe")},
		})
	})
	p := preparer{uploadDir: envOr("UPLOAD_DIR", "/data/uploads"), mediaDir: envOr("MEDIA_DIR", "/data/media")}
	v1 := http.NewServeMux()
	v1.HandleFunc("POST /v1/prepare", p.handlePrepare)
	v1.HandleFunc("POST /v1/concat", p.handleConcat)
	v1.HandleFunc("POST /v1/apk/inspect", apkInspector{dir: envOr("APK_DIR", "/data/apks")}.handleInspect)
	mux.Handle("/v1/", httpx.RequireInternalToken(token, v1))

	addr := envOr("LISTEN_ADDR", ":8080")
	// No write timeout: a 2 h lecture takes tens of seconds to transcode; the caller sets its own deadline.
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	log.Info("media-worker listening", "addr", addr)
	if err := srv.ListenAndServe(); err != nil {
		log.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

func hasTool(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
