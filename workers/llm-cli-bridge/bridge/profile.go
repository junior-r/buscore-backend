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
// The user prompt goes to stdin, never to argv.
func ClaudeArgs(p Profile, jsonSchema, systemPrompt string) ([]string, error) {
	if jsonSchema == "" || systemPrompt == "" {
		return nil, fmt.Errorf("profile %s: schema and system prompt are required", p.Name)
	}
	args := []string{
		"-p",
		"--output-format", "json",
		"--json-schema", jsonSchema,
		"--model", p.Model,
	}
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
