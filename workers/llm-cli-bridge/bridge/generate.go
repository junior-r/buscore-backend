package bridge

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Limits on what the API may send (a lecture window is ~15 KB; schemas are small).
const (
	MaxPromptBytes       = 1 << 20
	MaxSystemPromptBytes = 64 << 10
	MaxSchemaBytes       = 64 << 10
	// MaxStdoutBytes caps the CLI output kept in memory (proposal §5.13).
	MaxStdoutBytes = 2 << 20
	// SignatureTolerance rejects replayed requests.
	SignatureTolerance = 5 * time.Minute
	// MaxImages / MaxImageBytes bound vision requests (photo analysis: one JPEG/WebP ≤ 5 MB).
	MaxImages     = 2
	MaxImageBytes = 5 << 20
	// MaxImagesBodyBytes is the base64 size of MaxImages images, for the HTTP body limit.
	MaxImagesBodyBytes = MaxImages * (MaxImageBytes*4/3 + 1024)
)

// Image is one picture sent with the prompt (base64, no data: prefix).
type Image struct {
	MediaType string `json:"mediaType"`
	Data      string `json:"data"`
}

var imageMagic = map[string]func([]byte) bool{
	"image/jpeg": func(b []byte) bool { return len(b) > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF },
	"image/webp": func(b []byte) bool { return len(b) > 12 && string(b[0:4]) == "RIFF" && string(b[8:12]) == "WEBP" },
}

// GenerateRequest is the whole API of the bridge. Callers pick a profile by name; they cannot pass
// flags, tools, MCP servers or budgets.
type GenerateRequest struct {
	Engine       string  `json:"engine"`
	Profile      string  `json:"profile"`
	SystemPrompt string  `json:"systemPrompt"`
	Prompt       string  `json:"prompt"`
	JSONSchema   string  `json:"jsonSchema"`
	TimeoutSec   int     `json:"timeoutSec"`
	Images       []Image `json:"images,omitempty"`
}

// GenerateResponse is returned on success. Cost is the CLI's notional API-price estimate: on a
// subscription it is never billed.
type GenerateResponse struct {
	StructuredOutput json.RawMessage `json:"structuredOutput"`
	Models           []string        `json:"models"`
	DurationMs       int             `json:"durationMs"`
	NotionalCostUSD  *float64        `json:"notionalCostUsd"`
	InputTokens      *int            `json:"inputTokens"`
	OutputTokens     *int            `json:"outputTokens"`
}

// Failure is a classified error, mapped to problem+json by the HTTP layer. Code matches the API's
// LlmError classes so the gateway can act on it without parsing messages.
type Failure struct {
	Status  int
	Code    string
	Title   string
	ResetAt *time.Time
}

func (f *Failure) Error() string { return f.Code + ": " + f.Title }

// Validate checks a request before anything runs.
func (r GenerateRequest) Validate(maxTimeout time.Duration) (Profile, *Failure) {
	bad := func(title string) (Profile, *Failure) {
		return Profile{}, &Failure{Status: 400, Code: "BAD_REQUEST", Title: title}
	}
	if r.Engine != "claude" {
		return Profile{}, &Failure{Status: 400, Code: "ENGINE_DISABLED", Title: "only the claude engine is enabled (D-17)"}
	}
	p, ok := Profiles[r.Profile]
	if !ok {
		return bad("unknown profile")
	}
	switch {
	case strings.TrimSpace(r.Prompt) == "" || len(r.Prompt) > MaxPromptBytes:
		return bad("prompt is empty or too large")
	case strings.TrimSpace(r.SystemPrompt) == "" || len(r.SystemPrompt) > MaxSystemPromptBytes:
		return bad("systemPrompt is empty or too large")
	case len(r.JSONSchema) > MaxSchemaBytes || !json.Valid([]byte(r.JSONSchema)):
		return bad("jsonSchema must be valid JSON")
	case r.TimeoutSec < 10 || time.Duration(r.TimeoutSec)*time.Second > maxTimeout:
		return bad("timeoutSec out of range")
	case len(r.Images) > MaxImages:
		return bad("too many images")
	}
	for _, img := range r.Images {
		magic, ok := imageMagic[img.MediaType]
		if !ok {
			return bad("images must be image/jpeg or image/webp")
		}
		raw, err := base64.StdEncoding.DecodeString(img.Data)
		if err != nil || len(raw) == 0 || len(raw) > MaxImageBytes || !magic(raw) {
			return bad("image is not valid base64 of the declared type (max 5 MB)")
		}
	}
	return p, nil
}

