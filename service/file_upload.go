package service

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"path"
	"strings"
	"time"

	"github.com/gabriel-vasile/mimetype"
	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

const fileUploadLifetime = 5 * time.Minute

var ErrInvalidUploadTicket = errors.New("上传凭据无效、已使用或已过期，请重新申请")
var ErrUploadTooLarge = errors.New("文件超过上传凭据允许的大小")

var uploadMediaTypes = map[string]string{
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
	".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
	".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
	".mp3": "audio/mpeg", ".wav": "audio/wav",
}

func uploadMediaType(fileName string) (string, int64) {
	mediaType := uploadMediaTypes[strings.ToLower(path.Ext(fileName))]
	if isCanvasImageMime(mediaType) {
		return mediaType, maxCanvasImageBytes
	}
	// 与部署入口的单次请求上限一致。
	return mediaType, 128 << 20
}

func CreateFileUploadTicket(key, fileName string) (map[string]any, error) {
	fileName = strings.TrimSpace(fileName)
	if fileName == "" || len(fileName) > 255 || strings.ContainsAny(fileName, "/\\\x00\r\n") {
		return nil, safeMessageError{message: "fileName 请填写带扩展名的文件名，最长 255 字节"}
	}
	mediaType, limit := uploadMediaType(fileName)
	if mediaType == "" {
		return nil, safeMessageError{message: "支持 PNG、JPEG、WebP、GIF、AVIF、MP4、MOV、WebM、MP3 和 WAV"}
	}
	secret := "up_" + rand.Text()
	expires := time.Now().UTC().Add(fileUploadLifetime).Truncate(time.Second)
	ticket := model.FileUploadTicket{
		ID: uuid.NewString(), TokenHash: accessTokenHash(secret), KeyHash: accessTokenHash(key),
		FileName: fileName, ExpiresAt: expires.Unix(),
	}
	if err := repository.SaveFileUploadTicket(ticket); err != nil {
		return nil, err
	}
	// 上传凭据放在请求头中，反向代理的访问日志只会记录文件 ID。
	return map[string]any{
		"method": "PUT", "uploadPath": "/api/v1/files/uploads/" + ticket.ID,
		"headers": map[string]string{"Authorization": "Bearer " + secret},
		"assetId": ticket.ID, "fileName": fileName, "mimeType": mediaType, "maxBytes": limit, "expiresAt": expires,
	}, nil
}

func UploadFileWithTicket(ctx context.Context, id, token string, body io.Reader, size int64) (map[string]any, error) {
	if !strings.HasPrefix(token, "up_") {
		return nil, ErrInvalidUploadTicket
	}
	ticket, claimed, err := repository.ConsumeFileUploadTicket(id, accessTokenHash(token))
	if err != nil {
		return nil, err
	}
	if !claimed {
		return nil, ErrInvalidUploadTicket
	}
	user, ok := canvasAPIKeyUserByHash(ticket.KeyHash)
	if !ok {
		return nil, ErrInvalidUploadTicket
	}
	mediaType, limit := uploadMediaType(ticket.FileName)
	if size > limit {
		return nil, ErrUploadTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, safeMessageError{message: "文件读取失败，请重新申请上传地址"}
	}
	if int64(len(data)) > limit {
		return nil, ErrUploadTooLarge
	}
	if len(data) == 0 || (size >= 0 && int64(len(data)) != size) {
		return nil, safeMessageError{message: "上传文件为空或传输不完整"}
	}
	object := model.StorageObject{ID: ticket.ID, MimeType: mediaType}
	if isCanvasImageMime(mediaType) {
		object.Width, object.Height, err = validateCanvasImageBytes(data, mediaType)
		if err != nil {
			return nil, safeMessageError{message: err.Error()}
		}
	} else if !mimetype.Detect(data).Is(mediaType) {
		return nil, safeMessageError{message: "媒体内容与文件扩展名不匹配"}
	}
	uploaded, err := uploadStorageObject(WithUser(ctx, user), ticket.FileName, object, data, nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"assetId": uploaded.ID, "fileName": ticket.FileName, "mimeType": uploaded.MimeType, "bytes": uploaded.Bytes}, nil
}
