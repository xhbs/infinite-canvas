package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

type TaskReferences struct {
	ctx         context.Context
	userID      string
	kind        string
	TaskID      string
	config      UpyunConfig
	chengmeng   bool
	inlineFiles bool
	keys        []string
}

func PrepareTaskReferences(ctx context.Context, kind, taskID, modelName string, body []byte, contentType string) ([]byte, string, *TaskReferences, error) {
	if kind == "chat" && !bytes.Contains(body, []byte("/api/files/")) && !bytes.Contains(body, []byte("server:")) {
		return body, contentType, &TaskReferences{}, nil
	}
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" || user.Role == model.UserRoleGuest {
		return nil, "", nil, errors.New("请先登录")
	}
	var upyunCfg UpyunConfig
	if kind != "chat" {
		cfg, err := loadDeliveryConfig(user.ID)
		if err != nil {
			return nil, "", nil, errors.New("读取账号的参考素材配置失败")
		}
		upyunCfg = cfg.Upyun
	}
	refs := &TaskReferences{ctx: ctx, userID: user.ID, kind: kind, TaskID: taskID, config: upyunCfg,
		chengmeng: strings.EqualFold(modelName, "gpt-image-2-chengmeng"), inlineFiles: strings.HasSuffix(strings.ToLower(modelName), "-aicost")}
	var err error
	if strings.HasPrefix(contentType, "multipart/form-data") {
		if kind == "video" || kind == "image" || refs.chengmeng {
			body, contentType, err = refs.multipart(body, contentType)
		}
	} else {
		body, err = refs.jsonBody(body)
	}
	if err != nil {
		refs.Finish()
		return nil, "", nil, err
	}
	return body, contentType, refs, nil
}

func (refs *TaskReferences) usePublicURL() bool {
	return !refs.config.Enabled && refs.kind != "chat" && canSignPublicFileURL()
}

// 在任务入库或提交失败后解除上传保护。回收器会跳过仍在执行的任务。
func (refs *TaskReferences) Finish() {
	if len(refs.keys) == 0 {
		return
	}
	if err := repository.ScheduleUpyunCleanup(refs.keys, time.Now().Unix()); err != nil {
		log.Printf("schedule reference cleanup failed: %v", err)
	}
}

func (refs *TaskReferences) upload(body io.Reader, size int64, mediaType string) (string, error) {
	if refs.TaskID == "" {
		refs.TaskID = "client_video_task_" + uuid.NewString()
	}
	ext := ""
	if extensions, _ := mime.ExtensionsByType(mediaType); len(extensions) > 0 {
		ext = extensions[0]
	}
	key := "canvas-reference/" + refs.userID + "/" + time.Now().UTC().Format("2006/01/") + uuid.NewString() + ext
	cfg := refs.config
	// 先登记再上传，进程在请求中断时退出也能回收孤立对象。
	ref := model.UpyunReference{ObjectKey: key, UserID: refs.userID, Bucket: cfg.Bucket, Kind: refs.kind, TaskID: refs.TaskID, CheckAfter: time.Now().Add(time.Hour).Unix()}
	if err := repository.RegisterUpyunReference(ref); err != nil {
		return "", errors.New("登记临时参考素材失败")
	}
	refs.keys = append(refs.keys, key)
	result, err := UploadUpyunReference(refs.ctx, UpyunReferenceUploadInput{Operator: cfg.Operator, Password: cfg.Password, Bucket: cfg.Bucket, PublicURL: cfg.PublicBaseURL, ObjectKey: key, MimeType: mediaType, Size: size, Body: body})
	if err != nil {
		return "", err
	}
	return result.URL, nil
}

func cleanupUpyunReferences() {
	refs, err := repository.DueUpyunReferences(time.Now().Unix())
	if err != nil {
		log.Printf("list temporary references failed: %v", err)
		return
	}
	for _, ref := range refs {
		cfg, err := loadDeliveryConfig(ref.UserID)
		if err == nil {
			ctx := WithUser(context.Background(), model.AuthUser{ID: ref.UserID, Role: model.UserRoleUser})
			err = DeleteUpyunReference(ctx, cfg.Upyun.Operator, cfg.Upyun.Password, ref.Bucket, ref.ObjectKey)
		}
		if err == nil {
			err = repository.ForgetUpyunReference(ref.ObjectKey)
		}
		if err != nil {
			log.Printf("temporary reference cleanup failed for task %s, will retry", ref.TaskID)
			if err := repository.ScheduleUpyunCleanup([]string{ref.ObjectKey}, time.Now().Add(5*time.Minute).Unix()); err != nil {
				log.Printf("schedule reference cleanup retry failed: %v", err)
			}
		}
	}
}

