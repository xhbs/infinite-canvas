package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"math"
	"math/big"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
	"gorm.io/gorm"
)

var canvasOperationIDPattern = regexp.MustCompile("[^a-zA-Z0-9_-]+")

var ErrCanvasOperationIDReuse = errors.New("operationId 已用于其他操作")
var errCanvasOperationAlreadyApplied = errors.New("canvas operation already applied")

const maxCanvasImageBytes = 10 << 20

type canvasOperationMedia struct {
	asset      model.StorageObject
	createdIDs []string
}

func ExecuteCanvasOperation(userID, projectID, operationID, expectedUpdatedAt, name string, args map[string]any) (map[string]any, error) {
	return ExecuteCanvasOperationContext(context.Background(), userID, projectID, operationID, expectedUpdatedAt, name, args)
}

func ExecuteCanvasOperationContext(ctx context.Context, userID, projectID, operationID, expectedUpdatedAt, name string, args map[string]any) (map[string]any, error) {
	operationID, name = strings.TrimSpace(operationID), strings.TrimSpace(name)
	if operationID == "" || len(operationID) > 200 || name == "" {
		return nil, errors.New("operationId 和 name 为必填项")
	}
	if args == nil {
		args = map[string]any{}
	}
	project, err := LoadCanvasProject(userID, projectID)
	if err != nil {
		return nil, err
	}
	data := map[string]any{}
	if err := json.Unmarshal(project, &data); err != nil {
		return nil, errors.New("画布项目数据无效")
	}
	if cached, err := cachedCanvasOperation(data, operationID, name, args); err != nil {
		return nil, err
	} else if cached != nil {
		return cached, nil
	}
	readOnly := canvasOperationReadOnly(name)
	if readOnly {
		result, err := applyCanvasOperation(ctx, data, operationID, name, args, nil)
		if err != nil {
			return nil, err
		}
		result["projectId"], result["updatedAt"] = data["id"], data["updatedAt"]
		return result, nil
	}
	operationArgs := args
	if name == "create_video_node" || name == "generate_video" {
		if _, supplied := args["submit"]; supplied {
			return nil, safeMessageError{message: "视频仅允许配置节点，请在网页手动生成"}
		}
		operationArgs, err = canvasVideoDefaults(userID, args)
		if err != nil {
			return nil, err
		}
	}
	var result map[string]any
	var media canvasOperationMedia
	if name == "import_asset" {
		// 在画布写事务前读取已有素材。版本冲突时只清理本次操作新建的文件。
		media.asset, err = StorageObjectInfo(ctx, str(args["assetId"]))
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		if err != nil || media.asset.CreatedBy != userID || media.asset.DeletedAt != "" {
			return nil, safeMessageError{message: "素材不存在或不属于当前账号，请确认上传已完成"}
		}
	}
	project, err = MutateCanvasProject(userID, projectID, expectedUpdatedAt, func(current map[string]any) error {
		if cached, err := cachedCanvasOperation(current, operationID, name, args); err != nil {
			return err
		} else if cached != nil {
			result = cached
			return errCanvasOperationAlreadyApplied
		}
		var applyErr error
		result, applyErr = applyCanvasOperation(ctx, current, operationID, name, operationArgs, &media)
		if applyErr != nil {
			return applyErr
		}
		if current["autoTitlePending"] == true {
			current["autoTitlePending"] = false
		}
		recordCanvasOperation(current, operationID, name, args, result)
		return nil
	})
	if err != nil {
		if errors.Is(err, errCanvasOperationAlreadyApplied) {
			latestRaw, loadErr := LoadCanvasProject(userID, projectID)
			if loadErr != nil {
				return nil, loadErr
			}
			var latest map[string]any
			if loadErr := json.Unmarshal(latestRaw, &latest); loadErr != nil {
				return nil, loadErr
			}
			cached, cacheErr := cachedCanvasOperation(latest, operationID, name, args)
			if cacheErr != nil {
				return nil, cacheErr
			}
			if cached != nil {
				return cached, nil
			}
		}
		if errors.Is(err, ErrCanvasProjectConflict) {
			latestRaw, loadErr := LoadCanvasProject(userID, projectID)
			if loadErr == nil {
				var latest map[string]any
				if json.Unmarshal(latestRaw, &latest) == nil {
					cached, cacheErr := cachedCanvasOperation(latest, operationID, name, args)
					if cacheErr != nil {
						return nil, cacheErr
					}
					if cached != nil {
						return cached, nil
					}
				}
			}
		}
		for _, id := range media.createdIDs {
			_ = DeleteStorageObject(ctx, id, nil)
		}
		return nil, err
	}
	var latest map[string]any
	if err := json.Unmarshal(project, &latest); err != nil {
		return nil, err
	}
	result["projectId"], result["updatedAt"] = latest["id"], latest["updatedAt"]
	return result, nil
}

func recordCanvasOperation(current map[string]any, operationID, name string, args, result map[string]any) {
	operations, _ := current["_operationResults"].([]any)
	operations = append(operations, map[string]any{"id": operationID, "name": name, "args": args, "result": result})
	if len(operations) > 128 {
		operations = operations[len(operations)-128:]
	}
	current["_operationResults"] = operations
}

func cachedCanvasOperation(data map[string]any, id, name string, args map[string]any) (map[string]any, error) {
	operations, _ := data["_operationResults"].([]any)
	for _, value := range operations {
		entry, _ := value.(map[string]any)
		if entry["id"] != id {
			continue
		}
		if entry["name"] != name || !canvasOperationArgsEqual(entry["args"], args) {
			return nil, ErrCanvasOperationIDReuse
		}
		result, _ := entry["result"].(map[string]any)
		copy := map[string]any{}
		for key, item := range result {
			copy[key] = item
		}
		copy["projectId"], copy["updatedAt"] = data["id"], data["updatedAt"]
		return copy, nil
	}
	return nil, nil
}

