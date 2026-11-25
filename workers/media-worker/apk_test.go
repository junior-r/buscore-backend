package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const apkFile = "0193c0de-0000-7000-8000-0000000000a1.apk"

// testdata/minimal.apk: manifest-only APK signed with a throwaway test key (make-fixture.sh).
func stageAPK(t *testing.T, mutate func([]byte)) apkInspector {
	t.Helper()
	data, err := os.ReadFile("testdata/minimal.apk")
	if err != nil {
		t.Fatal(err)
	}
	if mutate != nil {
		mutate(data)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, apkFile), data, 0o644); err != nil {
		t.Fatal(err)
	}
	return apkInspector{dir: dir}
}

func inspectReq(a apkInspector, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	a.handleInspect(rec, httptest.NewRequest(http.MethodPost, "/v1/apk/inspect", bytes.NewBufferString(body)))
	return rec
}

func TestInspectReadsManifestAndVerifiedCertificate(t *testing.T) {
	a := stageAPK(t, nil)
	rec := inspectReq(a, `{"file":"`+apkFile+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var info apkInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	want, _ := os.ReadFile("testdata/minimal.apk.cert-sha256")
	if info.PackageName != "dev.juniorz.buscore.fixture" || info.VersionCode != 42 || info.VersionName != "1.2.3" || info.MinSdk != 29 || info.TargetSdk != 37 {
		t.Fatalf("manifest: %+v", info)
	}
	if len(info.SigningCertsSHA) != 1 || info.SigningCertsSHA[0] != strings.TrimSpace(string(want)) {
		t.Fatalf("cert %v, want %s", info.SigningCertsSHA, want)
	}
	if info.SigningScheme < 2 || len(info.SHA256) != 64 || info.SizeBytes == 0 {
		t.Fatalf("scheme/hash/size: %+v", info)
	}
}

func TestInspectRejectsTamperedApk(t *testing.T) {
	// Flip one byte inside the signed ZIP content: the v2/v3 digest no longer matches.
	a := stageAPK(t, func(b []byte) { b[len(b)/4] ^= 0xff })
	if rec := inspectReq(a, `{"file":"`+apkFile+`"}`); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("tampered: status %d, want 422: %s", rec.Code, rec.Body)
	}
}

func TestInspectValidatesFileNames(t *testing.T) {
	a := stageAPK(t, nil)
	for _, body := range []string{`{"file":"../etc/passwd"}`, `{"file":"x.apk"}`, `{}`} {
		if rec := inspectReq(a, body); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: status %d, want 400", body, rec.Code)
		}
	}
	if rec := inspectReq(a, `{"file":"0193c0de-0000-7000-8000-0000000000ff.apk"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("missing: status %d, want 404", rec.Code)
	}
}
