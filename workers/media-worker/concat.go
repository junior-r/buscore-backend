package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"buscore/workers/internal/httpx"
)

// Inputs are playback files this worker wrote: "<jobId>/playback.ogg", nothing else.
var playbackRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/playback\.ogg$`)

const maxConcatInputs = 200

type concatRequest struct {
	SessionID string   `json:"sessionId"`
	Version   int      `json:"version"`
	Inputs    []string `json:"inputs"`
}

type concatResponse struct {
	Playback mediaFile `json:"playback"`
	Peaks    mediaFile `json:"peaks"`
}

// handleConcat joins a class's prepared playback files, in the given order, into one Opus file
// plus peaks under MEDIA_DIR/sessions/<sessionId>/v<version>/. Idempotent like prepare.
func (p preparer) handleConcat(w http.ResponseWriter, r *http.Request) {
	var req concatRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil ||
		!uuidRe.MatchString(req.SessionID) || req.Version < 0 || len(req.Inputs) == 0 || len(req.Inputs) > maxConcatInputs {
		httpx.Problem(w, http.StatusBadRequest, "VALIDATION_FAILED", "sessionId (UUID), version (>= 0) and 1-200 inputs are required")
		return
	}
	for _, in := range req.Inputs {
		if !playbackRe.MatchString(in) {
			httpx.Problem(w, http.StatusBadRequest, "VALIDATION_FAILED", "inputs must be <jobId>/playback.ogg")
			return
		}
	}
	res, err := p.concat(r.Context(), req)
	switch {
	case err == nil:
		httpx.JSON(w, http.StatusOK, res)
	case os.IsNotExist(err):
		httpx.Problem(w, http.StatusNotFound, "INPUT_NOT_FOUND", err.Error())
	default:
		httpx.Problem(w, http.StatusInternalServerError, "CONCAT_FAILED", err.Error())
	}
}

func (p preparer) concat(ctx context.Context, req concatRequest) (*concatResponse, error) {
	rel := filepath.Join("sessions", req.SessionID, "v"+strconv.Itoa(req.Version))
	outDir := filepath.Join(p.mediaDir, rel)
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return nil, err
	}
	// ffmpeg concat demuxer list; paths are validated above, quotes escaped anyway.
	var list strings.Builder
	for _, in := range req.Inputs {
		abs := filepath.Join(p.mediaDir, in)
		if _, err := os.Stat(abs); err != nil {
			return nil, err
		}
		fmt.Fprintf(&list, "file '%s'\n", strings.ReplaceAll(abs, "'", `'\''`))
	}
	listPath := filepath.Join(outDir, "inputs.txt")
	if err := os.WriteFile(listPath, []byte(list.String()), 0o640); err != nil {
		return nil, err
	}
	defer os.Remove(listPath)

	// Re-encode (not stream copy) so the joined Ogg has clean, continuous timestamps.
	relPlayback := filepath.Join(rel, "playback.ogg")
	final := filepath.Join(p.mediaDir, relPlayback)
	tmp := final + ".part"
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
		"-f", "concat", "-safe", "0", "-i", listPath, "-vn", "-map_metadata", "-1",
		"-c:a", "libopus", "-b:a", "64k", "-application", "audio", "-f", "ogg", tmp)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = os.Remove(tmp)
		return nil, fmt.Errorf("ffmpeg concat: %v: %s", err, lastLine(stderr.String()))
	}
	if err := os.Rename(tmp, final); err != nil {
		return nil, err
	}
	info, err := os.Stat(final)
	if err != nil {
		return nil, err
	}
	peaks, err := p.peaks(ctx, final, rel)
	if err != nil {
		return nil, err
	}
	return &concatResponse{Playback: mediaFile{Path: relPlayback, SizeBytes: info.Size()}, Peaks: peaks}, nil
}