func canvasOperationArgsEqual(stored, requested any) bool {
	if stored == nil {
		stored = map[string]any{}
	}
	if requested == nil {
		requested = map[string]any{}
	}
	canonicalize := func(value any) (any, bool) {
		encoded, err := json.Marshal(value)
		if err != nil {
			return nil, false
		}
		decoder := json.NewDecoder(bytes.NewReader(encoded))
		decoder.UseNumber()
		var decoded any
		if decoder.Decode(&decoded) != nil {
			return nil, false
		}
		var normalize func(any) (any, bool)
		normalize = func(value any) (any, bool) {
			switch item := value.(type) {
			case json.Number:
				rational, ok := new(big.Rat).SetString(item.String())
				if !ok {
					return nil, false
				}
				return rational.RatString(), true
			case []any:
				result := make([]any, len(item))
				for index, child := range item {
					var ok bool
					result[index], ok = normalize(child)
					if !ok {
						return nil, false
					}
				}
				return result, true
			case map[string]any:
				result := make(map[string]any, len(item))
				for key, child := range item {
					var ok bool
					result[key], ok = normalize(child)
					if !ok {
						return nil, false
					}
				}
				return result, true
			default:
				return item, true
			}
		}
		return normalize(decoded)
	}
	left, leftOK := canonicalize(stored)
	right, rightOK := canonicalize(requested)
	return leftOK && rightOK && reflect.DeepEqual(left, right)
}

func canvasOperationReadOnly(name string) bool {
	switch name {
	case "get_canvas_summary", "get_selected_nodes", "get_generation_config", "query_canvas_nodes", "get_node", "get_generation_task", "get_media_task_status", "get_upstream_nodes", "get_downstream_nodes", "get_connected_nodes", "read_node_image":
		return true
	default:
		return false
	}
}

func applyCanvasOperation(ctx context.Context, data map[string]any, op, name string, args map[string]any, media *canvasOperationMedia) (map[string]any, error) {
	nodes, err := readCanvasMaps(data["nodes"])
	if err != nil {
		return nil, errors.New("画布节点数据无效")
	}
	edges, err := readCanvasMaps(data["connections"])
	if err != nil {
		return nil, errors.New("画布连线数据无效")
	}
	switch name {
	case "get_canvas_summary":
		return map[string]any{"ok": true, "project": map[string]any{"id": data["id"], "title": data["title"], "updatedAt": data["updatedAt"]}, "nodes": nodes, "connections": edges}, nil
	case "get_selected_nodes":
		return map[string]any{"ok": true, "nodes": []any{}}, nil
	case "get_generation_config":
		config := data["agentConfig"]
		if config == nil {
			config = map[string]any{"autoGenerateImage": true, "autoGenerateVideo": false, "autoGenerateAudio": false}
		}
		styles, _ := ListCurrentUserStyles(ctx)
		user, _ := UserFromContext(ctx)
		prefs, channels, err := canvasGenerationConfig(user.ID)
		if err != nil {
			return nil, err
		}
		return map[string]any{"ok": true, "config": config, "styles": styles, "preferences": prefs, "channels": channels, "videoDuration": videoDurationHint(str(prefs["videoModel"])), "videoSeconds": prefs["videoSeconds"], "videoGenerateAudio": prefs["videoGenerateAudio"]}, nil
	case "query_canvas_nodes":
		return queryCanvasNodes(nodes, args), nil
	case "get_node", "get_generation_task", "get_media_task_status":
		node, ok := canvasNode(nodes, str(args["nodeId"]))
		if !ok {
			return nil, fmt.Errorf("未找到节点 %s", str(args["nodeId"]))
		}
		if name != "get_node" && !oneOf(str(node["type"]), "image", "gif", "panorama", "video", "audio") {
			return nil, errors.New("节点不是媒体节点")
		}
		return map[string]any{"ok": true, "node": node, "task": node["metadata"]}, nil
	case "get_upstream_nodes", "get_downstream_nodes", "get_connected_nodes":
		id := str(args["nodeId"])
		if _, ok := canvasNode(nodes, id); !ok {
			return nil, fmt.Errorf("未找到节点 %s", id)
		}
		up, down := connectedCanvasNodes(nodes, edges, id)
		if name == "get_upstream_nodes" {
			return map[string]any{"ok": true, "nodes": up}, nil
		}
		if name == "get_downstream_nodes" {
			return map[string]any{"ok": true, "nodes": down}, nil
		}
		return map[string]any{"ok": true, "upstream": up, "downstream": down}, nil
	case "read_node_image":
		return readCanvasNodeImage(ctx, nodes, str(args["nodeId"]))
	case "create_primary_script_node", "create_text_node":
		return createCanvasText(data, nodes, edges, op, name, args)
	case "update_text_node", "update_node":
		return updateCanvasNode(data, nodes, args, name == "update_text_node")
	case "delete_node", "delete_nodes":
		return deleteCanvasNodes(data, nodes, edges, args, name == "delete_node")
	case "create_connection":
		return createCanvasConnection(data, nodes, edges, op, args)
	case "delete_connection":
		return deleteCanvasConnection(data, edges, str(args["connectionId"]))
	case "create_group":
		return createCanvasGroup(data, nodes, op, args)
	case "arrange_nodes":
		return arrangeCanvasNodes(data, nodes, args)
	case "generate_image", "edit_image", "generate_video", "create_video_node", "generate_audio":
		return createCanvasMedia(data, nodes, edges, op, name, args)
	case "import_asset":
		if media == nil || media.asset.ID == "" {
			return nil, safeMessageError{message: "缺少素材 ID"}
		}
		return addCanvasAssetNode(data, nodes, op, str(args["fileName"]), media.asset)
	case "import_image_data":
		return importCanvasImage(ctx, data, nodes, op, args, media)
	case "merge_images":
		return mergeCanvasImages(ctx, data, nodes, edges, op, args, media)
	default:
		return nil, fmt.Errorf("不支持的画布操作 %s", name)
	}
}

