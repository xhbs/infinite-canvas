package handler

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/service"
	"gorm.io/gorm"
)

// StorageConfig 返回公开存储配置。
func StorageConfig(w http.ResponseWriter, r *http.Request) {
	config, err := service.PublicStorageConfig()
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, config)
}

// SaveUserStorageProvider 保存用户配置的存储提供商。
func SaveUserStorageProvider(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Provider service.UserStorageProviders `json:"provider"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		Fail(w, "配置内容格式错误")
		return
	}
	config, err := service.SaveCurrentUserStorageProvider(r.Context(), request.Provider)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, config)
}

// MeasureUserStorageProvider 统计用户存储提供商的已用容量。
func MeasureUserStorageProvider(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Provider service.StorageObjectProviderInput `json:"provider"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		Fail(w, "配置内容格式错误")
		return
	}
	result, err := service.MeasureUserStorageProvider(r.Context(), request.Provider)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, result)
}

// UploadUpyunReference uploads one reference file from the local server to Upyun.
func UploadUpyunReference(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 201*1024*1024)
	file, header, err := r.FormFile("file")
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	if err != nil {
		Fail(w, "请选择要上传的参考素材（图片最大 50 MB，视频最大 200 MB）")
		return
	}
	defer file.Close()
	object, err := service.UploadUpyunReference(r.Context(), service.UpyunReferenceUploadInput{
		Operator:  r.FormValue("operator"),
		Password:  r.FormValue("password"),
		Bucket:    r.FormValue("bucket"),
		PublicURL: r.FormValue("publicBaseUrl"),
		ObjectKey: r.FormValue("objectKey"),
		MimeType:  header.Header.Get("Content-Type"),
		Size:      header.Size,
		Body:      file,
	})
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, object)
}

// DeleteUpyunReference removes one temporary reference file from Upyun.
func DeleteUpyunReference(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Operator  string `json:"operator"`
		Password  string `json:"password"`
		Bucket    string `json:"bucket"`
		ObjectKey string `json:"objectKey"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		Fail(w, "删除参数格式错误")
		return
	}
	if err := service.DeleteUpyunReference(r.Context(), request.Operator, request.Password, request.Bucket, request.ObjectKey); err != nil {
		FailError(w, err)
		return
	}
	OK(w, true)
}

// UploadFile 上传文件到对象存储。
func UploadFile(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 201*1024*1024)
	file, header, err := r.FormFile("file")
	if err != nil {
		Fail(w, "请选择要上传的文件")
		return
	}
	defer file.Close()
	data, err := io.ReadAll(file)
	if err != nil {
		FailError(w, err)
		return
	}
	contentType := header.Header.Get("Content-Type")
	if strings.TrimSpace(contentType) == "" {
		contentType = http.DetectContentType(data)
	}
	var provider *service.StorageObjectProviderInput
	if raw := strings.TrimSpace(r.FormValue("provider")); raw != "" {
		var parsed service.StorageObjectProviderInput
		if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
			Fail(w, "用户对象存储配置格式错误")
			return
		}
		provider = &parsed
	}
	object, err := service.UploadStorageObjectWithProvider(r.Context(), header.Filename, contentType, data, provider)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, object)
}

// UploadTemporaryFile 匿名上传临时素材。
func UploadTemporaryFile(w http.ResponseWriter, r *http.Request) {
	link, err := service.UploadTemporaryFile(r.Context(), r.Body, r.Header.Get("Content-Type"), r.ContentLength)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, link)
}

// RegisterDirectFile 登记浏览器已直传至用户 WebDAV 的文件。
func RegisterDirectFile(w http.ResponseWriter, r *http.Request) {
	var request service.DirectStorageObjectInput
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		Fail(w, "文件信息格式错误")
		return
	}
	object, err := service.RegisterDirectStorageObject(r.Context(), request)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, object)
}

// DeleteFile 删除文件。
func DeleteFile(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		Provider *service.StorageObjectProviderInput `json:"provider"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&request)
	}
	if err := service.DeleteStorageObject(r.Context(), id, request.Provider); err != nil {
		FailError(w, err)
		return
	}
	OK(w, true)
}

// DeleteDirectFileRecord 删除浏览器已直接删除的 WebDAV 文件索引。
func DeleteDirectFileRecord(w http.ResponseWriter, r *http.Request, id string) {
	if err := service.DeleteDirectStorageObjectRecord(r.Context(), id); err != nil {
		FailError(w, err)
		return
	}
	OK(w, true)
}

// FileContent 获取文件内容。
func FileContent(w http.ResponseWriter, r *http.Request, id string) {
	download, err := service.DownloadStorageObject(r.Context(), id, r.Header.Get("Range"))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		FailWithStatus(w, http.StatusNotFound, "文件不存在")
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	serveStorageDownload(w, r, download, download.Object.ObjectKey, "private, max-age=86400, immutable")
}

