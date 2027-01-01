package service

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

const videoTaskPollInterval = 5 * time.Second
const videoTaskFinishedRetention = 10 * time.Minute
const videoTaskCleanupInterval = 10 * time.Minute
const runningHubWorkflowPageSize = 200

var (
	videoTaskPollerOnce  sync.Once
	videoTaskPollWake    = make(chan struct{}, 1)
	videoTaskPollerMu    sync.RWMutex
	videoTaskPoller      VideoTaskPollFunc
	videoTaskRunningMu   sync.Mutex
	videoTaskRunning     bool
	videoTaskWakePending bool
)

type VideoTaskCreateInput struct {
	ParameterTranslationSnapshot string
	UserID                       string
	UserDisplayName              string
	Model                        string
	ChannelID                    string
	UserChannelID                string
	ChannelName                  string
	WorkflowRef                  string
	Source                       string
	SourceID                     string
	ProjectID                    string
	ClientTaskID                 string
	UpstreamTaskID               string
	UpstreamVideoID              string
	Status                       string
	Progress                     int
	Seconds                      string
	Size                         string
	VideoURL                     string
	UpstreamVideoURL             string
	Error                        string
	ErrorDetail                  string
	RequestBody                  string
	ResponseBody                 string
	Credits                      float64
	BillingName                  string
	BillingPath                  string
}

type VideoTaskPollUpdate struct {
	ParameterTranslationSnapshot string
	Status                       string
	Progress                     int
	Seconds                      string
	Size                         string
	VideoURL                     string
	Error                        string
	ErrorDetail                  string
	ResponseBody                 string
	StatusCode                   int
}

type VideoTaskPollFunc func(context.Context, model.VideoTask) (VideoTaskPollUpdate, error)

// 只有提交阶段提前退出才会命中。已收到上游回执或已停止的任务由各自的流程接管。
func FinishVideoSubmission(task model.VideoTask, staleBefore string) {
	FinishVideoSubmissionWithError(task, staleBefore, "")
}

func FinishVideoSubmissionWithError(task model.VideoTask, staleBefore, errMsg string) {
	task.Status = "failed"
	task.Error = strings.TrimSpace(errMsg)
	if task.Error == "" {
		task.Error = "视频提交未完成，请检查请求日志和上游任务状态"
	}
	task.CompletedAt = videoTaskTime(time.Now())
	task.UpdatedAt = task.CompletedAt
	changed, err := repository.FailUnsubmittedVideoTask(task, staleBefore)
	if err != nil {
		log.Printf("finish video submission id=%s: %v", task.ID, err)
		return
	}
	if changed {
		if err := ArchiveVideoTask(task); err != nil {
			log.Printf("archive interrupted video id=%s: %v", task.ID, err)
		}
	}
}

