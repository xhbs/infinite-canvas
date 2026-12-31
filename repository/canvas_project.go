package repository

import (
	"errors"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func ListUserCanvasProjects(userID string) ([]model.CanvasProject, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}

	var projects []model.CanvasProject
	err = db.Where(
		"user_id = ? AND deleted_at = ''",
		strings.TrimSpace(userID),
	).Order("updated_at DESC").Find(&projects).Error
	return projects, err
}

var ErrCanvasProjectConflict = errors.New("画布已更新或删除，请读取最新版本")
var ErrCanvasProjectNotFound = errors.New("画布项目不存在或已删除")

func ListCanvasProjectVersions(userID, projectID string) ([]model.CanvasProjectVersion, error) {
	db, err := DB()
	if err != nil {
		return nil, err
	}
	query := db.Model(&model.CanvasProject{}).Select("id", "updated_at").
		Where("user_id = ? AND deleted_at = ''", userID)
	if projectID != "" {
		query = query.Where("id = ?", projectID)
	}
	var versions []model.CanvasProjectVersion
	err = query.Find(&versions).Error
	return versions, err
}

func activeCanvasProject(db *gorm.DB, userID, projectID string) *gorm.DB {
	return db.Where("user_id = ? AND id = ? AND deleted_at = ''", strings.TrimSpace(userID), strings.TrimSpace(projectID))
}

func GetUserCanvasProject(userID, projectID string) (model.CanvasProject, error) {
	db, err := DB()
	if err != nil {
		return model.CanvasProject{}, err
	}
	return readCanvasProject(db, userID, projectID)
}

func readCanvasProject(db *gorm.DB, userID, projectID string) (model.CanvasProject, error) {
	var project model.CanvasProject
	result := activeCanvasProject(db, userID, projectID).Find(&project)
	if result.Error == nil && result.RowsAffected == 0 {
		return project, ErrCanvasProjectNotFound
	}
	return project, result.Error
}

func MutateUserCanvasProject(
	userID, projectID, expectedUpdatedAt string,
	mutate func(*model.CanvasProject) error,
) (model.CanvasProject, error) {
	var project model.CanvasProject
	db, err := DB()
	if err != nil {
		return project, err
	}
	err = db.Transaction(func(tx *gorm.DB) error {
		// SQLite 由连接配置的 BEGIN IMMEDIATE 保护，MySQL 和 PostgreSQL 锁定项目行。
		current, err := readCanvasProject(tx.Clauses(clause.Locking{Strength: "UPDATE"}), userID, projectID)
		if expectedUpdatedAt != "" && errors.Is(err, ErrCanvasProjectNotFound) {
			return ErrCanvasProjectConflict
		}
		if err != nil {
			return err
		}
		if expectedUpdatedAt != "" && expectedUpdatedAt != current.UpdatedAt {
			return ErrCanvasProjectConflict
		}
		project = current
		if err := mutate(&project); err != nil {
			return err
		}
		return updateCanvasProject(tx, project, current.UpdatedAt)
	})
	return project, err
}

func SaveUserCanvasProject(project model.CanvasProject, expectedUpdatedAt string) (model.CanvasProject, error) {
	db, err := DB()
	if err != nil {
		return project, err
	}

	project.UserID = strings.TrimSpace(project.UserID)
	project.ID = strings.TrimSpace(project.ID)

	if expectedUpdatedAt == "" {
		result := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&project)
		if result.Error != nil {
			return project, result.Error
		}
		if result.RowsAffected == 0 {
			return project, ErrCanvasProjectConflict
		}
		return project, nil
	}

	return project, updateCanvasProject(db, project, expectedUpdatedAt)
}

func updateCanvasProject(db *gorm.DB, project model.CanvasProject, expectedUpdatedAt string) error {
	result := activeCanvasProject(db.Model(&model.CanvasProject{}), project.UserID, project.ID).
		Where("updated_at = ?", expectedUpdatedAt).
		Updates(map[string]any{
			"project_data": project.ProjectData,
			"updated_at":   project.UpdatedAt,
		})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrCanvasProjectConflict
	}
	return nil
}

func SoftDeleteUserCanvasProjects(
	userID string,
	ids []string,
	deletedAt string,
) ([]string, error) {
	ids = uniqueTrimmedValues(ids...)
	if len(ids) == 0 {
		return nil, nil
	}

	db, err := DB()
	if err != nil {
		return nil, err
	}

	records := make([]model.CanvasProject, 0, len(ids))
	for _, id := range ids {
		records = append(records, model.CanvasProject{
			UserID:    strings.TrimSpace(userID),
			ID:        id,
			CreatedAt: deletedAt,
			UpdatedAt: deletedAt,
			DeletedAt: deletedAt,
		})
	}

	return ids, db.Clauses(clause.OnConflict{
		Columns: []clause.Column{
			{Name: "user_id"},
			{Name: "id"},
		},
		DoUpdates: clause.AssignmentColumns([]string{
			"project_data",
			"updated_at",
			"deleted_at",
		}),
	}).Create(&records).Error
}

func CleanupDeletedCanvasProjects(before string) error {
	db, err := DB()
	if err != nil {
		return err
	}

	return db.Where(
		"deleted_at <> '' AND deleted_at < ?",
		before,
	).Delete(&model.CanvasProject{}).Error
}
