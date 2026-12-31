package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/tigerowo/infinite-canvas/service"
)

func CanvasOperations(w http.ResponseWriter, r *http.Request, id string) {
	user, ok := service.UserFromContext(r.Context())
	if !ok || user.ID == "" {
		FailWithStatus(w, http.StatusUnauthorized, "请先登录")
		return
	}
	var request struct {
		OperationID       string         `json:"operationId"`
		ExpectedUpdatedAt string         `json:"expectedUpdatedAt"`
		Name              string         `json:"name"`
		Args              map[string]any `json:"args"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20))
	decoder.UseNumber()
	if err := decoder.Decode(&request); err != nil {
		Fail(w, "操作参数无效")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		Fail(w, "操作参数无效")
		return
	}
	var result map[string]any
	var err error
	if request.Name == "submit_generation" {
		result, err = service.SubmitCanvasGeneration(r.Context(), user, id, request.OperationID, request.ExpectedUpdatedAt, request.Args, dispatchCanvasGeneration)
	} else {
		result, err = service.ExecuteCanvasOperationContext(r.Context(), user.ID, id, request.OperationID, request.ExpectedUpdatedAt, request.Name, request.Args)
	}
	if errors.Is(err, service.ErrCanvasProjectConflict) {
		FailWithStatus(w, http.StatusConflict, err.Error())
		return
	}
	if errors.Is(err, service.ErrCanvasProjectNotFound) {
		FailWithStatus(w, http.StatusNotFound, err.Error())
		return
	}
	if errors.Is(err, service.ErrCanvasOperationIDReuse) {
		FailWithStatus(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, result)
}
