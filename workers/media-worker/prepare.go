package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"

	"buscore/workers/internal/httpx"
)

// Ids are UUIDs; anything else is rejected so a request can never name a path outside the roots.
var uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Peaks: 8 kHz mono, 800 samples per peak = 10 peaks per second (audiowaveform JSON v2, 8-bit).
const (
	peaksRate          = 8000
	peaksSamplesPerBin = 800
)

type prepareRequest struct {
	UploadID string `json:"uploadId"`
	JobID    string `json:"jobId"`
}

type mediaFile struct {
	Path      string `json:"path"` // relative to the media root: "<jobId>/<name>"
	SizeBytes int64  `json:"sizeBytes"`
}

type prepareResponse struct {
	DurationSec   float64   `json:"durationSec"`
	Format        string    `json:"format"`
	SizeBytes     int64     `json:"sizeBytes"`
	SHA256        string    `json:"sha256"`
	Transcription mediaFile `json:"transcription"` // Opus 16 kHz mono ~24 kbps (sent to Avra)
	Playback      mediaFile `json:"playback"`      // Opus 48 kHz ~64 kbps (players)
	Peaks         mediaFile `json:"peaks"`
}

// errInvalidMedia: the file is unreadable or has no audio stream. Permanent for the caller.
var errInvalidMedia = errors.New("invalid media")

type preparer struct {
	uploadDir string
	mediaDir  string
}

// handlePrepare probes, hashes and transcodes one finished upload. Idempotent: outputs are
// written to temporary names and renamed, so a retry after a crash simply redoes the work.
func (p preparer) handlePrepare(w http.ResponseWriter, r *http.Request) {
	var req prepareRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil ||
		!uuidRe.MatchString(req.UploadID) || !uuidRe.MatchString(req.JobID) {
		httpx.Problem(w, http.StatusBadRequest, "VALIDATION_FAILED", "uploadId and jobId must be UUIDs")
		return
	}
	res, err := p.prepare(r.Context(), req)
	switch {
	case errors.Is(err, os.ErrNotExist):
		httpx.Problem(w, http.StatusNotFound, "UPLOAD_NOT_FOUND", "upload file not found")
	case errors.Is(err, errInvalidMedia):
		httpx.Problem(w, http.StatusUnprocessableEntity, "INVALID_MEDIA", err.Error())
	case err != nil:
		httpx.Problem(w, http.StatusInternalServerError, "PREPARE_FAILED", err.Error())
	default:
		httpx.JSON(w, http.StatusOK, res)
	}
}

func (p preparer) prepare(ctx context.Context, req prepareRequest) (*prepareResponse, error) {
	input := filepath.Join(p.uploadDir, req.UploadID)
	info, err := os.Stat(input)
	if err != nil {
		return nil, err
	}
	duration, format, err := probe(ctx, input)
	if err != nil {
		return nil, err
	}
	sum, err := sha256File(input)
	if err != nil {
		return nil, err
	}
	outDir := filepath.Join(p.mediaDir, req.JobID)
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return nil, err
	}

	transcription, err := p.transcode(ctx, input, req.JobID, "transcription.ogg",
		"-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", "-application", "voip")
	if err != nil {
		return nil, err
	}
	playback, err := p.transcode(ctx, input, req.JobID, "playback.ogg",
		"-c:a", "libopus", "-b:a", "64k", "-application", "audio")
	if err != nil {
		return nil, err
	}
	peaks, err := p.peaks(ctx, filepath.Join(p.mediaDir, transcription.Path), req.JobID)
	if err != nil {
		return nil, err
	}
	return &prepareResponse{
		DurationSec: duration, Format: format, SizeBytes: info.Size(), SHA256: sum,
		Transcription: transcription, Playback: playback, Peaks: peaks,
	}, nil
}

