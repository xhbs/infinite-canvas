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

	gifResult, err := applyCanvasOperation(context.Background(), data, "op-gif-edit", "edit_image", map[string]any{
		"prompt":        "animated cat",
		"nodeType":      "gif",
		"sourceNodeIds": []string{"source"},
	}, nil)
	if err != nil {
		t.Fatalf("edit_image gif failed: %v", err)
	}
	if gifResult["type"] != "gif" {
		t.Fatalf("expected gif node type, got %#v", gifResult["type"])
	}
	gifNode, _ := gifResult["node"].(map[string]any)
	if gifNode["type"] != "gif" {
		t.Fatalf("expected node.type=gif, got %#v", gifNode["type"])
	}
	if _, err := applyCanvasOperation(context.Background(), data, "op-gif-status", "get_media_task_status", map[string]any{
		"nodeId": gifNode["id"],
	}, nil); err != nil {
		t.Fatalf("get_media_task_status should accept gif node: %v", err)
	}

	gifBytes := []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")
	gotMime, gotFile := sniffArchiveMediaType(gifBytes, "task-0.png", "image/png")
	if gotMime != "image/gif" || gotFile != "task-0.gif" {
		t.Fatalf("expected image/gif + task-0.gif for GIF89a bytes, got %q %q", gotMime, gotFile)
	}
}
