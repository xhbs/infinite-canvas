package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/service"
)

func StartVideoTaskPoller() {
	service.StartVideoTaskPoller(pollVideoTaskFromUpstream)
}

func UserVideoTasks(w http.ResponseWriter, r *http.Request) {
	user, ok := service.UserFromContext(r.Context())
	if !ok {
		Fail(w, "未登录或权限不足")
		return
	}
	tasks, err := service.ListUserVideoTasks(user.ID, "video-workbench", 100)
	if err != nil {
		log.Printf("list video tasks failed: user=%s err=%v", user.ID, err)
		Fail(w, "AI 接口请求失败")
		return
	}
	OK(w, tasks)
}

func DeleteUserVideoTask(w http.ResponseWriter, r *http.Request, id string) {
	user, ok := service.UserFromContext(r.Context())
	if !ok {
		Fail(w, "未登录或权限不足")
		return
	}
	id = strings.TrimSpace(id)
	if id == "" {
		Fail(w, "视频任务不存在")
		return
	}
	if err := service.DeleteUserVideoTask(user.ID, id); err != nil {
		log.Printf("delete video task failed: user=%s id=%s err=%v", user.ID, id, err)
		Fail(w, "AI 接口请求失败")
		return
	}
	OK(w, map[string]any{"deleted": true})
}

// 画布参数与供应商参数分开读取，前者不会转发到模型渠道。
func readCanvasVideoInput(body []byte, contentType string) (*service.CanvasVideoInput, error) {
	var input service.CanvasVideoInput
	if strings.HasPrefix(contentType, "multipart/form-data") {
		_, params, err := mime.ParseMediaType(contentType)
		if err != nil {
			return nil, err
		}
		reader := multipart.NewReader(bytes.NewReader(body), params["boundary"])
		for {
			part, err := reader.NextPart()
			if err == io.EOF {
				return nil, nil
			}
			if err != nil {
				return nil, err
			}
			if part.FormName() == "_canvasVideo" {
				if err := json.NewDecoder(part).Decode(&input); err != nil {
					return nil, err
				}
				return &input, nil
			}
		}
	}
	var payload struct {
		Video *service.CanvasVideoInput `json:"_canvasVideo"`
	}
	err := json.Unmarshal(body, &payload)
	return payload.Video, err
}

func proxyAIVideoTaskRequest(w http.ResponseWriter, r *http.Request) {
	startedAt := time.Now()
	body, contentType, modelName, err := readAIRequest(r)
	if err != nil {
		log.Printf("AI video request read failed: %v", err)
		Fail(w, "AI 接口请求失败")
		return
	}
	user, ok := service.UserFromContext(r.Context())
	if !ok {
		Fail(w, "未登录或权限不足")
		return
	}
	clientID := readClientVideoTaskID(r)
	projectID := strings.TrimSpace(r.Header.Get("X-Canvas-Project-Id"))
	nodeID := readVideoTaskSourceID(r)
	isCanvas := projectID != "" && nodeID != "" && readVideoTaskSource(r) == "canvas"
	channel, userChannelID, err := selectAIRequestChannel(r, user, modelName, r.Header.Get("X-Model-Channel-ID"), true)
	if err != nil {
		log.Printf("AI video select channel failed: model=%s err=%v", modelName, err)
		failAIChannelSelect(w, err, "AI 接口请求失败")
		return
	}
	if isCanvas {
		input, err := readCanvasVideoInput(body, contentType)
		if err != nil {
			Fail(w, "视频节点参数无效")
			return
		}
		task, claimed, err := service.ReserveCanvasVideoTask(user.ID, projectID, nodeID, clientID, modelName, input)
		if err != nil {
			FailError(w, err)
			return
		}
		if !claimed {
			OK(w, service.VideoTaskResponse(task))
			return
		}
		bgReq := r.Clone(service.WithUser(context.Background(), user))
		bgReq.Body = nil
		bgReq.Header.Set("X-Client-Video-Task-ID", task.ID)
		go func() {
			done := make(chan struct{})
			defer close(done)
			go keepCanvasTaskLease("video", task.ID, done)
			rec := httptest.NewRecorder()
			defer func() {
				service.FinishVideoSubmissionWithError(task, "", readRecorderFailureMessage(rec))
			}()
			executeVideoTaskSubmission(rec, bgReq, user, channel, userChannelID, body, contentType, modelName, startedAt)
		}()
		OK(w, service.VideoTaskResponse(task))
		return
	}
	if clientID != "" {
		existing, found, err := service.GetUserVideoTask(user.ID, clientID)
		if err != nil {
			FailError(w, err)
			return
		}
		if found {
			OK(w, service.VideoTaskResponse(existing))
			return
		}
	}
	executeVideoTaskSubmission(w, r, user, channel, userChannelID, body, contentType, modelName, startedAt)
}

