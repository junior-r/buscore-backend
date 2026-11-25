package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

const (
	uploadID = "0193c0de-0000-7000-8000-000000000001"
	jobID    = "0193c0de-0000-7000-8000-000000000002"
)

func requireFFmpeg(t *testing.T) {
	t.Helper()
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s not installed", tool)
		}
	}
}

func newPreparer(t *testing.T) preparer {
	t.Helper()
	root := t.TempDir()
	p := preparer{uploadDir: filepath.Join(root, "uploads"), mediaDir: filepath.Join(root, "media")}
	for _, d := range []string{p.uploadDir, p.mediaDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

func post(p preparer, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	p.handlePrepare(rec, httptest.NewRequest(http.MethodPost, "/v1/prepare", bytes.NewBufferString(body)))
	return rec
}

func TestPrepareTranscodesHashesAndPeaks(t *testing.T) {
	requireFFmpeg(t)
	p := newPreparer(t)
	// 3 s stereo 44.1 kHz sine as a WAV "upload".
	src := filepath.Join(p.uploadDir, uploadID)
	if out, err := exec.Command("ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
		"sine=frequency=440:duration=3:sample_rate=44100", "-ac", "2", "-f", "wav", src).CombinedOutput(); err != nil {
		t.Fatalf("make fixture: %v %s", err, out)
	}

	rec := post(p, `{"uploadId":"`+uploadID+`","jobId":"`+jobID+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var res prepareResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.DurationSec < 2.9 || res.DurationSec > 3.1 || len(res.SHA256) != 64 || res.Format != "wav" {
		t.Fatalf("unexpected probe/hash: %+v", res)
	}
	if res.Transcription.Path != filepath.Join(jobID, "transcription.ogg") || res.Transcription.SizeBytes == 0 {
		t.Fatalf("transcription: %+v", res.Transcription)
	}

	// The file sent to Avra is Opus, 16 kHz... decoded by ffprobe as mono.
	out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
		"stream=codec_name,channels", "-of", "csv=p=0", filepath.Join(p.mediaDir, res.Transcription.Path)).Output()
	if err != nil || string(bytes.TrimSpace(out)) != "opus,1" {
		t.Fatalf("transcription stream = %q (%v), want opus,1", out, err)
	}

	var peaks struct {
		Length int   `json:"length"`
		Data   []int `json:"data"`
	}
	raw, _ := os.ReadFile(filepath.Join(p.mediaDir, res.Peaks.Path))
	if err := json.Unmarshal(raw, &peaks); err != nil || peaks.Length < 29 || len(peaks.Data) != 2*peaks.Length {
		t.Fatalf("peaks length=%d data=%d err=%v", peaks.Length, len(peaks.Data), err)
	}

	// Idempotent: a retry succeeds and leaves no temporary files.
	if rec := post(p, `{"uploadId":"`+uploadID+`","jobId":"`+jobID+`"}`); rec.Code != http.StatusOK {
		t.Fatalf("retry status %d", rec.Code)
	}
	if parts, _ := filepath.Glob(filepath.Join(p.mediaDir, jobID, "*.part")); len(parts) > 0 {
		t.Fatalf("leftover temp files: %v", parts)
	}
}

func TestPrepareRejectsInvalidMediaAndBadIds(t *testing.T) {
	requireFFmpeg(t)
	p := newPreparer(t)
	if err := os.WriteFile(filepath.Join(p.uploadDir, uploadID), []byte("not audio at all"), 0o644); err != nil {
		t.Fatal(err)
	}
	if rec := post(p, `{"uploadId":"`+uploadID+`","jobId":"`+jobID+`"}`); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("garbage: status %d, want 422", rec.Code)
	}
	if rec := post(p, `{"uploadId":"../../etc/passwd","jobId":"`+jobID+`"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("traversal: status %d, want 400", rec.Code)
	}
	missing := "0193c0de-0000-7000-8000-0000000000ff"
	if rec := post(p, `{"uploadId":"`+missing+`","jobId":"`+jobID+`"}`); rec.Code != http.StatusNotFound {
		t.Fatalf("missing: status %d, want 404", rec.Code)
	}
}
