package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
)

// CLIResult is the subset of `claude -p --output-format json` that the bridge relies on.
// Verified against Claude Code 2.1.330 (testdata/claude-2.1.330-structured.json).
type CLIResult struct {
	Type             string          `json:"type"`
	Subtype          string          `json:"subtype"`
	IsError          bool            `json:"is_error"`
	Result           string          `json:"result"`
	StructuredOutput json.RawMessage `json:"structured_output"`
	NumTurns         int             `json:"num_turns"`
	DurationMs       int             `json:"duration_ms"`
	APIErrorStatus   *int            `json:"api_error_status"`
	// TotalCostUSD is a notional API-price estimate. On a subscription it is not billed;
	// it is logged for capacity planning only.
	TotalCostUSD float64                   `json:"total_cost_usd"`
	ModelUsage   map[string]map[string]any `json:"modelUsage"`
	Usage        Usage                     `json:"usage"`
	// CredentialExpiresAt tells when the subscription token expires (renew with `claude setup-token`).
	CredentialExpiresAt string `json:"credential_expires_at"`
}

// Usage is the token accounting of the run (cache reads/writes count as input).
type Usage struct {
	InputTokens              *int `json:"input_tokens"`
	CacheCreationInputTokens *int `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     *int `json:"cache_read_input_tokens"`
	OutputTokens             *int `json:"output_tokens"`
}

func (u Usage) inputTotal() *int {
	if u.InputTokens == nil {
		return nil
	}
	total := *u.InputTokens
	for _, v := range []*int{u.CacheCreationInputTokens, u.CacheReadInputTokens} {
		if v != nil {
			total += *v
		}
	}
	return &total
}

// ErrNoStructuredOutput means the CLI finished without a schema-valid payload.
var ErrNoStructuredOutput = errors.New("cli result has no structured_output")

// ParseResult decodes the CLI JSON envelope and returns the structured payload.
func ParseResult(raw []byte) (CLIResult, error) {
	var r CLIResult
	if err := json.Unmarshal(raw, &r); err != nil {
		return r, fmt.Errorf("decode cli result: %w", err)
	}
	if r.Type != "result" {
		return r, fmt.Errorf("unexpected cli output type %q", r.Type)
	}
	if r.IsError || r.Subtype != "success" {
		return r, fmt.Errorf("cli reported error: subtype=%s", r.Subtype)
	}
	if len(r.StructuredOutput) == 0 || string(r.StructuredOutput) == "null" {
		return r, ErrNoStructuredOutput
	}
	return r, nil
}

// Models returns the model ids that answered, e.g. ["claude-haiku-5-5"].
func (r CLIResult) Models() []string {
	out := make([]string, 0, len(r.ModelUsage))
	for m := range r.ModelUsage {
		out = append(out, m)
	}
	return out
}
