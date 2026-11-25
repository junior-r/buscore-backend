package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"buscore/workers/llm-cli-bridge/bridge"
)

const token = "internal-test-token"

type stubRunner struct {
	mu      sync.Mutex
	calls   int
	block   chan struct{}
	failure *bridge.Failure
}

func (s *stubRunner) Run(_ context.Context, _ bridge.Profile, _ bridge.GenerateRequest) (bridge.GenerateResponse, *bridge.Failure) {
	s.mu.Lock()
	s.calls++
	s.mu.Unlock()
	if s.block != nil {
		<-s.block
	}
	if s.failure != nil {
		return bridge.GenerateResponse{}, s.failure
	}
	return bridge.GenerateResponse{StructuredOutput: []byte(`{"ok":true}`), Models: []string{"claude-haiku-5-5"}}, nil
}

func server(r *stubRunner) http.Handler {
	return newServer(serverConfig{
		token:       token,
		runner:      r,
		concurrency: 1,
		maxTimeout:  10 * time.Minute,
		queueWait:   50 * time.Millisecond,
		health:      func() map[string]any { return map[string]any{"status": "ok"} },
		log:         slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
}

func signed(body string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/v1/generate", strings.NewReader(body))
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(ts + "." + body))
	req.Header.Set("X-Internal-Token", token)
	req.Header.Set("X-Bridge-Timestamp", ts)
	req.Header.Set("X-Bridge-Signature", hex.EncodeToString(mac.Sum(nil)))
	return req
}

const body = `{"engine":"claude","profile":"structured-haiku","systemPrompt":"s","prompt":"p","jsonSchema":"{}","timeoutSec":60}`

func TestGenerateRequiresTokenAndSignature(t *testing.T) {
	h := server(&stubRunner{})
	noSig := httptest.NewRequest(http.MethodPost, "/v1/generate", strings.NewReader(body))
	noSig.Header.Set("X-Internal-Token", token)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, noSig)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned request: %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, signed(body))
	if rec.Code != http.StatusOK || !bytes.Contains(rec.Body.Bytes(), []byte(`"structuredOutput":{"ok":true}`)) {
		t.Fatalf("signed request: %d %s", rec.Code, rec.Body)
	}
}

func TestGenerateRejectsUnknownFields(t *testing.T) {
	rec := httptest.NewRecorder()
	server(&stubRunner{}).ServeHTTP(rec, signed(strings.Replace(body, `"timeoutSec":60`, `"timeoutSec":60,"flags":["--bare"]`, 1)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown field accepted: %d", rec.Code)
	}
}

func TestGenerateMapsFailuresToProblems(t *testing.T) {
	reset := time.Now().Add(time.Hour)
	rec := httptest.NewRecorder()
	server(&stubRunner{failure: &bridge.Failure{Status: 429, Code: "QUOTA_EXHAUSTED", Title: "limit", ResetAt: &reset}}).ServeHTTP(rec, signed(body))
	if rec.Code != 429 || !bytes.Contains(rec.Body.Bytes(), []byte(`"code":"QUOTA_EXHAUSTED"`)) || !bytes.Contains(rec.Body.Bytes(), []byte(`"resetAt"`)) {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
}

func TestGenerateIsBusyWhenAllSlotsAreTaken(t *testing.T) {
	stub := &stubRunner{block: make(chan struct{})}
	h := server(stub)
	done := make(chan struct{})
	go func() {
		h.ServeHTTP(httptest.NewRecorder(), signed(body))
		close(done)
	}()
	time.Sleep(20 * time.Millisecond)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, signed(body))
	close(stub.block)
	<-done
	if rec.Code != http.StatusTooManyRequests || !bytes.Contains(rec.Body.Bytes(), []byte(`"BUSY"`)) {
		t.Fatalf("second concurrent call: %d %s", rec.Code, rec.Body)
	}
}
