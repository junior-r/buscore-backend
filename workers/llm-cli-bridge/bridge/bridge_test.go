package bridge

import (
	"os"
	"slices"
	"strings"
	"testing"
)

func TestCheckEnvRejectsAPICredentials(t *testing.T) {
	base := []string{"PATH=/bin", "CLAUDE_CLI_AUTH_MODE=subscription"}
	if err := CheckEnv(base); err != nil {
		t.Fatalf("locked env rejected: %v", err)
	}
	for _, k := range ForbiddenEnv {
		if err := CheckEnv(append(slices.Clone(base), k+"=x")); err == nil {
			t.Fatalf("%s accepted", k)
		}
		// Presence alone is fatal, even when empty.
		if err := CheckEnv(append(slices.Clone(base), k+"=")); err == nil {
			t.Fatalf("empty %s accepted", k)
		}
	}
	if err := CheckEnv([]string{"CLAUDE_CLI_AUTH_MODE=api-key"}); err == nil {
		t.Fatal("non-subscription auth mode accepted")
	}
}

func TestChildEnvIsAllowlisted(t *testing.T) {
	env := ChildEnv([]string{"PATH=/bin", "HOME=/tmp/h", "SECRET=1", "ANTHROPIC_API_KEY=x", "INTERNAL_TOKEN_FILE=/run"}, "oauth")
	want := []string{"PATH=/bin", "HOME=/tmp/h", "CLAUDE_CODE_OAUTH_TOKEN=oauth"}
	if !slices.Equal(env, want) {
		t.Fatalf("got %v, want %v", env, want)
	}
}

func TestProfilesNeverUseForbiddenFlags(t *testing.T) {
	for name, p := range Profiles {
		args, err := ClaudeArgs(p, `{"type":"object"}`, "sys", true)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range args {
			for _, f := range ForbiddenFlags {
				if a == f || strings.HasPrefix(a, f+"=") {
					t.Fatalf("profile %s uses forbidden flag %s", name, f)
				}
			}
		}
		i := slices.Index(args, "--tools")
		if i < 0 || args[i+1] != "" {
			t.Fatalf("profile %s must disable all tools", name)
		}
		for _, required := range []string{"-p", "--restricted", "--strict-mcp-config", "--no-session-persistence"} {
			if !slices.Contains(args, required) {
				t.Fatalf("profile %s misses %s", name, required)
			}
		}
	}
}

// Contract snapshots: real outputs captured from the pinned CLI (Dockerfile CLAUDE_CODE_VERSION)
// and the previous one, so a regression in the envelope is caught on every upgrade.
func TestParseResultMatchesCapturedCLIOutput(t *testing.T) {
	for _, file := range []string{"claude-2.1.331-structured.json", "claude-2.1.330-structured.json"} {
		raw, err := os.ReadFile("../testdata/" + file)
		if err != nil {
			t.Fatal(err)
		}
		r, err := ParseResult(raw)
		if err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		if !strings.Contains(string(r.StructuredOutput), `"unit":"V"`) {
			t.Fatalf("%s: unexpected structured output %s", file, r.StructuredOutput)
		}
		if !slices.Contains(r.Models(), "claude-haiku-5-5") {
			t.Fatalf("%s: models = %v", file, r.Models())
		}
		if r.CredentialExpiresAt == "" && file == "claude-2.1.331-structured.json" {
			t.Logf("%s: no credential_expires_at (interactive login, not a setup-token)", file)
		}
	}
}

func TestParseResultRejectsMissingStructuredOutput(t *testing.T) {
	_, err := ParseResult([]byte(`{"type":"result","subtype":"success","is_error":false,"result":"hi"}`))
	if err != ErrNoStructuredOutput {
		t.Fatalf("got %v", err)
	}
}
