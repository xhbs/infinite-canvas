package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/url"
	"os"
	"os/exec"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

func TestPrepareTaskReferencesServerMedia(t *testing.T) {
	const marker = "TASK_REFERENCES_TEST_CHILD"
	if os.Getenv(marker) != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestPrepareTaskReferencesServerMedia$", "-test.timeout=40s", "-test.v")
		cmd.Env = append(os.Environ(), marker+"=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated task reference test: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}

	config.Cfg = config.Config{StorageDriver: "sqlite", DatabaseDSN: ":memory:", LocalStorageDir: t.TempDir()}
	db, err := repository.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })

	owner := WithUser(context.Background(), model.AuthUser{ID: "ref-owner", Role: model.UserRoleUser})
	pngBytes := []byte("\x89PNG\r\n\x1a\nfake-png-bytes")
	uploaded, err := UploadStorageObject(owner, "sample.png", "image/png", pngBytes)
	if err != nil {
		t.Fatal(err)
	}
	filePath := "/api/files/" + uploaded.ID + "/content"
	wantBase64 := base64.StdEncoding.EncodeToString(pngBytes)

	t.Run("chat image_url resolves to inline data URL without upyun", func(t *testing.T) {
		raw := []byte(`{"model":"gpt-4o","messages":[{"role":"user","content":[{"type":"text","text":"hi"},{"type":"image_url","image_url":{"url":"` + filePath + `"}}]}]}`)
		body, ct, refs, err := PrepareTaskReferences(owner, "chat", "", "gpt-4o", raw, "application/json")
		if err != nil {
			t.Fatalf("PrepareTaskReferences chat error: %v", err)
		}
		defer refs.Finish()
		if ct != "application/json" || !strings.Contains(string(body), "data:image/png;base64,"+wantBase64) {
			t.Fatalf("unexpected chat body: %s", string(body))
		}
	})

	t.Run("gemini inlineData resolves private reference to base64", func(t *testing.T) {
		raw := []byte(`{"model":"gemini-2.5-flash","contents":[{"role":"user","parts":[{"text":"look"},{"inlineData":{"mimeType":"image/png","data":"` + filePath + `"}}]}]}`)
		body, _, refs, err := PrepareTaskReferences(owner, "chat", "", "gemini-2.5-flash", raw, "application/json")
		if err != nil {
			t.Fatalf("PrepareTaskReferences gemini error: %v", err)
		}
		defer refs.Finish()
		var parsed struct {
			Contents []struct {
				Parts []struct {
					InlineData *struct {
						MimeType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"contents"`
		}
		if err := json.Unmarshal(body, &parsed); err != nil {
			t.Fatal(err)
		}
		got := parsed.Contents[0].Parts[1].InlineData
		if got == nil || got.MimeType != "image/png" || got.Data != wantBase64 {
			t.Fatalf("unexpected inlineData: %+v", got)
		}
	})

	t.Run("multipart image edit resolves private path to binary file part", func(t *testing.T) {
		var buf bytes.Buffer
		w := multipart.NewWriter(&buf)
		_ = w.WriteField("model", "gpt-image-2")
		_ = w.WriteField("prompt", "edit")
		_ = w.WriteField("image", filePath)
		_ = w.Close()

		body, ct, refs, err := PrepareTaskReferences(owner, "image", "task-1", "gpt-image-2", buf.Bytes(), w.FormDataContentType())
		if err != nil {
			t.Fatalf("PrepareTaskReferences multipart image error: %v", err)
		}
		defer refs.Finish()

		_, params, err := mime.ParseMediaType(ct)
		if err != nil {
			t.Fatal(err)
		}
		mr := multipart.NewReader(bytes.NewReader(body), params["boundary"])
		foundFile := false
		for {
			part, err := mr.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			if part.FormName() == "image" {
				if part.FileName() == "" {
					t.Fatalf("expected binary file part for image field, got text field")
				}
				content, _ := io.ReadAll(part)
				if !bytes.Equal(content, pngBytes) {
					t.Fatalf("file content mismatch: %q", string(content))
				}
				foundFile = true
			}
		}
		if !foundFile {
			t.Fatalf("image file part not found in rewritten multipart body")
		}
	})

	t.Run("workflow validation and reader accept private server reference", func(t *testing.T) {
		if err := validateWorkflowMedia(filePath, "image:0", false); err != nil {
			t.Fatalf("validateWorkflowMedia failed: %v", err)
		}
		data, mimeType, err := readWorkflowMedia(owner, filePath, 64<<20)
		if err != nil {
			t.Fatalf("readWorkflowMedia failed: %v", err)
		}
		if mimeType != "image/png" || !bytes.Equal(data, pngBytes) {
			t.Fatalf("unexpected workflow media: mime=%s bytes=%q", mimeType, string(data))
		}
	})

	t.Run("signed public URLs are emitted for video and chengmeng when HTTPS CANVAS_WEB_URL is set", func(t *testing.T) {
		prevWebURL, prevSecret := config.Cfg.CanvasWebURL, config.Cfg.JWTSecret
		config.Cfg.CanvasWebURL = "https://canvas.example.com"
		config.Cfg.JWTSecret = "test-signing-secret"
		t.Cleanup(func() {
			config.Cfg.CanvasWebURL = prevWebURL
			config.Cfg.JWTSecret = prevSecret
		})

		// Video JSON reference should become a signed public HTTPS URL without Upyun.
		rawVideo := []byte(`{"model":"doubao-seedance-2-0-260128-aicost","image_url":"` + filePath + `"}`)
		videoBody, _, refs, err := PrepareTaskReferences(owner, "video", "task-v1", "doubao-seedance-2-0-260128-aicost", rawVideo, "application/json")
		if err != nil {
			t.Fatalf("PrepareTaskReferences video JSON error: %v", err)
		}
		defer refs.Finish()
		var parsedVideo struct {
			ImageURL string `json:"image_url"`
		}
		if err := json.Unmarshal(videoBody, &parsedVideo); err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(parsedVideo.ImageURL, "https://canvas.example.com/api/files/"+uploaded.ID+"/public/ref.png?") {
			t.Fatalf("unexpected signed video image_url: %s", parsedVideo.ImageURL)
		}

		// Verify signature validation and signed download.
		parsedURL, err := url.Parse(parsedVideo.ImageURL)
		if err != nil {
			t.Fatal(err)
		}
		exp := parsedURL.Query().Get("exp")
		sig := parsedURL.Query().Get("sig")
		name := path.Base(parsedURL.Path)
		if !VerifyPublicFileSignature(uploaded.ID, name, exp, sig, time.Now()) {
			t.Fatalf("expected valid signature for %s", parsedVideo.ImageURL)
		}
		if VerifyPublicFileSignature(uploaded.ID, name, exp, sig+"x", time.Now()) {
			t.Fatalf("expected tampered signature to fail")
		}
		if VerifyPublicFileSignature(uploaded.ID, "other.png", exp, sig, time.Now()) {
			t.Fatalf("expected tampered filename to fail")
		}
		if VerifyPublicFileSignature(uploaded.ID, name, exp, sig, time.Now().Add(3*time.Hour)) {
			t.Fatalf("expected expired signature to fail")
		}
		dl, err := DownloadSignedStorageObject(context.Background(), uploaded.ID, name, exp, sig, "")
		if err != nil {
			t.Fatalf("DownloadSignedStorageObject failed: %v", err)
		}
		gotBytes, _ := io.ReadAll(dl.Stream)
		_ = dl.Stream.Close()
		if !bytes.Equal(gotBytes, pngBytes) {
			t.Fatalf("signed download bytes mismatch: %q", string(gotBytes))
		}
		if _, err := DownloadSignedStorageObject(context.Background(), uploaded.ID, name, exp, "bad-sig", ""); err != ErrInvalidPublicFileSignature {
			t.Fatalf("expected ErrInvalidPublicFileSignature, got %v", err)
		}

		// Video multipart (-aicost and regular) should emit signed URL text field.
		var vbuf bytes.Buffer
		vw := multipart.NewWriter(&vbuf)
		_ = vw.WriteField("model", "doubao-seedance-2-0-260128-aicost")
		_ = vw.WriteField("input_reference", filePath)
		_ = vw.Close()
		mpBody, mpCT, mpRefs, err := PrepareTaskReferences(owner, "video", "task-v2", "doubao-seedance-2-0-260128-aicost", vbuf.Bytes(), vw.FormDataContentType())
		if err != nil {
			t.Fatalf("PrepareTaskReferences video multipart error: %v", err)
		}
		defer mpRefs.Finish()
		_, mpParams, err := mime.ParseMediaType(mpCT)
		if err != nil {
			t.Fatal(err)
		}
		mr := multipart.NewReader(bytes.NewReader(mpBody), mpParams["boundary"])
		foundSigned := false
		for {
			part, err := mr.NextPart()
			if err == io.EOF {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			if part.FormName() == "input_reference" {
				val, _ := io.ReadAll(part)
				if strings.HasPrefix(string(val), "https://canvas.example.com/api/files/"+uploaded.ID+"/public/ref.png?") {
					foundSigned = true
				}
			}
		}
		if !foundSigned {
			t.Fatalf("expected signed public URL in video multipart input_reference")
		}

		// Chat must still inline data URL rather than emitting signed public URL.
		rawChat := []byte(`{"model":"gpt-4o","messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"` + filePath + `"}}]}]}`)
		chatBody, _, chatRefs, err := PrepareTaskReferences(owner, "chat", "", "gpt-4o", rawChat, "application/json")
		if err != nil {
			t.Fatalf("PrepareTaskReferences chat error: %v", err)
		}
		defer chatRefs.Finish()
		if !strings.Contains(string(chatBody), "data:image/png;base64,"+wantBase64) {
			t.Fatalf("expected chat to keep inline base64 data URL, got: %s", string(chatBody))
		}

		// Private/non-HTTPS CANVAS_WEB_URL must never produce signed public URLs.
		config.Cfg.CanvasWebURL = "http://localhost:3000"
		if got := SignPublicFileURL(uploaded.ID, "image/png", time.Hour); got != "" {
			t.Fatalf("expected empty URL for localhost, got %s", got)
		}
	})
}