func readRecorderFailureMessage(rec *httptest.ResponseRecorder) string {
	var payload struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
	}
	if json.Unmarshal(rec.Body.Bytes(), &payload) == nil && payload.Code != 0 {
		return strings.TrimSpace(payload.Msg)
	}
	return ""
}

func executeVideoTaskSubmission(w http.ResponseWriter, r *http.Request, user model.AuthUser, channel model.ModelChannel, userChannelID string, body []byte, contentType, modelName string, startedAt time.Time) {
	taskContext := context.Background()
	if id := readClientVideoTaskID(r); id != "" {
		var cleanup func()
		var err error
		taskContext, cleanup, err = service.CanvasTaskContext("video", user.ID, id)
		if err != nil {
			FailError(w, err)
			return
		}
		defer cleanup()
		requestContext, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
		stopCancel := context.AfterFunc(taskContext, cancel)
		defer stopCancel()
		defer cancel()
		r = r.WithContext(requestContext)
	}
	var err error
	credits := 0.0
	if userChannelID == "" {
		credits, err = service.ModelCost(modelName, readAIRequestResolution(body, contentType))
		if err != nil {
			log.Printf("AI video read model cost failed: model=%s err=%v", modelName, err)
			Fail(w, "AI 接口请求失败")
			return
		}
		credits *= float64(readAIRequestCount(body, contentType, true))
	}
	body, contentType, refs, err := service.PrepareTaskReferences(service.WithUser(taskContext, user), "video", readClientVideoTaskID(r), modelName, body, contentType)
	if err != nil {
		Fail(w, err.Error())
		return
	}
	defer refs.Finish()
	if refs.TaskID != "" {
		r.Header.Set("X-Client-Video-Task-ID", refs.TaskID)
	}
	r.Header.Set("Content-Type", contentType)
	if serveParameterTranslationVideo(w, r, body, channel, user, credits, startedAt) {
		return
	}
	upstreamPath := resolveAIProxyPath(channel, modelName, "/videos")
	if service.IsTokenDanceChannel(channel) {
		prepared, _, prepareErr := prepareAIProtocolRequest(aiProtocolRequest{
			mode: aiProtocolVideoRequest, body: body, contentType: contentType, modelName: modelName,
			channel: channel, endpoint: "/videos", path: upstreamPath,
		})
		body, contentType, upstreamPath, err = prepared.body, prepared.contentType, prepared.path, prepareErr
	} else {
		body, contentType, err = normalizeVideoCreateBody(body, contentType, modelName, channel, upstreamPath)
	}
	if err != nil {
		log.Printf("AI video normalize request failed: model=%s err=%v", modelName, err)
		if service.IsAutoDLChannel(channel) {
			Fail(w, err.Error())
			return
		}
		Fail(w, "AI 接口请求失败")
		return
	}
	request, err := http.NewRequestWithContext(taskContext, http.MethodPost, service.BuildModelChannelURL(channel, upstreamPath), bytes.NewReader(body))
	if err != nil {
		log.Printf("AI video build request failed: url=%s err=%v", service.BuildModelChannelURL(channel, upstreamPath), err)
		Fail(w, "AI 接口请求失败")
		return
	}
	service.SetModelChannelAuthHeader(request, channel)
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	logContext := aiLogContext{
		StartedAt:       startedAt,
		Endpoint:        "/videos",
		Method:          http.MethodPost,
		Model:           modelName,
		Channel:         channel,
		UserID:          user.ID,
		UserDisplayName: firstNonEmpty(user.DisplayName, user.Username),
		Credits:         credits,
		RequestBody:     summarizeAIRequest(body, contentType),
		NodeID:          aiRequestLogAssociation(r).NodeID,
		TaskID:          aiRequestLogAssociation(r).TaskID,
		Stage:           "create",
		URL:             request.URL.String(),
		OutcomeKnown:    true,
	}
	if credits > 0 {
		if err := service.ConsumeUserCredits(user.ID, modelName, credits, upstreamPath); err != nil {
			FailError(w, err)
			return
		}
	}
	logContext.StartedAt = time.Now()
	payload, status, err := doAIRequest(request, channel, &logContext)
	duration := time.Since(logContext.StartedAt).Milliseconds()
	logContext.DurationMs = &duration
	logError := ""
	if err != nil {
		logError = err.Error()
	}
	defer func() { saveAIProxyLog(logContext, status, string(payload), logError) }()
	if taskContext.Err() != nil {
		logError = taskContext.Err().Error()
		Fail(w, "任务已停止")
		return
	}
	if err != nil {
		if credits > 0 {
			refundVideoCredits(user.ID, modelName, credits, upstreamPath)
		}
		Fail(w, "AI 接口请求失败")
		return
	}
	if status >= http.StatusBadRequest {
		message := readUpstreamAIErrorMessage(payload, status)
		if credits > 0 {
			refundVideoCredits(user.ID, modelName, credits, upstreamPath)
		}
		logError = message
		Fail(w, message)
		return
	}
	transformed := transformVideoCreatePayload(payload, request, channel, modelName)
	if message := readVideoCreateErrorMessage(payload, transformed, channel, modelName); message != "" {
		if credits > 0 {
			refundVideoCredits(user.ID, modelName, credits, upstreamPath)
		}
		logError = message
		Fail(w, message)
		return
	}
	parsed := parseVideoTaskPayload(transformed, modelName)
	parsed.VideoURL = normalizeVideoResultURL(parsed.VideoURL, service.BuildModelChannelURL(channel, "/"))
	if parsed.UpstreamTaskID == "" && parsed.UpstreamVideoID == "" {
		if credits > 0 {
			refundVideoCredits(user.ID, modelName, credits, upstreamPath)
		}
		logError = "视频接口没有返回任务 ID"
		Fail(w, "视频接口没有返回任务 ID")
		return
	}
	task, err := service.CreateVideoTask(service.VideoTaskCreateInput{
		UserID:           user.ID,
		UserDisplayName:  firstNonEmpty(user.DisplayName, user.Username),
		Model:            modelName,
		ChannelID:        channel.ID,
		UserChannelID:    userChannelID,
		ChannelName:      channel.Name,
		Source:           readVideoTaskSource(r),
		SourceID:         readVideoTaskSourceID(r),
		ProjectID:        strings.TrimSpace(r.Header.Get("X-Canvas-Project-Id")),
		ClientTaskID:     readClientVideoTaskID(r),
		UpstreamTaskID:   parsed.UpstreamTaskID,
		UpstreamVideoID:  parsed.UpstreamVideoID,
		Status:           parsed.Status,
		Progress:         parsed.Progress,
		Seconds:          parsed.Seconds,
		Size:             parsed.Size,
		VideoURL:         parsed.VideoURL,
		UpstreamVideoURL: parsed.VideoURL,
		Error:            parsed.Error,
		ErrorDetail:      parsed.ErrorDetail,
		RequestBody:      logContext.RequestBody,
		ResponseBody:     string(transformed),
		Credits:          credits,
	})
	if err != nil {
		log.Printf("save video task failed: model=%s err=%v", modelName, err)
		if credits > 0 {
			refundVideoCredits(user.ID, modelName, credits, upstreamPath)
		}
		Fail(w, "AI 接口请求失败")
		return
	}
	logContext.TaskID = task.ID
	OK(w, service.VideoTaskResponse(task))
}

