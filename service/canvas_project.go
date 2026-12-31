package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

type canvasProjectMetadata struct {
	ID        string `json:"id"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

var ErrCanvasProjectConflict = repository.ErrCanvasProjectConflict
var ErrCanvasProjectNotFound = repository.ErrCanvasProjectNotFound

func nextCanvasProjectVersion(previous string) string {
	now := time.Now().UTC()
	// 同一时钟刻度内的连续写入和系统时间回拨都要产生新版本。
	if last, err := time.Parse(time.RFC3339Nano, previous); err == nil && !now.After(last) {
		now = last.UTC().Add(time.Nanosecond)
	}
	return now.Format(time.RFC3339Nano)
}

func LoadCanvasProject(userID, projectID string) (json.RawMessage, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(projectID) == "" {
		return nil, ErrCanvasProjectNotFound
	}
	project, err := repository.GetUserCanvasProject(userID, projectID)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(project.ProjectData), nil
}

// MutateCanvasProject 在事务内执行回调。后台回写传空版本，基于加锁后的最新快照修改。
func MutateCanvasProject(
	userID, projectID, expectedUpdatedAt string,
	mutate func(map[string]any) error,
) (json.RawMessage, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(projectID) == "" {
		return nil, ErrCanvasProjectNotFound
	}
	project, err := repository.MutateUserCanvasProject(userID, projectID, expectedUpdatedAt, func(project *model.CanvasProject) error {
		return mutateCanvasProjectData(project, mutate)
	})
	if err != nil {
		return nil, err
	}
	PublishCanvasChange(project.UserID, project.ID, project.UpdatedAt)
	return json.RawMessage(project.ProjectData), nil
}

func mutateCanvasProjectData(project *model.CanvasProject, mutate func(map[string]any) error) error {
	var data map[string]any
	decoder := json.NewDecoder(strings.NewReader(project.ProjectData))
	decoder.UseNumber() // 保留其他节点中超过浮点精度的整数种子。
	if err := decoder.Decode(&data); err != nil || data == nil {
		return errors.New("画布项目数据无效")
	}
	if err := mutate(data); err != nil {
		return err
	}
	project.UpdatedAt = nextCanvasProjectVersion(project.UpdatedAt)
	data["id"] = project.ID
	data["createdAt"] = project.CreatedAt
	data["updatedAt"] = project.UpdatedAt
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	project.ProjectData = string(encoded)
	return nil
}

func canvasProjectFromRaw(
	userID string,
	raw json.RawMessage,
) (model.CanvasProject, error) {
	var metadata canvasProjectMetadata
	if len(raw) == 0 || json.Unmarshal(raw, &metadata) != nil {
		return model.CanvasProject{}, errors.New("画布项目数据无效")
	}

	metadata.ID = strings.TrimSpace(metadata.ID)
	metadata.CreatedAt = strings.TrimSpace(metadata.CreatedAt)
	metadata.UpdatedAt = strings.TrimSpace(metadata.UpdatedAt)
	if metadata.ID == "" || metadata.CreatedAt == "" ||
		metadata.UpdatedAt == "" {
		return model.CanvasProject{}, errors.New("画布项目数据无效")
	}

	return model.CanvasProject{
		UserID:      strings.TrimSpace(userID),
		ID:          metadata.ID,
		ProjectData: string(raw),
		CreatedAt:   metadata.CreatedAt,
		UpdatedAt:   metadata.UpdatedAt,
	}, nil
}

func canvasProjectData(
	projects []model.CanvasProject,
) []json.RawMessage {
	result := make([]json.RawMessage, 0, len(projects))
	for _, project := range projects {
		if strings.TrimSpace(project.ProjectData) != "" {
			result = append(
				result,
				json.RawMessage(project.ProjectData),
			)
		}
	}
	return result
}

func CurrentUserCanvasVersions(ctx context.Context, projectID string) ([]model.CanvasProjectVersion, error) {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" {
		return nil, errors.New("请先登录")
	}
	return repository.ListCanvasProjectVersions(user.ID, strings.TrimSpace(projectID))
}

func CurrentUserCanvasProjects(
	ctx context.Context,
) ([]json.RawMessage, error) {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" {
		return nil, errors.New("请先登录")
	}

	projects, err := repository.ListUserCanvasProjects(user.ID)
	if err != nil {
		return nil, err
	}
	return canvasProjectData(projects), nil
}

func SaveCurrentUserCanvasProject(
	ctx context.Context,
	raw json.RawMessage,
	expectedUpdatedAt string,
) (json.RawMessage, error) {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" {
		return nil, errors.New("请先登录")
	}

	project, err := canvasProjectFromRaw(user.ID, raw)
	if err != nil {
		return nil, err
	}
	if expectedUpdatedAt != "" {
		var incoming map[string]any
		decoder := json.NewDecoder(strings.NewReader(project.ProjectData))
		decoder.UseNumber()
		if err := decoder.Decode(&incoming); err != nil {
			return nil, err
		}
		return MutateCanvasProject(user.ID, project.ID, expectedUpdatedAt, func(current map[string]any) error {
			preserveMediaTaskFields(current, incoming)
			// MCP 的操作回执用于识别重复提交，整图保存不能替换它。
			delete(incoming, "_operationResults")
			if results, ok := current["_operationResults"]; ok {
				incoming["_operationResults"] = results
			}
			clear(current)
			for key, value := range incoming {
				current[key] = value
			}
			return nil
		})
	}
	// The server owns the version; a client clock must never decide which edit wins.
	var data map[string]json.RawMessage
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	if data["title"] == nil {
		projects, err := repository.ListUserCanvasProjects(user.ID)
		if err != nil {
			return nil, err
		}
		data["title"], _ = json.Marshal(fmt.Sprintf("无限画布 %d", len(projects)+1))
	}
	project.UpdatedAt = nextCanvasProjectVersion(expectedUpdatedAt)
	data["id"], _ = json.Marshal(project.ID)
	data["updatedAt"], _ = json.Marshal(project.UpdatedAt)
	project.CreatedAt = project.UpdatedAt
	data["createdAt"], _ = json.Marshal(project.CreatedAt)
	encoded, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	project.ProjectData = string(encoded)
	saved, err := repository.SaveUserCanvasProject(project, expectedUpdatedAt)
	if err != nil {
		return nil, err
	}
	if saved.DeletedAt != "" {
		return nil, errors.New("画布项目已删除")
	}
	PublishCanvasChange(saved.UserID, saved.ID, saved.UpdatedAt)
	return json.RawMessage(saved.ProjectData), nil
}

func DeleteCurrentUserCanvasProjects(
	ctx context.Context,
	projectIDs []string,
) error {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" {
		return errors.New("请先登录")
	}

	deletedAt := time.Now().UTC().Format(time.RFC3339Nano)
	ids, err := repository.SoftDeleteUserCanvasProjects(user.ID, projectIDs, deletedAt)
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		return errors.New("画布项目参数无效")
	}
	for _, id := range ids {
		PublishCanvasChange(user.ID, id, deletedAt)
	}
	return nil
}