func referenceMediaField(key string) bool {
	switch strings.TrimSuffix(key, "[]") {
	case "input_reference", "video_reference", "audio_reference", "first_frame_url", "last_frame_url", "first_frame", "last_frame", "firstFrame", "lastFrame", "image_url", "video_url", "audio_url", "image", "images", "videos", "audios", "element_input_urls", "references":
		return true
	}
	return false
}

func (refs *TaskReferences) jsonBody(body []byte) ([]byte, error) {
	var payload map[string]any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if decoder.Decode(&payload) != nil || payload == nil {
		return body, nil
	}
	delete(payload, "_canvasVideo")
	if _, err := refs.rewrite(payload, false); err != nil {
		return nil, err
	}
	return json.Marshal(payload)
}

// 只遍历协议定义的素材字段，提示词和自定义参数里的地址保持原样。
func (refs *TaskReferences) rewrite(value any, media bool) (any, error) {
	switch node := value.(type) {
	case string:
		if media {
			return refs.address(node)
		}
	case []any:
		for i, item := range node {
			next, err := refs.rewrite(item, media)
			if err != nil {
				return nil, err
			}
			node[i] = next
		}
	case map[string]any:
		if inline, ok := node["inlineData"].(map[string]any); ok {
			if rawData, ok := inline["data"].(string); ok {
				if id := privateReferenceID(strings.TrimSpace(rawData)); id != "" {
					data, mediaType, err := refs.readPrivateBytes(id)
					if err != nil {
						return nil, err
					}
					inline["mimeType"] = mediaType
					inline["data"] = base64.StdEncoding.EncodeToString(data)
				}
			}
		}
		if rawData, ok := node["bytesBase64Encoded"].(string); ok {
			if id := privateReferenceID(strings.TrimSpace(rawData)); id != "" {
				data, mediaType, err := refs.readPrivateBytes(id)
				if err != nil {
					return nil, err
				}
				node["mimeType"] = mediaType
				node["bytesBase64Encoded"] = base64.StdEncoding.EncodeToString(data)
			}
		}
		for key, item := range node {
			isMedia := referenceMediaField(key) || media && key == "url"
			if !isMedia && !oneOf(key, "_parameterTranslation", "variables", "content", "contents", "parts", "messages", "input", "instances", "referenceImages", "extra_body", "element_list") {
				continue
			}
			next, err := refs.rewrite(item, isMedia)
			if err != nil {
				return nil, err
			}
			node[key] = next
		}
	}
	return value, nil
}

func isReferenceMedia(mediaType string) bool {
	return strings.HasPrefix(mediaType, "image/") || strings.HasPrefix(mediaType, "video/") || strings.HasPrefix(mediaType, "audio/")
}

func referenceLimit(mediaType string) int64 {
	if strings.HasPrefix(mediaType, "video/") {
		return 200 << 20
	}
	return 50 << 20
}

func (refs *TaskReferences) readPrivateBytes(id string) ([]byte, string, error) {
	file, err := DownloadStorageObject(refs.ctx, id, "")
	if err != nil {
		return nil, "", errors.New("参考素材不存在或无权读取，请检查当前账号")
	}
	defer file.Stream.Close()
	mediaType := strings.ToLower(strings.TrimSpace(strings.SplitN(file.Object.MimeType, ";", 2)[0]))
	if !isReferenceMedia(mediaType) {
		return nil, "", errors.New("参考素材必须是图片、视频或音频")
	}
	limit := referenceLimit(mediaType)
	if file.ContentLength > limit {
		return nil, "", fmt.Errorf("参考素材超过 %d MB", limit>>20)
	}
	data, err := io.ReadAll(io.LimitReader(file.Stream, limit+1))
	if err != nil || len(data) == 0 || int64(len(data)) > limit {
		return nil, "", fmt.Errorf("参考素材读取失败或超过 %d MB", limit>>20)
	}
	return data, mediaType, nil
}

