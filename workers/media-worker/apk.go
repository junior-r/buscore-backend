package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"

	"github.com/avast/apkparser"
	"github.com/avast/apkverifier"

	"buscore/workers/internal/httpx"
)

// APK files are named "<releaseId>.apk" by the API; nothing else is accepted.
var apkNameRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.apk$`)

var errInvalidAPK = errors.New("invalid apk")

type apkInspector struct {
	dir string
}

type apkRequest struct {
	File string `json:"file"`
}

type apkInfo struct {
	PackageName     string   `json:"packageName"`
	VersionCode     int64    `json:"versionCode"`
	VersionName     string   `json:"versionName"`
	MinSdk          int      `json:"minSdk"`
	TargetSdk       int      `json:"targetSdk"`
	SigningScheme   int      `json:"signingScheme"`
	SigningCertsSHA []string `json:"signingCertSha256"` // hex SHA-256 of each signer's certificate (DER)
	SHA256          string   `json:"sha256"`
	SizeBytes       int64    `json:"sizeBytes"`
}

// manifest is the subset of AndroidManifest.xml BusCore checks. Attributes match by local name.
type manifest struct {
	Package     string `xml:"package,attr"`
	VersionCode string `xml:"versionCode,attr"`
	VersionName string `xml:"versionName,attr"`
	UsesSdk     struct {
		Min    string `xml:"minSdkVersion,attr"`
		Target string `xml:"targetSdkVersion,attr"`
	} `xml:"uses-sdk"`
}

// handleInspect verifies the APK signature (v1/v2/v3, full cryptographic check) and reads its
// manifest. The API decides whether to publish (package name, pinned certificate, versionCode).
func (a apkInspector) handleInspect(w http.ResponseWriter, r *http.Request) {
	var req apkRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil || !apkNameRe.MatchString(req.File) {
		httpx.Problem(w, http.StatusBadRequest, "VALIDATION_FAILED", "file must be <uuid>.apk")
		return
	}
	info, err := a.inspect(filepath.Join(a.dir, req.File))
	switch {
	case errors.Is(err, os.ErrNotExist):
		httpx.Problem(w, http.StatusNotFound, "APK_NOT_FOUND", "apk file not found")
	case errors.Is(err, errInvalidAPK):
		httpx.Problem(w, http.StatusUnprocessableEntity, "INVALID_APK", err.Error())
	case err != nil:
		httpx.Problem(w, http.StatusInternalServerError, "INSPECT_FAILED", err.Error())
	default:
		httpx.JSON(w, http.StatusOK, info)
	}
}

func (a apkInspector) inspect(path string) (*apkInfo, error) {
	stat, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	sum, err := sha256File(path)
	if err != nil {
		return nil, err
	}

	verified, err := apkverifier.Verify(path, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: signature verification failed: %v", errInvalidAPK, err)
	}
	var certs []string
	for _, chain := range verified.SignerCerts {
		if len(chain) == 0 {
			continue
		}
		digest := sha256.Sum256(chain[0].Raw)
		certs = append(certs, hex.EncodeToString(digest[:]))
	}
	if len(certs) == 0 {
		return nil, fmt.Errorf("%w: no signing certificate", errInvalidAPK)
	}

	var buf bytes.Buffer
	enc := xml.NewEncoder(&buf)
	if zipErr, _, manifestErr := apkparser.ParseApk(path, enc); zipErr != nil || manifestErr != nil {
		return nil, fmt.Errorf("%w: cannot read AndroidManifest.xml", errInvalidAPK)
	}
	if err := enc.Flush(); err != nil {
		return nil, err
	}
	var m manifest
	if err := xml.Unmarshal(buf.Bytes(), &m); err != nil || m.Package == "" {
		return nil, fmt.Errorf("%w: manifest without package name", errInvalidAPK)
	}
	versionCode, err := strconv.ParseInt(m.VersionCode, 10, 64)
	if err != nil || versionCode <= 0 {
		return nil, fmt.Errorf("%w: invalid versionCode %q", errInvalidAPK, m.VersionCode)
	}
	minSdk, _ := strconv.Atoi(m.UsesSdk.Min)
	targetSdk, _ := strconv.Atoi(m.UsesSdk.Target)
	return &apkInfo{
		PackageName:     m.Package,
		VersionCode:     versionCode,
		VersionName:     m.VersionName,
		MinSdk:          minSdk,
		TargetSdk:       targetSdk,
		SigningScheme:   verified.SigningSchemeId,
		SigningCertsSHA: certs,
		SHA256:          sum,
		SizeBytes:       stat.Size(),
	}, nil
}
