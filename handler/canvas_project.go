package handler

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/tigerowo/infinite-canvas/service"
)

func CanvasProjectVersions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	versions, err := service.CurrentUserCanvasVersions(r.Context(), r.URL.Query().Get("projectId"))
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, versions)
}

func UserCanvasProjects(w http.ResponseWriter, r *http.Request) {
	projects, err := service.CurrentUserCanvasProjects(r.Context())
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, projects)
}

func GetCanvasProject(w http.ResponseWriter, r *http.Request, id string) {
	user, ok := service.UserFromContext(r.Context())
	if !ok || user.ID == "" {
		FailWithStatus(w, http.StatusUnauthorized, "请先登录")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	project, err := service.LoadCanvasProject(user.ID, id)
	if errors.Is(err, service.ErrCanvasProjectNotFound) {
		FailWithStatus(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, project)
}

func SaveUserCanvasProject(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Data              json.RawMessage `json:"data"`
		ExpectedUpdatedAt *string         `json:"expectedUpdatedAt"`
	}
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil ||
		len(request.Data) == 0 {
		Fail(w, "数据内容不能为空")
		return
	}
	if request.ExpectedUpdatedAt == nil {
		FailWithStatus(w, http.StatusConflict, "画布保存方式已更新，请刷新页面后再编辑")
		return
	}

	project, err := service.SaveCurrentUserCanvasProject(
		r.Context(),
		request.Data,
		*request.ExpectedUpdatedAt,
	)
	if err != nil {
		if errors.Is(err, service.ErrCanvasProjectConflict) {
			FailWithStatus(w, http.StatusConflict, err.Error())
			return
		}
		FailError(w, err)
		return
	}
	OK(w, project)
}