func readCanvasMaps(value any) ([]map[string]any, error) {
	if value == nil {
		return []map[string]any{}, nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var items []map[string]any
	err = json.Unmarshal(encoded, &items)
	return items, err
}

func canvasImageSource(node map[string]any) bool {
	if node["type"] == "draft" {
		draft, _ := canvasNodeMetadata(node)["draft"].(map[string]any)
		return draft["completed"] == true
	}
	return oneOf(str(node["type"]), "image", "panorama", "gif")
}

func readCanvasNodeImage(ctx context.Context, nodes []map[string]any, nodeID string) (map[string]any, error) {
	node, ok := canvasNode(nodes, nodeID)
	if !ok {
		return nil, fmt.Errorf("未找到节点 %s", nodeID)
	}
	if !canvasImageSource(node) {
		return nil, errors.New("节点不是图片节点")
	}
	metadata, _ := node["metadata"].(map[string]any)
	status := strings.ToLower(str(metadata["status"]))
	if oneOf(status, "error", "loading", "stopping") {
		return nil, errors.New("图片节点尚未完成")
	}
	data, mimeType, err := readCanvasStorage(ctx, str(metadata["storageKey"]), str(metadata["mimeType"]))
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"ok": true, "nodeId": nodeID,
		"image": map[string]any{"data": base64.StdEncoding.EncodeToString(data), "mimeType": mimeType},
	}, nil
}

func readCanvasStorage(ctx context.Context, storageKey, fallbackMime string) ([]byte, string, error) {
	parts := strings.SplitN(strings.TrimSpace(storageKey), ":", 2)
	if len(parts) != 2 || parts[0] != "server" || strings.TrimSpace(parts[1]) == "" {
		return nil, "", errors.New("图片素材不存在或不是服务端私有素材")
	}
	downloaded, err := DownloadStorageObject(ctx, parts[1], "")
	if err != nil {
		return nil, "", errors.New("图片素材不存在或无权读取")
	}
	defer downloaded.Stream.Close()
	if downloaded.Object.Bytes > maxCanvasImageBytes || downloaded.ContentLength > maxCanvasImageBytes {
		return nil, "", errors.New("图片素材超过 10 MB")
	}
	data, err := io.ReadAll(io.LimitReader(downloaded.Stream, maxCanvasImageBytes+1))
	if err != nil {
		return nil, "", errors.New("图片素材读取失败")
	}
	if len(data) > maxCanvasImageBytes {
		return nil, "", errors.New("图片素材超过 10 MB")
	}
	mimeType := strings.TrimSpace(downloaded.Object.MimeType)
	if mimeType == "" {
		mimeType = strings.TrimSpace(fallbackMime)
	}
	if !isCanvasImageMime(mimeType) {
		return nil, "", errors.New("素材不是支持的图片格式")
	}
	return data, mimeType, nil
}