func readClientVideoTaskID(r *http.Request) string {
	id := strings.TrimSpace(r.Header.Get("X-Client-Video-Task-ID"))
	if isClientVideoTaskID(id) {
		return id
	}
	return ""
}

func readVideoTaskSource(r *http.Request) string {
	return strings.TrimSpace(r.Header.Get("X-Video-Task-Source"))
}

func readVideoTaskSourceID(r *http.Request) string {
	return firstNonEmpty(r.Header.Get("X-Canvas-Node-Id"), r.Header.Get("X-Video-Task-Source-ID"))
}

func isClientVideoTaskID(id string) bool {
	return strings.HasPrefix(strings.TrimSpace(id), "client_video_task_")
}

func serveAIVideoTask(w http.ResponseWriter, r *http.Request, id string) bool {
	user, ok := service.UserFromContext(r.Context())
	if !ok {
		return false
	}
	task, found, err := service.GetUserVideoTask(user.ID, id)
	if err != nil {
		log.Printf("read video task failed: id=%s user=%s err=%v", id, user.ID, err)
		Fail(w, "AI 接口请求失败")
		return true
	}
	if !found {
		return false
	}
	OK(w, service.VideoTaskResponse(task))
	return true
}

func serveGeminiVideoTaskContent(w http.ResponseWriter, r *http.Request, id string) bool {
	user, ok := service.UserFromContext(r.Context())
	if !ok {
		return false
	}
	task, found, err := service.GetUserVideoTask(user.ID, strings.TrimSpace(id))
	if err != nil || !found {
		return false
	}
	var channel model.ModelChannel
	if strings.TrimSpace(task.UserChannelID) != "" {
		channel, err = service.SelectUserLocalModelChannelForModel(task.UserID, task.Model, task.UserChannelID)
	} else {
		channel, err = service.SelectModelChannelForModel(task.Model, task.ChannelID, false)
	}
	translatedContent := task.ParameterTranslationSnapshot != "" && task.VideoURL == "" && service.IsCompletedVideoTaskStatus(task.Status)
	if err != nil || (!service.IsGeminiChannel(channel) && !translatedContent) {
		return false
	}
	if !translatedContent && strings.TrimSpace(task.VideoURL) == "" {
		Fail(w, "Gemini Veo 任务完成但没有返回视频地址")
		return true
	}
	var response *http.Response
	if translatedContent {
		response, err = service.ParameterTranslationVideoContent(r.Context(), task, channel)
	} else {
		request, requestErr := http.NewRequest(http.MethodGet, task.VideoURL, nil)
		if requestErr != nil {
			Fail(w, "视频内容下载失败")
			return true
		}
		service.SetModelChannelAuthHeader(request, channel)
		response, err = service.HTTPClientForChannel(channel).Do(request)
	}
	if err != nil {
		Fail(w, "视频内容下载失败")
		return true
	}
	defer response.Body.Close()
	if response.StatusCode >= http.StatusBadRequest {
		Fail(w, readUpstreamAIErrorMessage(nil, response.StatusCode))
		return true
	}
	if contentType := response.Header.Get("Content-Type"); contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	w.WriteHeader(response.StatusCode)
	_, _ = io.Copy(w, response.Body)
	return true
}

