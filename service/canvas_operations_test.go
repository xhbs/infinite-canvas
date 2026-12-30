package service

import (
	"context"
	"encoding/base64"
	"testing"
)

func TestCanvasOperationCompatibilityAndMediaContract(t *testing.T) {
	if !canvasOperationArgsEqual(nil, map[string]any{}) {
		t.Fatal("旧操作记录的缺省 args 应兼容空参数重放")
	}
	if canvasOperationArgsEqual(map[string]any{"count": 1}, map[string]any{"count": 2}) {
		t.Fatal("不同参数不能复用同一个 operationId")
	}
	if got := listIDs([]string{"a", "a", "b"}); len(got) != 2 || got[0] != "a" || got[1] != "b" {
		t.Fatalf("[]string 参数解析错误: %#v", got)
	}
	if got := privateCanvasStorageURL("object-id"); got != "/api/files/object-id/content" {
		t.Fatalf("私有素材地址错误: %s", got)
	}

	data := map[string]any{"id": "project-id", "nodes": []map[string]any{{"id": "source", "type": "image"}}, "connections": []map[string]any{}}
	for _, name := range []string{"generate_image", "edit_image", "generate_video", "create_video_node", "generate_audio"} {
		sources := []string{}
		if name == "edit_image" {
			sources = []string{"source"}
		}
		result, err := applyCanvasOperation(context.Background(), data, "operation-"+name, name, map[string]any{
			"prompt":        "temporary test media",
			"sourceNodeIds": sources,
		}, nil)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if result["submitted"] != false {
			t.Fatalf("%s 不应隐式提交: %#v", name, result)
		}
		if result["taskRequest"] == nil {
			t.Fatalf("%s 应返回任务请求描述: %#v", name, result)
		}
	}

	invalid := base64.StdEncoding.EncodeToString([]byte("not-a-png"))
	_, err := importCanvasImage(context.Background(), data, nil, "import-operation", map[string]any{
		"fileName":   "invalid.png",
		"mimeType":   "image/png",
		"dataBase64": invalid,
	}, nil)
	if err == nil {
		t.Fatal("导入必须拒绝与 MIME 不匹配的图片数据")
	}
}
