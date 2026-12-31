package repository

import (
	"errors"

	"github.com/tigerowo/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func SaveFailedTranslatedVideoTask(task model.VideoTask, refundLog model.CreditLog) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		updated := tx.Model(&model.VideoTask{}).Where("id = ? AND status NOT IN ?", task.ID, []string{"completed", "failed", "cancelled", "canceled"}).Select("*").Omit("RequestBody", "ResponseBody", "WorkflowRef").Updates(&task)
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected == 0 || refundLog.Amount <= 0 {
			return nil
		}
		user, found, err := refundUserCredits(tx, task.UserID, refundLog.Amount, refundLog.CreatedAt)
		if err != nil {
			return err
		}
		if !found {
			return gorm.ErrRecordNotFound
		}
		refundLog.Balance = user.Credits
		return tx.Create(&refundLog).Error
	})
}

// 先在画布行锁内占用节点，再出事务调用上游。SQLite 使用 BEGIN IMMEDIATE。
func ReserveCanvasVideoTask(task model.VideoTask, claim func(*model.CanvasProject) error) (model.VideoTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.VideoTask{}, false, err
	}
	var existing model.VideoTask
	err = db.Transaction(func(tx *gorm.DB) error {
		var project model.CanvasProject
		if err := activeCanvasProject(tx, task.UserID, task.ProjectID).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&project).Error; err != nil {
			return err
		}
		active := []string{"submitting", "queued", "processing", "running", "in_progress", "unknown"}
		result := tx.Where("user_id = ? AND (id = ? OR (project_id = ? AND source_id = ? AND status IN ?))", task.UserID, task.ID, task.ProjectID, task.SourceID, active).Order("created_at DESC").Limit(1).Find(&existing)
		if result.Error != nil || result.RowsAffected != 0 {
			return result.Error
		}
		oldVersion := project.UpdatedAt
		if err := claim(&project); err != nil {
			return err
		}
		if err := updateCanvasProject(tx, project, oldVersion); err != nil {
			return err
		}
		return tx.Create(&task).Error
	})
	if err != nil {
		return model.VideoTask{}, false, err
	}
	if existing.ID != "" {
		return existing, false, nil
	}
	return task, true, nil
}

func TouchVideoSubmission(id, stamp string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.VideoTask{}).Where("id = ? AND status = ?", id, "submitting").Update("updated_at", stamp).Error
}

func StaleVideoSubmissions(before string) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var tasks []model.VideoTask
	err = db.Where("status = ? AND updated_at < ?", "submitting", before).Limit(100).Find(&tasks).Error
	return tasks, err
}

func FailUnsubmittedVideoTask(task model.VideoTask, staleBefore string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	query := db.Model(&model.VideoTask{}).Where("user_id = ? AND id = ? AND status = ?", task.UserID, task.ID, "submitting")
	if staleBefore != "" {
		// 扫描后可能刚好收到心跳，更新时再次确认租约已过期。
		query = query.Where("updated_at < ?", staleBefore)
	}
	result := query.Select("Status", "CompletedAt", "UpdatedAt", "Error").Updates(&task)
	return result.RowsAffected > 0, result.Error
}

func SaveVideoTask(task model.VideoTask) (model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return task, err
	}
	if err := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&task).Error; err != nil {
		return task, err
	}
	update := db.Model(&model.VideoTask{}).Where("user_id = ? AND id = ? AND status <> ?", task.UserID, task.ID, "cancelled").Select("*").Updates(&task)
	if update.Error == nil && update.RowsAffected == 0 {
		update = db.First(&task, "user_id = ? AND id = ?", task.UserID, task.ID)
	}
	return task, update.Error
}

func UpdateVideoTask(task model.VideoTask) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.VideoTask{}).
		Where("id = ? AND status <> ?", task.ID, "cancelled").
		Select(
			"UpstreamTaskID", "Status", "Progress", "Seconds", "Size",
			"VideoURL", "UpstreamVideoURL", "StorageKey", "MimeType", "Bytes", "Error", "ErrorDetail",
			"ParameterTranslationSnapshot", "LastResponse",
			"UpdatedAt", "LastPolledAt", "CompletedAt",
		).
		Updates(&task).Error
}

