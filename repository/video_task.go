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
	// 保留每个账号最近十条通知，供查看或手动重发。
	ranked := db.Model(&model.VideoTask{}).Select("id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY completed_at DESC, id DESC) AS position_no").
		Where("status IN ? AND email_notification_status IN ?", []string{"completed", "failed"}, emailStates)
	recent := db.Table("(?) AS notices", ranked).Select("id").Where("position_no <= 10")
	return db.Where("id NOT IN (?)", recent).
		Where("completed_at <> ? AND completed_at < ?", "", before).
		Where("status IN ?", []string{"completed", "failed", "cancelled", "canceled"}).
		Where("(status IN ? OR email_notification_status IS NULL OR email_notification_status NOT IN ?)", []string{"cancelled", "canceled"}, []string{"pending", "sending", "paused"}).
		Delete(&model.VideoTask{}).Error
}

var emailStates = []string{"pending", "sending", "sent", "failed", "unknown", "paused"}

func ListDueVideoTaskEmailNotifications(now, expired string, limit int) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	// 进程退出时 SMTP 可能已收信，不能自动再次投递。
	err = db.Model(&model.VideoTask{}).Where("email_notification_status = ? AND email_notification_attempted_at < ?", "sending", expired).
		Updates(map[string]any{"email_notification_status": "unknown", "email_error": "发送中断，投递结果未确认，请先检查邮箱"}).Error
	if err != nil {
		return nil, err
	}
	var tasks []model.VideoTask
	err = db.Omit("RequestPayload", "RequestBody", "ResponseBody", "LastResponse", "ParameterTranslationSnapshot").
		Where("status IN ? AND email_notification_status IN ?", []string{"completed", "failed"}, []string{"pending", "paused"}).
		Where("email_next_at IS NULL OR email_next_at = '' OR email_next_at <= ?", now).
		Order("completed_at ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ClaimVideoTaskEmailNotification(task model.VideoTask, stamp string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	res := db.Model(&model.VideoTask{}).Where("id = ? AND email_notification_status = ? AND COALESCE(email_notification_attempted_at,'') = ?", task.ID, task.EmailNotificationStatus, task.EmailNotificationAttemptedAt).
		Where("email_next_at IS NULL OR email_next_at = '' OR email_next_at <= ?", stamp).
		Updates(map[string]any{"email_notification_status": "sending", "email_notification_attempted_at": stamp, "email_next_at": ""})
	return res.RowsAffected == 1, res.Error
}

func UpdateVideoTaskEmailNotification(task model.VideoTask, stamp string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.VideoTask{}).Where("id = ? AND email_notification_status = ? AND COALESCE(email_notification_attempted_at,'') = ?", task.ID, "sending", stamp).
		Select("EmailRecipient", "EmailNotificationStatus", "EmailAttempts", "EmailError", "EmailNextAt").Updates(&task).Error
}

func RecentVideoEmails(userID string) ([]model.VideoTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var tasks []model.VideoTask
	err = db.Select("ID", "Model", "CompletedAt", "EmailAttempts", "EmailError", "EmailNextAt", "EmailNotificationStatus", "EmailNotificationAttemptedAt").
		Where("user_id = ? AND status IN ? AND email_notification_status IN ?", userID, []string{"completed", "failed"}, emailStates).
		Order("completed_at DESC, id DESC").Limit(10).Find(&tasks).Error
	return tasks, err
}

func RequeueVideoEmail(userID, id, attemptedAt string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	res := db.Model(&model.VideoTask{}).Where("user_id = ? AND id = ? AND email_notification_status IN ? AND COALESCE(email_notification_attempted_at,'') = ?", userID, id, []string{"failed", "unknown"}, attemptedAt).
		Updates(map[string]any{"email_notification_status": "pending", "email_attempts": 0, "email_error": "", "email_next_at": ""})
	return res.RowsAffected == 1, res.Error
}

func FindCanvasVideoTask(userID, projectID, nodeID, id string) (model.VideoTask, bool, error) {
	var task model.VideoTask
	if id == "" {
		return task, false, nil
	}
	db, err := DB()
	if err != nil {
		return task, false, err
	}
	result := db.Where("user_id = ? AND project_id = ? AND source_id = ? AND source = ?", userID, projectID, nodeID, "canvas").
		Where("id = ? OR upstream_task_id = ? OR upstream_video_id = ?", id, id, id).Order("created_at DESC").Limit(1).Find(&task)
	return task, result.RowsAffected > 0, result.Error
}