func CreateVideoTask(input VideoTaskCreateInput) (model.VideoTask, error) {
	current := now()
	status := NormalizeVideoTaskStatus(input.Status)
	task := model.VideoTask{
		ID:                           firstVideoTaskValue(input.ClientTaskID, input.UpstreamTaskID, input.UpstreamVideoID, "video-task-"+uuid.NewString()),
		UserID:                       strings.TrimSpace(input.UserID),
		UserDisplayName:              strings.TrimSpace(input.UserDisplayName),
		Model:                        strings.TrimSpace(input.Model),
		ChannelID:                    strings.TrimSpace(input.ChannelID),
		UserChannelID:                strings.TrimSpace(input.UserChannelID),
		ChannelName:                  strings.TrimSpace(input.ChannelName),
		WorkflowRef:                  input.WorkflowRef,
		Source:                       normalizeVideoTaskSource(input.Source),
		SourceID:                     strings.TrimSpace(input.SourceID),
		ProjectID:                    strings.TrimSpace(input.ProjectID),
		UpstreamTaskID:               strings.TrimSpace(input.UpstreamTaskID),
		UpstreamVideoID:              strings.TrimSpace(input.UpstreamVideoID),
		Status:                       status,
		Progress:                     clampProgress(input.Progress),
		Seconds:                      strings.TrimSpace(input.Seconds),
		Size:                         strings.TrimSpace(input.Size),
		VideoURL:                     strings.TrimSpace(input.VideoURL),
		UpstreamVideoURL:             firstVideoTaskValue(input.UpstreamVideoURL, input.VideoURL),
		Error:                        strings.TrimSpace(input.Error),
		ErrorDetail:                  strings.TrimSpace(input.ErrorDetail),
		RequestBody:                  input.RequestBody,
		ParameterTranslationSnapshot: input.ParameterTranslationSnapshot,
		ResponseBody:                 input.ResponseBody,
		LastResponse:                 input.ResponseBody,
		Credits:                      normalizeCredits(input.Credits),
		CreatedAt:                    current,
		UpdatedAt:                    current,
	}
	delivery, configErr := loadDeliveryConfig(task.UserID)
	if configErr != nil {
		log.Printf("load video notification settings failed id=%s", task.ID)
	}
	if delivery.Email.Enabled || configErr != nil {
		task.EmailNotificationStatus = "pending"
		task.EmailRecipient = delivery.Email.Recipient
	}
	if IsCompletedVideoTaskStatus(task.Status) || task.VideoURL != "" {
		task.Status = "completed"
		task.Progress = 100
		task.CompletedAt = videoTaskTime(time.Now())
	} else if IsFailedVideoTaskStatus(task.Status) || task.Error != "" {
		task.Status = "failed"
		task.CompletedAt = videoTaskTime(time.Now())
	}
	if task.Status == "completed" && task.VideoURL != "" && task.StorageKey == "" {
		archived, archiveErr := archiveVideoTaskMedia(task)
		if archiveErr != nil {
			return model.VideoTask{}, archiveErr
		}
		task.VideoURL = archived.URL
		task.StorageKey = archived.StorageKey
		task.MimeType = archived.MimeType
		task.Bytes = archived.Bytes
	}
	var saved model.VideoTask
	var err error
	if input.WorkflowRef != "" {
		saved = task
		err = ConsumeUserCredits(saved.UserID, input.BillingName, saved.Credits, input.BillingPath, &saved)
	} else {
		saved, err = repository.SaveVideoTask(task)
	}
	if err == nil {
		if task.EmailNotificationStatus == "pending" || input.WorkflowRef == "" && !IsCompletedVideoTaskStatus(saved.Status) && !IsFailedVideoTaskStatus(saved.Status) {
			WakeVideoTaskPoller()
		}
		if err := ArchiveVideoTask(saved); err != nil {
			log.Printf("archive submitted video id=%s: %v", saved.ID, err)
		}
	}
	return saved, err
}

func GetUserVideoTask(userID string, id string) (model.VideoTask, bool, error) {
	return repository.GetUserVideoTask(strings.TrimSpace(userID), strings.TrimSpace(id))
}

func ListUserVideoTasks(userID string, source string, limit int) ([]map[string]any, error) {
	tasks, err := repository.ListUserVideoTasks(strings.TrimSpace(userID), normalizeVideoTaskSource(source), limit)
	if err != nil {
		return nil, err
	}
	result := make([]map[string]any, 0, len(tasks))
	for _, task := range tasks {
		result = append(result, VideoTaskResponse(task))
	}
	return result, nil
}

func DeleteUserVideoTask(userID string, id string) error {
	return repository.DeleteUserVideoTask(strings.TrimSpace(userID), strings.TrimSpace(id))
}

