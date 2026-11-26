package bridge

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sign(token, ts string, body []byte) string {
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(ts + "."))
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}

func TestVerifySignature(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	body := []byte(`{"a":1}`)
	ts := "1800000000"
	good := sign("tok", ts, body)
	if !VerifySignature("tok", ts, good, body, now) {
		t.Fatal("valid signature rejected")
	}
	for name, ok := range map[string]bool{
		"wrong key":     VerifySignature("other", ts, good, body, now),
		"altered body":  VerifySignature("tok", ts, good, []byte(`{"a":2}`), now),
		"stale":         VerifySignature("tok", ts, good, body, now.Add(6*time.Minute)),
		"no token":      VerifySignature("", ts, good, body, now),
		"bad timestamp": VerifySignature("tok", "x", good, body, now),
	} {
		if ok {
			t.Fatalf("%s accepted", name)
		}
	}
}

func validRequest() GenerateRequest {
	return GenerateRequest{Engine: "claude", Profile: "structured-sonnet", SystemPrompt: "sys", Prompt: "texto", JSONSchema: `{"type":"object"}`, TimeoutSec: 60}
}

func TestValidate(t *testing.T) {
	if _, f := validRequest().Validate(10 * time.Minute); f != nil {
		t.Fatalf("valid request rejected: %v", f)
	}
	cases := map[string]func(*GenerateRequest){
		"opencode engine": func(r *GenerateRequest) { r.Engine = "opencode" },
		"unknown profile": func(r *GenerateRequest) { r.Profile = "bare" },
		"empty prompt":    func(r *GenerateRequest) { r.Prompt = " " },
		"bad schema":      func(r *GenerateRequest) { r.JSONSchema = "{" },
		"timeout":         func(r *GenerateRequest) { r.TimeoutSec = 3600 },
	}
	for name, mutate := range cases {
		r := validRequest()
		mutate(&r)
		if _, f := r.Validate(10 * time.Minute); f == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}

func TestClassify(t *testing.T) {
	now := time.Date(2026, 11, 23, 14, 0, 0, 0, time.UTC)
	quota := Classify(CLIResult{Result: "Claude usage limit reached. Your limit resets 6pm"}, nil, "", "", now)
	if quota.Code != "QUOTA_EXHAUSTED" || !quota.ResetAt.Equal(time.Date(2026, 11, 23, 18, 0, 0, 0, time.UTC)) {
		t.Fatalf("quota: %+v %v", quota, quota.ResetAt)
	}
	noTime := Classify(CLIResult{}, nil, "", "API Error: rate limit", now)
	if noTime.Code != "QUOTA_EXHAUSTED" || !noTime.ResetAt.Equal(now.Add(time.Hour)) {
		t.Fatalf("default reset: %+v", noTime)
	}
	if c := Classify(CLIResult{}, nil, "", "Invalid API key · Please run /login", now).Code; c != "AUTH_FAILED" {
		t.Fatalf("auth: %s", c)
	}
	if c := Classify(CLIResult{Type: "result", Subtype: "success"}, ErrNoStructuredOutput, "", "", now).Code; c != "INVALID_OUTPUT" {
		t.Fatalf("schema: %s", c)
	}
	if c := Classify(CLIResult{}, nil, "", "overloaded_error", now).Code; c != "UNAVAILABLE" {
		t.Fatalf("overloaded: %s", c)
	}
	// Past reset hour means tomorrow.
	if r := parseReset("resets 9am", now); !r.Equal(time.Date(2026, 11, 24, 9, 0, 0, 0, time.UTC)) {
		t.Fatalf("tomorrow: %v", r)
	}
}

// fakeClaude writes a script that stands in for the CLI and returns the runner using it.
func fakeClaude(t *testing.T, script string) *Runner {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "claude")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	return &Runner{
		Bin:        bin,
		OAuthToken: "oauth-test",
		TmpRoot:    t.TempDir(),
		Environ: func() []string {
			return []string{"PATH=/usr/bin:/bin", "HOME=/tmp", "ANTHROPIC_API_KEY=leak", "INTERNAL_TOKEN_FILE=/run/x"}
		},
	}
}

const okEnvelope = `{"type":"result","subtype":"success","is_error":false,"result":"{}","structured_output":{"concepts":[]},"duration_ms":1200,"total_cost_usd":0.002,"usage":{"input_tokens":10,"cache_read_input_tokens":90,"output_tokens":5},"modelUsage":{"claude-sonnet-5-5":{}},"credential_expires_at":"2027-11-01T00:00:00Z"}`

