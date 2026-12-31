package repository

import (
	"github.com/tigerowo/infinite-canvas/model"
)

func RegisterUpyunReference(ref model.UpyunReference) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Create(&ref).Error
}

func ScheduleUpyunCleanup(keys []string, after int64) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Model(&model.UpyunReference{}).Where("object_key IN ?", keys).Update("check_after", after).Error
}

func DueUpyunReferences(now int64) ([]model.UpyunReference, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	var refs []model.UpyunReference
	// 提交失败、任务删除时没有关联行，也应回收。
	terminal := []string{"completed", "failed", "cancelled", "canceled"}
	err = db.Where("check_after <= ?", now).
		Where("kind <> 'video' OR NOT EXISTS (SELECT 1 FROM video_tasks t WHERE t.id=upyun_references.task_id AND t.user_id=upyun_references.user_id AND t.status NOT IN ?)", terminal).
		Where("kind <> 'image' OR NOT EXISTS (SELECT 1 FROM canvas_image_tasks t WHERE t.id=upyun_references.task_id AND t.user_id=upyun_references.user_id AND t.status NOT IN ?)", terminal).
		Order("check_after").Limit(50).Find(&refs).Error
	return refs, err
}

func ForgetUpyunReference(key string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Where("object_key = ?", key).Delete(&model.UpyunReference{}).Error
}
