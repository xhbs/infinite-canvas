package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"os"
	"os/exec"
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
}
