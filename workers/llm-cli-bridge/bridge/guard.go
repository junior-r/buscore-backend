// Package bridge holds the pure logic of the llm-cli-bridge: environment guard, fixed CLI
// profiles and CLI result parsing. Nothing here runs a process.
package bridge

import (
	"errors"
	"fmt"
	"strings"
)

// ForbiddenEnv lists variables that would switch Claude Code to paid API billing (D-22).
// API keys take precedence over the subscription token, so their mere presence is fatal.
var ForbiddenEnv = []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"}

// ChildEnvAllowlist is the full environment passed to the CLI process. Nothing else leaks in.
var ChildEnvAllowlist = []string{"PATH", "HOME", "LANG", "CLAUDE_CODE_OAUTH_TOKEN"}

// AuthModeSubscription is the only accepted CLAUDE_CLI_AUTH_MODE.
const AuthModeSubscription = "subscription"

// CheckEnv returns an error when the environment could bill the Anthropic API.
func CheckEnv(environ []string) error {
	env := toMap(environ)
	var problems []string
	for _, k := range ForbiddenEnv {
		if _, ok := env[k]; ok {
			problems = append(problems, k+" is set")
		}
	}
	if mode := env["CLAUDE_CLI_AUTH_MODE"]; mode != AuthModeSubscription {
		problems = append(problems, fmt.Sprintf("CLAUDE_CLI_AUTH_MODE must be %q, got %q", AuthModeSubscription, mode))
	}
	if len(problems) > 0 {
		return errors.New("free-first violation: " + strings.Join(problems, "; "))
	}
	return nil
}

// ChildEnv builds the CLI environment from the allowlist plus the subscription token.
func ChildEnv(environ []string, oauthToken string) []string {
	env := toMap(environ)
	env["CLAUDE_CODE_OAUTH_TOKEN"] = oauthToken
	out := make([]string, 0, len(ChildEnvAllowlist))
	for _, k := range ChildEnvAllowlist {
		if v, ok := env[k]; ok && v != "" {
			out = append(out, k+"="+v)
		}
	}
	return out
}

func toMap(environ []string) map[string]string {
	m := make(map[string]string, len(environ))
	for _, kv := range environ {
		if k, v, ok := strings.Cut(kv, "="); ok {
			m[k] = v
		}
	}
	return m
}
