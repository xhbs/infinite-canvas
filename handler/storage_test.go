package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
	"github.com/tigerowo/infinite-canvas/service"
)

func TestLocalStorageHTTP(t *testing.T) {
	const marker = "LOCAL_STORAGE_HTTP_TEST_CHILD"
	if os.Getenv(marker) != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestLocalStorageHTTP$", "-test.timeout=40s", "-test.v")
		cmd.Env = append(os.Environ(), marker+"=1")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated storage HTTP test: %v\n%s", err, output)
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

	var form bytes.Buffer
	writer := multipart.NewWriter(&form)
	part, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="video.mp4"`},
		"Content-Type":        {"video/mp4"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(part, "0123456789")
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	uploadRequest := httptest.NewRequest(http.MethodPost, "/api/v1/files", &form)
	uploadRequest.Header.Set("Content-Type", writer.FormDataContentType())
	uploadRequest = uploadRequest.WithContext(service.WithUser(uploadRequest.Context(), model.AuthUser{ID: "http-owner", Role: model.UserRoleUser}))
	uploadResponse := httptest.NewRecorder()
	UploadFile(uploadResponse, uploadRequest)
	var uploaded struct {
		Data service.UploadedStorageObject `json:"data"`
	}
	if err := json.Unmarshal(uploadResponse.Body.Bytes(), &uploaded); err != nil || uploaded.Data.ID == "" {
		t.Fatalf("upload response: %s, %v", uploadResponse.Body.String(), err)
	}
	if uploaded.Data.MimeType != "video/mp4" || uploaded.Data.Bytes != 10 || uploaded.Data.StorageKey != "server:"+uploaded.Data.ID {
		t.Fatalf("upload result: %+v", uploaded.Data)
	}
	missing := httptest.NewRecorder()
	FileInfo(missing, httptest.NewRequest(http.MethodGet, "/api/files/missing", nil), "missing")
	if missing.Code != http.StatusNotFound {
		t.Fatalf("missing metadata status=%d", missing.Code)
	}
	for _, test := range []struct {
		name, method, byteRange, ifRange, ifModified string
		status                                       int
		body, contentRange                           string
	}{
		{name: "full", status: 200, body: "0123456789"},
		{name: "closed range", byteRange: "bytes=2-5", status: 206, body: "2345", contentRange: "bytes 2-5/10"},
		{name: "suffix", byteRange: "bytes=-3", status: 206, body: "789", contentRange: "bytes 7-9/10"},
		{name: "open range", byteRange: "bytes=7-", status: 206, body: "789", contentRange: "bytes 7-9/10"},
		{name: "unsatisfiable", byteRange: "bytes=20-", status: 416, contentRange: "bytes */10"},
		{name: "malformed", byteRange: "bytes=bad", status: 416},
		{name: "multi range", byteRange: "bytes=0-1,8-9", status: 206},
		{name: "if range mismatch", byteRange: "bytes=2-5", ifRange: `"old"`, status: 200, body: "0123456789"},
		{name: "not modified", ifModified: time.Now().Add(time.Hour).UTC().Format(http.TimeFormat), status: 304},
		{name: "head", method: http.MethodHead, status: 200},
	} {
		t.Run(test.name, func(t *testing.T) {
			method := test.method
			if method == "" {
				method = http.MethodGet
			}
			request := httptest.NewRequest(method, uploaded.Data.URL, nil)
			request = request.WithContext(service.WithUser(request.Context(), model.AuthUser{ID: "http-owner", Role: model.UserRoleUser}))
			request.Header.Set("Range", test.byteRange)
			request.Header.Set("If-Range", test.ifRange)
			request.Header.Set("If-Modified-Since", test.ifModified)
			response := httptest.NewRecorder()
			FileContent(response, request, uploaded.Data.ID)
			if response.Header().Get("X-Content-Type-Options") != "nosniff" || response.Header().Get("Content-Security-Policy") != "sandbox; default-src 'none'" {
				t.Fatal("local files must not execute scripts in the application origin")
			}
			if response.Code != test.status || response.Header().Get("Content-Range") != test.contentRange {
				t.Fatalf("status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
			}
			if test.name == "multi range" {
				mediaType, params, err := mime.ParseMediaType(response.Header().Get("Content-Type"))
				if err != nil || mediaType != "multipart/byteranges" {
					t.Fatalf("multipart content type: %s, %v", mediaType, err)
				}
				reader := multipart.NewReader(response.Body, params["boundary"])
				for _, want := range []string{"01", "89"} {
					part, err := reader.NextPart()
					if err != nil {
						t.Fatal(err)
					}
					body, err := io.ReadAll(part)
					if err != nil || string(body) != want {
						t.Fatalf("multipart body=%q, %v", body, err)
					}
				}
				return
			}
			if test.status != 416 && response.Body.String() != test.body {
				t.Fatalf("body=%q, want %q", response.Body.String(), test.body)
			}
			if test.status == 206 && (!strings.Contains(response.Header().Get("Content-Type"), "video/mp4") || response.Header().Get("Accept-Ranges") != "bytes") {
				t.Fatalf("range headers=%v", response.Header())
			}
		})
	}
	unauthorized := httptest.NewRecorder()
	FileContent(unauthorized, httptest.NewRequest(http.MethodGet, uploaded.Data.URL, nil), uploaded.Data.ID)
	if unauthorized.Code != http.StatusNotFound {
		t.Fatalf("anonymous content status=%d", unauthorized.Code)
	}
	foreignRequest := httptest.NewRequest(http.MethodGet, uploaded.Data.URL, nil)
	foreignRequest = foreignRequest.WithContext(service.WithUser(foreignRequest.Context(), model.AuthUser{ID: "other-user", Role: model.UserRoleUser}))
	foreign := httptest.NewRecorder()
	FileContent(foreign, foreignRequest, uploaded.Data.ID)
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("foreign content status=%d", foreign.Code)
	}
}
