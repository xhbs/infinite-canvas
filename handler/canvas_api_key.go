package handler

import (
	"encoding/json"
	"net/http"

	"github.com/tigerowo/infinite-canvas/service"
)

func CanvasAPIKeys(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, _ := service.UserFromContext(r.Context())
	if r.Method == http.MethodPost {
		var input struct{ Name string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&input) != nil {
			Fail(w, "密钥名称格式错误")
			return
		}
		key, token, err := service.CreateCanvasAPIKey(user.ID, input.Name)
		if err != nil {
			FailError(w, err)
			return
		}
		OK(w, map[string]any{"key": key, "token": token})
		return
	}
	keys, err := service.ListCanvasAPIKeys(user.ID)
	if err != nil {
		FailError(w, err)
		return
	}
	OK(w, keys)
}

func RevokeCanvasAPIKey(w http.ResponseWriter, r *http.Request, id string) {
	user, _ := service.UserFromContext(r.Context())
	if err := service.RevokeCanvasAPIKey(user.ID, id); err != nil {
		FailError(w, err)
		return
	}
	OK(w, nil)
}

func CanvasIdentity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user, _ := service.UserFromContext(r.Context())
	OK(w, map[string]string{"userId": user.ID})
}