func TestRunnerHappyPathEnvAndCwd(t *testing.T) {
	// The fake CLI writes its environment, working directory listing and stdin into $HOME (the
	// only place it can reach through the allowlisted environment), then prints a result.
	out := t.TempDir()
	r := fakeClaude(t, `
env > "$HOME/env"
ls -A > "$HOME/cwd"
cat > "$HOME/stdin"
echo '`+okEnvelope+`'
`)
	r.Environ = func() []string {
		return []string{"PATH=/usr/bin:/bin", "HOME=" + out, "ANTHROPIC_API_KEY=leak", "INTERNAL_TOKEN_FILE=/run/x"}
	}
	res, f := r.Run(context.Background(), Profiles["structured-sonnet"], validRequest())
	if f != nil {
		t.Fatalf("failure: %v", f)
	}
	if string(res.StructuredOutput) != `{"concepts":[]}` || res.Models[0] != "claude-sonnet-5-5" || *res.InputTokens != 100 {
		t.Fatalf("unexpected result %+v", res)
	}
	env, _ := os.ReadFile(filepath.Join(out, "env"))
	if strings.Contains(string(env), "ANTHROPIC_API_KEY") || !strings.Contains(string(env), "CLAUDE_CODE_OAUTH_TOKEN=oauth-test") {
		t.Fatalf("child env not allowlisted:\n%s", env)
	}
	if cwd, _ := os.ReadFile(filepath.Join(out, "cwd")); len(strings.TrimSpace(string(cwd))) != 0 {
		t.Fatalf("cwd not empty: %q", cwd)
	}
	if stdin, _ := os.ReadFile(filepath.Join(out, "stdin")); string(stdin) != "texto" {
		t.Fatalf("prompt must go to stdin, got %q", stdin)
	}
	if r.LastCredentialExpiry != "2027-11-01T00:00:00Z" {
		t.Fatalf("credential expiry not recorded: %q", r.LastCredentialExpiry)
	}
}

func TestRunnerTimeoutKillsTheProcessGroup(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "child-alive")
	r := fakeClaude(t, `(sleep 30; touch `+marker+`) & sleep 30`)
	req := validRequest()
	req.TimeoutSec = 1
	start := time.Now()
	_, f := r.Run(context.Background(), Profiles["structured-sonnet"], req)
	if f == nil || f.Code != "TIMEOUT" {
		t.Fatalf("want TIMEOUT, got %v", f)
	}
	if time.Since(start) > 8*time.Second {
		t.Fatal("timeout took too long")
	}
	time.Sleep(200 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("background child survived the group kill")
	}
}

func TestRunnerCapsStdout(t *testing.T) {
	r := fakeClaude(t, `head -c 3000000 /dev/zero | tr '\0' 'x'`)
	_, f := r.Run(context.Background(), Profiles["structured-sonnet"], validRequest())
	if f == nil || f.Code != "INVALID_OUTPUT" {
		t.Fatalf("want INVALID_OUTPUT, got %v", f)
	}
}

func TestRunnerQuotaError(t *testing.T) {
	r := fakeClaude(t, `echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Claude AI usage limit reached|1800000000"}'; exit 1`)
	_, f := r.Run(context.Background(), Profiles["structured-sonnet"], validRequest())
	if f == nil || f.Code != "QUOTA_EXHAUSTED" || f.ResetAt == nil {
		t.Fatalf("want QUOTA_EXHAUSTED with reset, got %+v", f)
	}
	body, _ := json.Marshal(f.ProblemBody())
	if !strings.Contains(string(body), `"resetAt"`) {
		t.Fatalf("problem body lacks resetAt: %s", body)
	}
}

func TestVisionRequestValidationAndStreamJSON(t *testing.T) {
	jpeg := base64.StdEncoding.EncodeToString(append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, make([]byte, 64)...))
	req := validRequest()
	req.Images = []Image{{MediaType: "image/jpeg", Data: jpeg}}
	if _, f := req.Validate(10 * time.Minute); f != nil {
		t.Fatalf("valid vision request rejected: %v", f)
	}
	for name, img := range map[string]Image{
		"png":         {MediaType: "image/png", Data: jpeg},
		"not base64":  {MediaType: "image/jpeg", Data: "%%%"},
		"wrong magic": {MediaType: "image/webp", Data: jpeg},
		"empty":       {MediaType: "image/jpeg", Data: ""},
	} {
		r := validRequest()
		r.Images = []Image{img}
		if _, f := r.Validate(10 * time.Minute); f == nil {
			t.Fatalf("%s accepted", name)
		}
	}

	// The fake CLI records argv and stdin, then prints stream-json lines ending in the result.
	out := t.TempDir()
	r := fakeClaude(t, `
printf '%s\n' "$@" > "$HOME/argv"
cat > "$HOME/stdin"
echo '{"type":"system","subtype":"init"}'
echo '{"type":"assistant","message":{"content":[]}}'
echo '`+okEnvelope+`'
`)
	r.Environ = func() []string { return []string{"PATH=/usr/bin:/bin", "HOME=" + out} }
	res, f := r.Run(context.Background(), Profiles["structured-sonnet"], req)
	if f != nil {
		t.Fatalf("failure: %v", f)
	}
	if string(res.StructuredOutput) != `{"concepts":[]}` {
		t.Fatalf("result line not found: %+v", res)
	}
	argv, _ := os.ReadFile(filepath.Join(out, "argv"))
	for _, want := range []string{"--input-format\nstream-json", "--output-format\nstream-json", "--tools\n\n"} {
		if !strings.Contains(string(argv), want) {
			t.Fatalf("argv lacks %q:\n%s", want, argv)
		}
	}
	var msg struct {
		Type    string `json:"type"`
		Message struct {
			Content []map[string]any `json:"content"`
		} `json:"message"`
	}
	stdin, _ := os.ReadFile(filepath.Join(out, "stdin"))
	if err := json.Unmarshal(stdin, &msg); err != nil || msg.Type != "user" || len(msg.Message.Content) != 2 || msg.Message.Content[0]["type"] != "image" || msg.Message.Content[1]["text"] != "texto" {
		t.Fatalf("stdin message: %s (%v)", stdin, err)
	}
}
