package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
)

func archiveVideoTaskMedia(task model.VideoTask) (UploadedStorageObject, error) {
	parsed, err := url.Parse(strings.TrimSpace(task.VideoURL))
	if err != nil || parsed.Scheme != "http" && parsed.Scheme != "https" || parsed.Host == "" {
		return UploadedStorageObject{}, errors.New("视频结果地址无效")
	}
	request, err := http.NewRequest(http.MethodGet, parsed.String(), nil)
	if err != nil {
		return UploadedStorageObject{}, err
	}
	response, err := SafeProxyHTTPClient().Do(request)
	if err != nil {
		return UploadedStorageObject{}, err
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return UploadedStorageObject{}, fmt.Errorf("下载视频结果失败：HTTP %d", response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 501<<20))
	if err != nil {
		return UploadedStorageObject{}, err
	}
	if len(data) == 0 || len(data) > 500<<20 {
		return UploadedStorageObject{}, errors.New("视频结果大小无效")
	}
	contentType := strings.TrimSpace(strings.Split(response.Header.Get("Content-Type"), ";")[0])
	if contentType == "" {
		contentType = "video/mp4"
	}
	user := model.AuthUser{ID: task.UserID, DisplayName: task.UserDisplayName, Role: model.UserRoleUser}
	archived, err := UploadStorageObject(WithUser(context.Background(), user), task.ID+".mp4", contentType, data)
	if err == nil {
		archived.URL = "/api/files/" + archived.ID + "/content"
	}
	return archived, err
}

func ArchiveCanvasImageTask(task model.CanvasImageTask) error {
	if strings.TrimSpace(task.ProjectID) == "" || strings.TrimSpace(task.NodeID) == "" {
		return nil
	}
	urls := uniqueCanvasTaskURLs(append([]string{task.ImageURL}, task.ImageURLs...)...)
	return archiveCanvasTask(task.UserID, task.ProjectID, task.NodeID, task.Status, task.Progress, task.ID, urls, task.Error, func(metadata map[string]any, url string) {
		metadata["imageTaskId"] = task.ID
		metadata["imageTaskResultId"] = task.ID
		metadata["storageKey"] = canvasStorageKeyForURL(url, task.StorageKey)
		metadata["mimeType"] = firstVideoTaskValue(task.MimeType, "image/png")
		metadata["bytes"] = task.Bytes
		if task.Width > 0 {
			metadata["naturalWidth"] = task.Width
		}
		if task.Height > 0 {
			metadata["naturalHeight"] = task.Height
		}
		metadata["content"] = url
	})
}

func ArchiveCanvasAudioTask(task model.CanvasAudioTask) error {
	if strings.TrimSpace(task.ProjectID) == "" || strings.TrimSpace(task.NodeID) == "" {
		return nil
	}
	return archiveCanvasTask(task.UserID, task.ProjectID, task.NodeID, task.Status, task.Progress, task.ID, []string{task.AudioURL}, task.Error, func(metadata map[string]any, url string) {
		metadata["audioTaskId"] = task.ID
		metadata["audioTaskResultId"] = task.ID
		metadata["storageKey"] = canvasStorageKeyForURL(url, task.StorageKey)
		metadata["mimeType"] = firstVideoTaskValue(task.MimeType, "audio/mpeg")
		metadata["bytes"] = task.Bytes
		metadata["content"] = url
	})
}

func ArchiveVideoTask(task model.VideoTask) error {
	if strings.TrimSpace(task.ProjectID) == "" || strings.TrimSpace(task.SourceID) == "" {
		return nil
	}
	return archiveCanvasTask(task.UserID, task.ProjectID, task.SourceID, task.Status, task.Progress, task.ID, []string{task.VideoURL}, task.Error, func(metadata map[string]any, url string) {
		delete(metadata, "videoPreparationStage")
		metadata["videoTaskStatus"] = task.Status
		metadata["videoTaskTerminal"] = IsCompletedVideoTaskStatus(task.Status) || IsFailedVideoTaskStatus(task.Status) || url != ""
		if metadata["videoTaskTerminal"] == true {
			delete(metadata, "videoGenerationParentId")
		}
		metadata["videoPollingError"] = false
		if task.WorkflowRef == "" {
			metadata["clientTaskId"] = task.ID
			metadata["taskBackend"] = "account"
		}
		if task.Seconds != "" {
			metadata["seconds"] = task.Seconds
		}
		metadata["videoTaskId"] = firstVideoTaskValue(task.UpstreamTaskID, task.ID)
		if metadata["videoDraft"] == true {
			metadata["videoDraftTaskId"] = metadata["videoTaskId"]
		}
		metadata["videoTaskVideoId"] = task.UpstreamVideoID
		metadata["upstreamVideoUrl"] = firstVideoTaskValue(task.UpstreamVideoURL, task.VideoURL)
		metadata["storageKey"] = canvasStorageKeyForURL(url, task.StorageKey)
		metadata["mimeType"] = firstVideoTaskValue(task.MimeType, "video/mp4")
		metadata["bytes"] = task.Bytes
		metadata["content"] = url
	})
}

var errSkipVideoArchive = errors.New("视频任务已被替换或结束")

