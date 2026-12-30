package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/tigerowo/infinite-canvas/service"
)

func CanvasEvents(w http.ResponseWriter, r *http.Request) {
	user, ok := service.UserFromContext(r.Context())
	if !ok || user.ID == "" {
		FailWithStatus(w, http.StatusUnauthorized, "请先登录")
		return
	}
	changes, unsubscribe := service.SubscribeCanvasChanges(user.ID)
	defer unsubscribe()
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	if _, err := fmt.Fprint(w, "event: ready\ndata: {}\n\n"); err != nil || controller.Flush() != nil {
		return
	}

	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			if _, err := fmt.Fprint(w, ": keep-alive\n\n"); err != nil {
				return
			}
		case pending := <-changes:
			for id, version := range pending {
				data, _ := json.Marshal(map[string]string{"projectId": id, "updatedAt": version})
				if _, err := fmt.Fprintf(w, "event: change\ndata: %s\n\n", data); err != nil {
					return
				}
			}
		}
		if controller.Flush() != nil {
			return
		}
	}
}