func pollVideoTaskFromUpstream(ctx context.Context, task model.VideoTask) (service.VideoTaskPollUpdate, error) {
	var channel model.ModelChannel
	var err error
	if strings.TrimSpace(task.UserChannelID) != "" {
		channel, err = service.SelectUserLocalModelChannelForModel(task.UserID, task.Model, task.UserChannelID)
	} else {
		channel, err = service.SelectModelChannelForModel(task.Model, task.ChannelID, false)
	}
	if err != nil {
		return service.VideoTaskPollUpdate{}, err
	}
	if task.ParameterTranslationSnapshot != "" {
		return service.PollParameterTranslationVideo(ctx, task, channel)
	}
	pollID := firstNonEmpty(task.UpstreamTaskID, task.ID)
	if isAIProtocolVideoID(task.Model, task.UpstreamVideoID) {
		pollID = task.UpstreamVideoID
	}
	if strings.TrimSpace(pollID) == "" {
		return service.VideoTaskPollUpdate{}, errors.New("视频任务缺少上游任务 ID")
	}
	endpoint := "/videos/" + pollID
	upstreamPath := resolveAIProxyPath(channel, task.Model, endpoint)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, resolveAIProxyURL(channel, task.Model, upstreamPath), nil)
	if err != nil {
		return service.VideoTaskPollUpdate{}, err
	}
	service.SetModelChannelAuthHeader(request, channel)
	startedAt := time.Now()
	logContext := aiLogContext{
		StartedAt:       startedAt,
		Endpoint:        endpoint,
		Method:          http.MethodGet,
		Model:           task.Model,
		Channel:         channel,
		UserID:          task.UserID,
		UserDisplayName: task.UserDisplayName,
		RequestBody:     fmt.Sprintf(`{"taskId":%q}`, pollID),
		TaskID:          task.ID,
		Stage:           "poll",
		URL:             request.URL.String(),
		OutcomeKnown:    true,
	}
	if task.Source == "canvas" {
		logContext.NodeID = task.SourceID
	}
	payload, status, err := doAIRequest(request, channel, &logContext)
	duration := time.Since(startedAt).Milliseconds()
	logContext.DurationMs = &duration
	logError := ""
	defer func() { saveAIProxyLog(logContext, status, string(payload), logError) }()
	if err != nil {
		logError = err.Error()
		return service.VideoTaskPollUpdate{}, err
	}
	if status >= http.StatusBadRequest {
		message := readUpstreamAIErrorMessage(payload, status)
		logError = message
		if status == http.StatusTooManyRequests || status >= http.StatusInternalServerError {
			return service.VideoTaskPollUpdate{Status: task.Status, ErrorDetail: message, ResponseBody: string(payload)}, nil
		}
		return service.VideoTaskPollUpdate{Status: "failed", Error: message, ErrorDetail: message, ResponseBody: string(payload)}, nil
	}
	transformed := transformVideoStatusPayload(payload, request, channel, task.Model)
	parsed := parseVideoTaskPayload(transformed, task.Model)
	embedded, embeddedKnown := parseEmbeddedVideoTaskPayload(parsed.Error, task.Model)
	if embeddedKnown && embedded.Status != "" {
		// Some upstream gateways return HTTP 200 with an adapter error while
		// embedding the real provider response in the error message. Prefer the
		// embedded task state so a still-running task is not finalized as failed.
		parsed = embedded
	}
	parsed.VideoURL = normalizeVideoResultURL(parsed.VideoURL, service.BuildModelChannelURL(channel, "/"))
	if service.IsArkChannel(channel) && parsed.Status == "expired" {
		parsed.Status = "failed"
	}
	if parsed.Status == "failed" && parsed.Error == "" {
		parsed.Error = firstNonEmpty(parsed.ErrorDetail, "视频任务生成失败")
	}
	if errMessage := readVideoStatusErrorMessage(payload, transformed, channel, task.Model); errMessage != "" && !embeddedKnown {
		if parsed.Error == "" {
			parsed.Error = errMessage
		}
		parsed.Status = "failed"
	}
	if parsed.ErrorDetail == "" && len(payload) > 0 && parsed.Error != "" {
		parsed.ErrorDetail = string(payload)
	}
	logError = parsed.Error
	return service.VideoTaskPollUpdate{
		Status:       parsed.Status,
		Progress:     parsed.Progress,
		Seconds:      parsed.Seconds,
		Size:         parsed.Size,
		VideoURL:     parsed.VideoURL,
		Error:        parsed.Error,
		ErrorDetail:  parsed.ErrorDetail,
		ResponseBody: string(transformed),
	}, nil
}