func GetVideoTask(id string) (model.VideoTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.VideoTask{}, false, err
	}
	var task model.VideoTask
	err = db.First(&task, "id = ?", id).Error
	if err != nil {
		return model.VideoTask{}, false, nil
	}
	return task, true, nil
}

func GetUserVideoTask(userID string, id string) (model.VideoTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.VideoTask{}, false, err
	}
	var task model.VideoTask
	err = db.First(&task, "user_id = ? AND (id = ? OR upstream_task_id = ? OR upstream_video_id = ?)", userID, id, id, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return model.VideoTask{}, false, nil
	}
	return task, err == nil, err
}

func ListUserVideoTasks(userID string, source string, limit int) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}
	var tasks []model.VideoTask
	query := db.Where("user_id = ?", userID)
	if source != "" {
		if source == "video-workbench" {
			query = query.Where("(source = ? OR source = '' OR source IS NULL)", source)
		} else {
			query = query.Where("source = ?", source)
		}
	}
	err = query.
		Where("status IN ?", []string{"queued", "in_progress", "processing", "running"}).
		Order("created_at DESC").
		Limit(limit).
		Find(&tasks).Error
	return tasks, err
}

func DeleteUserVideoTask(userID string, id string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Where("user_id = ? AND (id = ? OR upstream_task_id = ? OR upstream_video_id = ?)", userID, id, id, id).Delete(&model.VideoTask{}).Error
}

func ListDueVideoTasks(limit int) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}
	var tasks []model.VideoTask
	err = db.Omit("RequestBody", "ResponseBody", "WorkflowRef").Where("status IN ?", []string{"queued", "in_progress", "processing", "running", "unknown"}).Where("(workflow_ref = '' OR workflow_ref IS NULL)").
		Order("created_at ASC").
		Limit(limit).
		Find(&tasks).Error
	return tasks, err
}

func DeleteFinishedVideoTasksBefore(before string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.
		Where("completed_at <> ? AND completed_at < ?", "", before).
		Where("status IN ?", []string{"completed", "failed", "cancelled", "canceled"}).
		Where("(status IN ? OR email_notification_status IS NULL OR email_notification_status NOT IN ?)", []string{"cancelled", "canceled"}, []string{"pending", "sending"}).
		Delete(&model.VideoTask{}).Error
}

func ListDueVideoTaskEmailNotifications(retryBefore string, limit int) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}
	var tasks []model.VideoTask
	err = db.Where("status IN ?", []string{"completed", "failed"}).
		Where("((email_notification_status = ? AND (email_notification_attempted_at = ? OR email_notification_attempted_at < ?)) OR (email_notification_status = ? AND email_notification_attempted_at < ?))", "pending", "", retryBefore, "sending", retryBefore).
		Order("completed_at ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ClaimVideoTaskEmailNotification(id, now, retryBefore string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	result := db.Model(&model.VideoTask{}).
		Where("id = ? AND status IN ?", id, []string{"completed", "failed"}).
		Where("((email_notification_status = ? AND (email_notification_attempted_at = ? OR email_notification_attempted_at < ?)) OR (email_notification_status = ? AND email_notification_attempted_at < ?))", "pending", "", retryBefore, "sending", retryBefore).
		Updates(map[string]any{"email_notification_status": "sending", "email_notification_attempted_at": now})
	return result.RowsAffected > 0, result.Error
}

func UpdateVideoTaskEmailNotification(id, status, attemptedAt string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.VideoTask{}).Where("id = ? AND email_notification_status = ? AND email_notification_attempted_at = ?", id, "sending", attemptedAt).
		Updates(map[string]any{"email_notification_status": status, "email_notification_attempted_at": attemptedAt}).Error
}
