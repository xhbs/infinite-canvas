package handler

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	"github.com/tigerowo/infinite-canvas/service"
)

func CreateFileUploadTicket(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var input struct{ FileName string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&input); err != nil {
		FailWithStatus(w, http.StatusBadRequest, "请提供文件名")
		return
	}
	grant, err := service.CreateFileUploadTicket(service.AuthTokenFromRequest(r), input.FileName)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, grant)
}

func UploadFileWithTicket(w http.ResponseWriter, r *http.Request, id string) {
	w.Header().Set("Cache-Control", "private, no-store")
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		FailWithStatus(w, http.StatusUnauthorized, service.ErrInvalidUploadTicket.Error())
		return
	}
	asset, err := service.UploadFileWithTicket(r.Context(), id, token, r.Body, r.ContentLength)
	var invalid interface{ SafeMessage() string }
	switch {
	case err == nil:
		OK(w, asset)
	case errors.Is(err, service.ErrInvalidUploadTicket):
		FailWithStatus(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, service.ErrUploadTooLarge):
		FailWithStatus(w, http.StatusRequestEntityTooLarge, err.Error())
	case errors.As(err, &invalid):
		FailWithStatus(w, http.StatusBadRequest, invalid.SafeMessage())
	default:
		log.Printf("store uploaded media: %v", err)
		FailWithStatus(w, http.StatusInternalServerError, "保存素材失败，请检查存储配置")
	}
}
