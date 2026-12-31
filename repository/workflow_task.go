package repository

import (
	"errors"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func InsertWorkflowTask(task any) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error { return insertTask(tx, task) })
}

// 节点认领、任务入库和工作流扣款共用一个事务。
type CanvasTaskInsert struct {
	UserID, ProjectID string
	Task              any
	Claim             func(*model.CanvasProject) error
}

func insertTask(tx *gorm.DB, task any) error {
	if input, ok := task.(CanvasTaskInsert); ok {
		project, err := readCanvasProject(tx.Clauses(clause.Locking{Strength: "UPDATE"}), input.UserID, input.ProjectID)
		if err != nil {
			return err
		}
		oldVersion := project.UpdatedAt
		if err := input.Claim(&project); err != nil {
			return err
		}
		if err := updateCanvasProject(tx, project, oldVersion); err != nil {
			return err
		}
		task = input.Task
	}
	return tx.Create(task).Error
}

type RunningHubWorkflowTask struct {
	ID             string
	UserID         string
	WorkflowRef    string
	UpstreamTaskID string
	CreatedAt      string
}

func ListDueRunningHubWorkflowTasks(afterCreatedAt, afterID string, limit int) ([]RunningHubWorkflowTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}
	var tasks []RunningHubWorkflowTask
	err = db.Raw(`
		SELECT id, user_id, workflow_ref, upstream_task_id, created_at
		FROM (
			SELECT id, user_id, workflow_ref, response_body AS upstream_task_id, created_at
			FROM canvas_image_tasks
			WHERE status = 'running' AND workflow_ref <> '' AND response_body LIKE '%"upstreamTaskId":%'
			UNION ALL
			SELECT id, user_id, workflow_ref, upstream_task_id, created_at
			FROM video_tasks
			WHERE status = 'running' AND workflow_ref <> '' AND upstream_task_id <> ''
			UNION ALL
			SELECT id, user_id, workflow_ref, response_body AS upstream_task_id, created_at
			FROM canvas_audio_tasks
			WHERE status = 'running' AND workflow_ref <> '' AND response_body LIKE '%"upstreamTaskId":%'
		) AS workflow_tasks
		WHERE (? = '' OR created_at > ? OR (created_at = ? AND id > ?))
		ORDER BY created_at ASC, id ASC
		LIMIT ?`, afterCreatedAt, afterCreatedAt, afterCreatedAt, afterID, limit).Scan(&tasks).Error
	return tasks, err
}

func CompleteWorkflowTask(taskID, status string, urls []string, failure string, newRefundLog func(string) model.CreditLog) (bool, float64, string, string, error) {
	db, err := DB()
	if err != nil {
		return false, 0, "", "", err
	}
	changed := false
	credits := 0.0
	workflowRef := ""
	userID := ""
	err = db.Transaction(func(tx *gorm.DB) error {
		current := userConfigTimestamp()
		switch {
		case strings.HasPrefix(taskID, "wf-image-"):
			var task model.CanvasImageTask
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&task, "id = ?", taskID).Error; err != nil {
				return err
			}
			if task.Status == "completed" || task.Status == "failed" || task.Status == "cancelled" {
				return nil
			}
			task.Status, task.Error, task.UpdatedAt, task.CompletedAt = status, failure, current, current
			if status == "completed" {
				task.Progress = 100
				task.ImageURLs = urls
				if len(urls) > 0 {
					task.ImageURL = urls[0]
				}
			}
			update := tx.Model(&task).Where("status <> ?", "cancelled").Select("*").Updates(&task)
			if update.Error != nil {
				return update.Error
			}
			if update.RowsAffected == 0 {
				return nil
			}
			credits, workflowRef, userID, changed = task.Credits, task.WorkflowRef, task.UserID, true
		case strings.HasPrefix(taskID, "wf-video-"):
			var task model.VideoTask
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&task, "id = ?", taskID).Error; err != nil {
				return err
			}
			if task.Status == "completed" || task.Status == "failed" || task.Status == "cancelled" {
				return nil
			}
			task.Status, task.Error, task.UpdatedAt, task.CompletedAt = status, failure, current, current
			if status == "completed" {
				task.Progress = 100
				if len(urls) > 0 {
					task.VideoURL = urls[0]
				}
			}
			update := tx.Model(&task).Where("status <> ?", "cancelled").Select("*").Updates(&task)
			if update.Error != nil {
				return update.Error
			}
			if update.RowsAffected == 0 {
				return nil
			}
			credits, workflowRef, userID, changed = task.Credits, task.WorkflowRef, task.UserID, true
		case strings.HasPrefix(taskID, "wf-audio-"):
			var task model.CanvasAudioTask
			if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).First(&task, "id = ?", taskID).Error; err != nil {
				return err
			}
			if task.Status == "completed" || task.Status == "failed" || task.Status == "cancelled" {
				return nil
			}
			task.Status, task.Error, task.UpdatedAt, task.CompletedAt = status, failure, current, current
			if status == "completed" {
				task.Progress = 100
				if len(urls) > 0 {
					task.AudioURL = urls[0]
				}
			}
			update := tx.Model(&task).Where("status <> ?", "cancelled").Select("*").Updates(&task)
			if update.Error != nil {
				return update.Error
			}
			if update.RowsAffected == 0 {
				return nil
			}
			credits, workflowRef, userID, changed = task.Credits, task.WorkflowRef, task.UserID, true
		default:
			return errors.New("工作流任务 ID 无效")
		}
		if status != "failed" || credits <= 0 {
			return nil
		}
		if newRefundLog == nil {
			return errors.New("工作流退款信息缺失")
		}
		refundLog := newRefundLog(workflowRef)
		if refundLog.CreatedAt == "" {
			return errors.New("工作流退款时间缺失")
		}
		user, ok, err := refundUserCredits(tx, userID, credits, refundLog.CreatedAt)
		if err != nil {
			return err
		}
		if !ok {
			return errors.New("用户不存在")
		}
		refundLog.UserID = userID
		refundLog.Type = model.CreditLogTypeAIRefund
		refundLog.Amount = credits
		refundLog.Balance = user.Credits
		return tx.Save(&refundLog).Error
	})
	return changed, credits, workflowRef, userID, err
}

// 在写终态之前读取画布任务的归属，创作台继续使用原有的结果格式。
func CanvasWorkflowOwner(taskID string) (model.AuthUser, error) {
	var table any
	switch {
	case strings.HasPrefix(taskID, "wf-image-"):
		table = &model.CanvasImageTask{}
	case strings.HasPrefix(taskID, "wf-audio-"):
		table = &model.CanvasAudioTask{}
	case strings.HasPrefix(taskID, "wf-video-"):
		table = &model.VideoTask{}
	default:
		return model.AuthUser{}, errors.New("工作流任务 ID 无效")
	}
	db, err := DB()
	if err != nil {
		return model.AuthUser{}, err
	}
	var owner model.AuthUser
	err = db.Model(table).Select("user_id AS id, user_display_name AS display_name").Where("id = ? AND project_id <> '' AND status NOT IN ?", taskID, []string{"completed", "cancelled", "failed"}).Scan(&owner).Error
	owner.Role = model.UserRoleUser
	return owner, err
}
