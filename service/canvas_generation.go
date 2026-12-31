package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

// 只暴露模型偏好和可用目录，账号存储凭据及渠道配置留在服务端。
func canvasGenerationConfig(userID string) (map[string]any, []model.PublicModelChannelInfo, error) {
	row, _, err := repository.GetUserConfig(userID)
	if err != nil {
		return nil, nil, err
	}
	raw, err := decodeAccountConfig(row.ModelConfig)
	if err != nil {
		return nil, nil, err
	}
	prefs := map[string]any{}
	for _, key := range strings.Fields("imageModel videoModel audioModel imageChannelId videoChannelId audioChannelId imageWorkflowRef videoWorkflowRef audioWorkflowRef size quality canvasImageCount videoSize videoSeconds vquality videoGenerateAudio audioVoice audioInstructions audioFormat") {
		value, ok := raw[key]
		if !ok {
			continue
		}
		var decoded any
		if err := json.Unmarshal(value, &decoded); err != nil {
			return nil, nil, err
		}
		prefs[key] = decoded
	}
	channels, err := readAccountChannels(raw)
	if err != nil {
		return nil, nil, err
	}
	settings, err := accountSettings(userID, channels)
	if err != nil {
		return nil, nil, err
	}
	catalog := settings.ModelChannel
	if str(prefs["imageModel"]) == "" {
		prefs["imageModel"] = catalog.DefaultImageModel
	}
	if str(prefs["videoModel"]) == "" {
		prefs["videoModel"] = catalog.DefaultVideoModel
	}
	return prefs, catalog.Channels, nil
}

type CanvasGeneration struct {
	WorkflowRunInput
	Model     string
	ChannelID string
	Images    []CanvasReferenceImage
}

type CanvasReferenceImage struct {
	Data     []byte
	MimeType string
}