func probe(ctx context.Context, input string) (float64, string, error) {
	out, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-print_format", "json",
		"-show_format", "-show_streams", input).Output()
	if err != nil {
		return 0, "", fmt.Errorf("%w: ffprobe cannot read the file", errInvalidMedia)
	}
	var parsed struct {
		Streams []struct {
			CodecType string `json:"codec_type"`
		} `json:"streams"`
		Format struct {
			FormatName string `json:"format_name"`
			Duration   string `json:"duration"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		return 0, "", fmt.Errorf("%w: unexpected ffprobe output", errInvalidMedia)
	}
	hasAudio := false
	for _, s := range parsed.Streams {
		hasAudio = hasAudio || s.CodecType == "audio"
	}
	if !hasAudio {
		return 0, "", fmt.Errorf("%w: no audio stream", errInvalidMedia)
	}
	duration, _ := strconv.ParseFloat(parsed.Format.Duration, 64)
	if duration <= 0 {
		return 0, "", fmt.Errorf("%w: zero duration", errInvalidMedia)
	}
	return duration, parsed.Format.FormatName, nil
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (p preparer) transcode(ctx context.Context, input, jobID, name string, codec ...string) (mediaFile, error) {
	rel := filepath.Join(jobID, name)
	final := filepath.Join(p.mediaDir, rel)
	tmp := final + ".part"
	args := append([]string{"-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", input, "-vn", "-map_metadata", "-1"}, codec...)
	args = append(args, "-f", "ogg", tmp)
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = os.Remove(tmp)
		return mediaFile{}, fmt.Errorf("ffmpeg %s: %v: %s", name, err, lastLine(stderr.String()))
	}
	if err := os.Rename(tmp, final); err != nil {
		return mediaFile{}, err
	}
	info, err := os.Stat(final)
	if err != nil {
		return mediaFile{}, err
	}
	return mediaFile{Path: rel, SizeBytes: info.Size()}, nil
}

// peaks decodes to 8 kHz mono PCM and keeps min/max per bin, scaled to 8 bits.
func (p preparer) peaks(ctx context.Context, input, jobID string) (mediaFile, error) {
	cmd := exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", input,
		"-ac", "1", "-ar", strconv.Itoa(peaksRate), "-f", "s16le", "-")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return mediaFile{}, err
	}
	if err := cmd.Start(); err != nil {
		return mediaFile{}, err
	}
	data := make([]int, 0, 4096)
	buf := make([]int16, peaksSamplesPerBin)
	for {
		err := binary.Read(stdout, binary.LittleEndian, buf)
		n := len(buf)
		if errors.Is(err, io.ErrUnexpectedEOF) {
			n = 0 // drop the final partial bin
		} else if err != nil {
			break
		}
		if n == 0 {
			break
		}
		lo, hi := int16(math.MaxInt16), int16(math.MinInt16)
		for _, s := range buf[:n] {
			lo, hi = min(lo, s), max(hi, s)
		}
		data = append(data, int(lo)>>8, int(hi)>>8)
	}
	if err := cmd.Wait(); err != nil {
		return mediaFile{}, fmt.Errorf("ffmpeg peaks: %w", err)
	}
	body, err := json.Marshal(map[string]any{
		"version": 2, "channels": 1, "sample_rate": peaksRate, "samples_per_pixel": peaksSamplesPerBin,
		"bits": 8, "length": len(data) / 2, "data": data,
	})
	if err != nil {
		return mediaFile{}, err
	}
	rel := filepath.Join(jobID, "peaks.json")
	final := filepath.Join(p.mediaDir, rel)
	if err := os.WriteFile(final+".part", body, 0o640); err != nil {
		return mediaFile{}, err
	}
	if err := os.Rename(final+".part", final); err != nil {
		return mediaFile{}, err
	}
	return mediaFile{Path: rel, SizeBytes: int64(len(body))}, nil
}

func lastLine(s string) string {
	lines := bytes.Split(bytes.TrimSpace([]byte(s)), []byte("\n"))
	return string(lines[len(lines)-1])
}
