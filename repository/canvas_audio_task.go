package repository

import "github.com/tigerowo/infinite-canvas/model"

func SaveCanvasAudioTask(task model.CanvasAudioTask) (model.CanvasAudioTask, error) {
	db, err := DB()
	if err != nil {
		return task, err
	}
	return task, db.Create(&task).Error
}

func UpdateCanvasAudioTask(task model.CanvasAudioTask) (model.CanvasAudioTask, error) {
	db, err := DB()
	if err != nil {
		return task, err
	}

	return task, db.Model(&model.CanvasAudioTask{}).
		Where("user_id = ? AND id = ? AND status <> ?", task.UserID, task.ID, "cancelled").
		Select(
			"Status", "Progress", "ResponseBody", "Error", "ErrorDetail",
			"RequestPayload",
			"AudioURL", "StorageKey", "MimeType", "Bytes",
			"UpdatedAt", "StartedAt", "CompletedAt",
		).
		Updates(&task).Error
}

func GetUserCanvasAudioTask(userID string, id string) (model.CanvasAudioTask, bool, error) {
	db, err := DB()
	if err != nil {
		return model.CanvasAudioTask{}, false, err
	}
	var task model.CanvasAudioTask
	err = db.First(&task, "user_id = ? AND id = ?", userID, id).Error
	if err != nil {
		return model.CanvasAudioTask{}, false, nil
	}
	return task, true, nil
}

func HasActiveCanvasAudioTasks() (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	var task model.CanvasAudioTask
	query := db.Model(&model.CanvasAudioTask{}).Select("id").
		Where("request_payload IS NOT NULL AND request_payload <> ''").
		Where("status IN ?", []string{"queued", "processing", "running", "in_progress"}).
		Limit(1).
		Find(&task)
	return query.RowsAffected > 0, query.Error
}

func ListDueCanvasAudioTasks(limit int, staleBefore string) ([]model.CanvasAudioTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 100
	}
	var tasks []model.CanvasAudioTask
	query := db.Where("request_payload IS NOT NULL AND request_payload <> ''").
		Where("status = ?", "queued").
		Order("created_at ASC").Limit(limit)
	return tasks, query.Find(&tasks).Error
}

func ListStaleCanvasAudioTasks(limit int, staleBefore string) ([]model.CanvasAudioTask, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var tasks []model.CanvasAudioTask
	err = db.Where("status = ? AND updated_at < ?", "processing", staleBefore).Order("updated_at ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

func ClaimCanvasAudioTask(id, startedAt, staleBefore string) (bool, error) {
	db, err := DB()
	if err != nil {
		return false, err
	}
	result := db.Model(&model.CanvasAudioTask{}).
		Where("id = ? AND request_payload IS NOT NULL AND request_payload <> '' AND status = ?", id, "queued").
		Updates(map[string]any{"status": "processing", "progress": 10, "started_at": startedAt, "updated_at": startedAt})
	return result.RowsAffected > 0, result.Error
}

func TouchCanvasAudioTask(id, updatedAt string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.CanvasAudioTask{}).
		Where("id = ? AND status = ?", id, "processing").
		Update("updated_at", updatedAt).Error
}

func DeleteFinishedCanvasAudioTasksBefore(before string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Where("completed_at <> ? AND completed_at < ?", "", before).
		Where("status IN ?", []string{"completed", "failed", "cancelled"}).
		Delete(&model.CanvasAudioTask{}).Error
}
