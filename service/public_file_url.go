package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"mime"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/repository"
	"gorm.io/gorm"
)

const publicReferenceURLTTL = 2 * time.Hour

// ErrInvalidPublicFileSignature indicates a missing, tampered, or expired signed public file URL.
var ErrInvalidPublicFileSignature = errors.New("临时文件链接无效或已过期")

func publicFileBaseURL() string {
	raw := strings.TrimRight(strings.TrimSpace(config.Cfg.CanvasWebURL), "/")
	if raw == "" {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Host == "" || parsed.User != nil {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" || host == "localhost" || host == "127.0.0.1" || host == "::1" || strings.HasSuffix(host, ".local") {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()) {
		return ""
	}
	return raw
}

func canSignPublicFileURL() bool {
	return publicFileBaseURL() != "" && strings.TrimSpace(config.Cfg.JWTSecret) != ""
}

func publicFileName(mediaType string) string {
	mediaType = strings.ToLower(strings.TrimSpace(strings.SplitN(mediaType, ";", 2)[0]))
	switch mediaType {
	case "image/png":
		return "ref.png"
	case "image/jpeg", "image/jpg":
		return "ref.jpg"
	case "image/webp":
		return "ref.webp"
	case "image/gif":
		return "ref.gif"
	case "image/avif":
		return "ref.avif"
	case "video/mp4":
		return "ref.mp4"
	case "video/webm":
		return "ref.webm"
	case "video/quicktime":
		return "ref.mov"
	case "audio/mpeg", "audio/mp3":
		return "ref.mp3"
	case "audio/wav", "audio/x-wav":
		return "ref.wav"
	case "audio/ogg":
		return "ref.ogg"
	case "audio/mp4", "audio/aac":
		return "ref.m4a"
	}
	if extensions, _ := mime.ExtensionsByType(mediaType); len(extensions) > 0 && strings.HasPrefix(extensions[0], ".") {
		return "ref" + extensions[0]
	}
	return "ref.bin"
}

func computePublicFileSignature(id, name string, exp int64) string {
	secret := strings.TrimSpace(config.Cfg.JWTSecret)
	if secret == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte("public-file:" + id + ":" + name + ":" + strconv.FormatInt(exp, 10)))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// SignPublicFileURL generates a temporary HMAC-signed public HTTPS URL for a stored media file.
func SignPublicFileURL(id, mediaType string, ttl time.Duration) string {
	base := publicFileBaseURL()
	if base == "" || strings.TrimSpace(id) == "" || ttl <= 0 {
		return ""
	}
	name := publicFileName(mediaType)
	exp := time.Now().Add(ttl).Unix()
	sig := computePublicFileSignature(id, name, exp)
	if sig == "" {
		return ""
	}
	return base + "/api/files/" + url.PathEscape(id) + "/public/" + url.PathEscape(name) + "?exp=" + strconv.FormatInt(exp, 10) + "&sig=" + sig
}

// VerifyPublicFileSignature checks the HMAC signature and expiration timestamp of a public file URL.
func VerifyPublicFileSignature(id, name, expStr, sig string, at time.Time) bool {
	if strings.TrimSpace(id) == "" || strings.TrimSpace(name) == "" || strings.TrimSpace(expStr) == "" || strings.TrimSpace(sig) == "" {
		return false
	}
	exp, err := strconv.ParseInt(strings.TrimSpace(expStr), 10, 64)
	if err != nil || exp < at.Unix() {
		return false
	}
	expected := computePublicFileSignature(id, name, exp)
	if expected == "" {
		return false
	}
	return hmac.Equal([]byte(sig), []byte(expected))
}

// DownloadSignedStorageObject validates a signed public URL and opens the underlying media object.
func DownloadSignedStorageObject(_ context.Context, id, name, expStr, sig, rangeHeader string) (DownloadedStorageObject, error) {
	if !VerifyPublicFileSignature(id, name, expStr, sig, time.Now()) {
		return DownloadedStorageObject{}, ErrInvalidPublicFileSignature
	}
	object, err := repository.GetStorageObject(id)
	if err != nil {
		return DownloadedStorageObject{}, err
	}
	mediaType := strings.ToLower(strings.TrimSpace(strings.SplitN(object.MimeType, ";", 2)[0]))
	if !isReferenceMedia(mediaType) {
		return DownloadedStorageObject{}, gorm.ErrRecordNotFound
	}
	return downloadStorageObjectByRecord(object, rangeHeader)
}