func normalizeVideoCreateBody(body []byte, contentType string, modelName string, channel model.ModelChannel, upstreamPath string) ([]byte, string, error) {
	prepared, _, err := prepareAIProtocolRequest(aiProtocolRequest{
		mode: aiProtocolVideoRequest, body: body, contentType: contentType, modelName: modelName,
		channel: channel, endpoint: "/videos", path: upstreamPath,
	})
	return prepared.body, prepared.contentType, err
}

func doAIRequest(request *http.Request, channel model.ModelChannel, contexts ...*aiLogContext) ([]byte, int, error) {
	response, err := service.HTTPClientForChannel(channel).Do(request)
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	payload, readErr := io.ReadAll(io.LimitReader(response.Body, 1024*1024))
	if len(contexts) > 0 && contexts[0] != nil {
		raw := string(payload)
		contexts[0].RawResponseBody = &raw
	}
	if readErr != nil {
		return payload, response.StatusCode, readErr
	}
	if response.StatusCode >= http.StatusBadRequest && service.IsTokenDanceChannel(channel) {
		if message := service.TokenDanceRecoveryMessage(response.Header.Get("TokenDance-Recovery-Action")); message != "" {
			payload, _ = json.Marshal(map[string]any{"error": map[string]any{"message": message}})
		}
	}
	return payload, response.StatusCode, nil
}

func transformVideoCreatePayload(payload []byte, request *http.Request, channel model.ModelChannel, modelName string) []byte {
	return transformAIProtocolVideoPayload(payload, request, channel, modelName, false)
}

func transformVideoStatusPayload(payload []byte, request *http.Request, channel model.ModelChannel, modelName string) []byte {
	return transformAIProtocolVideoPayload(payload, request, channel, modelName, true)
}