// visionStdin is the single stream-json user message: image blocks first, then the prompt.
func visionStdin(req GenerateRequest) ([]byte, error) {
	content := make([]map[string]any, 0, len(req.Images)+1)
	for _, img := range req.Images {
		content = append(content, map[string]any{"type": "image", "source": map[string]string{"type": "base64", "media_type": img.MediaType, "data": img.Data}})
	}
	content = append(content, map[string]any{"type": "text", "text": req.Prompt})
	line, err := json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": content}})
	return append(line, '\n'), err
}

// lastResultLine returns the final `{"type":"result",…}` line of stream-json output.
func lastResultLine(out []byte) []byte {
	lines := bytes.Split(bytes.TrimSpace(out), []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		var probe struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(lines[i], &probe) == nil && probe.Type == "result" {
			return lines[i]
		}
	}
	return out
}

// VerifySignature checks X-Bridge-Signature = hex(HMAC-SHA256(token, "<timestamp>.<body>")) and the
// timestamp freshness, in constant time.
func VerifySignature(token, timestamp, signature string, body []byte, now time.Time) bool {
	if token == "" {
		return false
	}
	ts, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		return false
	}
	if d := now.Sub(time.Unix(ts, 0)); d > SignatureTolerance || d < -SignatureTolerance {
		return false
	}
	mac := hmac.New(sha256.New, []byte(token))
	mac.Write([]byte(timestamp + "."))
	mac.Write(body)
	want := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(want), []byte(strings.ToLower(signature)))
}

// Runner executes the CLI: no shell, empty per-request working directory, allowlisted environment,
// its own process group (killed on timeout), stdout capped.
type Runner struct {
	Bin        string
	OAuthToken string
	TmpRoot    string
	Environ    func() []string
	// LastCredentialExpiry is the latest `credential_expires_at` the CLI reported (for /healthz).
	LastCredentialExpiry string
}

// Run executes one structured call.
func (r *Runner) Run(ctx context.Context, p Profile, req GenerateRequest) (GenerateResponse, *Failure) {
	vision := len(req.Images) > 0
	args, err := ClaudeArgs(p, req.JSONSchema, req.SystemPrompt, vision)
	if err != nil {
		return GenerateResponse{}, &Failure{Status: 400, Code: "BAD_REQUEST", Title: err.Error()}
	}
	dir, err := os.MkdirTemp(r.TmpRoot, "run-")
	if err != nil {
		return GenerateResponse{}, &Failure{Status: 503, Code: "UNAVAILABLE", Title: "cannot create a work directory"}
	}
	defer os.RemoveAll(dir)

	ctx, cancel := context.WithTimeout(ctx, time.Duration(req.TimeoutSec)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.Bin, args...)
	cmd.Dir = dir
	cmd.Env = ChildEnv(r.Environ(), r.OAuthToken)
	if vision {
		stdin, err := visionStdin(req)
		if err != nil {
			return GenerateResponse{}, &Failure{Status: 400, Code: "BAD_REQUEST", Title: "cannot encode the images"}
		}
		cmd.Stdin = bytes.NewReader(stdin)
	} else {
		cmd.Stdin = strings.NewReader(req.Prompt)
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// Timeout: SIGTERM to the whole process group, SIGKILL after 5 s.
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	stdout := &cappedBuffer{limit: MaxStdoutBytes}
	stderr := &cappedBuffer{limit: 64 << 10}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	runErr := cmd.Run()
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) // leftovers in the group, if any
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return GenerateResponse{}, &Failure{Status: 504, Code: "TIMEOUT", Title: "the CLI did not finish in time"}
	}
	if stdout.overflow {
		return GenerateResponse{}, &Failure{Status: 502, Code: "INVALID_OUTPUT", Title: "CLI output exceeded 2 MB"}
	}
	raw := stdout.buf.Bytes()
	if vision {
		raw = lastResultLine(raw)
	}
	result, parseErr := ParseResult(raw)
	if result.CredentialExpiresAt != "" {
		r.LastCredentialExpiry = result.CredentialExpiresAt
	}
	if runErr != nil || parseErr != nil {
		return GenerateResponse{}, Classify(result, parseErr, stdout.buf.String(), stderr.buf.String(), time.Now())
	}
	return GenerateResponse{
		StructuredOutput: result.StructuredOutput,
		Models:           result.Models(),
		DurationMs:       result.DurationMs,
		NotionalCostUSD:  &result.TotalCostUSD,
		InputTokens:      result.Usage.inputTotal(),
		OutputTokens:     result.Usage.OutputTokens,
	}, nil
}

