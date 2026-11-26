package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func postConcat(p preparer, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	p.handleConcat(rec, httptest.NewRequest(http.MethodPost, "/v1/concat", bytes.NewBufferString(body)))
	return rec
}

func durationOf(t *testing.T, path string) float64 {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	d, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestConcatJoinsPartsInOrder(t *testing.T) {
	requireFFmpeg(t)
	p := newPreparer(t)
	parts := []struct {
		job  string
		secs string
	}{
		{"0193c0de-0000-7000-8000-00000000000a", "2"},
		{"0193c0de-0000-7000-8000-00000000000b", "3"},
	}
	inputs := []string{}
	for _, part := range parts {
		dir := filepath.Join(p.mediaDir, part.job)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
			"sine=frequency=440:duration="+part.secs, "-c:a", "libopus", "-b:a", "64k", "-f", "ogg", filepath.Join(dir, "playback.ogg")).CombinedOutput(); err != nil {
			t.Fatalf("fixture: %v %s", err, out)
		}
		inputs = append(inputs, part.job+"/playback.ogg")
	}
	body, _ := json.Marshal(concatRequest{SessionID: jobID, Version: 2, Inputs: inputs})
	rec := postConcat(p, string(body))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var res concatResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join("sessions", jobID, "v2", "playback.ogg")
	if res.Playback.Path != want || res.Peaks.Path != filepath.Join("sessions", jobID, "v2", "peaks.json") {
		t.Fatalf("paths: %+v", res)
	}
	if d := durationOf(t, filepath.Join(p.mediaDir, want)); d < 4.8 || d > 5.3 {
		t.Fatalf("joined duration %.2f s, want ~5", d)
	}
	if _, err := os.Stat(filepath.Join(p.mediaDir, "sessions", jobID, "v2", "inputs.txt")); !os.IsNotExist(err) {
		t.Fatalf("list file left behind")
	}
}

func TestConcatRejectsForeignPaths(t *testing.T) {
	p := newPreparer(t)
	for _, body := range []string{
		`{"sessionId":"` + jobID + `","version":1,"inputs":["../../etc/passwd"]}`,
		`{"sessionId":"` + jobID + `","version":1,"inputs":["` + uploadID + `/transcription.ogg"]}`,
		`{"sessionId":"not-a-uuid","version":1,"inputs":["` + uploadID + `/playback.ogg"]}`,
		`{"sessionId":"` + jobID + `","version":1,"inputs":[]}`,
	} {
		if rec := postConcat(p, body); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: status %d, want 400", body, rec.Code)
		}
	}
	missing := `{"sessionId":"` + jobID + `","version":1,"inputs":["` + uploadID + `/playback.ogg"]}`
	if rec := postConcat(p, missing); rec.Code != http.StatusNotFound {
		t.Fatalf("missing input: status %d, want 404", rec.Code)
	}
}