func transformGeminiVideoTaskResponse(payload []byte) ([]byte, bool) {
	var root map[string]any
	if len(payload) == 0 || json.Unmarshal(payload, &root) != nil {
		return nil, false
	}
	name := readStringPath(root, "name")
	done, _ := root["done"].(bool)
	videoURL := findFirstHTTPURL(root)
	errorMessage := firstNonEmpty(readStringPath(root, "error.message"))
	status := "processing"
	progress := 0
	if errorMessage != "" {
		status = "failed"
	} else if done && videoURL != "" {
		status = "completed"
		progress = 100
	} else if done {
		status = "failed"
		errorMessage = "Gemini Veo 任务完成但没有返回视频地址"
	}
	transformed, err := json.Marshal(map[string]any{
		"id":        name,
		"task_id":   name,
		"status":    status,
		"progress":  progress,
		"video_url": videoURL,
		"error":     map[string]any{"message": errorMessage},
	})
	return transformed, err == nil
}

func isHongchengVideoChannel(channel model.ModelChannel) bool {
	return strings.Contains(strings.ToLower(channel.Name), "hongcheng") || strings.Contains(strings.ToLower(channel.BaseURL), "hongcheng.lol")
}

func transformHongchengVideoTaskResponse(payload []byte, modelName string) ([]byte, bool) {
	var root map[string]any
	if len(payload) == 0 || json.Unmarshal(payload, &root) != nil {
		return nil, false
	}

	message := firstNonEmpty(readStringPath(root, "error.message"), readStringPath(root, "error"), readStringPath(root, "message"), readStringPath(root, "msg"))
	if strings.Contains(message, "body=") {
		if embedded, ok := parseEmbeddedVideoTaskPayload(message, modelName); ok && (embedded.Status == "completed" || embedded.Status == "failed") {
			return marshalHongchengVideoTask(embedded)
		}
	}

	parsed := parseVideoTaskPayload(payload, modelName)
	if parsed.Status != "completed" && parsed.Status != "failed" {
		return nil, false
	}
	return marshalHongchengVideoTask(parsed)
}

func marshalHongchengVideoTask(parsed parsedVideoTaskPayload) ([]byte, bool) {
	result := map[string]any{
		"id":        parsed.UpstreamTaskID,
		"task_id":   parsed.UpstreamTaskID,
		"status":    parsed.Status,
		"progress":  parsed.Progress,
		"video_url": parsed.VideoURL,
		"error":     map[string]any{"message": parsed.Error},
	}
	transformed, err := json.Marshal(result)
	return transformed, err == nil
}

func readVideoCreateErrorMessage(raw []byte, transformed []byte, channel model.ModelChannel, modelName string) string {
	return firstNonEmpty(readAIProtocolVideoError(raw, channel, modelName, false), readProviderPayloadError(raw), readNormalizedVideoError(transformed))
}

func readVideoStatusErrorMessage(raw []byte, transformed []byte, channel model.ModelChannel, modelName string) string {
	return firstNonEmpty(readAIProtocolVideoError(raw, channel, modelName, true), readProviderPayloadError(raw), readNormalizedVideoError(transformed))
}

func parseEmbeddedVideoTaskPayload(message string, modelName string) (parsedVideoTaskPayload, bool) {
	marker := strings.Index(message, "body=")
	if marker < 0 {
		return parsedVideoTaskPayload{}, false
	}
	body := strings.TrimSpace(message[marker+len("body="):])
	var value any
	decoder := json.NewDecoder(strings.NewReader(body))
	if err := decoder.Decode(&value); err != nil {
		// Gateways may truncate the body while constructing an HTTP 200 error.
		// Recover the provider result from the valid JSON fragment that remains.
		return parseEmbeddedVideoTaskFragment(body)
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return parsedVideoTaskPayload{}, false
	}
	parsed := parseVideoTaskPayload(encoded, modelName)
	return parsed, parsed.Status != "" && parsed.Status != "queued"
}

func parseEmbeddedVideoTaskFragment(body string) (parsedVideoTaskPayload, bool) {
	result := parsedVideoTaskPayload{}
	if url := firstEmbeddedVideoURL(body); url != "" {
		result.Status = "completed"
		result.Progress = 100
		result.VideoURL = url
		return result, true
	}
	statusFound := false
	if match := regexp.MustCompile(`(?i)"status"\s*:\s*"([^"]+)"`).FindStringSubmatch(body); len(match) > 1 {
		statusFound = true
		result.Status = service.NormalizeVideoTaskStatus(match[1])
		switch result.Status {
		case "completed", "failed", "processing", "queued":
		default:
			result.Status = "processing"
		}
	}
	if match := regexp.MustCompile(`(?i)"task_id"\s*:\s*(?:"([^"]+)"|([0-9]+))`).FindStringSubmatch(body); len(match) > 2 {
		result.UpstreamTaskID = firstNonEmpty(match[1], match[2])
	}
	if match := regexp.MustCompile(`(?i)"progress"\s*:\s*"?([0-9]+)`).FindStringSubmatch(body); len(match) > 1 {
		_, _ = fmt.Sscanf(match[1], "%d", &result.Progress)
	}
	if result.Status == "" {
		result.Status = "processing"
	}
	known := statusFound || result.UpstreamTaskID != "" || result.Progress > 0
	return result, known
}

