package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"

	"github.com/tigerowo/infinite-canvas/service"
)

// 同网页共用任务入口，鉴权上下文、选路、计费和媒体归档都由原入口处理。
func dispatchCanvasGeneration(ctx context.Context, input service.CanvasGeneration) error {
	fields := map[string]any{"model": input.Model, "prompt": input.Prompt}
	var handle http.HandlerFunc
	endpoint := ""
	switch input.ExpectedCapability {
	case "image":
		handle = CreateCanvasImageTask
		endpoint = "/images/generations"
		if len(input.Images) > 0 {
			endpoint = "/images/edits"
		}
		fields["n"] = max(1, input.Count)
		if input.Quality != "" {
			fields["quality"] = input.Quality
		}
	case "video":
		handle = AIVideos
		if input.VideoSeconds != "" {
			fields["seconds"] = input.VideoSeconds
		}
		if input.VideoQuality != "" {
			fields["resolution_name"] = input.VideoQuality
		}
		if input.VideoGenerateAudio {
			fields["video_generate_audio"] = true
		}
	case "audio":
		handle = CreateCanvasAudioTask
		endpoint = "/audio/speech"
		fields = map[string]any{"model": input.Model, "input": input.Prompt, "voice": firstNonEmpty(input.AudioVoice, "alloy")}
		if input.AudioInstructions != "" {
			fields["instructions"] = input.AudioInstructions
		}
		if input.AudioFormat != "" {
			fields["response_format"] = input.AudioFormat
		}
	default:
		return errors.New("无效的生成类型")
	}
	if input.Size != "" && input.ExpectedCapability != "audio" {
		fields["size"] = input.Size
	}
	body, contentType, err := generationRequestBody(input, endpoint, fields)
	if err != nil {
		return err
	}
	path := "/api/v1/videos"
	if input.ExpectedCapability != "video" {
		path = "/api/v1/canvas/" + input.ExpectedCapability + "-tasks"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("X-Canvas-Node-Request", "true")
	req.Header.Set("X-Canvas-Project-Id", input.SourceID)
	req.Header.Set("X-Canvas-Node-Id", input.NodeID)
	req.Header.Set("X-Model-Channel-ID", input.ChannelID)
	if input.ExpectedCapability == "video" {
		req.Header.Set("X-Video-Task-Source", "canvas")
		req.Header.Set("X-Client-Video-Task-ID", input.ClientTaskID)
	}
	recorder := httptest.NewRecorder()
	handle(recorder, req)
	var reply struct {
		Msg  string
		Code int
		Data struct{ ID string }
	}
	if recorder.Code >= 400 || json.Unmarshal(recorder.Body.Bytes(), &reply) != nil || reply.Code != 0 || reply.Data.ID == "" {
		if strings.Contains(reply.Msg, "参考素材") || strings.Contains(reply.Msg, "又拍云") {
			return generationReferenceError(reply.Msg)
		}
		return errors.New("生成任务提交失败")
	}
	return nil
}

type generationReferenceError string

func (e generationReferenceError) Error() string       { return string(e) }
func (e generationReferenceError) SafeMessage() string { return string(e) }

func generationRequestBody(input service.CanvasGeneration, endpoint string, fields map[string]any) ([]byte, string, error) {
	if len(input.Images)+len(input.ReferenceImages)+len(input.ReferenceVideos)+len(input.ReferenceAudios) == 0 {
		if input.ExpectedCapability != "video" {
			fields = map[string]any{"endpoint": endpoint, "source": "canvas", "sourceId": input.SourceID, "nodeId": input.NodeID, "clientTaskId": input.ClientTaskID, "prompt": input.Prompt, "channelId": input.ChannelID, "requestBody": fields}
		}
		body, err := json.Marshal(fields)
		return body, "application/json", err
	}
	imageField := "input_reference[]"
	if input.ExpectedCapability == "image" {
		imageField = "image"
		fields["_canvas_endpoint"] = endpoint
		fields["_canvas_source"] = "canvas"
		fields["_canvas_source_id"] = input.SourceID
		fields["_canvas_task_id"] = input.ClientTaskID
		fields["_canvas_prompt"] = input.Prompt
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, value := range fields {
		if err := writer.WriteField(key, fmt.Sprint(value)); err != nil {
			return nil, "", err
		}
	}
	for field, items := range map[string][]string{"input_reference[]": input.ReferenceImages, "video_reference[]": input.ReferenceVideos, "audio_reference[]": input.ReferenceAudios} {
		for _, value := range items {
			if err := writer.WriteField(field, value); err != nil {
				return nil, "", err
			}
		}
	}
	for i, image := range input.Images {
		_, ext := canvasTaskImageType(image.Data)
		header := make(textproto.MIMEHeader)
		header.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": imageField, "filename": fmt.Sprintf("reference-%d%s", i+1, ext)}))
		header.Set("Content-Type", image.MimeType)
		part, err := writer.CreatePart(header)
		if err != nil {
			return nil, "", err
		}
		if _, err := part.Write(image.Data); err != nil {
			return nil, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return body.Bytes(), writer.FormDataContentType(), nil
}
