package repository

import "github.com/tigerowo/infinite-canvas/model"

func CreateCanvasAPIKey(key model.CanvasAPIKey) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Create(&key).Error
}

func ListCanvasAPIKeys(userID string) ([]model.CanvasAPIKey, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	keys := []model.CanvasAPIKey{}
	err = db.Select("id", "name", "created_at").Where("user_id = ?", userID).Order("created_at DESC, id DESC").Find(&keys).Error
	return keys, err
}

func RevokeCanvasAPIKey(userID, id string) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Where("user_id = ? AND id = ?", userID, id).Delete(&model.CanvasAPIKey{}).Error
}

func CanvasAPIKeyOwner(tokenHash string) (model.User, bool, error) {
	db, err := DB()
	if err != nil {
		return model.User{}, false, err
	}
	var owner model.User
	result := db.Select("users.id", "users.username", "users.display_name", "users.role", "users.status", "users.credits").
		Joins("JOIN canvas_api_keys ON canvas_api_keys.user_id = users.id").
		Where("canvas_api_keys.token_hash = ?", tokenHash).Limit(1).Find(&owner)
	return owner, result.RowsAffected == 1, result.Error
}