func prepareCanvasGeneration(ctx context.Context, userID string, project, args map[string]any) (CanvasGeneration, error) {
	var input CanvasGeneration
	nodes, err := readCanvasMaps(project["nodes"])
	if err != nil {
		return input, err
	}
	node, found := canvasNode(nodes, str(args["nodeId"]))
	kind := str(node["type"])
	if !found || !oneOf(kind, "image", "video", "audio") {
		return input, safeMessageError{message: "请选择图片、视频或音频生成节点"}
	}
	meta := canvasNodeMetadata(node)
	if oneOf(str(meta["status"]), "loading", "stopping") {
		return input, safeMessageError{message: "该节点已有进行中的任务"}
	}
	prefs, channels, err := canvasGenerationConfig(userID)
	if err != nil {
		return input, err
	}
	prompt := firstNonEmpty(str(args["prompt"]), str(meta["prompt"]))
	if prompt == "" {
		return input, safeMessageError{message: "生成提示词不能为空"}
	}
	sizeKey := "size"
	if kind == "video" {
		sizeKey = "videoSize"
	}
	seconds := firstNonEmpty(str(meta["seconds"]), str(prefs["videoSeconds"]))
	if n := number(meta["seconds"], 0); n > 0 {
		seconds = fmt.Sprint(n)
	}
	generateAudio, set := meta["generateAudio"]
	if !set {
		generateAudio = prefs["videoGenerateAudio"]
	}
	input.WorkflowRunInput = WorkflowRunInput{
		ExpectedCapability: kind, Source: "canvas", SourceID: str(project["id"]), NodeID: str(node["id"]),
		ClientTaskID: "canvas_" + kind + "_task_" + uuid.NewString(), Prompt: prompt,
		Size: firstNonEmpty(str(meta["size"]), str(prefs[sizeKey])), Quality: firstNonEmpty(str(meta["quality"]), str(prefs["quality"])),
		Count:        int(number(meta["count"], number(prefs["canvasImageCount"], 1))),
		VideoSeconds: seconds, VideoQuality: firstNonEmpty(str(meta["vquality"]), str(prefs["vquality"])),
		VideoGenerateAudio: generateAudio == true || str(generateAudio) == "true",
		AudioVoice:         firstNonEmpty(str(meta["voice"]), str(meta["audioVoice"]), str(prefs["audioVoice"])),
		AudioInstructions:  firstNonEmpty(str(meta["instructions"]), str(meta["audioInstructions"]), str(prefs["audioInstructions"])),
		AudioFormat:        firstNonEmpty(str(meta["audioFormat"]), str(prefs["audioFormat"])),
	}
	if kind == "video" {
		input.ClientTaskID = "client_video_task_" + uuid.NewString()
	}
	input.Model = firstNonEmpty(str(args["model"]), str(meta["model"]))
	input.ChannelID = firstNonEmpty(str(args["channelId"]), str(meta["channelId"]))
	ref := args["workflowRef"]
	if ref == nil && str(args["model"]) == "" {
		ref = meta["workflowRef"]
	}
	if ref == nil && input.Model == "" {
		ref = prefs[kind+"WorkflowRef"]
	}
	if ref != nil {
		encoded, err := json.Marshal(ref)
		if err != nil || json.Unmarshal(encoded, &input.Ref) != nil || input.Ref.WorkflowID == "" {
			return input, safeMessageError{message: "工作流配置无效"}
		}
	} else {
		if input.Model == "" {
			input.Model = str(prefs[kind+"Model"])
		}
		if input.Model == "" {
			for _, ch := range channels {
				for _, m := range ch.Models {
					if ch.ModelCapabilities[m] == kind {
						input.Model = m
						break
					}
				}
				if input.Model != "" {
					break
				}
			}
		}
		if input.Model == "" {
			return input, safeMessageError{message: "请在画布配置中选择默认模型，或提交时指定 model"}
		}
		if input.ChannelID == "" && input.Model == str(prefs[kind+"Model"]) {
			input.ChannelID = str(prefs[kind+"ChannelId"])
		}
		channel, _, err := SelectAccountModelChannel(userID, input.Model, input.ChannelID, true)
		if err != nil {
			return input, safeMessageError{message: "所选模型或渠道不可用，请核对账号的模型配置"}
		}
		input.ChannelID = channel.ID
	}
	edges, err := readCanvasMaps(project["connections"])
	if err != nil {
		return input, err
	}
	upstream, _ := connectedCanvasNodes(nodes, edges, input.NodeID)
	for _, source := range upstream {
		sourceType := str(source["type"])
		if kind == "video" && oneOf(sourceType, "image", "panorama", "video", "audio") && input.Ref.WorkflowID == "" {
			data := canvasNodeMetadata(source)
			key := str(data["storageKey"])
			id := privateReferenceID(key)
			if id == "" {
				id = privateReferenceID(str(data["content"]))
			}
			if id == "" {
				return input, safeMessageError{message: "请先将上游参考素材保存到当前账号"}
			}
			path := "/api/files/" + id + "/content"
			switch sourceType {
			case "video":
				input.ReferenceVideos = append(input.ReferenceVideos, path)
			case "audio":
				input.ReferenceAudios = append(input.ReferenceAudios, path)
			default:
				input.ReferenceImages = append(input.ReferenceImages, path)
			}
			continue
		}
		if kind == "audio" || !oneOf(sourceType, "image", "panorama") {
			continue
		}
		data := canvasNodeMetadata(source)
		image, mimeType, err := readCanvasStorage(ctx, str(data["storageKey"]), str(data["mimeType"]))
		if err != nil {
			return input, safeMessageError{message: "无法读取上游图片，请确认素材已保存到当前账号"}
		}
		if input.Ref.WorkflowID != "" {
			input.ReferenceImages = append(input.ReferenceImages, "data:"+mimeType+";base64,"+base64.StdEncoding.EncodeToString(image))
		} else {
			input.Images = append(input.Images, CanvasReferenceImage{Data: image, MimeType: mimeType})
		}
	}
	if kind == "image" && meta["generationType"] == "edit" && len(input.Images)+len(input.ReferenceImages) == 0 {
		return input, safeMessageError{message: "图片编辑需要上游图片"}
	}
	return input, nil
}

