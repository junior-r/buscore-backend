// Package httpx holds the small HTTP conventions shared by the Go workers.
package httpx

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
)

// HeaderInternalToken carries the shared secret between the API and workers.
const HeaderInternalToken = "X-Internal-Token"

// ReadSecretFile reads a Docker secret file named by env var `name` (e.g. INTERNAL_TOKEN_FILE).
func ReadSecretFile(name string) (string, error) {
	path := os.Getenv(name)
	if path == "" {
		return "", fmt.Errorf("%s is not set", name)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("%s: cannot read secret file", name)
	}
	v := strings.TrimSpace(string(b))
	if v == "" {
		return "", errors.New(name + ": secret file is empty")
	}
	return v, nil
}

// RequireInternalToken rejects requests without the expected X-Internal-Token (constant time).
func RequireInternalToken(token string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get(HeaderInternalToken)
		if token == "" || subtle.ConstantTimeCompare([]byte(got), []byte(token)) != 1 {
			Problem(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing or invalid internal token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// JSON writes v as a JSON response.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// Problem writes an RFC 9457 problem+json response.
func Problem(w http.ResponseWriter, status int, code, title string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"type":   "https://buscore.juniorz.dev/problems/" + strings.ToLower(strings.ReplaceAll(code, "_", "-")),
		"title":  title,
		"status": status,
		"code":   code,
	})
}
