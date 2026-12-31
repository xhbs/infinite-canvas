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
		submit := request.Args["submit"] == true && (request.Name == "generate_image" || request.Name == "edit_image" || request.Name == "generate_audio")
		if submit && len(request.OperationID) > 193 {
			Fail(w, "立即提交时 operationId 最长 193 字节")
			return
		}
		result, err = service.ExecuteCanvasOperationContext(r.Context(), user.ID, id, request.OperationID, request.ExpectedUpdatedAt, request.Name, request.Args)
		if err == nil && submit {
			// 建节点与提交分别记录回执，中断后重放同一操作只继续未完成的步骤。
			args := map[string]any{"nodeId": result["nodeId"]}
			version, _ := result["updatedAt"].(string)
			var receipt map[string]any
			receipt, err = service.SubmitCanvasGeneration(r.Context(), user, id, request.OperationID+"-submit", version, args, dispatchCanvasGeneration)
			for key, value := range receipt {
				result[key] = value
			}
		}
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
