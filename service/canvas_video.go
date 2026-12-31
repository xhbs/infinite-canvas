package service

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

// 页面提供生成参数及新节点的布局，任务状态由服务端维护。
type CanvasVideoInput struct {
	ParentID       string             `json:"parentId"`
	PreviousTaskID string             `json:"previousTaskId"`
	Title          string             `json:"title"`
	Position       map[string]float64 `json:"position"`
	Width          float64            `json:"width"`
	Height         float64            `json:"height"`
	Options        map[string]any     `json:"options"`
}

var videoTaskFields = []string{
	"status", "progress", "startedAt", "durationMs", "errorDetails", "taskBackend", "clientTaskId", "submissionId",
	"videoGenerationParentId", "videoTaskId", "videoTaskVideoId", "videoPreparationStage", "videoTaskStatus", "videoTaskTerminal", "videoPollingError",
	"videoTaskTranslation", "upstreamVideoUrl", "content", "storageKey", "mimeType", "bytes", "videoDraftTaskId", "videoDraft",
}

var videoOptionFields = []string{
	"prompt", "model", "channelId", "workflowRef", "size", "seconds", "vquality", "mode", "negativePrompt",
	"multiShot", "shotType", "generateAudio", "characterOrientation", "watermark", "references",
	"annotationImageSnapshots", "annotationFirstFrameSnapshot", "annotationLastFrameSnapshot", "cameraControl",
	"styleId", "styleName", "stylePrompt", "voicePresetId", "voicePresetName", "voicePresetRoles",
	"firstFrameNodeId", "lastFrameNodeId", "klingImageNodeIds", "klingMultiPrompt", "klingElementList",
}

func sameVideoOptions(meta, options map[string]any) bool {
	for _, key := range videoOptionFields {
		if !canvasOperationArgsEqual(meta[key], options[key]) {
			return false
		}
	}
	return str(meta["videoDraftTaskId"]) == str(options["draftTaskId"])
}

func beginCanvasVideo(project map[string]any, nodeID, clientID, taskID, backend string, input *CanvasVideoInput) error {
	node := generationNode(project, nodeID)
	if node == nil && input != nil && input.ParentID != "" {
		if generationNode(project, input.ParentID) == nil || input.Width <= 0 || input.Height <= 0 || input.Position == nil {
			return safeMessageError{message: "视频源节点已变化，请刷新画布"}
		}
		// 同一来源在两个页面同时生成时，两个新节点的 ID 也会不同。
		nodes, _ := project["nodes"].([]any)
		for _, item := range nodes {
			other, _ := item.(map[string]any)
			meta := canvasNodeMetadata(other)
			if str(meta["videoGenerationParentId"]) == input.ParentID && oneOf(str(meta["status"]), "loading", "stopping") && sameVideoOptions(meta, input.Options) {
				return safeMessageError{message: "该来源已有相同的视频任务正在执行"}
			}
		}
		node = map[string]any{"id": nodeID, "type": "video", "title": input.Title, "position": input.Position, "width": input.Width, "height": input.Height}
		project["nodes"] = append(nodes, node)
		edges, _ := project["connections"].([]any)
		project["connections"] = append(edges, map[string]any{"id": uuid.NewString(), "fromNodeId": input.ParentID, "toNodeId": nodeID})
	} else if node == nil || node["type"] != "video" || input != nil && input.ParentID != "" {
		return safeMessageError{message: "视频节点已变化，请刷新画布"}
	}
	meta := canvasNodeMetadata(node)
	if input == nil && str(meta["submissionId"]) == clientID && str(meta["clientTaskId"]) == clientID {
		// MCP 已在写入操作回执的事务里标记了当前节点。
		return nil
	}
	if input == nil && str(meta["clientTaskId"]) != "" && str(meta["clientTaskId"]) != clientID {
		return safeMessageError{message: "视频任务已变化，请刷新画布后再提交"}
	}
	if input != nil {
		if str(meta["clientTaskId"]) != input.PreviousTaskID || oneOf(str(meta["status"]), "loading", "stopping") {
			return safeMessageError{message: "节点已有其他任务，请读取最新画布"}
		}
		for _, key := range videoOptionFields {
			if value, ok := input.Options[key]; ok {
				meta[key] = value
			}
		}
	}
	for _, key := range videoTaskFields {
		delete(meta, key)
	}
	meta["taskBackend"], meta["clientTaskId"], meta["videoTaskId"] = backend, clientID, taskID
	meta["status"], meta["progress"], meta["startedAt"] = "loading", 0, time.Now().UnixMilli()
	meta["videoPreparationStage"], meta["videoTaskTerminal"], meta["videoPollingError"] = "submitting", false, false
	if input != nil {
		if input.ParentID != "" {
			meta["videoGenerationParentId"] = input.ParentID
		}
		meta["videoDraft"] = input.Options["mode"] == "draft"
		if draft := str(input.Options["draftTaskId"]); draft != "" {
			meta["videoDraftTaskId"] = draft
		}
	}
	node["metadata"] = meta
	return nil
}

func ReserveCanvasVideoTask(userID, projectID, nodeID, clientID, modelName string, input *CanvasVideoInput) (model.VideoTask, bool, error) {
	if clientID == "" {
		clientID = "client_video_task_" + uuid.NewString()
	}
	current := videoTaskTime(time.Now())
	task := model.VideoTask{ID: clientID, UserID: userID, Source: "canvas", SourceID: nodeID, ProjectID: projectID, Model: modelName, Status: "submitting", CreatedAt: current, UpdatedAt: current}
	var version string
	result, claimed, err := repository.ReserveCanvasVideoTask(task, func(project *model.CanvasProject) error {
		err := mutateCanvasProjectData(project, func(data map[string]any) error {
			return beginCanvasVideo(data, nodeID, clientID, clientID, "account", input)
		})
		version = project.UpdatedAt
		return err
	})
	if err != nil {
		return model.VideoTask{}, false, err
	}
	if result.ProjectID != projectID || result.SourceID != nodeID {
		return model.VideoTask{}, false, errors.New("任务 ID 已用于其他节点")
	}
	if claimed {
		PublishCanvasChange(userID, projectID, version)
	}
	return result, claimed, nil
}

// 仅恢复当前账号和节点绑定的已有记录，绝不重新提交生成。
func RecoverCanvasVideo(userID, projectID, nodeID string) error {
	raw, err := LoadCanvasProject(userID, projectID)
	if err != nil {
		return err
	}
	var project map[string]any
	if err := json.Unmarshal(raw, &project); err != nil {
		return err
	}
	node := generationNode(project, nodeID)
	if node["type"] != "video" {
		return safeMessageError{message: "视频节点不存在"}
	}
	meta := canvasNodeMetadata(node)
	clientID := str(meta["clientTaskId"])
	id := firstNonEmpty(clientID, str(meta["videoTaskId"]), str(meta["videoTaskVideoId"]))
	if meta["taskBackend"] == "workflow" && clientID != "" {
		id = workflowTaskID(userID, "video", clientID)
	}
	task, found, err := repository.FindCanvasVideoTask(userID, projectID, nodeID, id)
	if err != nil {
		return err
	}
	if !found {
		return safeMessageError{message: "服务器没有找到该节点的原视频任务"}
	}
	if err := ArchiveVideoTask(task); err != nil {
		return err
	}
	WakeVideoTaskPoller()
	return nil
}
