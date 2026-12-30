package handler

import (
	"encoding/json"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/service"
	"net/http"
)

func readAccountChannel(w http.ResponseWriter, r *http.Request) (model.ModelChannel, bool) {
	var input struct {
		Channel model.ModelChannel `json:"channel"`
	}
	input.Channel.Enabled = true
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 96<<20)).Decode(&input); err != nil {
		Fail(w, "渠道配置格式错误")
		return model.ModelChannel{}, false
	}
	return input.Channel, true
}

func accountChannelResponse(w http.ResponseWriter, userID string) {
	result, err := service.ListAccountChannels(userID)
	if err != nil {
		FailError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	OK(w, result)
}

func AccountChannels(w http.ResponseWriter, r *http.Request) {
	user, _ := service.UserFromContext(r.Context())
	if r.Method == http.MethodPost {
		channel, ok := readAccountChannel(w, r)
		if !ok {
			return
		}
		if err := service.SaveAccountChannel(user.ID, channel); err != nil {
			FailError(w, err)
			return
		}
	}
	accountChannelResponse(w, user.ID)
}

func DeleteAccountChannel(w http.ResponseWriter, r *http.Request, id string) {
	user, _ := service.UserFromContext(r.Context())
	if err := service.DeleteAccountChannel(user.ID, id); err != nil {
		FailError(w, err)
		return
	}
	accountChannelResponse(w, user.ID)
}

func AccountChannelModels(w http.ResponseWriter, r *http.Request) {
	user, _ := service.UserFromContext(r.Context())
	channel, ok := readAccountChannel(w, r)
	if !ok {
		return
	}
	models, err := service.AccountChannelModels(user.ID, channel)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, models)
}