func VideoTaskResponse(task model.VideoTask) map[string]any {
	result := map[string]any{
		"id":            task.ID,
		"object":        "video",
		"model":         task.Model,
		"channelId":     task.ChannelID,
		"userChannelId": task.UserChannelID,
		"channelName":   task.ChannelName,
		"source":        task.Source,
		"source_id":     task.SourceID,
		"status":        task.Status,
		"progress":      task.Progress,
		"task_id":       firstVideoTaskValue(task.UpstreamTaskID, task.ID),
		"video_id":      task.UpstreamVideoID,
		"seconds":       task.Seconds,
		"size":          task.Size,
		"created_at":    task.CreatedAt,
		"updated_at":    task.UpdatedAt,
		"started_at":    task.StartedAt,
		"completed_at":  task.CompletedAt,
		"createdAt":     task.CreatedAt,
		"updatedAt":     task.UpdatedAt,
		"request_body":  task.RequestBody,
	}
	if task.VideoURL != "" {
		result["url"] = task.VideoURL
		result["video_url"] = task.VideoURL
		result["data"] = []map[string]any{{"url": task.VideoURL}}
		result["storageKey"] = task.StorageKey
		result["mimeType"] = task.MimeType
		result["bytes"] = task.Bytes
	}
	if task.UpstreamVideoURL != "" {
		result["upstreamVideoUrl"] = task.UpstreamVideoURL
	}
	if task.WorkflowRef != "" {
		result["workflowRef"] = task.WorkflowRef
	}
	if task.ParameterTranslationSnapshot != "" {
		result["parameter_translation"] = true
		var snapshot parameterTranslationSnapshot
		if json.Unmarshal([]byte(task.ParameterTranslationSnapshot), &snapshot) == nil && snapshot.Variables["mode"] == "draft" {
			result["draft_task_id"] = firstVideoTaskValue(snapshot.TaskIDs...)
		}
	}
	if IsFailedVideoTaskStatus(task.Status) && (task.Error != "" || task.ErrorDetail != "") {
		result["error"] = map[string]any{"message": firstVideoTaskValue(task.Error, task.ErrorDetail)}
		result["error_detail"] = task.ErrorDetail
	}
	return result
}

func StartVideoTaskPoller(poll VideoTaskPollFunc) {
	if poll == nil {
		return
	}
	videoTaskPollerMu.Lock()
	videoTaskPoller = poll
	videoTaskPollerMu.Unlock()
	videoTaskPollerOnce.Do(func() {
		go runVideoTaskPoller()
		go retryVideoTaskEmailNotifications()
		go func() {
			ticker := time.NewTicker(15 * time.Second)
			defer ticker.Stop()
			for {
				cleanupUpyunReferences()
				<-ticker.C
			}
		}()
	})
	WakeVideoTaskPoller()
}

func WakeVideoTaskPoller() {
	videoTaskRunningMu.Lock()
	if videoTaskRunning {
		videoTaskWakePending = true
		videoTaskRunningMu.Unlock()
		return
	}
	videoTaskRunning = true
	videoTaskWakePending = false
	videoTaskRunningMu.Unlock()
	select {
	case videoTaskPollWake <- struct{}{}:
	default:
		videoTaskRunningMu.Lock()
		videoTaskRunning = false
		videoTaskRunningMu.Unlock()
	}
}