// 先按画布版本占用节点，再发起外部请求。重复的操作只读取已有回执。
func SubmitCanvasGeneration(ctx context.Context, user model.AuthUser, projectID, op, expected string, args map[string]any, dispatch func(context.Context, CanvasGeneration) error) (map[string]any, error) {
	const name = "submit_generation"
	op = strings.TrimSpace(op)
	if op == "" || len(op) > 200 {
		return nil, safeMessageError{message: "operationId 无效"}
	}
	raw, err := LoadCanvasProject(user.ID, projectID)
	if err != nil {
		return nil, err
	}
	var project map[string]any
	if err := json.Unmarshal(raw, &project); err != nil {
		return nil, err
	}
	if cached, err := cachedCanvasOperation(project, op, name, args); err != nil || cached != nil {
		return cached, err
	}
	version := str(project["updatedAt"])
	if expected != "" && version != expected {
		return nil, ErrCanvasProjectConflict
	}
	input, err := prepareCanvasGeneration(ctx, user.ID, project, args)
	if err != nil {
		return nil, err
	}
	taskID := input.ClientTaskID
	if input.Ref.WorkflowID != "" {
		taskID = workflowTaskID(user.ID, input.ExpectedCapability, input.ClientTaskID)
	}
	result := map[string]any{"projectId": projectID, "nodeId": input.NodeID, "taskId": taskID, "submitted": false, "status": "submitting"}
	_, err = MutateCanvasProject(user.ID, projectID, version, func(current map[string]any) error {
		node := generationNode(current, input.NodeID)
		if node == nil {
			return ErrCanvasProjectConflict
		}
		meta := canvasNodeMetadata(node)
		if input.ExpectedCapability == "video" {
			backend := "account"
			if input.Ref.WorkflowID != "" {
				backend = "workflow"
			}
			video := &CanvasVideoInput{PreviousTaskID: str(meta["clientTaskId"])}
			if err := beginCanvasVideo(current, input.NodeID, input.ClientTaskID, taskID, backend, video); err != nil {
				return err
			}
			meta = canvasNodeMetadata(node)
		} else {
			meta["status"], meta["progress"], meta["errorDetails"] = "loading", 0, nil
		}
		meta["submissionId"] = taskID
		node["metadata"] = meta
		recordCanvasOperation(current, op, name, args, result)
		return nil
	})
	if err != nil {
		return nil, err
	}
	if input.Ref.WorkflowID != "" {
		_, err = CreateWorkflowTask(ctx, user, input.WorkflowRunInput)
	} else {
		err = dispatch(ctx, input)
	}
	result["submitted"], result["ok"] = err == nil, err == nil
	if err == nil {
		result["status"] = "submitted"
	} else {
		result["status"] = "error"
		result["error"] = "提交失败，请检查模型及渠道配置"
		var safe interface{ SafeMessage() string }
		if errors.As(err, &safe) {
			result["error"] = safe.SafeMessage()
		}
	}
	updated, saveErr := MutateCanvasProject(user.ID, projectID, "", func(current map[string]any) error {
		operations, _ := current["_operationResults"].([]any)
		for _, raw := range operations {
			entry, _ := raw.(map[string]any)
			if entry["id"] == op {
				entry["result"] = result
				break
			}
		}
		node := generationNode(current, input.NodeID)
		if node != nil {
			meta := canvasNodeMetadata(node)
			if meta["submissionId"] == taskID {
				delete(meta, "submissionId")
				if err != nil && meta["status"] == "loading" {
					if input.ExpectedCapability == "video" {
						delete(meta, "videoPreparationStage")
						meta["videoTaskStatus"] = "failed"
						meta["videoTaskTerminal"] = true
					}
					meta["status"], meta["errorDetails"] = "error", result["error"]
				}
			}
		}
		return nil
	})
	if saveErr != nil {
		return nil, saveErr
	}
	var latest canvasProjectMetadata
	if err := json.Unmarshal(updated, &latest); err != nil {
		return nil, err
	}
	result["updatedAt"] = latest.UpdatedAt
	return result, nil
}

func generationNode(project map[string]any, id string) map[string]any {
	nodes, _ := project["nodes"].([]any)
	for _, value := range nodes {
		node, _ := value.(map[string]any)
		if node["id"] == id {
			return node
		}
	}
	return nil
}
