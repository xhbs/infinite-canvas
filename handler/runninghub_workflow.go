package handler

import (
	"encoding/json"
	"net/http"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/service"
)

func AdminRunningHubInspect(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Index   *int                           `json:"index"`
		Channel model.ModelChannel             `json:"channel"`
		Input   service.RunningHubInspectInput `json:"input"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&request); err != nil {
		Fail(w, "请求参数无效")
		return
	}
	entry, err := service.InspectAdminRunningHub(r.Context(), request.Index, request.Channel, request.Input)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, entry)
}

func UserRunningHubInspect(w http.ResponseWriter, r *http.Request) {
	user, _ := service.UserFromContext(r.Context())
	var request struct {
		service.RunningHubInspectInput
		ChannelID string `json:"channelId"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&request); err != nil {
		Fail(w, "请求参数无效")
		return
	}
	if request.ChannelID != "" && request.APIKey == "" {
		saved, err := service.AccountModelChannel(user.ID, request.ChannelID)
		if err != nil || saved.Protocol != "runninghub" || saved.BaseURL != request.BaseURL {
			Fail(w, "请重新填写 RunningHub 密钥")
			return
		}
		request.APIKey = saved.APIKey
	}
	entry, err := service.InspectRunningHub(r.Context(), request.RunningHubInspectInput)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, entry)
}
