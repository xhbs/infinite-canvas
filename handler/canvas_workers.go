package handler

import (
	"encoding/base64"
	"log"
	"sync"
	"time"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
	"github.com/tigerowo/infinite-canvas/service"
)

const canvasTaskWorkerInterval = 2 * time.Second
const canvasTaskStaleAfter = 2 * time.Minute
const canvasTaskLeaseInterval = 30 * time.Second

var canvasTaskWorkerOnce sync.Once

// StartCanvasTaskWorkers starts durable image and audio execution. The worker
// only depends on database rows, so the browser connection can close safely.
func StartCanvasTaskWorkers() {
	StartVideoTaskPoller()
	canvasTaskWorkerOnce.Do(func() {
		go runCanvasTaskWorkers()
	})
}

func runCanvasTaskWorkers() {
	var inFlight sync.Map
	for {
		staleBefore := time.Now().UTC().Add(-canvasTaskStaleAfter).Format(time.RFC3339Nano)
		failStaleCanvasTasks(staleBefore)
		processCanvasImageTasks(&inFlight, staleBefore)
		processCanvasAudioTasks(&inFlight, staleBefore)
		time.Sleep(canvasTaskWorkerInterval)
	}
}

func failStaleCanvasTasks(staleBefore string) {
	videos, err := repository.StaleVideoSubmissions(staleBefore)
	if err != nil {
		log.Printf("list stale video submissions: %v", err)
	} else {
		for _, task := range videos {
			service.FinishVideoSubmission(task, staleBefore)
		}
	}
	images, err := repository.ListStaleCanvasImageTasks(100, staleBefore)
	if err != nil {
		log.Printf("list stale canvas image tasks failed: %v", err)
	} else {
		for _, task := range images {
			saveFailedCanvasImageTask(task, "任务中断，未自动重试以避免重复计费", "后台执行租约已过期")
		}
	}
	audios, err := repository.ListStaleCanvasAudioTasks(100, staleBefore)
	if err != nil {
		log.Printf("list stale canvas audio tasks failed: %v", err)
	} else {
		for _, task := range audios {
			saveFailedCanvasAudioTask(task, "任务中断，未自动重试以避免重复计费", "后台执行租约已过期")
		}
	}
}

func processCanvasImageTasks(inFlight *sync.Map, staleBefore string) {
	tasks, err := repository.ListDueCanvasImageTasks(50, staleBefore)
	if err != nil {
		log.Printf("list due canvas image tasks failed: %v", err)
		return
	}
	for _, task := range tasks {
		key := "image:" + task.ID
		if _, loaded := inFlight.LoadOrStore(key, true); loaded {
			continue
		}
		claimed, claimErr := repository.ClaimCanvasImageTask(task.ID, time.Now().UTC().Format(time.RFC3339Nano), staleBefore)
		if claimErr != nil || !claimed {
			inFlight.Delete(key)
			if claimErr != nil {
				log.Printf("claim canvas image task failed id=%s: %v", task.ID, claimErr)
			}
			continue
		}
		go func(task model.CanvasImageTask) {
			defer inFlight.Delete(key)
			done := make(chan struct{})
			go keepCanvasTaskLease("image", task.ID, done)
			defer close(done)
			payload, err := base64.StdEncoding.DecodeString(task.RequestPayload)
			if err != nil || len(payload) == 0 {
				saveFailedCanvasImageTask(task, "任务缺少可恢复的请求体", "持久化任务请求体为空或无效")
				return
			}
			user := model.AuthUser{ID: task.UserID, DisplayName: task.UserDisplayName, Role: model.UserRoleUser}
			runCanvasImageTask(task, user, payload, task.ContentType, task.ChannelID, task.UserChannelID)
		}(task)
	}
}

func processCanvasAudioTasks(inFlight *sync.Map, staleBefore string) {
	tasks, err := repository.ListDueCanvasAudioTasks(50, staleBefore)
	if err != nil {
		log.Printf("list due canvas audio tasks failed: %v", err)
		return
	}
	for _, task := range tasks {
		key := "audio:" + task.ID
		if _, loaded := inFlight.LoadOrStore(key, true); loaded {
			continue
		}
		claimed, claimErr := repository.ClaimCanvasAudioTask(task.ID, time.Now().UTC().Format(time.RFC3339Nano), staleBefore)
		if claimErr != nil || !claimed {
			inFlight.Delete(key)
			if claimErr != nil {
				log.Printf("claim canvas audio task failed id=%s: %v", task.ID, claimErr)
			}
			continue
		}
		go func(task model.CanvasAudioTask) {
			defer inFlight.Delete(key)
			done := make(chan struct{})
			go keepCanvasTaskLease("audio", task.ID, done)
			defer close(done)
			payload, err := base64.StdEncoding.DecodeString(task.RequestPayload)
			if err != nil || len(payload) == 0 {
				saveFailedCanvasAudioTask(task, "任务缺少可恢复的请求体", "持久化任务请求体为空或无效")
				return
			}
			user := model.AuthUser{ID: task.UserID, DisplayName: task.UserDisplayName, Role: model.UserRoleUser}
			runCanvasAudioTask(task, user, payload, task.ContentType, task.ChannelID, task.UserChannelID)
		}(task)
	}
}

func keepCanvasTaskLease(kind, id string, done <-chan struct{}) {
	ticker := time.NewTicker(canvasTaskLeaseInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case now := <-ticker.C:
			var err error
			stamp := now.UTC().Format(time.RFC3339Nano)
			switch kind {
			case "image":
				err = repository.TouchCanvasImageTask(id, stamp)
			case "video":
				err = repository.TouchVideoSubmission(id, stamp)
			case "audio":
				err = repository.TouchCanvasAudioTask(id, stamp)
			}
			if err != nil {
				log.Printf("refresh canvas %s task lease failed id=%s: %v", kind, id, err)
			}
		}
	}
}
