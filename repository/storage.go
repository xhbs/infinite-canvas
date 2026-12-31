package repository

import (
	"time"

	"github.com/tigerowo/infinite-canvas/model"
)

// SaveStorageObject 保存存储对象记录。
func SaveStorageObject(object model.StorageObject) (model.StorageObject, error) {
	db, err := DB()
	if err != nil {
		return model.StorageObject{}, err
	}
	return object, db.Save(&object).Error
}

// GetStorageObject 根据 ID 获取存储对象。
func GetStorageObject(id string) (model.StorageObject, error) {
	db, err := DB()
	if err != nil {
		return model.StorageObject{}, err
	}
	var object model.StorageObject
	err = db.First(&object, "id = ?", id).Error
	return object, err
}

// DeleteStorageObjectRecord 删除存储对象记录（软删除）。
func DeleteStorageObjectRecord(id string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Delete(&model.StorageObject{}, "id = ?", id).Error
}

func SaveFileUploadTicket(ticket model.FileUploadTicket) error {
	db, err := DB()
	if err != nil {
		return err
	}
	if err := db.Where("expires_at <= ?", time.Now().Unix()).Delete(&model.FileUploadTicket{}).Error; err != nil {
		return err
	}
	return db.Create(&ticket).Error
}

func ConsumeFileUploadTicket(id, tokenHash string) (model.FileUploadTicket, bool, error) {
	var ticket model.FileUploadTicket
	db, err := DB()
	if err != nil {
		return ticket, false, err
	}
	match := db.Where("id = ? AND token_hash = ? AND expires_at > ?", id, tokenHash, time.Now().Unix()).Limit(1).Find(&ticket)
	if match.Error != nil || match.RowsAffected == 0 {
		return ticket, false, match.Error
	}
	// 并发请求可能同时读到凭据，只有实际删除记录的请求可以写文件。
	claimed := db.Where("id = ? AND token_hash = ? AND expires_at > ?", id, tokenHash, time.Now().Unix()).Delete(&model.FileUploadTicket{})
	return ticket, claimed.RowsAffected == 1, claimed.Error
}
