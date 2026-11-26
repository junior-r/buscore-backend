package bridge

import "fmt"

// Profile is a fixed, reviewed CLI invocation. Callers choose a profile by name only; they never
// send flags, so they cannot enable tools, MCP servers, API-key mode or budgets.
type Profile struct {
	Name          string
	Model         string
	FallbackModel string
}

// Profiles are the only invocations the bridge can run (proposal §5.13).
var Profiles = map[string]Profile{
	"structured-sonnet": {Name: "structured-sonnet", Model: "sonnet", FallbackModel: "haiku"},
	"structured-haiku":  {Name: "structured-haiku", Model: "haiku"},
}

// ForbiddenFlags must never appear in any argument list (tested).
var ForbiddenFlags = []string{"--bare", "--max-budget-usd", "--dangerously-skip-permissions", "--mcp-config", "--settings", "--add-dir"}

// ClaudeArgs builds the argv (without the binary) for a structured, tool-less, one-shot call.
// The user prompt goes to stdin, never to argv. With images, stdin is one stream-json user message
// (image blocks + text) and the output is stream-json, whose last `result` line has the same shape
// as `--output-format json` (verified with Claude Code 2.1.332: stream-json input requires
// stream-json output; images are not echoed back).
func ClaudeArgs(p Profile, jsonSchema, systemPrompt string, withImages bool) ([]string, error) {
	if jsonSchema == "" || systemPrompt == "" {
		return nil, fmt.Errorf("profile %s: schema and system prompt are required", p.Name)
	}
	format := []string{"--output-format", "json"}
	if withImages {
		format = []string{"--input-format", "stream-json", "--output-format", "stream-json", "--verbose"}
	}
	args := append([]string{"-p"}, format...)
	args = append(args,
		"--json-schema", jsonSchema,
		"--model", p.Model,
	)
	if p.FallbackModel != "" {
		args = append(args, "--fallback-model", p.FallbackModel)
	}
	args = append(args,
		"--system-prompt", systemPrompt,
		"--tools", "",
		"--restricted",
		"--strict-mcp-config",
		"--permission-mode", "dontAsk",
		"--no-session-persistence",
	)
	return args, nil
}
