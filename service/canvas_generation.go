package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strconv"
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
	Model        string
	ChannelID    string
	OutputFormat string
	Images       []CanvasReferenceImage
}

func seedanceModel(name string) bool {
	name = strings.ToLower(name)
	return strings.Contains(name, "seedance") || strings.Contains(name, "sd2")
}

func videoDurationHint(name string) map[string]any {
	if seedanceModel(name) {
		return map[string]any{"min": 4, "auto": -1, "range": "智能（-1）或至少 4 秒的整数，最长时长由渠道决定"}
	}
	name = strings.ToLower(name)
	switch {
	case strings.Contains(name, "cogvideox"):
		return map[string]any{"values": []int{5, 10}}
	case strings.Contains(name, "kling") && strings.Contains(name, "2.6"):
		return map[string]any{"values": []int{5, 10}}
	case strings.Contains(name, "kling"):
		return map[string]any{"min": 3, "max": 15}
	}
	return map[string]any{"min": 1, "max": 30}
}

// 创建时固化账号偏好，重放操作仍按调用方传入的原参数识别。
func canvasVideoDefaults(userID string, args map[string]any) (map[string]any, error) {
	prefs, _, err := canvasGenerationConfig(userID)
	if err != nil {
		return nil, err
	}
	out := maps.Clone(args)
	for key, pref := range map[string]string{"size": "videoSize", "vquality": "vquality", "seconds": "videoSeconds", "generateAudio": "videoGenerateAudio"} {
		if out[key] == nil && prefs[pref] != nil {
			out[key] = prefs[pref]
		}
	}
	if out["model"] == nil && out["workflowRef"] == nil {
		for key, pref := range map[string]string{"model": "videoModel", "channelId": "videoChannelId", "workflowRef": "videoWorkflowRef"} {
			if out[key] == nil && prefs[pref] != nil {
				out[key] = prefs[pref]
			}
		}
	}
	if out["seconds"] != nil {
		seconds, err := strconv.ParseInt(fmt.Sprint(out["seconds"]), 10, 64)
		if err != nil || seconds > 9007199254740991 || (seconds != -1 && seconds < 1) || (seedanceModel(str(out["model"])) && seconds != -1 && seconds < 4) {
			return nil, safeMessageError{message: "视频时长无效，Seedance 支持智能时长 -1 或至少 4 秒的整数"}
		}
		out["seconds"] = strconv.FormatInt(seconds, 10)
	}
	if out["generateAudio"] != nil {
		value := fmt.Sprint(out["generateAudio"])
		if value != "true" && value != "false" {
			return nil, safeMessageError{message: "原生声音开关无效"}
		}
		out["generateAudio"] = value
	}
	return out, nil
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
	nodeType := str(node["type"])
	if nodeType == "video" {
		return input, safeMessageError{message: "视频只能在网页手动生成"}
	}
	if !found || !oneOf(nodeType, "image", "gif", "audio") {
		return input, safeMessageError{message: "请选择图片或音频生成节点"}
	}
	kind := nodeType
	if nodeType == "gif" {
		kind = "image"
		input.OutputFormat = "gif"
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
	input.WorkflowRunInput = WorkflowRunInput{
		ExpectedCapability: kind, Source: "canvas", SourceID: str(project["id"]), NodeID: str(node["id"]),
		ClientTaskID: "canvas_" + kind + "_task_" + uuid.NewString(), Prompt: prompt,
		Size: firstNonEmpty(str(meta["size"]), str(prefs["size"])), Quality: firstNonEmpty(str(meta["quality"]), str(prefs["quality"])),
		Count:             int(number(meta["count"], number(prefs["canvasImageCount"], 1))),
		AudioVoice:        firstNonEmpty(str(meta["voice"]), str(meta["audioVoice"]), str(prefs["audioVoice"])),
		AudioInstructions: firstNonEmpty(str(meta["instructions"]), str(meta["audioInstructions"]), str(prefs["audioInstructions"])),
		AudioFormat:       firstNonEmpty(str(meta["audioFormat"]), str(prefs["audioFormat"])),
	}
	input.Model = firstNonEmpty(str(args["model"]), str(meta["model"]))
	input.ChannelID = firstNonEmpty(str(args["channelId"]), str(meta["channelId"]))
	var ref any
	if nodeType == "gif" {
		if args["workflowRef"] != nil {
			return input, safeMessageError{message: "GIF 节点不支持图片工作流"}
		}
	} else {
		ref = args["workflowRef"]
		if ref == nil && str(args["model"]) == "" {
			ref = meta["workflowRef"]
		}
		if ref == nil && input.Model == "" {
			ref = prefs[kind+"WorkflowRef"]
		}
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
		if kind == "audio" || !canvasImageSource(source) {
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
		meta["status"], meta["progress"], meta["errorDetails"] = "loading", 0, nil
		meta["clientTaskId"] = input.ClientTaskID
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
