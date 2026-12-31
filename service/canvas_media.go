package service

import (
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
	"time"
)

var mediaTaskFields = []string{
	"status", "progress", "startedAt", "durationMs", "errorDetails", "taskBackend", "clientTaskId", "submissionId",
	"imageTaskId", "imageTaskResultId", "audioTaskId", "audioTaskResultId", "content", "storageKey", "mimeType", "bytes", "naturalWidth", "naturalHeight",
}

func mediaKind(node map[string]any) string {
	switch kind := str(node["type"]); kind {
	case "gif", "panorama", "image":
		return "image"
	case "video", "audio":
		return kind
	}
	return ""
}

func copyTaskFields(dst, src map[string]any, fields []string) {
	for _, key := range fields {
		if value, ok := src[key]; ok {
			dst[key] = value
		} else {
			delete(dst, key)
		}
	}
}

func mirrorBatchPrimary(project, node map[string]any) {
	meta := canvasNodeMetadata(node)
	parentID := str(meta["batchRootId"])
	if parentID == "" {
		return
	}
	parent := generationNode(project, parentID)
	root := canvasNodeMetadata(parent)
	if root["isBatchRoot"] != true || root["primaryImageId"] != node["id"] {
		return
	}
	copyTaskFields(root, meta, mediaTaskFields)
	if meta["status"] == "loading" {
		delete(root, "annotations")
		delete(root, "annotationDocument")
	}
}

// 整图保存只更新编辑属性，运行状态和结果沿用服务端当前值。
func preserveMediaTaskFields(current, incoming map[string]any) {
	saved := make(map[string]map[string]any)
	nodes, _ := current["nodes"].([]any)
	for _, item := range nodes {
		node, _ := item.(map[string]any)
		kind := mediaKind(node)
		meta := canvasNodeMetadata(node)
		if kind != "" && (str(meta["clientTaskId"]) != "" || str(meta[kind+"TaskId"]) != "") {
			saved[str(node["id"])] = node
		}
	}
	nodes, _ = incoming["nodes"].([]any)
	for _, item := range nodes {
		node, _ := item.(map[string]any)
		oldNode := saved[str(node["id"])]
		if oldNode == nil || mediaKind(oldNode) != mediaKind(node) {
			continue
		}
		old, meta := canvasNodeMetadata(oldNode), canvasNodeMetadata(node)
		if !oneOf(str(old["status"]), "loading", "stopping") && str(meta["clientTaskId"]) == "" && str(meta["storageKey"]) != "" && str(meta["storageKey"]) != str(old["storageKey"]) {
			continue
		}
		if node["type"] == "video" {
			copyTaskFields(meta, old, videoTaskFields)
			if meta["status"] == "success" && str(meta["content"]) != "" {
				delete(meta, "videoPreparationStage")
				meta["videoTaskStatus"], meta["videoTaskTerminal"] = "completed", true
			}
		} else {
			copyTaskFields(meta, old, mediaTaskFields)
		}
		node["metadata"] = meta
	}
	for _, item := range nodes {
		node, _ := item.(map[string]any)
		if meta := canvasNodeMetadata(node); meta["isBatchRoot"] == true && meta["primaryImageId"] != nil {
			if child := generationNode(incoming, str(meta["primaryImageId"])); child != nil && canvasNodeMetadata(child)["batchRootId"] == node["id"] {
				copyTaskFields(meta, canvasNodeMetadata(child), mediaTaskFields)
			}
		}
	}
}

func insertCanvasMediaTask(task any, userID, projectID, nodeID, kind, taskID, workflowClientID, previousID, billingName string, credits float64, billingPath string) error {
	clientID, backend := taskID, "account"
	if workflowClientID != "" {
		clientID, backend = workflowClientID, "workflow"
	}
	var version string
	insert := repository.CanvasTaskInsert{UserID: userID, ProjectID: projectID, Task: task, Claim: func(project *model.CanvasProject) error {
		err := mutateCanvasProjectData(project, func(data map[string]any) error {
			node := generationNode(data, nodeID)
			if node == nil || mediaKind(node) != kind {
				return safeMessageError{message: "媒体节点已变化，请刷新画布"}
			}
			meta := canvasNodeMetadata(node)
			reserved := meta["submissionId"] == taskID && meta["clientTaskId"] == clientID
			if !reserved && (str(meta["clientTaskId"]) != previousID || oneOf(str(meta["status"]), "loading", "stopping")) {
				return safeMessageError{message: "节点已有其他任务，请读取最新画布"}
			}
			copyTaskFields(meta, nil, mediaTaskFields)
			delete(meta, "annotationDocument")
			delete(meta, "annotations")
			delete(meta, "annotationStatus")
			delete(meta, "annotationError")
			meta["taskBackend"], meta["clientTaskId"], meta[kind+"TaskId"] = backend, clientID, taskID
			meta["status"], meta["progress"], meta["startedAt"] = "loading", 0, time.Now().UnixMilli()
			node["metadata"] = meta
			mirrorBatchPrimary(data, node)
			return nil
		})
		version = project.UpdatedAt
		return err
	}}
	if err := ConsumeUserCredits(userID, billingName, credits, billingPath, insert); err != nil {
		return err
	}
	PublishCanvasChange(userID, projectID, version)
	return nil
}

func archiveStoredCanvasTask(userID, kind, id string) error {
	switch kind {
	case "image":
		task, found, err := repository.GetUserCanvasImageTask(userID, id)
		if err != nil || !found {
			return err
		}
		return ArchiveCanvasImageTask(task)
	case "audio":
		task, found, err := repository.GetUserCanvasAudioTask(userID, id)
		if err != nil || !found {
			return err
		}
		return ArchiveCanvasAudioTask(task)
	case "video":
		task, found, err := repository.GetUserVideoTask(userID, id)
		if err != nil || !found {
			return err
		}
		return ArchiveVideoTask(task)
	}
	return nil
}