func firstEmbeddedVideoURL(body string) string {
	for _, candidate := range regexp.MustCompile(`https?://[^\s"\\]+`).FindAllString(body, -1) {
		candidate = strings.TrimRight(candidate, ".,;)}]")
		if strings.Contains(candidate, ".mp4") || strings.Contains(candidate, "generated-videos") {
			return candidate
		}
	}
	return ""
}

type parsedVideoTaskPayload struct {
	UpstreamTaskID  string
	UpstreamVideoID string
	Status          string
	Progress        int
	Seconds         string
	Size            string
	VideoURL        string
	Error           string
	ErrorDetail     string
}

func normalizeVideoResultURL(raw string, channelBaseURL string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	result, err := url.Parse(raw)
	if err != nil || result.IsAbs() {
		return raw
	}
	base, err := url.Parse(channelBaseURL)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return raw
	}
	if strings.HasPrefix(raw, "/") {
		base.Path, base.RawPath, base.RawQuery, base.Fragment = "", "", "", ""
	} else {
		base.Path = strings.TrimRight(base.Path, "/") + "/"
		base.RawPath, base.RawQuery, base.Fragment = "", "", ""
	}
	return base.ResolveReference(result).String()
}

func parseVideoTaskPayload(payload []byte, modelName string) parsedVideoTaskPayload {
	var root any
	if len(payload) == 0 || json.Unmarshal(payload, &root) != nil {
		return parsedVideoTaskPayload{Status: "processing"}
	}
	data := normalizeVideoPayloadMap(root)
	result := parsedVideoTaskPayload{
		UpstreamTaskID:  firstNonEmpty(readStringPath(data, "task_id"), readStringPath(data, "taskId"), readStringPath(data, "id"), readStringPath(data, "request_id")),
		UpstreamVideoID: firstNonEmpty(readStringPath(data, "video_id"), readStringPath(data, "videoId")),
		Status:          service.NormalizeVideoTaskStatus(firstNonEmpty(readStringPath(data, "status"), readStringPath(data, "state"), readStringPath(data, "task_status"))),
		Progress:        readIntPath(data, "progress"),
		Seconds:         firstNonEmpty(readStringPath(data, "seconds"), readStringPath(data, "duration")),
		Size:            firstNonEmpty(readStringPath(data, "size"), readSizeFromDimensions(data)),
		VideoURL:        firstNonEmpty(readStringPath(data, "video_url"), readStringPath(data, "videoUrl"), readStringPath(data, "url"), readStringPath(data, "video.url"), readStringPath(data, "remixed_from_video_id"), readStringPath(data, "output_url"), readStringPath(data, "outputUrl"), readStringPath(data, "download_url"), readStringPath(data, "downloadUrl"), readStringPath(data, "result_url"), readStringPath(data, "resultUrl"), readStringPath(data, "localAssetUrl"), readStringPath(data, "sourceVideoUrl"), readStringPath(data, "content_url"), readStringPath(data, "contentUrl"), readStringPath(data, "content"), readStringPath(data, "content.video_url"), findFirstHTTPURL(data)),
		Error:           firstNonEmpty(readStringPath(data, "error.message"), readStringPath(data, "error")),
		ErrorDetail:     "",
	}
	if result.UpstreamTaskID == result.UpstreamVideoID && strings.HasPrefix(result.UpstreamVideoID, "video_") {
		result.UpstreamTaskID = ""
	}
	if result.Status == "" {
		result.Status = "processing"
	}
	if result.VideoURL != "" {
		result.Status = "completed"
		result.Progress = 100
	}
	if result.Status == "failed" && result.Error == "" {
		result.Error = firstNonEmpty(readStringPath(data, "message"), readStringPath(data, "msg"), "视频任务生成失败")
	}
	if result.UpstreamVideoID == "" && isAIProtocolVideoID(modelName, result.VideoURL) {
		result.UpstreamVideoID = result.VideoURL
	}
	if result.Error != "" {
		result.ErrorDetail = string(payload)
	}
	return result
}