func (refs *TaskReferences) media(reader io.Reader, size int64, mediaType string) (string, error) {
	mediaType = strings.ToLower(strings.TrimSpace(strings.SplitN(mediaType, ";", 2)[0]))
	if !isReferenceMedia(mediaType) {
		return "", errors.New("参考素材必须是图片、视频或音频")
	}
	limit := referenceLimit(mediaType)
	if size > limit {
		return "", fmt.Errorf("参考素材超过 %d MB", limit>>20)
	}
	if refs.kind != "chat" && refs.config.Enabled && size > 0 {
		return refs.upload(reader, size, mediaType)
	}
	if refs.chengmeng && !refs.config.Enabled {
		return "", errors.New("Chengmeng 图片编辑需要公网 HTTPS 图片，请在配置中启用又拍云")
	}
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil || len(data) == 0 || int64(len(data)) > limit {
		return "", fmt.Errorf("参考素材读取失败或超过 %d MB", limit>>20)
	}
	if refs.kind != "chat" && refs.config.Enabled {
		return refs.upload(bytes.NewReader(data), int64(len(data)), mediaType)
	}
	return "data:" + mediaType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func privateReferenceID(raw string) string {
	if strings.HasPrefix(raw, "server:") {
		return strings.TrimPrefix(raw, "server:")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if parsed.Host != "" && config.Cfg.CanvasWebURL != "" {
		origin, err := url.Parse(config.Cfg.CanvasWebURL)
		if err == nil && !strings.EqualFold(origin.Host, parsed.Host) {
			return ""
		}
	}
	path := strings.TrimSuffix(parsed.Path, "/")
	if !strings.HasPrefix(path, "/api/files/") {
		return ""
	}
	id := strings.TrimSuffix(strings.TrimPrefix(path, "/api/files/"), "/content")
	if strings.Contains(id, "/") {
		return ""
	}
	return id
}

func (refs *TaskReferences) address(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return raw, nil
	}
	if strings.HasPrefix(value, "data:") {
		if !refs.config.Enabled && !refs.chengmeng {
			return raw, nil
		}
		header, data, ok := strings.Cut(value, ",")
		if !ok || !strings.HasSuffix(header, ";base64") {
			return "", errors.New("参考素材编码无效")
		}
		return refs.media(base64.NewDecoder(base64.StdEncoding, strings.NewReader(data)), 0, strings.TrimSuffix(header[5:], ";base64"))
	}
	if id := privateReferenceID(value); id != "" {
		if refs.usePublicURL() {
			object, err := StorageObjectInfo(refs.ctx, id)
			if err != nil {
				return "", errors.New("参考素材不存在或无权读取，请检查当前账号")
			}
			mediaType := strings.ToLower(strings.TrimSpace(strings.SplitN(object.MimeType, ";", 2)[0]))
			if !isReferenceMedia(mediaType) {
				return "", errors.New("参考素材必须是图片、视频或音频")
			}
			limit := referenceLimit(mediaType)
			if object.Bytes > limit {
				return "", fmt.Errorf("参考素材超过 %d MB", limit>>20)
			}
			if signed := SignPublicFileURL(object.ID, mediaType, publicReferenceURLTTL); signed != "" {
				return signed, nil
			}
		}
		file, err := DownloadStorageObject(refs.ctx, id, "")
		if err != nil {
			return "", errors.New("参考素材不存在或无权读取，请检查当前账号")
		}
		defer file.Stream.Close()
		return refs.media(file.Stream, file.ContentLength, file.Object.MimeType)
	}
	if strings.HasPrefix(value, "blob:") || strings.HasPrefix(value, "/") {
		return "", errors.New("参考素材尚未保存到服务器，请重新导入")
	}
	if strings.HasPrefix(value, "http://") && refs.config.Enabled {
		req, err := http.NewRequestWithContext(refs.ctx, http.MethodGet, value, nil)
		if err != nil {
			return "", errors.New("参考素材地址无效")
		}
		resp, err := SafeProxyHTTPClient().Do(req)
		if err != nil {
			return "", errors.New("读取外部参考素材失败")
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return "", fmt.Errorf("读取外部参考素材失败（HTTP %d）", resp.StatusCode)
		}
		return refs.media(resp.Body, resp.ContentLength, resp.Header.Get("Content-Type"))
	}
	if refs.chengmeng && !strings.HasPrefix(value, "https://") {
		return "", errors.New("Chengmeng 图片编辑需要公网 HTTPS 图片，请在配置中启用又拍云")
	}
	return raw, nil
}

func (refs *TaskReferences) multipart(body []byte, contentType string) ([]byte, string, error) {
	_, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		return nil, "", errors.New("参考素材表单格式无效")
	}
	reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
	var out bytes.Buffer
	writer := multipart.NewWriter(&out)
	fields := map[string]string{}
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, "", errors.New("读取参考素材表单失败")
		}
		key := part.FormName()
		if key == "_canvasVideo" {
			continue
		}
		isFile := part.FileName() != ""
		media := referenceMediaField(key)
		if !refs.chengmeng && ((!media && key != "element_list") || (isFile && (refs.kind == "image" || (!refs.config.Enabled && !refs.inlineFiles)))) {
			dest, err := writer.CreatePart(part.Header)
			if err != nil {
				return nil, "", err
			}
			if _, err = io.Copy(dest, part); err != nil {
				return nil, "", err
			}
			continue
		}
		var value string
		if isFile {
			if !media {
				return nil, "", errors.New("不支持该参考素材字段")
			}
			mediaType := part.Header.Get("Content-Type")
			if mediaType == "" || mediaType == "application/octet-stream" {
				mediaType = mime.TypeByExtension(filepath.Ext(part.FileName()))
			}
			value, err = refs.media(part, 0, mediaType)
		} else {
			var data []byte
			data, err = io.ReadAll(part)
			if err != nil {
				return nil, "", err
			}
			value = string(data)
			if media || key == "element_list" {
				if strings.HasPrefix(strings.TrimSpace(value), "[") {
					var items []any
					if json.Unmarshal(data, &items) != nil {
						return nil, "", errors.New("参考素材列表无效")
					}
					if _, err = refs.rewrite(items, media); err == nil {
						data, err = json.Marshal(items)
						value = string(data)
					}
				} else if media {
					if id := privateReferenceID(value); id != "" && ((refs.kind == "image" && !refs.chengmeng) || (!refs.config.Enabled && !refs.usePublicURL() && !refs.inlineFiles && !refs.chengmeng)) {
						if err = refs.writePrivateFile(writer, key, id); err != nil {
							return nil, "", err
						}
						continue
					}
					value, err = refs.address(value)
				}
			}
		}
		if err != nil {
			return nil, "", err
		}
		if refs.chengmeng {
			if media {
				if fields["image_url"] != "" {
					return nil, "", errors.New("Chengmeng 图片编辑只支持一张参考图")
				}
				key = "image_url"
			}
			fields[key] = value
		} else if err := writer.WriteField(key, value); err != nil {
			return nil, "", err
		}
	}
	if refs.chengmeng {
		encoded, err := json.Marshal(fields)
		return encoded, "application/json", err
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return out.Bytes(), writer.FormDataContentType(), nil
}

// 普通文件通道在账号未启用临时上传时沿用原有二进制表单。
func (refs *TaskReferences) writePrivateFile(writer *multipart.Writer, field, id string) error {
	file, err := DownloadStorageObject(refs.ctx, id, "")
	if err != nil {
		return errors.New("参考素材不存在或无权读取，请检查当前账号")
	}
	defer file.Stream.Close()
	mediaType := file.Object.MimeType
	if !isReferenceMedia(mediaType) {
		return errors.New("参考素材必须是图片、视频或音频")
	}
	limit := referenceLimit(mediaType)
	if file.ContentLength > limit {
		return fmt.Errorf("参考素材超过 %d MB", limit>>20)
	}
	header := make(textproto.MIMEHeader)
	filename := "reference"
	if extensions, _ := mime.ExtensionsByType(mediaType); len(extensions) > 0 {
		filename += extensions[0]
	}
	header.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": field, "filename": filename}))
	header.Set("Content-Type", mediaType)
	part, err := writer.CreatePart(header)
	if err != nil {
		return err
	}
	n, err := io.Copy(part, io.LimitReader(file.Stream, limit+1))
	if err != nil || n <= 0 || n > limit {
		return errors.New("参考素材读取失败或超过大小限制")
	}
	return nil
}