// PublicFileContent 通过临时签名公网链接读取参考素材内容，供外部 AI 上游直接拉取。
func PublicFileContent(w http.ResponseWriter, r *http.Request, id, name string) {
	download, err := service.DownloadSignedStorageObject(
		r.Context(),
		id,
		name,
		r.URL.Query().Get("exp"),
		r.URL.Query().Get("sig"),
		r.Header.Get("Range"),
	)
	if errors.Is(err, service.ErrInvalidPublicFileSignature) {
		FailWithStatus(w, http.StatusForbidden, err.Error())
		return
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		FailWithStatus(w, http.StatusNotFound, "文件不存在")
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	serveStorageDownload(w, r, download, name, "private, max-age=3600")
}

func serveStorageDownload(w http.ResponseWriter, r *http.Request, download service.DownloadedStorageObject, name, cacheControl string) {
	defer download.Stream.Close()
	w.Header().Set("Content-Type", download.Object.MimeType)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	if download.LocalFile != nil {
		http.ServeContent(w, r, name, download.ModTime, download.LocalFile)
		return
	}
	if download.AcceptRanges {
		w.Header().Set("Accept-Ranges", "bytes")
	}
	if download.ContentRange != "" {
		w.Header().Set("Content-Range", download.ContentRange)
	}
	if download.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(download.ContentLength, 10))
	}
	if download.StatusCode != 0 {
		w.WriteHeader(download.StatusCode)
	}
	if r.Method == http.MethodHead {
		return
	}
	_, _ = io.Copy(w, download.Stream)
}

// FileInfo 获取文件元数据。
func FileInfo(w http.ResponseWriter, r *http.Request, id string) {
	object, err := service.StorageObjectInfo(r.Context(), id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		FailWithStatus(w, http.StatusNotFound, "文件不存在")
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, object)
}

// AdminMeasureStorageProvider 管理员统计存储容量。
func AdminMeasureStorageProvider(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Index    int                    `json:"index"`
		Provider *model.StorageProvider `json:"provider"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		Fail(w, "配置内容格式错误")
		return
	}
	result, err := service.MeasureAdminStorageProvider(request.Index, request.Provider)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, result)
}

// ProxyImage 代理图片请求（解决跨域和机器人检测问题）。
func ProxyImage(w http.ResponseWriter, r *http.Request) {
	targetURL := r.URL.Query().Get("url")
	if targetURL == "" {
		Fail(w, "url 参数不能为空")
		return
	}
	if !strings.HasPrefix(targetURL, "http://") && !strings.HasPrefix(targetURL, "https://") {
		Fail(w, "无效的 url")
		return
	}
	startedAt := time.Now()
	targetHost := "unknown"
	if parsedURL, err := url.Parse(targetURL); err == nil {
		targetHost = parsedURL.Hostname()
	}
	log.Printf("proxy image started: host=%s", targetHost)
	client, err := service.ImageProxyHTTPClient()
	if err != nil {
		log.Printf("proxy image client setup failed")
		FailWithStatus(w, http.StatusInternalServerError, "图片代理配置无效")
		return
	}
	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		log.Printf("proxy image request build failed: host=%s elapsed=%s err=%v", targetHost, time.Since(startedAt), err)
		FailError(w, err)
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Pragma", "no-cache")

	resp, err := client.Do(req)
	if err != nil {
		log.Printf("proxy image upstream request failed: host=%s elapsed=%s err=%v", targetHost, time.Since(startedAt), err)
		FailWithStatus(w, http.StatusBadGateway, "代理图片请求失败")
		return
	}
	defer resp.Body.Close()
	upstreamElapsed := time.Since(startedAt)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("proxy image upstream returned error: host=%s status=%d elapsed=%s", targetHost, resp.StatusCode, upstreamElapsed)
		FailWithStatus(w, http.StatusBadGateway, "代理图片请求失败: "+resp.Status)
		return
	}
	contentType := resp.Header.Get("Content-Type")
	isImage := strings.HasPrefix(contentType, "image/")
	var data []byte
	var bodyElapsed time.Duration
	if isImage {
		bodyStartedAt := time.Now()
		data, err = io.ReadAll(resp.Body)
		if err != nil {
			log.Printf("proxy image body read failed: host=%s status=%d upstream_elapsed=%s body_elapsed=%s err=%v", targetHost, resp.StatusCode, upstreamElapsed, time.Since(bodyStartedAt), err)
			FailWithStatus(w, http.StatusBadGateway, "代理图片请求失败")
			return
		}
		bodyElapsed = time.Since(bodyStartedAt)
	}
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(resp.StatusCode)
	if isImage {
		writeStartedAt := time.Now()
		written, writeErr := w.Write(data)
		log.Printf("proxy image completed: host=%s status=%d bytes=%d upstream_elapsed=%s body_elapsed=%s response_elapsed=%s total_elapsed=%s err=%v", targetHost, resp.StatusCode, len(data), upstreamElapsed, bodyElapsed, time.Since(writeStartedAt), time.Since(startedAt), writeErr)
		if writeErr != nil {
			return
		}
		if written != len(data) {
			log.Printf("proxy image response incomplete: host=%s written=%d expected=%d", targetHost, written, len(data))
		}
		return
	}
	_, _ = io.Copy(w, resp.Body)
}