func normalizeVideoPayloadMap(value any) map[string]any {
	typed, ok := value.(map[string]any)
	if !ok {
		return map[string]any{}
	}

	// Providers may wrap task results in either data or task envelopes.
	normalized := typed
	unwrapped := false
	if nested, ok := typed["task"].(map[string]any); ok {
		normalized = normalizeVideoPayloadMap(nested)
		unwrapped = true
	} else if nested, ok := typed["data"].(map[string]any); ok {
		normalized = normalizeVideoPayloadMap(nested)
		unwrapped = true
	} else if items, ok := typed["data"].([]any); ok && len(items) > 0 {
		if item, ok := items[0].(map[string]any); ok {
			normalized = normalizeVideoPayloadMap(item)
			unwrapped = true
		}
	}
	if unwrapped {
		for key, item := range typed {
			if key == "data" || key == "task" {
				continue
			}
			if _, exists := normalized[key]; !exists {
				normalized[key] = item
			}
		}
	}
	return normalized
}

func readNormalizedVideoError(payload []byte) string {
	parsed := parseVideoTaskPayload(payload, "")
	if parsed.Status == "failed" || parsed.Error != "" {
		return firstNonEmpty(parsed.Error, "视频任务生成失败")
	}
	return ""
}

func readProviderPayloadError(payload []byte) string {
	var value map[string]any
	if len(payload) == 0 || json.Unmarshal(payload, &value) != nil {
		return ""
	}
	code, hasCode := value["code"]
	if !hasCode {
		return ""
	}
	successCode := false
	switch typed := code.(type) {
	case float64:
		successCode = typed == 0 || typed == 200
	case string:
		text := strings.TrimSpace(strings.ToLower(typed))
		successCode = text == "" || text == "0" || text == "200" || text == "success" || text == "ok"
	default:
		successCode = false
	}
	if successCode {
		return ""
	}
	return firstNonEmpty(readStringPath(value, "error.message"), readStringPath(value, "error"), readStringPath(value, "message"), readStringPath(value, "msg"), fmt.Sprint(code))
}

func readStringPath(data map[string]any, path string) string {
	var current any = data
	for _, part := range strings.Split(path, ".") {
		m, ok := current.(map[string]any)
		if !ok {
			return ""
		}
		current = m[part]
	}
	return strings.TrimSpace(toStringSafe(current))
}

func readIntPath(data map[string]any, key string) int {
	value := data[key]
	switch typed := value.(type) {
	case float64:
		return int(typed)
	case int:
		return typed
	case json.Number:
		number, _ := typed.Int64()
		return int(number)
	case string:
		var number int
		_, _ = fmt.Sscanf(strings.TrimSpace(typed), "%d", &number)
		return number
	default:
		return 0
	}
}

func readSizeFromDimensions(data map[string]any) string {
	width := readIntPath(data, "width")
	height := readIntPath(data, "height")
	if width > 0 && height > 0 {
		return fmt.Sprintf("%dx%d", width, height)
	}
	return ""
}

func findFirstHTTPURL(value any) string {
	switch typed := value.(type) {
	case string:
		text := strings.TrimSpace(typed)
		if strings.HasPrefix(text, "http://") || strings.HasPrefix(text, "https://") {
			return text
		}
		var parsed any
		if json.Unmarshal([]byte(text), &parsed) == nil {
			return findFirstHTTPURL(parsed)
		}
	case []any:
		for _, item := range typed {
			if url := findFirstHTTPURL(item); url != "" {
				return url
			}
		}
	case map[string]any:
		for _, key := range []string{"uri", "url", "content", "content_url", "contentUrl", "video_url", "videoUrl", "download_url", "downloadUrl", "output_url", "outputUrl", "result_url", "resultUrl", "localAssetUrl", "sourceVideoUrl", "resultUrls", "result_urls", "videoUrls", "video_urls", "urls", "videos", "video_result", "video", "task", "generatedSamples", "generateVideoResponse", "response", "data", "result", "metadata"} {
			if url := findFirstHTTPURL(typed[key]); url != "" {
				return url
			}
		}
	}
	return ""
}

func refundVideoCredits(userID string, modelName string, credits float64, endpoint string) {
	if err := service.RefundUserCredits(userID, modelName, credits, endpoint); err != nil {
		log.Printf("AI video refund credits failed: user=%s model=%s credits=%g err=%v", userID, modelName, credits, err)
	}
}
