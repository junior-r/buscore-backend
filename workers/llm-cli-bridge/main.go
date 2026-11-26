// Command llm-cli-bridge is the only place Claude Code runs inside BusCore. It exposes a fixed,
// authenticated API to the NestJS api and refuses to start in any state that could bill the
// Anthropic API (D-22).
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"buscore/workers/internal/httpx"
	"buscore/workers/llm-cli-bridge/bridge"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	if err := bridge.CheckEnv(os.Environ()); err != nil {
		log.Error("refusing to start", "err", err)
		os.Exit(1)
	}
	token, err := httpx.ReadSecretFile("INTERNAL_TOKEN_FILE")
	if err != nil {
		log.Warn("internal token not configured; /v1 endpoints will reject every request", "err", err)
	}
	oauth, oauthErr := httpx.ReadSecretFile("CLAUDE_CODE_OAUTH_TOKEN_FILE")
	bin := envOr("CLAUDE_BIN", "claude")
	version := claudeVersion(bin)

	runner := &bridge.Runner{Bin: bin, OAuthToken: oauth, TmpRoot: os.TempDir(), Environ: os.Environ}
	srv := newServer(serverConfig{
		token:       token,
		runner:      runner,
		concurrency: envInt("BRIDGE_CONCURRENCY", 2),
		maxTimeout:  time.Duration(envInt("BRIDGE_MAX_TIMEOUT_SEC", 600)) * time.Second,
		queueWait:   30 * time.Second,
		health: func() map[string]any {
			return map[string]any{
				"status":              "ok",
				"service":             "llm-cli-bridge",
				"authMode":            bridge.AuthModeSubscription,
				"authConfigured":      oauthErr == nil,
				"claudeVersion":       version,
				"credentialExpiresAt": nullable(runner.LastCredentialExpiry),
			}
		},
		log: log,
	})

	addr := envOr("LISTEN_ADDR", ":8090")
	httpSrv := &http.Server{Addr: addr, Handler: srv, ReadHeaderTimeout: 10 * time.Second}
	log.Info("llm-cli-bridge listening", "addr", addr, "authMode", bridge.AuthModeSubscription, "claudeVersion", version)
	if err := httpSrv.ListenAndServe(); err != nil {
		log.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

type serverConfig struct {
	token  string
	runner interface {
		Run(ctx context.Context, p bridge.Profile, req bridge.GenerateRequest) (bridge.GenerateResponse, *bridge.Failure)
	}
	concurrency int
	maxTimeout  time.Duration
	queueWait   time.Duration
	health      func() map[string]any
	log         *slog.Logger
	now         func() time.Time
}

func newServer(cfg serverConfig) http.Handler {
	if cfg.now == nil {
		cfg.now = time.Now
	}
	slots := make(chan struct{}, max(cfg.concurrency, 1))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { httpx.JSON(w, http.StatusOK, cfg.health()) })

	v1 := http.NewServeMux()
	v1.HandleFunc("POST /v1/generate", func(w http.ResponseWriter, r *http.Request) {
		body, err := readLimited(r, bridge.MaxPromptBytes+bridge.MaxSystemPromptBytes+bridge.MaxSchemaBytes+bridge.MaxImagesBodyBytes+4096)
		if err != nil {
			httpx.Problem(w, http.StatusRequestEntityTooLarge, "BAD_REQUEST", "request too large")
			return
		}
		if !bridge.VerifySignature(cfg.token, r.Header.Get("X-Bridge-Timestamp"), r.Header.Get("X-Bridge-Signature"), body, cfg.now()) {
			httpx.Problem(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing, stale or invalid request signature")
			return
		}
		var req bridge.GenerateRequest
		if err := decodeStrict(body, &req); err != nil {
			httpx.Problem(w, http.StatusBadRequest, "BAD_REQUEST", "invalid JSON body")
			return
		}
		profile, failure := req.Validate(cfg.maxTimeout)
		if failure != nil {
			httpx.JSON(w, failure.Status, failure.ProblemBody())
			return
		}
		// Concurrency 2: the subscription is shared with the owner's own Claude Code use.
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		case <-time.After(cfg.queueWait):
			httpx.Problem(w, http.StatusTooManyRequests, "BUSY", "all CLI slots are busy")
			return
		case <-r.Context().Done():
			return
		}
		started := cfg.now()
		out, failure := cfg.runner.Run(r.Context(), profile, req)
		// Metadata only: prompts and outputs are never logged.
		attrs := []any{"profile", profile.Name, "promptBytes", len(req.Prompt), "images", len(req.Images), "durationMs", cfg.now().Sub(started).Milliseconds()}
		if failure != nil {
			cfg.log.Warn("generate failed", append(attrs, "code", failure.Code)...)
			httpx.JSON(w, failure.Status, failure.ProblemBody())
			return
		}
		cfg.log.Info("generate ok", append(attrs, "models", strings.Join(out.Models, ","))...)
		httpx.JSON(w, http.StatusOK, out)
	})
	mux.Handle("/v1/", httpx.RequireInternalToken(cfg.token, v1))
	return mux
}

func claudeVersion(bin string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "--version").Output()
	if err != nil {
		return "unavailable"
	}
	return strings.TrimSpace(string(out))
}

func envOr(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

func envInt(name string, fallback int) int {
	if v, err := strconv.Atoi(os.Getenv(name)); err == nil && v > 0 {
		return v
	}
	return fallback
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}