func runVideoTaskPoller() {
	inFlight := sync.Map{}
	lastCleanupAt := time.Time{}
	lastImageCleanupAt := time.Time{}
	lastAudioCleanupAt := time.Time{}
	workflowCursorCreatedAt, workflowCursorID := "", ""
	for range videoTaskPollWake {
		for {
			current := time.Now()
			tasks, err := repository.ListDueVideoTasks(200)
			if err != nil {
				log.Printf("list due video tasks failed err=%v", err)
				waitForNextVideoTaskPoll()
				continue
			}
			workflowTasks, workflowErr := repository.ListDueRunningHubWorkflowTasks(workflowCursorCreatedAt, workflowCursorID, runningHubWorkflowPageSize)
			if workflowErr == nil && len(workflowTasks) == 0 && workflowCursorCreatedAt != "" {
				workflowCursorCreatedAt, workflowCursorID = "", ""
				workflowTasks, workflowErr = repository.ListDueRunningHubWorkflowTasks("", "", runningHubWorkflowPageSize)
			}
			if workflowErr != nil {
				log.Printf("list due RunningHub workflow tasks failed err=%v", workflowErr)
				workflowTasks = nil
			} else if len(workflowTasks) == runningHubWorkflowPageSize {
				last := workflowTasks[len(workflowTasks)-1]
				workflowCursorCreatedAt, workflowCursorID = last.CreatedAt, last.ID
			} else {
				workflowCursorCreatedAt, workflowCursorID = "", ""
			}
			hasImageTasks, imageErr := repository.HasActiveCanvasImageTasks()
			if imageErr != nil {
				log.Printf("check active canvas image tasks failed err=%v", imageErr)
			}
			hasAudioTasks, audioErr := repository.HasActiveCanvasAudioTasks()
			if audioErr != nil {
				log.Printf("check active canvas audio tasks failed err=%v", audioErr)
			}
			sendPendingVideoTaskEmailNotifications()
			if len(tasks) == 0 && len(workflowTasks) == 0 && !hasImageTasks && !hasAudioTasks {
				if workflowErr != nil || imageErr != nil || audioErr != nil {
					waitForNextVideoTaskPoll()
					continue
				}
				videoTaskRunningMu.Lock()
				if videoTaskWakePending {
					videoTaskWakePending = false
					videoTaskRunningMu.Unlock()
					continue
				}
				videoTaskRunning = false
				videoTaskRunningMu.Unlock()
				break
			}
			if (len(tasks) > 0 || len(workflowTasks) > 0) && (lastCleanupAt.IsZero() || current.Sub(lastCleanupAt) >= videoTaskCleanupInterval) {
				if err := repository.DeleteFinishedVideoTasksBefore(videoTaskTime(current.Add(-videoTaskFinishedRetention))); err != nil {
					log.Printf("cleanup finished video tasks failed err=%v", err)
				}
				lastCleanupAt = current
			}
			if hasImageTasks && (lastImageCleanupAt.IsZero() || current.Sub(lastImageCleanupAt) >= videoTaskCleanupInterval) {
				if err := repository.DeleteFinishedCanvasImageTasksBefore(videoTaskTime(current.Add(-videoTaskFinishedRetention))); err != nil {
					log.Printf("cleanup finished canvas image tasks failed err=%v", err)
				}
				lastImageCleanupAt = current
			}
			if hasAudioTasks && (lastAudioCleanupAt.IsZero() || current.Sub(lastAudioCleanupAt) >= videoTaskCleanupInterval) {
				if err := repository.DeleteFinishedCanvasAudioTasksBefore(videoTaskTime(current.Add(-videoTaskFinishedRetention))); err != nil {
					log.Printf("cleanup finished canvas audio tasks failed err=%v", err)
				}
				lastAudioCleanupAt = current
			}
			for _, task := range tasks {
				if _, loaded := inFlight.LoadOrStore(task.ID, true); loaded {
					continue
				}
				go func(task model.VideoTask) {
					defer inFlight.Delete(task.ID)
					poll := currentVideoTaskPoller()
					if poll == nil {
						return
					}
					ctx, cleanup, err := CanvasTaskContext("video", task.UserID, task.ID)
					if err != nil {
						return
					}
					defer cleanup()
					update, err := poll(ctx, task)
					if ctx.Err() != nil {
						return
					}
					if err != nil {
						update = VideoTaskPollUpdate{Status: task.Status, ErrorDetail: err.Error()}
					}
					if err := UpdateVideoTaskFromPoll(task, update); err != nil {
						log.Printf("update video task failed id=%s err=%v", task.ID, err)
					}
				}(task)
			}
			for _, task := range workflowTasks {
				key := "workflow:" + task.ID
				if _, loaded := inFlight.LoadOrStore(key, true); loaded {
					continue
				}
				go func(task repository.RunningHubWorkflowTask) {
					defer inFlight.Delete("workflow:" + task.ID)
					kind := strings.SplitN(task.ID, "-", 3)[1]
					ctx, cleanup, err := CanvasTaskContext(kind, task.UserID, task.ID)
					if err != nil {
						return
					}
					defer cleanup()
					if err := pollRunningHubWorkflowTask(ctx, task); err != nil && ctx.Err() == nil {
						log.Printf("poll RunningHub workflow task failed id=%s err=%v", task.ID, err)
					}
				}(task)
			}
			waitForNextVideoTaskPoll()
		}
	}
}

func currentVideoTaskPoller() VideoTaskPollFunc {
	videoTaskPollerMu.RLock()
	defer videoTaskPollerMu.RUnlock()
	return videoTaskPoller
}

func waitForNextVideoTaskPoll() {
	time.Sleep(videoTaskPollInterval)
}

