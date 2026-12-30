package repository

import (
	"errors"
	"time"

	"github.com/tigerowo/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func userConfigTimestamp() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func GetUserConfig(userID string) (model.UserConfig, bool, error) {
	db, err := DB()
	if err != nil {
		return model.UserConfig{}, false, err
	}

	var config model.UserConfig
	err = db.First(&config, "user_id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return model.UserConfig{}, false, nil
	}
	if err != nil {
		return model.UserConfig{}, false, err
	}
	return config, true, nil
}

func SaveUserConfig(config model.UserConfig, columns ...string) (model.UserConfig, error) {
	db, err := DB()
	if err != nil {
		return config, err
	}

	config.UpdatedAt = userConfigTimestamp()
	if len(columns) == 0 {
		return config, db.Save(&config).Error
	}
	if config.CreatedAt == "" {
		config.CreatedAt = config.UpdatedAt
	}
	return config, db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}},
		DoUpdates: clause.AssignmentColumns(append(columns, "updated_at")),
	}).Create(&config).Error
}

// 在同一事务内合并渠道和偏好，防止另一台设备用过期的整份配置覆盖刚保存的渠道。
func UpdateModelConfig(userID string, update func(string) (string, error)) error {
	db, err := DB()
	if err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		stamp := userConfigTimestamp()
		row := model.UserConfig{UserID: userID, CreatedAt: stamp, UpdatedAt: stamp}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
			return err
		}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Select("model_config").Where("user_id = ?", userID).First(&row).Error; err != nil {
			return err
		}
		encoded, err := update(row.ModelConfig)
		if err != nil {
			return err
		}
		return tx.Model(&model.UserConfig{}).Where("user_id = ?", userID).Updates(map[string]any{"model_config": encoded, "updated_at": userConfigTimestamp()}).Error
	})
}