func importCanvasImage(ctx context.Context, data map[string]any, nodes []map[string]any, op string, args map[string]any, media *canvasOperationMedia) (map[string]any, error) {
	fileName := filepath.Base(strings.ReplaceAll(strings.TrimSpace(str(args["fileName"])), `\`, "/"))
	if fileName == "." || fileName == "" {
		fileName = "image.png"
	}
	mimeType := strings.ToLower(strings.TrimSpace(str(args["mimeType"])))
	if !isCanvasImageMime(mimeType) {
		return nil, errors.New("仅支持 PNG、JPEG、WebP、GIF 或 AVIF 图片")
	}
	id := operationID(op, "node")
	if existing, ok := canvasNode(nodes, id); ok {
		return map[string]any{"ok": true, "nodeId": id, "node": existing}, nil
	}
	encoded := strings.TrimSpace(str(args["dataBase64"]))
	if encoded == "" || len(encoded) > 14_000_000 {
		return nil, errors.New("图片数据无效或超过 10 MB")
	}
	binary, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(binary) == 0 || len(binary) > maxCanvasImageBytes {
		return nil, errors.New("图片数据无效或超过 10 MB")
	}
	width, height, err := validateCanvasImageBytes(binary, mimeType)
	if err != nil {
		return nil, err
	}
	uploaded, err := UploadStorageObject(ctx, fileName, mimeType, binary)
	if err != nil {
		return nil, err
	}
	if media != nil {
		media.createdIDs = append(media.createdIDs, uploaded.ID)
	}
	return addCanvasAssetNode(data, nodes, op, fileName, model.StorageObject{
		ID: uploaded.ID, MimeType: mimeType, Bytes: uploaded.Bytes, Width: width, Height: height,
	})
}

func addCanvasAssetNode(data map[string]any, nodes []map[string]any, op, fileName string, asset model.StorageObject) (map[string]any, error) {
	id := operationID(op, "node")
	storageKey := "server:" + asset.ID
	if existing, ok := canvasNode(nodes, id); ok {
		if canvasNodeMetadata(existing)["storageKey"] != storageKey {
			return nil, ErrCanvasOperationIDReuse
		}
		return map[string]any{"ok": true, "nodeId": id, "node": existing, "assetId": asset.ID}, nil
	}
	var kind, title string
	var w, h float64
	switch asset.MimeType {
	case "video/mp4", "video/webm", "video/quicktime":
		kind, title, w, h = "video", "视频", 420, 236
	case "audio/mpeg", "audio/wav", "audio/x-wav":
		kind, title, w, h = "audio", "音频", 340, 160
	default:
		if !isCanvasImageMime(asset.MimeType) {
			return nil, safeMessageError{message: "该素材格式暂不支持导入画布"}
		}
		kind, title = "image", "图片"
		w, h = imageNodeSize(asset.Width, asset.Height)
	}
	fileName = firstNonEmpty(fileName, title)
	x, y := nextPosition(nodes, nil, w)
	metadata := map[string]any{
		"content": privateCanvasStorageURL(asset.ID), "storageKey": storageKey,
		"mimeType": asset.MimeType, "bytes": asset.Bytes, "status": "success",
	}
	if asset.Width > 0 && asset.Height > 0 {
		metadata["naturalWidth"], metadata["naturalHeight"] = asset.Width, asset.Height
	}
	node := map[string]any{
		"id": id, "type": kind, "title": fileName, "position": map[string]any{"x": x - w/2, "y": y - h/2},
		"width": w, "height": h, "metadata": metadata,
	}
	data["nodes"] = append(nodes, node)
	return map[string]any{
		"ok": true, "nodeId": id, "fileName": fileName, "width": asset.Width, "height": asset.Height,
		"bytes": asset.Bytes, "assetId": asset.ID, "storageKey": storageKey, "node": node,
	}, nil
}

func mergeCanvasImages(ctx context.Context, data map[string]any, nodes, edges []map[string]any, op string, args map[string]any, media *canvasOperationMedia) (map[string]any, error) {
	ids := listIDs(args["imageNodeIds"])
	if len(ids) < 2 || len(ids) > 25 {
		return nil, errors.New("图片合并需要 2 至 25 个图片节点，请传 imageNodeIds")
	}
	columns, rows, err := canvasImageLayout(len(ids), args)
	if err != nil {
		return nil, err
	}
	id := operationID(op, "node")
	if existing, ok := canvasNode(nodes, id); ok {
		return map[string]any{"ok": true, "nodeId": id, "node": existing}, nil
	}
	widths, heights := make([]int, len(ids)), make([]int, len(ids))
	ratioSum := 0.0
	for i, id := range ids {
		node, ok := canvasNode(nodes, id)
		if !ok {
			return nil, fmt.Errorf("未找到图片节点 %s", id)
		}
		if !oneOf(str(node["type"]), "image", "panorama") {
			return nil, fmt.Errorf("节点 %s 不是图片节点", id)
		}
		metadata, _ := node["metadata"].(map[string]any)
		if oneOf(strings.ToLower(str(metadata["status"])), "error", "loading", "stopping") {
			return nil, fmt.Errorf("图片节点 %s 尚未完成", id)
		}
		raw, _, readErr := readCanvasStorage(ctx, str(metadata["storageKey"]), str(metadata["mimeType"]))
		if readErr != nil {
			return nil, readErr
		}
		config, _, decodeErr := image.DecodeConfig(bytes.NewReader(raw))
		if decodeErr != nil || config.Width < 1 || config.Height < 1 || config.Width > 8192 || config.Height > 8192 || int64(config.Width)*int64(config.Height) > 16*1024*1024 {
			return nil, errors.New("合图仅支持服务端可解码的 PNG、JPEG 或 GIF 素材")
		}
		widths[i], heights[i] = config.Width, config.Height
		ratioSum += float64(widths[i]) / float64(heights[i])
	}
	cellAspect := ratioSum / float64(len(ids))
	const gap, frame = 4, 4
	cellWidth := int(math.Floor(math.Min(float64(4096-frame*2-gap*(columns-1))/float64(columns), float64(4096-frame*2-gap*(rows-1))*cellAspect/float64(rows))))
	if cellWidth < 1 {
		cellWidth = 1
	}
	cellHeight := canvasMaxInt(1, int(math.Floor(float64(cellWidth)/cellAspect)))
	out := image.NewRGBA(image.Rect(0, 0, cellWidth*columns+gap*(columns-1)+frame*2, cellHeight*rows+gap*(rows-1)+frame*2))
	draw.Draw(out, out.Bounds(), &image.Uniform{C: color.RGBA{R: 52, G: 56, B: 58, A: 255}}, image.Point{}, draw.Src)
	for i, id := range ids {
		node, _ := canvasNode(nodes, id)
		metadata, _ := node["metadata"].(map[string]any)
		raw, _, readErr := readCanvasStorage(ctx, str(metadata["storageKey"]), str(metadata["mimeType"]))
		if readErr != nil {
			return nil, readErr
		}
		source, _, decodeErr := image.Decode(bytes.NewReader(raw))
		if decodeErr != nil {
			return nil, errors.New("合图仅支持服务端可解码的 PNG、JPEG 或 GIF 素材")
		}
		column, row := i%columns, i/columns
		x, y := frame+column*(cellWidth+gap), frame+row*(cellHeight+gap)
		draw.Draw(out, image.Rect(x, y, x+cellWidth, y+cellHeight), &image.Uniform{C: color.RGBA{R: 243, G: 243, B: 240, A: 255}}, image.Point{}, draw.Src)
		inset := 4
		scale := math.Min(float64(cellWidth-2*inset)/float64(widths[i]), float64(cellHeight-2*inset)/float64(heights[i]))
		dw, dh := canvasMaxInt(1, int(math.Round(float64(widths[i])*scale))), canvasMaxInt(1, int(math.Round(float64(heights[i])*scale)))
		resized := resizeCanvasImage(source, dw, dh)
		draw.Draw(out, image.Rect(x+(cellWidth-dw)/2, y+(cellHeight-dh)/2, x+(cellWidth-dw)/2+dw, y+(cellHeight-dh)/2+dh), resized, image.Point{}, draw.Over)
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, out); err != nil {
		return nil, err
	}
	binary := buffer.Bytes()
	uploaded, err := UploadStorageObject(ctx, "merged-image.png", "image/png", binary)
	if err != nil {
		return nil, err
	}
	if media != nil {
		media.createdIDs = append(media.createdIDs, uploaded.ID)
	}
	w, h := imageNodeSize(out.Bounds().Dx(), out.Bounds().Dy())
	maxRight, centerY := math.Inf(-1), 0.0
	for _, source := range ids {
		node, _ := canvasNode(nodes, source)
		pos, _ := node["position"].(map[string]any)
		maxRight = math.Max(maxRight, number(pos["x"], 0)+number(node["width"], 300))
		centerY += number(pos["y"], 0) + number(node["height"], 220)/2
	}
	centerY /= float64(len(ids))
	metadata := map[string]any{"content": privateCanvasStorageURL(uploaded.ID), "storageKey": uploaded.StorageKey, "mimeType": "image/png", "bytes": len(binary), "naturalWidth": out.Bounds().Dx(), "naturalHeight": out.Bounds().Dy(), "status": "success"}
	title := str(args["title"])
	if title == "" {
		title = fmt.Sprintf("合并图片 %d×%d", columns, rows)
	}
	node := map[string]any{"id": id, "type": "image", "title": title, "position": map[string]any{"x": maxRight + 72, "y": centerY - h/2}, "width": w, "height": h, "metadata": metadata}
	newEdges := make([]map[string]any, 0, len(ids))
	connectionIDs := make([]string, 0, len(ids))
	for i, source := range ids {
		eid := operationID(op, fmt.Sprintf("connection-%d", i+1))
		newEdges = append(newEdges, map[string]any{"id": eid, "fromNodeId": source, "toNodeId": id})
		connectionIDs = append(connectionIDs, eid)
	}
	data["nodes"] = append(nodes, node)
	data["connections"] = append(edges, newEdges...)
	return map[string]any{"ok": true, "nodeId": id, "sourceNodeIds": ids, "connectionIds": connectionIDs, "layout": map[string]any{"columns": columns, "rows": rows}, "width": out.Bounds().Dx(), "height": out.Bounds().Dy(), "node": node}, nil
}

func isCanvasImageMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif":
		return true
	default:
		return false
	}
}

func privateCanvasStorageURL(id string) string {
	return "/api/files/" + strings.TrimSpace(id) + "/content"
}

func validateCanvasImageBytes(data []byte, mimeType string) (int, int, error) {
	mimeType = strings.ToLower(strings.TrimSpace(mimeType))
	if !isCanvasImageMime(mimeType) {
		return 0, 0, errors.New("图片格式不受支持")
	}
	switch mimeType {
	case "image/png":
		if len(data) < 8 || !bytes.Equal(data[:8], []byte{137, 80, 78, 71, 13, 10, 26, 10}) {
			return 0, 0, errors.New("图片数据与 MIME 类型不匹配")
		}
	case "image/jpeg":
		if len(data) < 3 || data[0] != 0xff || data[1] != 0xd8 || data[2] != 0xff {
			return 0, 0, errors.New("图片数据与 MIME 类型不匹配")
		}
	case "image/gif":
		if len(data) < 6 || (string(data[:6]) != "GIF87a" && string(data[:6]) != "GIF89a") {
			return 0, 0, errors.New("图片数据与 MIME 类型不匹配")
		}
	case "image/webp":
		if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
			return 0, 0, errors.New("图片数据与 MIME 类型不匹配")
		}
	case "image/avif":
		if len(data) < 16 || !bytes.Contains(data[:canvasMinInt(len(data), 128)], []byte("ftyp")) || (!bytes.Contains(data[:canvasMinInt(len(data), 128)], []byte("avif")) && !bytes.Contains(data[:canvasMinInt(len(data), 128)], []byte("avis"))) {
			return 0, 0, errors.New("图片数据与 MIME 类型不匹配")
		}
	}
	if decoded, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
		return decoded.Width, decoded.Height, nil
	}
	if mimeType == "image/webp" || mimeType == "image/avif" {
		return 0, 0, nil
	}
	return 0, 0, errors.New("图片解码失败，请检查文件是否完整")
}

func canvasImageLayout(count int, args map[string]any) (int, int, error) {
	columns, rows := int(number(args["columns"], 0)), int(number(args["rows"], 0))
	if (columns == 0) != (rows == 0) {
		return 0, 0, errors.New("columns 和 rows 必须同时提供或同时省略")
	}
	if columns != 0 {
		if columns < 1 || columns > 5 || rows < 1 || rows > 5 {
			return 0, 0, errors.New("columns 和 rows 必须在 1 至 5 之间")
		}
		if count > columns*rows {
			return 0, 0, errors.New("当前布局无法容纳所有图片")
		}
		return columns, rows, nil
	}
	bestColumns, bestRows, bestArea, bestBalance := 1, count, count, math.Abs(float64(1-count))
	for candidateColumns := 1; candidateColumns <= 5; candidateColumns++ {
		candidateRows := int(math.Ceil(float64(count) / float64(candidateColumns)))
		if candidateRows > 5 {
			continue
		}
		area, balance := candidateColumns*candidateRows, math.Abs(float64(candidateColumns-candidateRows))
		if area < bestArea || area == bestArea && (balance < bestBalance || balance == bestBalance && candidateColumns > bestColumns) {
			bestColumns, bestRows, bestArea, bestBalance = candidateColumns, candidateRows, area, balance
		}
	}
	return bestColumns, bestRows, nil
}

func imageNodeSize(width, height int) (float64, float64) {
	if width <= 0 || height <= 0 {
		return 300, 220
	}
	const maxWidth = 520.0
	scale := math.Min(1, maxWidth/float64(width))
	return float64(width) * scale, float64(height) * scale
}

func resizeCanvasImage(source image.Image, width, height int) *image.RGBA {
	result := image.NewRGBA(image.Rect(0, 0, width, height))
	sourceBounds := source.Bounds()
	for y := 0; y < height; y++ {
		sy := sourceBounds.Min.Y + y*sourceBounds.Dy()/height
		for x := 0; x < width; x++ {
			sx := sourceBounds.Min.X + x*sourceBounds.Dx()/width
			result.Set(x, y, source.At(sx, sy))
		}
	}
	return result
}

func canvasMaxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func canvasMinInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
func str(value any) string { text, _ := value.(string); return strings.TrimSpace(text) }
func number(value any, fallback float64) float64 {
	switch n := value.(type) {
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) {
			return n
		}
	case json.Number:
		v, e := n.Float64()
		if e == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
			return v
		}
	}
	return fallback
}
func operationID(op, suffix string) string {
	id := canvasOperationIDPattern.ReplaceAllString(op, "_")
	if len(id) > 120 {
		id = id[:120]
	}
	return id + "-" + suffix
}
func listIDs(value any) []string {
	var items []any
	switch typed := value.(type) {
	case []any:
		items = typed
	case []string:
		items = make([]any, len(typed))
		for index, item := range typed {
			items[index] = item
		}
	}
	result := []string{}
	seen := map[string]bool{}
	for _, item := range items {
		id := str(item)
		if id != "" && !seen[id] {
			seen[id] = true
			result = append(result, id)
		}
	}
	return result
}
func canvasNode(nodes []map[string]any, id string) (map[string]any, bool) {
	for _, node := range nodes {
		if node["id"] == id {
			return node, true
		}
	}
	return nil, false
}
func oneOf(value string, items ...string) bool {
	for _, item := range items {
		if value == item {
			return true
		}
	}
	return false
}
func hasID(ids []string, id string) bool {
	for _, item := range ids {
		if item == id {
			return true
		}
	}
	return false
}
func saveGraph(data map[string]any, nodes, edges []map[string]any) {
	data["nodes"], data["connections"] = nodes, edges
}
func queryCanvasNodes(nodes []map[string]any, args map[string]any) map[string]any {
	keyword, id, kind := strings.ToLower(str(args["keyword"])), str(args["nodeId"]), str(args["type"])
	matches := []map[string]any{}
	for _, node := range nodes {
		if id != "" && node["id"] != id {
			continue
		}
		if kind != "" && node["type"] != kind {
			continue
		}
		meta, _ := node["metadata"].(map[string]any)
		text := strings.ToLower(str(node["id"]) + " " + str(node["title"]) + " " + str(meta["content"]) + " " + str(meta["prompt"]))
		if keyword != "" && !strings.Contains(text, keyword) {
			continue
		}
		matches = append(matches, node)
	}
	page, size := int(number(args["page"], 1)), int(number(args["pageSize"], 20))
	if page < 1 {
		page = 1
	}
	if size < 1 {
		size = 20
	}
	if size > 50 {
		size = 50
	}
	start := (page - 1) * size
	if start > len(matches) {
		start = len(matches)
	}
	end := start + size
	if end > len(matches) {
		end = len(matches)
	}
	return map[string]any{"ok": true, "nodes": matches[start:end], "total": len(matches), "page": page, "pageSize": size}
}
func connectedCanvasNodes(nodes, edges []map[string]any, id string) ([]map[string]any, []map[string]any) {
	upIDs, downIDs := []string{}, []string{}
	for _, edge := range edges {
		if edge["toNodeId"] == id {
			upIDs = append(upIDs, str(edge["fromNodeId"]))
		}
		if edge["fromNodeId"] == id {
			downIDs = append(downIDs, str(edge["toNodeId"]))
		}
	}
	up, down := []map[string]any{}, []map[string]any{}
	for _, node := range nodes {
		if hasID(upIDs, str(node["id"])) {
			up = append(up, node)
		}
		if hasID(downIDs, str(node["id"])) {
			down = append(down, node)
		}
	}
	return up, down
}
func nextPosition(nodes []map[string]any, sources []string, width float64) (float64, float64) {
	if len(sources) > 0 {
		right, center, count := math.Inf(-1), 0.0, 0.0
		for _, node := range nodes {
			if !hasID(sources, str(node["id"])) {
				continue
			}
			pos, _ := node["position"].(map[string]any)
			right = math.Max(right, number(pos["x"], 0)+number(node["width"], 300))
			center += number(pos["y"], 0) + number(node["height"], 220)/2
			count++
		}
		if count > 0 {
			return right + width/2 + 96, center / count
		}
	}
	return 96 + width/2, 0
}
func createCanvasText(data map[string]any, nodes, edges []map[string]any, op, name string, args map[string]any) (map[string]any, error) {
	title, content, projectTitle := str(args["title"]), str(args["content"]), str(args["projectTitle"])
	if content == "" || name == "create_primary_script_node" && projectTitle == "" {
		return nil, errors.New("文本正文和主剧本项目名称不能为空")
	}
	sources := listIDs(args["sourceNodeIds"])
	for _, id := range sources {
		if _, ok := canvasNode(nodes, id); !ok {
			return nil, fmt.Errorf("未找到来源节点 %s", id)
		}
	}
	id := operationID(op, "node")
	if node, ok := canvasNode(nodes, id); ok {
		return map[string]any{"ok": true, "nodeId": id, "node": node}, nil
	}
	w, h := 300.0, 220.0
	if name == "create_primary_script_node" {
		w, h = 550, 600
	}
	x, y := nextPosition(nodes, sources, w)
	if title == "" {
		title = content
		r := []rune(title)
		if len(r) > 32 {
			title = string(r[:32])
		}
	}
	node := map[string]any{"id": id, "type": "text", "title": title, "position": map[string]any{"x": x - w/2, "y": y - h/2}, "width": w, "height": h, "metadata": map[string]any{"content": content, "prompt": content, "status": "success"}}
	nodes = append(nodes, node)
	created := []map[string]any{}
	edgeIDs := []string{}
	for i, source := range sources {
		eid := operationID(op, fmt.Sprintf("connection-%d", i+1))
		created = append(created, map[string]any{"id": eid, "fromNodeId": source, "toNodeId": id})
		edgeIDs = append(edgeIDs, eid)
	}
	edges = append(edges, created...)
	if name == "create_primary_script_node" && data["autoTitlePending"] == true && len(nodes) == 1 {
		data["title"] = projectTitle
	}
	saveGraph(data, nodes, edges)
	return map[string]any{"ok": true, "nodeId": id, "connectionIds": edgeIDs, "node": node}, nil
}
func updateCanvasNode(data map[string]any, nodes []map[string]any, args map[string]any, textOnly bool) (map[string]any, error) {
	id, title, content := str(args["nodeId"]), str(args["title"]), str(args["content"])
	for _, node := range nodes {
		if node["id"] != id {
			continue
		}
		if textOnly && node["type"] != "text" {
			return nil, errors.New("只能更新文本节点")
		}
		if title != "" {
			node["title"] = title
		}
		if content != "" {
			meta, _ := node["metadata"].(map[string]any)
			if meta == nil {
				meta = map[string]any{}
				node["metadata"] = meta
			}
			meta["content"], meta["prompt"], meta["status"] = content, content, "success"
		}
		data["nodes"] = nodes
		return map[string]any{"ok": true, "nodeId": id, "node": node}, nil
	}
	return nil, fmt.Errorf("未找到节点 %s", id)
}
func deleteCanvasNodes(data map[string]any, nodes, edges []map[string]any, args map[string]any, single bool) (map[string]any, error) {
	ids := listIDs(args["nodeIds"])
	if single {
		ids = []string{str(args["nodeId"])}
	} else if len(ids) < 2 {
		return nil, errors.New("批量删除至少需要两个节点")
	}
	set := map[string]bool{}
	for _, id := range ids {
		if _, ok := canvasNode(nodes, id); !ok {
			return nil, fmt.Errorf("未找到节点 %s", id)
		}
		set[id] = true
	}
	for changed := true; changed; {
		changed = false
		for _, node := range nodes {
			meta, _ := node["metadata"].(map[string]any)
			if meta["isBatchRoot"] == true && set[str(node["id"])] {
				for _, child := range listIDs(meta["batchChildIds"]) {
					if !set[child] {
						set[child] = true
						changed = true
					}
				}
			}
		}
	}
	kept, deleted := []map[string]any{}, []string{}
	for _, node := range nodes {
		if set[str(node["id"])] {
			deleted = append(deleted, str(node["id"]))
			continue
		}
		meta, _ := node["metadata"].(map[string]any)
		if meta != nil && set[str(meta["groupId"])] {
			delete(meta, "groupId")
		}
		kept = append(kept, node)
	}
	keptEdges := []map[string]any{}
	for _, edge := range edges {
		if !set[str(edge["fromNodeId"])] && !set[str(edge["toNodeId"])] {
			keptEdges = append(keptEdges, edge)
		}
	}
	saveGraph(data, kept, keptEdges)
	return map[string]any{"ok": true, "deletedNodeIds": deleted}, nil
}
func createCanvasConnection(data map[string]any, nodes, edges []map[string]any, op string, args map[string]any) (map[string]any, error) {
	from, to := str(args["fromNodeId"]), str(args["toNodeId"])
	a, ok := canvasNode(nodes, from)
	if !ok {
		return nil, fmt.Errorf("未找到节点 %s", from)
	}
	b, ok := canvasNode(nodes, to)
	if !ok {
		return nil, fmt.Errorf("未找到节点 %s", to)
	}
	if from == to {
		return nil, errors.New("节点不能连接到自身")
	}
	if a["type"] == "config" && b["type"] == "config" {
		return nil, errors.New("配置节点之间不能连接")
	}
	for _, edge := range edges {
		if edge["fromNodeId"] == from && edge["toNodeId"] == to {
			return map[string]any{"ok": true, "connectionId": edge["id"], "alreadyExists": true}, nil
		}
	}
	id := operationID(op, "connection")
	edges = append(edges, map[string]any{"id": id, "fromNodeId": from, "toNodeId": to})
	data["connections"] = edges
	return map[string]any{"ok": true, "connectionId": id}, nil
}
func deleteCanvasConnection(data map[string]any, edges []map[string]any, id string) (map[string]any, error) {
	kept := []map[string]any{}
	found := false
	for _, edge := range edges {
		if edge["id"] == id {
			found = true
		} else {
			kept = append(kept, edge)
		}
	}
	if !found {
		return nil, fmt.Errorf("找不到连线 %s", id)
	}
	data["connections"] = kept
	return map[string]any{"ok": true, "deletedConnectionId": id}, nil
}
func createCanvasGroup(data map[string]any, nodes []map[string]any, op string, args map[string]any) (map[string]any, error) {
	ids := listIDs(args["nodeIds"])
	if len(ids) < 2 {
		return nil, errors.New("分组至少需要两个节点")
	}
	members := []map[string]any{}
	for _, id := range ids {
		node, ok := canvasNode(nodes, id)
		if !ok {
			return nil, fmt.Errorf("未找到节点 %s", id)
		}
		meta, _ := node["metadata"].(map[string]any)
		if node["type"] == "group" || str(meta["groupId"]) != "" {
			return nil, errors.New("分组仅支持未分组的普通节点")
		}
		members = append(members, node)
	}
	minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, node := range members {
		pos, _ := node["position"].(map[string]any)
		x, y := number(pos["x"], 0), number(pos["y"], 0)
		minX = math.Min(minX, x)
		minY = math.Min(minY, y)
		maxX = math.Max(maxX, x+number(node["width"], 300))
		maxY = math.Max(maxY, y+number(node["height"], 220))
	}
	id := operationID(op, "group")
	title := str(args["title"])
	if title == "" {
		title = "分组"
	}
	group := map[string]any{"id": id, "type": "group", "title": title, "position": map[string]any{"x": minX - 24, "y": minY - 56}, "width": maxX - minX + 48, "height": maxY - minY + 80, "metadata": map[string]any{}}
	nodes = append(nodes, group)
	for _, node := range members {
		meta, _ := node["metadata"].(map[string]any)
		if meta == nil {
			meta = map[string]any{}
			node["metadata"] = meta
		}
		meta["groupId"] = id
	}
	data["nodes"] = nodes
	return map[string]any{"ok": true, "groupId": id, "nodeIds": ids}, nil
}
func arrangeCanvasNodes(data map[string]any, nodes []map[string]any, args map[string]any) (map[string]any, error) {
	ids := listIDs(args["nodeIds"])
	targets := []map[string]any{}
	if len(ids) > 0 {
		for _, id := range ids {
			node, ok := canvasNode(nodes, id)
			if !ok {
				return nil, fmt.Errorf("未找到节点 %s", id)
			}
			targets = append(targets, node)
		}
	} else {
		for _, node := range nodes {
			meta, _ := node["metadata"].(map[string]any)
			if str(meta["groupId"]) == "" && str(meta["batchRootId"]) == "" {
				targets = append(targets, node)
			}
		}
	}
	if len(targets) == 0 {
		return map[string]any{"ok": true, "arrangedNodeIds": []string{}}, nil
	}
	startX, startY := math.Inf(1), math.Inf(1)
	for _, node := range targets {
		pos, _ := node["position"].(map[string]any)
		startX = math.Min(startX, number(pos["x"], 0))
		startY = math.Min(startY, number(pos["y"], 0))
	}
	x, y, rowHeight := startX, startY, 0.0
	idsOut := []string{}
	for i, node := range targets {
		if i > 0 && i%4 == 0 {
			x = startX
			y += rowHeight + 72
			rowHeight = 0
		}
		pos, _ := node["position"].(map[string]any)
		if pos == nil {
			pos = map[string]any{}
			node["position"] = pos
		}
		pos["x"], pos["y"] = x, y
		x += number(node["width"], 300) + 72
		rowHeight = math.Max(rowHeight, number(node["height"], 220))
		idsOut = append(idsOut, str(node["id"]))
	}
	data["nodes"] = nodes
	return map[string]any{"ok": true, "arrangedNodeIds": idsOut}, nil
}
func createCanvasMedia(data map[string]any, nodes, edges []map[string]any, op, name string, args map[string]any) (map[string]any, error) {
	kind := "image"
	if (name == "generate_image" || name == "edit_image") && strings.EqualFold(str(args["nodeType"]), "gif") {
		kind = "gif"
	}
	if name == "generate_video" || name == "create_video_node" {
		kind = "video"
	}
	if name == "generate_audio" {
		kind = "audio"
	}
	prompt := str(args["prompt"])
	if prompt == "" {
		return nil, errors.New("媒体提示词不能为空")
	}
	sources := listIDs(args["sourceNodeIds"])
	for _, id := range sources {
		if _, ok := canvasNode(nodes, id); !ok {
			return nil, fmt.Errorf("未找到来源节点 %s", id)
		}
	}
	if name == "edit_image" {
		valid := false
		for _, id := range sources {
			node, _ := canvasNode(nodes, id)
			if canvasImageSource(node) {
				valid = true
			}
		}
		if !valid {
			return nil, errors.New("图片编辑至少需要一个图片来源节点")
		}
	}
	id := operationID(op, "node")
	if node, ok := canvasNode(nodes, id); ok {
		return map[string]any{"ok": true, "submitted": false, "nodeId": id, "node": node}, nil
	}
	w, h := 300.0, 220.0
	if kind == "video" {
		w, h = 360, 240
	}
	x, y := nextPosition(nodes, sources, w)
	title := str(args["title"])
	if title == "" {
		title = prompt
		r := []rune(title)
		if len(r) > 32 {
			title = string(r[:32])
		}
	}
	meta := map[string]any{"prompt": prompt, "status": "idle", "excludeUpstreamText": true}
	for _, key := range []string{"size", "count", "seconds", "generateAudio", "vquality", "voice", "instructions", "styleId", "voicePresetId", "model", "channelId", "workflowRef"} {
		if kind == "gif" && key == "workflowRef" {
			continue
		}
		if value, ok := args[key]; ok {
			meta[key] = value
		}
	}
	if name == "edit_image" {
		meta["generationType"] = "edit"
	}
	node := map[string]any{"id": id, "type": kind, "title": title, "position": map[string]any{"x": x - w/2, "y": y - h/2}, "width": w, "height": h, "metadata": meta}
	nodes = append(nodes, node)
	newEdges := []map[string]any{}
	edgeIDs := []string{}
	for i, source := range sources {
		eid := operationID(op, fmt.Sprintf("connection-%d", i+1))
		newEdges = append(newEdges, map[string]any{"id": eid, "fromNodeId": source, "toNodeId": id})
		edgeIDs = append(edgeIDs, eid)
	}
	edges = append(edges, newEdges...)
	saveGraph(data, nodes, edges)
	return map[string]any{
		"ok": true, "submitted": false, "nodeId": id, "createdNodeIds": []string{id},
		"connectionIds": edgeIDs, "type": kind, "status": "idle", "node": node,
		"taskRequest": map[string]any{"projectId": data["id"], "nodeId": id, "kind": kind, "prompt": prompt, "args": args},
	}, nil
}