func UpdateVideoTaskFromPoll(task model.VideoTask, update VideoTaskPollUpdate) error {
	if update.ParameterTranslationSnapshot != "" {
		task.ParameterTranslationSnapshot = update.ParameterTranslationSnapshot
	}
	current := now()
	task.Status = NormalizeVideoTaskStatus(firstVideoTaskValue(update.Status, task.Status))
	if task.Status == "" {
		task.Status = "processing"
	}
	if update.Progress > 0 || task.Progress == 0 {
		task.Progress = clampProgress(update.Progress)
	}
	if strings.TrimSpace(update.Seconds) != "" {
		task.Seconds = strings.TrimSpace(update.Seconds)
	}
	if strings.TrimSpace(update.Size) != "" {
		task.Size = strings.TrimSpace(update.Size)
	}
	if strings.TrimSpace(update.VideoURL) != "" {
		task.VideoURL = strings.TrimSpace(update.VideoURL)
		if strings.TrimSpace(task.UpstreamVideoURL) == "" {
			task.UpstreamVideoURL = task.VideoURL
		}
	}
	if strings.TrimSpace(update.Error) != "" {
		task.Error = strings.TrimSpace(update.Error)
	} else if task.Status == "queued" || task.Status == "processing" {
		task.Error = ""
	}
	if strings.TrimSpace(update.ErrorDetail) != "" {
		task.ErrorDetail = strings.TrimSpace(update.ErrorDetail)
	} else if task.Status == "queued" || task.Status == "processing" {
		task.ErrorDetail = ""
	}
	if update.ResponseBody != "" {
		task.LastResponse = update.ResponseBody
	}
	task.UpdatedAt = current
	task.LastPolledAt = videoTaskTime(time.Now())
	if task.VideoURL != "" || IsCompletedVideoTaskStatus(task.Status) {
		task.Status = "completed"
		task.Progress = 100
		task.CompletedAt = videoTaskTime(time.Now())
		task.Error = ""
		task.ErrorDetail = ""
	} else if task.Error != "" || IsFailedVideoTaskStatus(task.Status) {
		task.Status = "failed"
		task.CompletedAt = videoTaskTime(time.Now())
	} else if task.Status == "queued" || task.Status == "processing" {
		task.CompletedAt = ""
	}
	if task.VideoURL != "" && task.StorageKey == "" {
		archived, err := archiveVideoTaskMedia(task)
		if err != nil {
			return err
		}
		task.VideoURL = archived.URL
		task.StorageKey = archived.StorageKey
		task.MimeType = archived.MimeType
		task.Bytes = archived.Bytes
	}
	if task.Status == "failed" {
		extra, _ := json.Marshal(map[string]string{"model": task.Model, "path": "/videos"})
		err := repository.SaveFailedTranslatedVideoTask(task, model.CreditLog{ID: newID("credit"), UserID: task.UserID, Type: model.CreditLogTypeAIRefund, Amount: task.Credits, Remark: "模型调用失败返还 " + task.Model, Extra: string(extra), CreatedAt: current})
		if err != nil {
			return err
		}
		return ArchiveVideoTask(task)
	}
	if err := repository.UpdateVideoTask(task); err != nil {
		return err
	}
	return ArchiveVideoTask(task)
}

func NormalizeVideoTaskStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "completed", "complete", "done", "succeeded", "success":
		return "completed"
	case "failed", "fail", "error", "cancelled", "canceled":
		return "failed"
	case "running", "processing", "in_progress", "in-progress":
		return "processing"
	case "queued", "queue", "pending", "submitting", "":
		return "queued"
	default:
		return strings.ToLower(strings.TrimSpace(status))
	}
}

func IsCompletedVideoTaskStatus(status string) bool {
	return NormalizeVideoTaskStatus(status) == "completed"
}

func IsFailedVideoTaskStatus(status string) bool {
	return NormalizeVideoTaskStatus(status) == "failed"
}

func videoTaskTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func firstVideoTaskValue(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func normalizeVideoTaskSource(source string) string {
	switch strings.ToLower(strings.TrimSpace(source)) {
	case "workflow":
		return "workflow"
	case "canvas":
		return "canvas"
	case "video-workbench", "":
		return "video-workbench"
	default:
		return "video-workbench"
	}
}

func clampProgress(value int) int {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}