func archiveCanvasTask(userID, projectID, nodeID, status string, progress int, taskID string, urls []string, failure string, apply func(map[string]any, string)) error {
	urls = uniqueCanvasTaskURLs(urls...)
	_, err := MutateCanvasProject(userID, projectID, "", func(project map[string]any) error {
		nodes, ok := project["nodes"].([]any)
		if !ok {
			return errors.New("画布项目节点数据无效")
		}
		index := -1
		var target map[string]any
		for i, item := range nodes {
			node, ok := item.(map[string]any)
			if ok && fmt.Sprint(node["id"]) == nodeID {
				index, target = i, node
				break
			}
		}
		if index < 0 {
			return nil
		}
		metadata := canvasNodeMetadata(target)
		if target["type"] == "video" {
			// 重新生成后，只允许当前任务回写这个节点。
			clientID := str(metadata["clientTaskId"])
			if clientID != "" && clientID != taskID && workflowTaskID(userID, "video", clientID) != taskID {
				return errSkipVideoArchive
			}
			if metadata["status"] == "stopped" && status != "cancelled" && status != "canceled" {
				return errSkipVideoArchive
			}
			if metadata["status"] == "success" && str(metadata["content"]) != "" && !IsCompletedVideoTaskStatus(status) {
				return errSkipVideoArchive
			}
		}
		terminal := IsCompletedVideoTaskStatus(status) || len(urls) > 0
		if status == "cancelled" || status == "canceled" {
			metadata["status"] = "stopped"
			delete(metadata, "errorDetails")
		} else if IsFailedVideoTaskStatus(status) || (terminal && len(urls) == 0) {
			metadata["status"] = "error"
			metadata["errorDetails"] = firstVideoTaskValue(failure, "生成失败")
		} else if terminal {
			metadata["status"] = "success"
			metadata["errorDetails"] = nil
		} else {
			metadata["status"] = "loading"
		}
		metadata["progress"] = clampProgress(progress)
		if len(urls) == 0 {
			apply(metadata, "")
			target["metadata"] = metadata
			return nil
		}
		apply(metadata, urls[0])
		target["metadata"] = metadata
		if len(urls) == 1 {
			return nil
		}

		childIDs := make([]string, len(urls))
		for i := range urls {
			childIDs[i] = fmt.Sprintf("%s-result-%d", nodeID, i)
		}
		filteredNodes := nodes[:0]
		for _, item := range nodes {
			child, ok := item.(map[string]any)
			if !ok || !containsCanvasTaskURL(childIDs, fmt.Sprint(child["id"])) {
				filteredNodes = append(filteredNodes, item)
			}
		}
		nodes = filteredNodes
		metadata["isBatchRoot"] = true
		metadata["batchChildIds"] = childIDs
		metadata["primaryImageId"] = childIDs[0]
		metadata["imageBatchExpanded"] = true
		metadata["count"] = len(urls)
		target["metadata"] = metadata
		for i, url := range urls {
			child := cloneCanvasNode(target)
			child["id"] = childIDs[i]
			childMetadata := canvasNodeMetadata(child)
			childMetadata["isBatchRoot"] = nil
			childMetadata["batchChildIds"] = nil
			childMetadata["primaryImageId"] = nil
			childMetadata["imageBatchExpanded"] = nil
			childMetadata["batchRootId"] = nodeID
			childMetadata["content"] = url
			childMetadata["status"] = "success"
			childMetadata["progress"] = 100
			apply(childMetadata, url)
			child["metadata"] = childMetadata
			nodes = append(nodes, child)
		}
		project["nodes"] = nodes
		connections, _ := project["connections"].([]any)
		for _, childID := range childIDs {
			if !canvasConnectionExists(connections, nodeID, childID) {
				connections = append(connections, map[string]any{"id": nodeID + "-connection-" + childID, "fromNodeId": nodeID, "toNodeId": childID})
			}
		}
		project["connections"] = connections
		return nil
	})
	if errors.Is(err, errSkipVideoArchive) {
		return nil
	}
	return err
}

func canvasNodeMetadata(node map[string]any) map[string]any {
	metadata, ok := node["metadata"].(map[string]any)
	if !ok || metadata == nil {
		metadata = map[string]any{}
	}
	return metadata
}

func cloneCanvasNode(node map[string]any) map[string]any {
	result := make(map[string]any, len(node))
	for key, value := range node {
		result[key] = value
	}
	if metadata, ok := node["metadata"].(map[string]any); ok {
		result["metadata"] = cloneCanvasNode(metadata)
	}
	return result
}

func canvasConnectionExists(connections []any, from, to string) bool {
	for _, item := range connections {
		connection, ok := item.(map[string]any)
		if ok && fmt.Sprint(connection["fromNodeId"]) == from && fmt.Sprint(connection["toNodeId"]) == to {
			return true
		}
	}
	return false
}

func containsCanvasTaskURL(values []string, value string) bool {
	for _, item := range values {
		if item == value {
			return true
		}
	}
	return false
}

func uniqueCanvasTaskURLs(values ...string) []string {
	result := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" && !seen[value] {
			result = append(result, value)
			seen[value] = true
		}
	}
	return result
}

func canvasStorageKeyForURL(value, fallback string) string {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err == nil {
		parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
		for index, part := range parts {
			if part == "files" && index+1 < len(parts) && parts[index+1] != "" {
				return "server:" + parts[index+1]
			}
		}
	}
	return fallback
}