var (
	quotaPattern = regexp.MustCompile(`(?i)usage limit|limit reached|rate.?limit|out of (extra )?usage|credit balance|programmatic credit|quota`)
	authPattern  = regexp.MustCompile(`(?i)invalid (api key|bearer|token)|oauth|please run /login|not logged in|authentication|unauthorized|token (has )?expired|\b401\b`)
	resetPattern = regexp.MustCompile(`(?i)resets? (?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`)
)

// Classify maps a failed CLI run to an error class (proposal §5.13 table). Quota errors are
// terminal for this request and carry a reset time (default +1 h); they are never retried here.
func Classify(result CLIResult, parseErr error, stdout, stderr string, now time.Time) *Failure {
	text := result.Result + "\n" + stderr + "\n" + stdout
	switch {
	case quotaPattern.MatchString(text):
		reset := parseReset(text, now)
		return &Failure{Status: 429, Code: "QUOTA_EXHAUSTED", Title: "Claude subscription usage limit reached", ResetAt: &reset}
	case authPattern.MatchString(text):
		return &Failure{Status: 502, Code: "AUTH_FAILED", Title: "Claude Code is not authenticated (run `claude setup-token`)"}
	case errors.Is(parseErr, ErrNoStructuredOutput) || strings.Contains(result.Subtype, "structured_output"):
		return &Failure{Status: 422, Code: "INVALID_OUTPUT", Title: "no schema-valid structured output"}
	case result.APIErrorStatus != nil && *result.APIErrorStatus == 413:
		return &Failure{Status: 413, Code: "CONTEXT_TOO_LONG", Title: "prompt too long for the model"}
	default:
		return &Failure{Status: 503, Code: "UNAVAILABLE", Title: "the CLI failed (model overloaded or API error)"}
	}
}

// parseReset understands "resets 3pm" / "resets at 15:00" (local time of the bridge, UTC in the
// container); anything else means "try again in an hour".
func parseReset(text string, now time.Time) time.Time {
	m := resetPattern.FindStringSubmatch(text)
	if m == nil {
		return now.Add(time.Hour)
	}
	hour, _ := strconv.Atoi(m[1])
	minute := 0
	if m[2] != "" {
		minute, _ = strconv.Atoi(m[2])
	}
	switch strings.ToLower(m[3]) {
	case "pm":
		if hour < 12 {
			hour += 12
		}
	case "am":
		if hour == 12 {
			hour = 0
		}
	}
	if hour > 23 || minute > 59 {
		return now.Add(time.Hour)
	}
	reset := time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, now.Location())
	if !reset.After(now) {
		reset = reset.Add(24 * time.Hour)
	}
	return reset
}

// ProblemBody is the problem+json payload, including resetAt for quota errors.
func (f *Failure) ProblemBody() map[string]any {
	body := map[string]any{
		"type":   "https://buscore.juniorz.dev/problems/" + strings.ToLower(strings.ReplaceAll(f.Code, "_", "-")),
		"title":  f.Title,
		"status": f.Status,
		"code":   f.Code,
	}
	if f.ResetAt != nil {
		body["resetAt"] = f.ResetAt.UTC().Format(time.RFC3339)
	}
	return body
}

type cappedBuffer struct {
	buf      bytes.Buffer
	limit    int
	overflow bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.buf.Len()+len(p) > c.limit {
		c.overflow = true
		if room := c.limit - c.buf.Len(); room > 0 {
			c.buf.Write(p[:room])
		}
		return 0, fmt.Errorf("output limit of %d bytes exceeded", c.limit)
	}
	return c.buf.Write(p)
}
